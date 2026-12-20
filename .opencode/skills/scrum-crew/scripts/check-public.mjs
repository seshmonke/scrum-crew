#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { findPublicViolations, isForbiddenPublicPath, SKIP_CONTENT_FILES } from "../runtime/src/public-rules.ts";

const tracked = execFileSync("git", ["ls-files", "-z"], { encoding: "buffer" })
  .toString("utf8")
  .split("\0")
  .filter(Boolean);

const violations = [];
for (const file of tracked) {
  if (isForbiddenPublicPath(file)) {
    violations.push(`${file}: forbidden path`);
    continue;
  }
  if (SKIP_CONTENT_FILES.has(file)) continue;
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    continue;
  }
  if (text.includes("\0")) continue;
  for (const violation of findPublicViolations(text)) {
    violations.push(`${file}:${violation.line}: ${violation.label}`);
  }
}

if (violations.length > 0) {
  console.error("Public repo check failed:\n" + violations.join("\n"));
  process.exit(1);
}

console.log(`Public repo check: ${tracked.length} tracked files, no secrets/PII patterns found`);
