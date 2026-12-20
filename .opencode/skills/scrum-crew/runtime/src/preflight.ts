import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join, relative } from "node:path";
import type { BoardFile, BoardTask, BriefMeta, LoopConfig } from "./types.ts";
import type { Store } from "./store.ts";
import { parseBrief } from "./schemas.ts";
import { matchesAny, normalizeRelative, ownsPath, toPosix } from "./util.ts";

export interface PreflightResult {
  errors: string[];
  warnings: string[];
}

function representative(pattern: string): string {
  return normalizeRelative(pattern)
    .replaceAll("**/", "x/")
    .replaceAll("**", "x")
    .replaceAll("*", "x")
    .replaceAll("?", "x");
}

function ownsOverlapsProtected(own: string, protectedPattern: string): boolean {
  const normalizedOwn = normalizeRelative(own);
  if (matchesAny(normalizedOwn, [protectedPattern])) return true;
  const sample = normalizedOwn.endsWith("/") ? `${normalizedOwn}x` : representative(normalizedOwn);
  if (matchesAny(sample, [protectedPattern])) return true;
  const protectedSample = representative(protectedPattern);
  if (ownsPath(protectedSample, [normalizedOwn])) return true;
  if (normalizedOwn.endsWith("/") && normalizeRelative(protectedPattern).startsWith(normalizedOwn)) {
    return true;
  }
  return false;
}

