import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { runProcess } from "./process.ts";
import { ensureDir, errorMessage, normalizeRelative, sha256 } from "./util.ts";

export interface GitResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

const IDENTITY = ["-c", "user.name=crew-loop", "-c", "user.email=crew-loop@localhost"];
const HARDENING = ["-c", "core.fsmonitor=false", "-c", "safe.bareRepository=explicit"];

function hardenedArgs(args: string[]): string[] {
  const out = [...args];
  let index = 0;
  while (index < out.length && out[index] === "-c") index += 2;
  const subcommand = out[index];
  if (subcommand === "diff" || subcommand === "log" || subcommand === "show") {
    out.splice(index + 1, 0, "--no-ext-diff", "--no-textconv");
  }
  return [...HARDENING, ...out];
}

export async function git(cwd: string, args: string[], allowFailure = false, timeoutMs = 120_000): Promise<GitResult> {
  const result = await runProcess({
    command: "git",
    args: hardenedArgs(args),
    cwd,
    timeoutMs,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  if (result.error) throw new Error(`git ${args.join(" ")}: ${result.error}`);
  const exitCode = result.exitCode ?? 1;
  if (exitCode !== 0 && !allowFailure) {
    throw new Error(`git ${args.join(" ")} failed (${exitCode}): ${result.stderr.trim() || result.stdout.trim()}`);
  }
  return { exitCode, stdout: result.stdout, stderr: result.stderr };
}

export async function gitTopLevel(cwd: string): Promise<string> {
  const result = await git(cwd, ["rev-parse", "--show-toplevel"]);
  return result.stdout.trim();
}

export async function isGitRepository(cwd: string): Promise<boolean> {
  try {
    const result = await git(cwd, ["rev-parse", "--is-inside-work-tree"]);
    return result.stdout.trim() === "true";
  } catch {
    return false;
  }
}

export async function statusPorcelain(cwd: string): Promise<string[]> {
  const result = await git(cwd, ["status", "--porcelain", "-z"]);
  const entries = result.stdout.split("\0").filter((entry) => entry.length > 0);
  return entries;
}

export async function statusPaths(cwd: string): Promise<string[]> {
  const entries = await statusPorcelain(cwd);
  const paths: string[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i] ?? "";
    const code = entry.slice(0, 2);
    const first = entry.slice(3);
    if (first !== "") paths.push(normalizeRelative(first));
    if (code.includes("R") || code.includes("C")) {
      const second = entries[i + 1];
      if (second) {
        paths.push(normalizeRelative(second));
        i += 1;
      }
    }
  }
  return paths;
}

export async function currentBranch(cwd: string): Promise<string> {
  const result = await git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
  return result.stdout.trim();
}

export async function revParse(cwd: string, ref: string): Promise<string | null> {
  const result = await git(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], true);
  return result.exitCode === 0 ? result.stdout.trim() : null;
}

export async function refExists(cwd: string, ref: string): Promise<boolean> {
  return (await revParse(cwd, ref)) !== null;
}

export async function localBranchExists(cwd: string, branch: string): Promise<boolean> {
  const result = await git(cwd, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], true);
  return result.exitCode === 0;
}

export async function remoteExists(cwd: string, remote: string): Promise<boolean> {
  const result = await git(cwd, ["remote"], true);
  return result.stdout.split(/\r?\n/).map((line) => line.trim()).includes(remote);
}

export async function fetchRemote(cwd: string, remote: string, baseBranch: string): Promise<void> {
  await git(cwd, ["fetch", remote, baseBranch], false, 120_000);
}

export interface WorktreeInfo {
  path: string;
  head?: string;
  branch?: string;
  detached?: boolean;
  locked?: boolean;
  prunable?: boolean;
}

