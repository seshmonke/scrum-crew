import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  BriefMeta,
  LoopConfig,
  ReviewMeta,
  Tier,
} from "./types.ts";
import {
  applyPatch,
  diffForPaths,
  git,
  worktreeAdd,
  worktreeRemove,
} from "./git.ts";
import { parseReview } from "./schemas.ts";
import { runProcess, sanitizedEnv } from "./process.ts";
import {
  atomicWriteFileSync,
  ensureDir,
  errorMessage,
  matchesAny,
  normalizeRelative,
  nowIso,
  ownsPath,
  sha256,
  shellQuote,
  uniqueStrings,
} from "./util.ts";
import { sanitizeLocalPaths } from "./public-rules.ts";

export { sanitizeLocalPaths } from "./public-rules.ts";

export interface GateResult {
  ok: boolean;
  reasons: string[];
  details?: Record<string, unknown>;
}

/**
 * Sanitize task artifacts written during a run: report, handoff, question and
 * evidence files. brief.md belongs to the planner and is kept intact.
 */
export function sanitizeArtifacts(taskDir: string, paths: string[]): void {
  const briefPath = join(taskDir, "brief.md");
  const sanitizeFile = (full: string): void => {
    if (full === briefPath) return;
    try {
      const source = readFileSync(full, "utf8");
      if (source.includes("\0")) return;
      const cleaned = sanitizeLocalPaths(source, paths);
      if (cleaned !== source) atomicWriteFileSync(full, cleaned);
    } catch {
      // Unreadable/binary artifacts are left untouched.
    }
  };
  const visit = (current: string): void => {
    if (!existsSync(current)) return;
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        visit(full);
        continue;
      }
      if (entry.isFile()) sanitizeFile(full);
    }
  };
  visit(taskDir);
}

export function artifactPrefix(sprint: number, taskId: string): string {
  return `.scrum/sprints/${String(sprint).padStart(2, "0")}/tasks/${taskId}/`;
}

export function isTaskArtifact(path: string, sprint: number, taskId: string): boolean {
  return normalizeRelative(path).startsWith(artifactPrefix(sprint, taskId));
}

export function checkProtectedPaths(changed: string[], config: LoopConfig): string[] {
  return changed.filter((path) => matchesAny(path, config.gates.protectedPaths));
}

export function checkOwnership(changed: string[], meta: BriefMeta, sprint: number): string[] {
  const violations: string[] = [];
  for (const path of changed) {
    if (isTaskArtifact(path, sprint, meta.task)) continue;
    if (!ownsPath(path, meta.owns)) violations.push(path);
  }
  return violations;
}

export function checkSize(entries: { path: string; additions: number; binary: boolean }[], config: LoopConfig): GateResult {
  let additions = 0;
  const counted: Record<string, number> = {};
  const binaryFiles: string[] = [];
  const policy = config.gates.sizePolicy;
  for (const entry of entries) {
    if (!matchesAny(entry.path, policy.include) || matchesAny(entry.path, policy.exclude)) continue;
    if (entry.binary) {
      binaryFiles.push(entry.path);
      continue;
    }
    additions += entry.additions;
    counted[entry.path] = entry.additions;
  }
  const ok = additions <= config.gates.maxPrAdditions;
  return {
    ok,
    reasons: ok
      ? []
      : [`PR additions ${additions} exceed limit ${config.gates.maxPrAdditions}`],
    details: { additions, counted, binaryFiles },
  };
}

function listNonEmptyFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const result: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      result.push(...listNonEmptyFiles(full));
    } else if (entry.isFile() && statSync(full).size > 0) {
      result.push(full);
    }
  }
  return result;
}

export function checkArtifacts(worktreeTaskDir: string, requiredTier?: Tier): GateResult {
  const reasons: string[] = [];
  for (const name of ["report.md", "handoff.md"]) {
    const path = join(worktreeTaskDir, name);
    if (!existsSync(path)) {
      reasons.push(`${name} is missing`);
    } else if (readFileSync(path, "utf8").trim() === "") {
      reasons.push(`${name} is empty`);
    }
  }
  const evidenceDir = join(worktreeTaskDir, "evidence");
  const evidenceFiles = listNonEmptyFiles(evidenceDir);
  if (evidenceFiles.length === 0) reasons.push("evidence/ has no non-empty files");
  return {
    ok: reasons.length === 0,
    reasons,
    details: { tier: requiredTier ?? null, evidenceFiles: evidenceFiles.length },
  };
}

export function changedTestFiles(changed: string[], config: LoopConfig): string[] {
  return changed.filter((path) => matchesAny(path, config.gates.testPathPatterns));
}

export function validateReviewFile(
  source: string,
  expected: { task: string; round: number; reviewer: string; pr?: number | null },
): ReviewMeta {
  const { meta } = parseReview(source);
  if (meta.task !== expected.task) throw new Error(`review task ${meta.task} != ${expected.task}`);
  if (meta.round !== expected.round) throw new Error(`review round ${meta.round} != ${expected.round}`);
  if (meta.reviewer !== expected.reviewer) {
    throw new Error(`review reviewer ${meta.reviewer} != ${expected.reviewer}`);
  }
  if (expected.pr !== undefined && expected.pr !== null) {
    if (meta.pr !== null && meta.pr !== expected.pr) throw new Error(`review pr ${meta.pr} != ${expected.pr}`);
  }
  return meta;
}

