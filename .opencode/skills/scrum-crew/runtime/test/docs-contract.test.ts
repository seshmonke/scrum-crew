import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const skillRoot = resolve(here, "../..");
const openCodeRoot = resolve(skillRoot, "../..");
const agentsDir = join(openCodeRoot, "agents");
const legacyRoot = join(skillRoot, "legacy");

function listMarkdown(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const result: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) result.push(...listMarkdown(full));
    else if (entry.endsWith(".md")) result.push(full);
  }
  return result;
}

function activeMarkdownFiles(): string[] {
  return [
    join(skillRoot, "SKILL.md"),
    ...listMarkdown(join(skillRoot, "references")),
    ...listMarkdown(join(skillRoot, "assets")),
    ...listMarkdown(agentsDir).filter((file) => /scrum-.*\.md$/.test(file)),
  ];
}

test("active SKILL.md has valid frontmatter, concise body and references", () => {
  const text = readFileSync(join(skillRoot, "SKILL.md"), "utf8");
  assert.ok(text.startsWith("---\n"), "SKILL.md must start with YAML frontmatter");
  const end = text.indexOf("\n---\n", 4);
  assert.ok(end > 0, "SKILL.md frontmatter must be closed");
  const frontmatter = text.slice(4, end);
  const name = /^name:\s*(.+)$/m.exec(frontmatter)?.[1]?.trim();
  assert.equal(name, "scrum-crew");
  const description = /^description:\s*(.+)$/m.exec(frontmatter)?.[1]?.trim() ?? "";
  assert.ok(description.length > 80, "description should explain what and when");
  assert.ok(description.length <= 1024, `description is too long: ${description.length}`);
  for (const trigger of ["инициализируй проект", "запусти спринт", "обнови скилл"]) {
    assert.match(description, new RegExp(trigger));
  }
  const body = text.slice(end + 5);
  const lineCount = body.split(/\r?\n/).length;
  assert.ok(lineCount < 500, `SKILL.md body must stay under 500 lines, got ${lineCount}`);
});

test("active docs do not reference removed or legacy paths", () => {
  const removed = [
    "references/orchestrator.md",
    "assets/pr.md",
    "assets/task.md",
    ".scrum/reviews/NN-<task>.md",
  ];
  const files = activeMarkdownFiles();
  for (const file of files) {
    const content = readFileSync(file, "utf8");
    for (const needle of removed) {
      assert.equal(
        content.includes(needle),
        false,
        `${relative(skillRoot, file)} references removed path ${needle}`,
      );
    }
    for (const line of content.split(/\r?\n/)) {
      if (!line.includes("legacy/")) continue;
      const rel = relative(skillRoot, file);
      const allowedWarning =
        /не читать|не читай|не читает|не следовать|нечитаемый|архив/i.test(line) ||
        (rel === "SKILL.md" && /архив/i.test(line));
      assert.ok(allowedWarning, `${rel} mentions legacy/ without an archive warning: ${line}`);
    }
  }
});

test("relative markdown links in active skill docs resolve", () => {
  const files = [
    join(skillRoot, "SKILL.md"),
    ...listMarkdown(join(skillRoot, "references")),
    ...listMarkdown(agentsDir).filter((file) => /scrum-.*\.md$/.test(file)),
  ];
  const linkRegex = /\[[^\]]*\]\(([^)]+)\)/g;
  for (const file of files) {
    const content = readFileSync(file, "utf8").replace(/```[\s\S]*?```/g, "");
    let match: RegExpExecArray | null;
    while ((match = linkRegex.exec(content)) !== null) {
      const target = (match[1] ?? "").trim().split("#")[0] ?? "";
      if (
        target === "" ||
        /^(https?:|mailto:)/.test(target) ||
        /[<>{}…]|\.\.\.|NN/.test(target)
      ) {
        continue;
      }
      const resolved = resolve(dirname(file), target);
      assert.ok(
        existsSync(resolved),
        `broken link in ${relative(skillRoot, file)}: ${target}`,
      );
    }
  }
});

test("legacy archive is complete, marked and cannot be discovered as a skill", () => {
  assert.equal(existsSync(join(legacyRoot, "README.md")), true);
  assert.equal(existsSync(join(legacyRoot, "0.7.0", "SKILL-0.7.0.md")), true);
  const legacyFiles = listMarkdown(legacyRoot);
  assert.ok(legacyFiles.length > 20);
  for (const file of legacyFiles) {
    assert.notEqual(
      basename(file),
      "SKILL.md",
      "legacy must not contain a file named exactly SKILL.md",
    );
  }
  for (const file of listMarkdown(join(legacyRoot, "0.7.0"))) {
    assert.match(
      readFileSync(file, "utf8"),
      /ARCHIVED/,
      `${relative(skillRoot, file)} is missing the ARCHIVED banner`,
    );
  }
  assert.equal(existsSync(join(skillRoot, "references/orchestrator.md")), false);
  assert.equal(existsSync(join(skillRoot, "assets/pr.md")), false);
  assert.equal(existsSync(join(skillRoot, "assets/task.md")), false);
});

test("long active references include a table of contents", () => {
  const refs = listMarkdown(join(skillRoot, "references"));
  for (const file of refs) {
    const text = readFileSync(file, "utf8");
    const lines = text.split(/\r?\n/).length;
    if (lines <= 100) continue;
    assert.match(
      text,
      /^## Содержание$/m,
      `${relative(skillRoot, file)} has ${lines} lines and needs a table of contents`,
    );
  }
});