export async function listWorktrees(cwd: string): Promise<WorktreeInfo[]> {
  const result = await git(cwd, ["worktree", "list", "--porcelain", "-z"]);
  const tokens = result.stdout.split("\0");
  const resultList: WorktreeInfo[] = [];
  let current: WorktreeInfo | null = null;
  for (const token of tokens) {
    if (token === "") {
      if (current) resultList.push(current);
      current = null;
      continue;
    }
    if (token.startsWith("worktree ")) {
      if (current) resultList.push(current);
      current = { path: token.slice("worktree ".length) };
    } else if (current && token.startsWith("HEAD ")) {
      current.head = token.slice(5);
    } else if (current && token.startsWith("branch ")) {
      current.branch = token.slice(7).replace(/^refs\/heads\//, "");
    } else if (current && token === "detached") {
      current.detached = true;
    } else if (current && token === "locked") {
      current.locked = true;
    } else if (current && token.startsWith("locked ")) {
      current.locked = true;
    } else if (current && token.startsWith("prunable")) {
      current.prunable = true;
    }
  }
  if (current) resultList.push(current);
  return resultList;
}

export async function worktreeAdd(
  cwd: string,
  worktreePath: string,
  baseRef: string,
  branch?: string,
): Promise<void> {
  ensureDir(dirname(worktreePath));
  if (branch) {
    if (await localBranchExists(cwd, branch)) {
      await git(cwd, ["worktree", "add", worktreePath, branch]);
    } else {
      await git(cwd, ["worktree", "add", "-b", branch, worktreePath, baseRef]);
    }
  } else {
    await git(cwd, ["worktree", "add", "--detach", worktreePath, baseRef]);
  }
}

export async function worktreeRemove(cwd: string, worktreePath: string, force = false): Promise<void> {
  const args = ["worktree", "remove"];
  if (force) args.push("--force");
  args.push(worktreePath);
  await git(cwd, args);
}

export async function deleteBranch(cwd: string, branch: string): Promise<void> {
  await git(cwd, ["branch", "-D", branch]);
}

export async function stageAll(cwd: string): Promise<void> {
  await git(cwd, ["add", "-A"]);
}

export async function stagedNames(cwd: string): Promise<string[]> {
  const result = await git(cwd, ["diff", "--cached", "--name-only", "-z"]);
  return result.stdout
    .split("\0")
    .map((entry) => normalizeRelative(entry))
    .filter(Boolean);
}

export async function commitStaged(cwd: string, message: string): Promise<string | null> {
  const staged = await git(cwd, ["diff", "--cached", "--quiet"], true);
  if (staged.exitCode === 0) return null;
  await git(cwd, [...IDENTITY, "commit", "-m", message]);
  const head = await git(cwd, ["rev-parse", "HEAD"]);
  return head.stdout.trim();
}

export async function commitAll(cwd: string, message: string): Promise<string | null> {
  await stageAll(cwd);
  return commitStaged(cwd, message);
}

export async function committedChangesExist(cwd: string, base: string, head = "HEAD"): Promise<boolean> {
  const result = await git(cwd, ["diff", "--quiet", `${base}..${head}`], true);
  return result.exitCode !== 0;
}

export async function changedNames(cwd: string, base: string, head = "HEAD"): Promise<string[]> {
  const result = await git(cwd, ["diff", "--name-only", "-z", `${base}..${head}`]);
  return result.stdout.split("\0").map((entry) => normalizeRelative(entry)).filter(Boolean);
}

export interface NumstatEntry {
  path: string;
  additions: number;
  deletions: number;
  binary: boolean;
}

export async function numstat(cwd: string, base: string, head = "HEAD"): Promise<NumstatEntry[]> {
  const result = await git(cwd, ["diff", "--numstat", "-z", `${base}..${head}`]);
  const tokens = result.stdout.split("\0");
  const entries: NumstatEntry[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i] ?? "";
    if (token === "") continue;
    const parts = token.split("\t");
    const addRaw = parts[0] ?? "0";
    const delRaw = parts[1] ?? "0";
    let path = parts.slice(2).join("\t");
    if (path === "") {
      const oldPath = tokens[i + 1] ?? "";
      const newPath = tokens[i + 2] ?? "";
      i += 2;
      path = newPath || oldPath;
    }
    entries.push({
      path: normalizeRelative(path),
      additions: addRaw === "-" ? 0 : Number.parseInt(addRaw, 10) || 0,
      deletions: delRaw === "-" ? 0 : Number.parseInt(delRaw, 10) || 0,
      binary: addRaw === "-" || delRaw === "-",
    });
  }
  return entries;
}

export async function diffText(cwd: string, base: string, paths?: string[], head = "HEAD"): Promise<string> {
  const args = ["diff", "--binary", `${base}..${head}`];
  if (paths && paths.length > 0) args.push("--", ...paths);
  return (await git(cwd, args)).stdout;
}

export async function diffForPaths(cwd: string, base: string, paths: string[], head = "HEAD"): Promise<string> {
  if (paths.length === 0) return "";
  return (await git(cwd, ["diff", "--binary", `${base}..${head}`, "--", ...paths])).stdout;
}

export async function mergeBase(cwd: string, left: string, right: string): Promise<string | null> {
  const result = await git(cwd, ["merge-base", left, right], true);
  if (result.exitCode !== 0) return null;
  const value = result.stdout.trim();
  return value === "" ? null : value;
}

export async function diffFingerprint(
  cwd: string,
  base: string,
  head: string,
  excludedPrefixes: string[] = [],
): Promise<string> {
  const paths = (await changedNames(cwd, base, head)).filter(
    (path) => !excludedPrefixes.some((prefix) => path.startsWith(prefix)),
  );
  if (paths.length === 0) return sha256("");
  const result = await git(cwd, ["diff", "--binary", "--full-index", `${base}..${head}`, "--", ...paths]);
  return sha256(result.stdout);
}

