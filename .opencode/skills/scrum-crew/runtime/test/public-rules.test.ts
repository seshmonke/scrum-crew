import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { findPublicViolations, isForbiddenPublicPath, sanitizeLocalPaths } from "../src/public-rules.ts";
import { sanitizeArtifacts } from "../src/gates.ts";

const here = dirname(fileURLToPath(import.meta.url));
const skillRoot = resolve(here, "../..");

function labels(text: string): string[] {
  return findPublicViolations(text).map((violation) => violation.label);
}

test("public rules detect every forbidden content pattern", () => {
  const cases: Array<[string, string]> = [
    [
      "private key",
      ["-----BEGIN ", "RSA PRIVATE KEY-----", "\nMIIEowIBAAKCAQEA", "\n-----END ", "RSA PRIVATE KEY-----"].join(""),
    ],
    [
      "private key",
      ["-----BEGIN ", "ENCRYPTED PRIVATE KEY-----", "\nMIIEowIBAAKCAQEA", "\n-----END ", "ENCRYPTED PRIVATE KEY-----"].join(""),
    ],
    ["GitHub token", ["ghp_", "A".repeat(24)].join("")],
    ["GitHub token", ["github_pat_", "A".repeat(24)].join("")],
    ["AWS access key", ["AKIA", "ABCDEFGHIJKLMNOP"].join("")],
    ["Slack token", ["xoxb-", "1234567890", "abcdef"].join("")],
    ["Google API key", ["AIza", "A".repeat(35)].join("")],
    ["OpenAI/DeepSeek key", ["sk-", "a".repeat(24)].join("")],
    ["OpenAI/DeepSeek key", ["sk-proj-", "a".repeat(24)].join("")],
    ["JWT", ["eyJ" + "a".repeat(12), "b".repeat(12), "c".repeat(12)].join(".")],
    ["database URL with password", "postgres://" + "user" + ":" + "pass@" + "db.example.com/app"],
    ["absolute local path", ["", "home", "alice", "project", "file.ts"].join("/")],
    ["absolute local path", ["", "var", "tmp", "x"].join("/")],
    ["absolute local path", ["", "root", "file.txt"].join("/")],
    ["absolute local path", ["C:", "Users", "alice", "file.txt"].join("\\")],
    ["real-looking phone", ["+7", "999", "000", "00", "01"].join("")],
    ["email", ["real", "person.test"].join("@")],
  ];
  for (const [label, value] of cases) {
    assert.ok(labels(`prefix ${value} suffix`).includes(label), `${label} must be detected in ${value}`);
  }
});

test("public rules allow example email domains and flag mixed invalid addresses", () => {
  const allowed = [
    "demo@example.com",
    "support@example.org",
    "123+user@users.noreply.github.com",
  ].join(" ");
  assert.deepEqual(findPublicViolations(allowed), []);
  const bad = ["real", "person.test"].join("@");
  const violations = findPublicViolations(`allowed demo@example.com and ${bad}`);
  assert.equal(violations.length, 1);
  assert.equal(violations[0]?.label, "email");
});

test("public rules classify forbidden paths", () => {
  for (const path of [
    ".env",
    ".env.local",
    "secrets/token.txt",
    "docs/private/note.md",
    ".scrum/questions/01.md",
    "certs/server.pem",
    "backup.dump",
    "id_rsa",
  ]) {
    assert.equal(isForbiddenPublicPath(path), true, `${path} must be forbidden`);
  }
  for (const path of [".env.example", "src/app.ts", "docs/public.md", "README.md"]) {
    assert.equal(isForbiddenPublicPath(path), false, `${path} must be allowed`);
  }
});