export function reviewToMarkdown(meta: ReviewMeta, body: string): string {
  return `---\ntask: ${JSON.stringify(meta.task)}\nverdict: ${meta.verdict}\npr: ${meta.pr === null ? "null" : meta.pr}\nround: ${meta.round}\nreviewer: ${JSON.stringify(meta.reviewer)}\nblocking: ${meta.blocking.length === 0 ? "[]" : ""}\n---\n${body}`;
}

export interface RedProbeOptions {
  root: string;
  repoRoot: string;
  taskWorktree: string;
  baseSha: string;
  testFiles: string[];
  command: string;
  tempDir: string;
  timeoutMs: number;
  expectedPattern: string | null;
  evidencePath: string;
  env: NodeJS.ProcessEnv;
  shouldStop: () => boolean;
}

export interface RedProbeResult {
  ok: boolean;
  exitCode: number | null;
  timedOut: boolean;
  stopped: boolean;
  reasons: string[];
  outputPath: string;
}

export async function runRedProbe(options: RedProbeOptions): Promise<RedProbeResult> {
  const reasons: string[] = [];
  let exitCode: number | null = null;
  let timedOut = false;
  let stopped = false;
  let combined = "";
  let command = options.command;

  ensureDir(join(options.tempDir, ".."));
  try {
    await worktreeAdd(options.repoRoot, options.tempDir, options.baseSha);
    try {
      const patch = await diffForPaths(options.taskWorktree, options.baseSha, options.testFiles);
      await applyPatch(options.tempDir, patch);
      const quoted = options.testFiles.map(shellQuote).join(" ");
      command = command.replaceAll("{files}", quoted);
      const result = await runProcess({
        command,
        shell: true,
        cwd: options.tempDir,
        env: sanitizedEnv({ ...options.env, CREW_LOOP_TEST_FILES: options.testFiles.join(" ") }),
        timeoutMs: options.timeoutMs,
        shouldStop: options.shouldStop,
      });
      exitCode = result.exitCode;
      timedOut = result.timedOut;
      stopped = result.stopped;
      combined = sanitizeLocalPaths(
        `${result.stdout}${result.stderr ? `\n${result.stderr}` : ""}`,
        [options.taskWorktree, options.repoRoot, options.tempDir, tmpdir()],
      );
      if (result.error) reasons.push(`red probe could not start: ${result.error}`);
      if (timedOut) reasons.push("red probe timed out");
      if (stopped) reasons.push("red probe stopped");
      if (!result.error && !timedOut && !stopped) {
        if (exitCode === 0) {
          reasons.push("red probe passed but must fail on the base commit");
        }
        if (options.expectedPattern) {
          let regex: RegExp;
          try {
            regex = new RegExp(options.expectedPattern);
          } catch (error) {
            reasons.push(`invalid redProbeExpectedPattern: ${errorMessage(error)}`);
            regex = /$^/;
          }
          if (!regex.test(combined)) {
            reasons.push(`red probe output does not match expected pattern: ${options.expectedPattern}`);
          }
        }
      }
    } finally {
      // The throwaway worktree is removed below.
    }
  } catch (error) {
    reasons.push(`red probe failed: ${errorMessage(error)}`);
  } finally {
    try {
      await worktreeRemove(options.repoRoot, options.tempDir, true);
    } catch {
      // A leftover throwaway worktree is not a reason to pass the gate.
    }
  }
  const evidence = sanitizeLocalPaths(
    [
      `# RED probe`,
      "",
      `task files: ${options.testFiles.join(", ")}`,
      `command: ${command}`,
      `base: ${options.baseSha}`,
      `time: ${nowIso()}`,
      `exit: ${exitCode === null ? "null" : exitCode}`,
      `timed_out: ${timedOut}`,
      `stopped: ${stopped}`,
      `result: ${reasons.length === 0 ? "PASS" : "FAIL"}`,
      "",
      "## output",
      "",
      combined,
      "",
    ].join("\n"),
    [options.taskWorktree, options.repoRoot, options.tempDir, tmpdir()],
  );
  ensureDir(join(options.evidencePath, ".."));
  atomicWriteFileSync(options.evidencePath, evidence);
  return { ok: reasons.length === 0, exitCode, timedOut, stopped, reasons, outputPath: options.evidencePath };
}

export function verifyEvidenceText(input: {
  command: string;
  cwd: string;
  head: string | null;
  exitCode: number | null;
  timedOut: boolean;
  stopped: boolean;
  output: string;
}): string {
  return [
    `# verify`,
    "",
    `command: ${input.command}`,
    `cwd: ${input.cwd}`,
    `head: ${input.head ?? "null"}`,
    `time: ${nowIso()}`,
    `exit: ${input.exitCode === null ? "null" : input.exitCode}`,
    `timed_out: ${input.timedOut}`,
    `stopped: ${input.stopped}`,
    `result: ${input.exitCode === 0 && !input.timedOut && !input.stopped ? "PASS" : "FAIL"}`,
    "",
    "## output",
    "",
    input.output,
    "",
  ].join("\n");
}

export function sha256Text(text: string): string {
  return sha256(text);
}

export function uniqueFiles(values: string[]): string[] {
  return uniqueStrings(values.map((value) => normalizeRelative(value)).filter(Boolean));
}