export async function applyPatch(cwd: string, patch: string): Promise<void> {
  if (patch.trim() === "") return;
  const result = await runProcess({
    command: "git",
    args: [...HARDENING, "apply", "--whitespace=nowarn", "-"],
    cwd,
    stdinText: patch,
    timeoutMs: 60_000,
  });
  if (result.exitCode !== 0) {
    throw new Error(`git apply failed: ${result.stderr.trim() || result.error || "unknown error"}`);
  }
}

export async function rebase(cwd: string, onto: string): Promise<void> {
  const result = await git(cwd, [...IDENTITY, "rebase", onto], true);
  if (result.exitCode !== 0) {
    await git(cwd, ["rebase", "--abort"], true);
    throw new Error(`rebase onto ${onto} failed: ${result.stderr.trim() || result.stdout.trim()}`);
  }
}

export async function mergeBaseIntoBranch(cwd: string, ref: string): Promise<void> {
  await git(cwd, [...IDENTITY, "merge", "--no-edit", ref]);
}

export async function squashMergeLocal(cwd: string, branch: string, message: string): Promise<string> {
  const index = await git(cwd, ["diff", "--cached", "--quiet"], true);
  if (index.exitCode !== 0) throw new Error("cannot merge: index has staged changes");
  const result = await git(cwd, ["merge", "--squash", branch], true);
  if (result.exitCode !== 0) {
    await git(cwd, ["merge", "--abort"], true);
    throw new Error(`squash merge failed: ${result.stderr.trim() || result.stdout.trim()}`);
  }
  const staged = await git(cwd, ["diff", "--cached", "--quiet"], true);
  if (staged.exitCode === 0) throw new Error("squash merge produced no changes");
  await git(cwd, [...IDENTITY, "commit", "-m", message]);
  const head = await git(cwd, ["rev-parse", "HEAD"]);
  return head.stdout.trim();
}

export async function fastForward(cwd: string, ref: string): Promise<void> {
  const index = await git(cwd, ["diff", "--cached", "--quiet"], true);
  if (index.exitCode !== 0) throw new Error("cannot fast-forward: index has staged changes");
  await git(cwd, [...IDENTITY, "merge", "--ff-only", ref]);
}

export async function lsRemoteBranch(cwd: string, remote: string, branch: string): Promise<string | null> {
  const result = await git(cwd, ["ls-remote", "--heads", remote, `refs/heads/${branch}`], true, 60_000);
  if (result.exitCode !== 0) return null;
  const line = result.stdout.split(/\r?\n/).find((entry) => entry.trim() !== "");
  return line ? line.split(/\s+/)[0] ?? null : null;
}

export async function pushBranch(cwd: string, remote: string, branch: string): Promise<void> {
  await git(cwd, ["push", remote, `HEAD:refs/heads/${branch}`], false, 120_000);
}

export async function isAncestor(cwd: string, ancestor: string, descendant: string): Promise<boolean> {
  const result = await git(cwd, ["merge-base", "--is-ancestor", ancestor, descendant], true);
  return result.exitCode === 0;
}

export async function treeHash(cwd: string, ref: string): Promise<string | null> {
  const result = await git(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{tree}`], true);
  return result.exitCode === 0 ? result.stdout.trim() : null;
}

export async function commitWithTreeInRange(
  cwd: string,
  base: string,
  tip: string,
  tree: string,
): Promise<string | null> {
  const result = await git(cwd, ["log", "--format=%H %T", `${base}..${tip}`], true);
  if (result.exitCode !== 0) return null;
  for (const line of result.stdout.split(/\r?\n/)) {
    const [commit, commitTree] = line.trim().split(/\s+/);
    if (commit && commitTree === tree) return commit;
  }
  return null;
}

export async function hasUncommittedChanges(cwd: string): Promise<boolean> {
  return (await statusPaths(cwd)).length > 0;
}

export async function ensureGitExclude(root: string, entries: string[]): Promise<void> {
  const common = await git(root, ["rev-parse", "--git-common-dir"]);
  const commonDir = resolve(root, common.stdout.trim());
  const excludePath = join(commonDir, "info", "exclude");
  ensureDir(dirname(excludePath));
  const existing = existsSync(excludePath) ? readFileSync(excludePath, "utf8") : "";
  const lines = new Set(existing.split(/\r?\n/).map((line) => line.trim()).filter(Boolean));
  const missing = entries.filter((entry) => !lines.has(entry));
  if (missing.length === 0) return;
  const prefix = existing.trim() === "" ? "" : existing.endsWith("\n") ? "" : "\n";
  writeFileSync(excludePath, `${existing}${prefix}# crew-loop runtime\n${missing.join("\n")}\n`);
}

export async function gitCommonDir(root: string): Promise<string> {
  const common = await git(root, ["rev-parse", "--git-common-dir"]);
  return resolve(root, common.stdout.trim());
}

export { errorMessage };