test("sanitizer redacts secrets, paths, database URLs and keeps allowed emails", () => {
  const privateKey = [
    "-----BEGIN ",
    "RSA PRIVATE KEY-----",
    "\nMIIEowIBAAKCAQEAsecretbody",
    "\n-----END ",
    "RSA PRIVATE KEY-----",
  ].join("");
  const phone = ["+7", "999", "000", "00", "01"].join("");
  const badEmail = ["buyer", "real.test"].join("@");
  const jwt = ["eyJaaaaaaaaaa", "bbbbbbbbbb", "cccccccccc"].join(".");
  const token = ["ghp_", "A".repeat(24)].join("");
  const llmKey = ["sk-proj-", "a".repeat(24)].join("");
  const dbUrl = ["postgres://user", "pass@"].join(":") + "db.example.com/app";
  const localDbUrl = "postgres://localuser:localpass@localhost:5432/local";
  const absolute = ["", "home", "alice", "repo", "file.ts"].join("/");
  const cleaned = sanitizeLocalPaths(
    `key ${privateKey} token ${token} llm ${llmKey} phone ${phone} email demo@example.com ${badEmail} jwt ${jwt} db ${dbUrl} local ${localDbUrl} path ${absolute}`,
    [],
  );
  assert.equal(cleaned.includes("MIIEowIBAAKCAQEAsecretbody"), false);
  assert.equal(cleaned.includes("PRIVATE KEY-----"), false);
  assert.equal(cleaned.includes(token), false);
  assert.equal(cleaned.includes(llmKey), false);
  assert.equal(cleaned.includes(phone), false);
  assert.equal(cleaned.includes(badEmail), false);
  assert.equal(cleaned.includes(jwt), false);
  assert.equal(cleaned.includes(dbUrl), false);
  assert.equal(cleaned.includes(absolute), false);
  assert.ok(cleaned.includes("demo@example.com"));
  assert.ok(cleaned.includes(localDbUrl));
  assert.match(cleaned, /<secret>/);
  assert.match(cleaned, /<phone>/);
  assert.match(cleaned, /<email>/);
  assert.match(cleaned, /<jwt>/);
  assert.match(cleaned, /<database-url>/);
});

test("artifact sanitizer rewrites report, handoff, question and evidence but not brief or binaries", () => {
  const dir = mkdtempSync(join(tmpdir(), "crew-loop-sanitize-"));
  const homeRoot = ["", "home", "user", "repo"].join("/");
  const worktree = `${homeRoot}/.worktrees/t1`;
  const phone = ["+7", "999", "000", "00", "01"].join("");
  writeFileSync(join(dir, "report.md"), `worktree ${worktree}/file ${phone}\n`);
  writeFileSync(join(dir, "handoff.md"), `handoff ${homeRoot}/x\n`);
  writeFileSync(join(dir, "question.md"), `question ${phone}\n`);
  writeFileSync(join(dir, "brief.md"), "prose `/tmp` and <tmp>/x stay\n");
  writeFileSync(join(dir, "binary.bin"), `abc\0${homeRoot}`);
  mkdirSync(join(dir, "evidence"), { recursive: true });
  writeFileSync(join(dir, "evidence", "verify.txt"), `cwd: ${homeRoot}/x\n`);
  sanitizeArtifacts(dir, [worktree, homeRoot]);
  assert.equal(readFileSync(join(dir, "report.md"), "utf8").includes(phone), false);
  assert.equal(readFileSync(join(dir, "report.md"), "utf8").includes(homeRoot), false);
  assert.equal(readFileSync(join(dir, "report.md"), "utf8").includes(worktree), false);
  assert.equal(readFileSync(join(dir, "handoff.md"), "utf8").includes(homeRoot), false);
  assert.equal(readFileSync(join(dir, "question.md"), "utf8").includes(phone), false);
  assert.equal(readFileSync(join(dir, "brief.md"), "utf8"), "prose `/tmp` and <tmp>/x stay\n");
  assert.equal(readFileSync(join(dir, "evidence", "verify.txt"), "utf8"), "cwd: <path>/x\n");
  assert.equal(readFileSync(join(dir, "binary.bin"), "utf8"), `abc\0${homeRoot}`);
});

test("skill public-check script scans tracked files using shared rules", () => {
  const repo = mkdtempSync(join(tmpdir(), "crew-loop-public-script-"));
  writeFileSync(join(repo, "ok.txt"), "demo@example.com allowed\n");
  writeFileSync(join(repo, "bad.txt"), `phone ${["+7", "999", "000", "00", "01"].join("")}\n`);
  assert.equal(spawnSync("git", ["init", "-b", "main"], { cwd: repo }).status, 0);
  assert.equal(spawnSync("git", ["add", "-A"], { cwd: repo }).status, 0);
  const script = join(skillRoot, "scripts/check-public.mjs");
  const failed = spawnSync(process.execPath, [script], { cwd: repo, encoding: "utf8" });
  assert.equal(failed.status, 1, failed.stderr + failed.stdout);
  assert.match(failed.stderr, /bad\.txt:1: real-looking phone/);
  writeFileSync(join(repo, "bad.txt"), "clean\n");
  assert.equal(spawnSync("git", ["add", "-A"], { cwd: repo }).status, 0);
  const passed = spawnSync(process.execPath, [script], { cwd: repo, encoding: "utf8" });
  assert.equal(passed.status, 0, passed.stderr + passed.stdout);
  assert.match(passed.stdout, /no secrets\/PII patterns found/);
});
