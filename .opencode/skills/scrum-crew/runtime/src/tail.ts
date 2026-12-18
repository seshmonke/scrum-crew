import { closeSync, fstatSync, openSync, readSync } from "node:fs";

export interface TailResult {
  text: string;
  size: number;
  mtimeMs: number;
}

export function readTailText(path: string, maxBytes = 65_536): TailResult | null {
  let fd: number | null = null;
  try {
    fd = openSync(path, "r");
    const stat = fstatSync(fd);
    if (!stat.isFile()) return null;
    const size = stat.size;
    const extra = size > maxBytes ? 1 : 0;
    const length = Math.min(size, maxBytes + extra);
    const buffer = Buffer.alloc(length);
    const position = size - length;
    let read = 0;
    while (read < length) {
      const count = readSync(fd, buffer, read, length - read, position + read);
      if (count <= 0) break;
      read += count;
    }
    let text = buffer.subarray(0, read).toString("utf8");
    if (position > 0) {
      // Drop the possibly partial first line so callers only see complete lines.
      const newline = text.indexOf("\n");
      text = newline >= 0 ? text.slice(newline + 1) : "";
    }
    return {
      text,
      size,
      mtimeMs: stat.mtimeMs,
    };
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // ignore close errors
      }
    }
  }
}

export function completeLines(text: string): string[] {
  const lastNewline = text.lastIndexOf("\n");
  if (lastNewline < 0) return [];
  return text.slice(0, lastNewline).split("\n");
}
