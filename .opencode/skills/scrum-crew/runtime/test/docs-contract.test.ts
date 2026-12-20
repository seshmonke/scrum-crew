import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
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
    assert.equal(
      content.includes("legacy/"),
      false,
      `${relative(skillRoot, file)} still references removed legacy archive`,
    );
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

test("removed legacy archive and unsupported assets stay removed", () => {
  const repoRoot = resolve(skillRoot, "../../..");
  assert.equal(existsSync(legacyRoot), false);
  assert.equal(existsSync(join(repoRoot, "install.ps1")), false);
  assert.equal(existsSync(join(repoRoot, "install.cmd")), false);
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
