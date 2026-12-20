import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

export function nowIso(): string {
  return new Date().toISOString();
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

export function maybeId(): string {
  return randomBytes(4).toString("hex");
}

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
}

export function atomicWriteFileSync(path: string, content: string | Buffer): void {
  ensureDir(dirname(path));
  const tmp = `${path}.${process.pid}.${maybeId()}.tmp`;
  const fd = openSync(tmp, "w", 0o644);
  try {
    writeFileSync(fd, content);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    renameSync(tmp, path);
  } catch (error) {
    try {
      unlinkSync(tmp);
    } catch {
      // ignore cleanup error
    }
    throw error;
  }
  try {
    const dirFd = openSync(dirname(path), "r");
    try {
      fsyncSync(dirFd);
    } finally {
      closeSync(dirFd);
    }
  } catch {
    // Directory fsync is not supported on every platform.
  }
}

export function atomicWriteJsonSync(path: string, value: unknown): void {
  atomicWriteFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

export function readJsonFile<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

export function exists(path: string): boolean {
  return existsSync(path);
}

export function padSprint(sprint: number): string {
  return String(sprint).padStart(2, "0");
}

export function toPosix(path: string): string {
  return path.split(sep).join("/");
}

export function normalizeRelative(path: string): string {
  return toPosix(path).replace(/^\.\//, "");
}

const SAFE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function isSafeId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 128 &&
    SAFE_ID_PATTERN.test(value) &&
    !value.includes("..")
  );
}

export function assertSafeId(value: unknown, label = "id"): string {
  if (!isSafeId(value)) throw new Error(`${label} must be a safe identifier`);
  return value;
}

export function isWithin(base: string, target: string): boolean {
  const rel = relative(resolve(base), resolve(target));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

export function safeJoin(base: string, rel: string): string {
  if (isAbsolute(rel)) {
    throw new Error(`absolute path is not allowed: ${rel}`);
  }
  const root = resolve(base);
  const target = resolve(root, rel);
  if (!isWithin(root, target)) {
    throw new Error(`path escapes root: ${rel}`);
  }
  return target;
}

function escapeRegex(char: string): string {
  return /[\\^$.*+?()[\]{}|]/.test(char) ? `\\${char}` : char;
}

export function globToRegExp(pattern: string): RegExp {
  const normalized = normalizeRelative(pattern);
  let out = "^";
  for (let i = 0; i < normalized.length; i += 1) {
    const char = normalized[i] ?? "";
    if (char === "*") {
      if (normalized[i + 1] === "*") {
        if (normalized[i + 2] === "/") {
          out += "(?:.*/)?";
          i += 2;
        } else {
          out += ".*";
          i += 1;
        }
      } else {
        out += "[^/]*";
      }
    } else if (char === "?") {
      out += "[^/]";
    } else {
      out += escapeRegex(char);
    }
  }
  out += "$";
  return new RegExp(out);
}

export function matchesAny(path: string, patterns: string[]): boolean {
  const normalized = normalizeRelative(path);
  return patterns.some((pattern) => globToRegExp(pattern).test(normalized));
}

export function ownsPath(path: string, owns: string[]): boolean {
  const normalized = normalizeRelative(path);
  return owns.some((entry) => {
    const own = normalizeRelative(entry);
    if (own.endsWith("/")) {
      return normalized.startsWith(own);
    }
    if (own.includes("*") || own.includes("?")) {
      return globToRegExp(own).test(normalized);
    }
    return normalized === own;
  });
}

export function shellQuote(value: string): string {
  if (process.platform === "win32") {
    return `"${value.replaceAll('"', '\\"')}"`;
  }
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export function trimOutput(value: string, limit = 12000): string {
  if (value.length <= limit) return value;
  return `${value.slice(0, limit)}\n... [truncated ${value.length - limit} chars]`;
}

export function readTextIfExists(path: string): string | null {
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

export function uniqueStrings(values: string[]): string[] {
  return [...new Set(values)];
}