function walkFiles(root: string, current: string, out: string[] = []): string[] {
  if (!existsSync(current)) return out;
  const stat = statSync(current);
  if (stat.isFile()) {
    out.push(current);
    return out;
  }
  if (!stat.isDirectory()) return out;
  for (const entry of readdirSync(current, { withFileTypes: true })) {
    if ([".git", "node_modules", ".worktrees", "dist", "coverage"].includes(entry.name)) continue;
    const full = join(current, entry.name);
    if (entry.isDirectory()) walkFiles(root, full, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function codeSpanFields(text: string): string[] {
  const withoutBlocks = text.replace(/```[\s\S]*?```/g, "");
  const fields = new Set<string>();
  const regex = /`([^`\n]+)`/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(withoutBlocks)) !== null) {
    const token = (match[1] ?? "").trim();
    if (/^[a-z][A-Za-z0-9]*$/.test(token) && /[A-Z]/.test(token)) fields.add(token);
  }
  return [...fields];
}

function briefAc(source: string): string {
  const lines = source.split(/\r?\n/);
  const start = lines.findIndex((line) => /^##\s/.test(line) && /\bAC\b/i.test(line));
  if (start < 0) return "";
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^##\s/.test(lines[index] ?? "")) {
      end = index;
      break;
    }
  }
  return lines.slice(start + 1, end).join("\n");
}

function schemaCorpus(root: string): string {
  const files = [
    ...walkFiles(root, join(root, "packages/shared/src")),
    ...walkFiles(root, join(root, "apps/api/src")),
  ].filter((file) => [".ts", ".tsx", ".js", ".mjs"].includes(extname(file)));
  if (files.length === 0) return "";
  return files
    .filter((file) => !/\.(test|spec)\./.test(basename(file)))
    .map((file) => readFileSync(file, "utf8"))
    .join("\n");
}

export function residualPbiRegistered(root: string, pbiId: string): boolean {
  const backlogPath = join(root, "docs/tasks/backlog.md");
  if (!existsSync(backlogPath)) return false;
  const lines = readFileSync(backlogPath, "utf8").split(/\r?\n/);
  const idPattern = new RegExp(`(^|[^A-Za-z0-9-])${escapeRegExp(pbiId)}($|[^A-Za-z0-9-])`);
  const index = lines.findIndex((line) => idPattern.test(line));
  if (index < 0) return false;
  let end = lines.length;
  for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
    const line = lines[cursor] ?? "";
    if (/^-\s*\[/.test(line) || /^##\s/.test(line)) {
      end = cursor;
      break;
    }
  }
  const block = lines.slice(index, Math.min(end, index + 30)).join("\n");
  return /Owner:/i.test(block) && (/(?:срок|due)\s*:/i.test(block) || /\b\d{2}\.\d{2}\.\d{4}\b/.test(block));
}

function sharedPackageNames(root: string): Array<{ dir: string; name: string }> {
  const packagesDir = join(root, "packages");
  if (!existsSync(packagesDir)) return [];
  const result: Array<{ dir: string; name: string }> = [];
  for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const manifest = join(packagesDir, entry.name, "package.json");
    if (!existsSync(manifest)) continue;
    try {
      const parsed = JSON.parse(readFileSync(manifest, "utf8")) as { name?: unknown };
      if (typeof parsed.name === "string") {
        result.push({ dir: `packages/${entry.name}/`, name: parsed.name });
      }
    } catch {
      // invalid package manifest is not a preflight concern
    }
  }
  return result;
}

function walkConsumerSources(root: string): string[] {
  const files: string[] = [];
  for (const base of [join(root, "apps"), join(root, "packages")]) {
    if (!existsSync(base)) continue;
    for (const app of readdirSync(base, { withFileTypes: true })) {
      if (!app.isDirectory()) continue;
      walkFiles(root, join(base, app.name, "src"), files);
    }
  }
  return files
    .filter((file) => [".ts", ".tsx", ".js", ".mjs", ".jsx"].includes(extname(file)))
    .filter((file) => !/\.(test|spec)\./.test(basename(file)));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function preflightTask(
  root: string,
  task: BoardTask,
  meta: BriefMeta,
  briefSource: string,
  config: LoopConfig,
): PreflightResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const briefPath = task.brief.startsWith(".scrum/") ? task.brief : `.scrum/${task.brief}`;

  for (const own of meta.owns) {
    for (const protectedPattern of config.gates.protectedPaths) {
      if (ownsOverlapsProtected(own, protectedPattern)) {
        errors.push(
          `task ${task.id}: owns entry "${own}" intersects protectedPaths ("${protectedPattern}") in ${briefPath}`,
        );
        break;
      }
    }
  }

  const sharedPackages = sharedPackageNames(root);
  const ownedShared = sharedPackages.filter((pkg) => ownsPath(pkg.dir, meta.owns));
  if (ownedShared.length > 0) {
    const consumers: string[] = [];
    for (const file of walkConsumerSources(root)) {
      const rel = toPosix(relative(root, file));
      if (ownsPath(rel, meta.owns)) continue;
      const text = readFileSync(file, "utf8");
      for (const pkg of ownedShared) {
        if (new RegExp(`from\\s+["']${escapeRegExp(pkg.name)}["']`).test(text)) {
          consumers.push(rel);
          break;
        }
      }
    }
    if (consumers.length > 0) {
      const examples = consumers.slice(0, 3).join(", ");
      const more = consumers.length > 3 ? ` (+${consumers.length - 3} more)` : "";
      warnings.push(
        `task ${task.id}: changes shared contract (${ownedShared.map((pkg) => pkg.dir).join(", ")}), consumers outside owns: ${examples}${more} in ${briefPath}`,
      );
    }
  }

  const corpus = schemaCorpus(root);
  if (corpus !== "") {
    const specFields: string[] = [];
    if (!meta.change.startsWith("No spec change:")) {
      const specsDir = join(root, "openspec/changes", meta.change, "specs");
      for (const file of walkFiles(root, specsDir).filter((entry) => entry.endsWith(".md"))) {
        specFields.push(...codeSpanFields(readFileSync(file, "utf8")));
      }
    }
    specFields.push(...codeSpanFields(briefAc(briefSource)));
    const fields = [...new Set(specFields)];
    const residual = /Residual PBI:\s*(PBI-[A-Z0-9-]+)/i.exec(briefSource)?.[1] ?? null;
    for (const field of fields) {
      if (new RegExp(`\\b${escapeRegExp(field)}\\b`).test(corpus)) continue;
      if (residual) {
        if (residualPbiRegistered(root, residual)) continue;
        errors.push(
          `task ${task.id}: residual PBI ${residual} for field "${field}" is not registered in docs/tasks/backlog.md with owner and due date (${briefPath})`,
        );
      } else {
        errors.push(
          `task ${task.id}: field "${field}" from AC/spec not found in shared/API schemas; add it or declare "Residual PBI: PBI-..." with owner and due date in docs/tasks/backlog.md (${briefPath})`,
        );
      }
    }
  }

  const seenTests = new Set<string>();
  for (const own of meta.owns) {
    const normalizedOwn = normalizeRelative(own);
    const candidates = normalizedOwn.includes("*") || normalizedOwn.includes("?")
      ? walkFiles(root, root).filter((file) => ownsPath(toPosix(relative(root, file)), [own]))
      : walkFiles(root, join(root, normalizedOwn));
    for (const file of candidates) {
      const rel = toPosix(relative(root, file));
      if (!matchesAny(rel, config.gates.testPathPatterns)) continue;
      if (seenTests.has(rel)) continue;
      seenTests.add(rel);
      let text: string;
      try {
        text = readFileSync(file, "utf8");
      } catch {
        continue;
      }
      const lines = text.split(/\r?\n/);
      for (let index = 0; index < lines.length; index += 1) {
        if (!/\b20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}/.test(lines[index] ?? "")) continue;
        warnings.push(
          `task ${task.id}: time-dependent test ${rel}:${index + 1} has a hard-coded timestamp; use relative dates or fake timers (${briefPath})`,
        );
        break;
      }
    }
  }

  return { errors, warnings };
}

export function preflightReadyTasks(
  root: string,
  store: Store,
  board: BoardFile,
  config: LoopConfig,
): PreflightResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  for (const task of board.tasks) {
    if (task.status !== "ready") continue;
    let source: string;
    let meta: BriefMeta;
    try {
      const briefPath = store.resolveBoardBrief(task);
      source = readFileSync(briefPath, "utf8");
      meta = parseBrief(source, { requireRole: true });
    } catch {
      // brief schema errors are collected by validateProject separately
      continue;
    }
    const result = preflightTask(root, task, meta, source, config);
    errors.push(...result.errors);
    warnings.push(...result.warnings);
  }
  return { errors, warnings };
}
