import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runCli } from "./helpers/fixture.ts";

const here = dirname(fileURLToPath(import.meta.url));
const skillRoot = resolve(here, "../..");

function writeFile(root: string, path: string, content: string): void {
  const full = join(root, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

function goldenProject(): string {
  const root = mkdtempSync(join(tmpdir(), "crew-loop-upgrade-"));
  writeFile(
    root,
    ".opencode/agents/scrum-reviewer.md",
    "# Reviewer\n\nПроектные T2-гейты (Local Hand):\n- contract/property/threat model\n- Test-after — REQUEST_CHANGES\n",
  );
  writeFile(
    root,
    ".opencode/skills/scrum-crew/references/roles.md",
    "# Roles\n\nPR 1000 ± 200 строк code+tests\n",
  );
  writeFile(
    root,
    ".opencode/skills/scrum-crew/references/git-quality.md",
    "# Quality\n\nLocal Hand — 1000 ± 200 code+tests\n",
  );
  writeFile(
    root,
    ".opencode/skills/scrum-crew/runtime/src/loop.ts",
    "// golden-runtime-patch: active time + explicit resume extensions\nexport const marker = true;\n",
  );
  writeFile(
    root,
    ".scrum/upgrade-golden.json",
    JSON.stringify(
      {
        schema: 1,
        checks: [
          {
            file: ".opencode/agents/scrum-reviewer.md",
            contains: ["Проектные T2-гейты (Local Hand):", "Test-after — REQUEST_CHANGES"],
          },
          {
            file: ".opencode/skills/scrum-crew/references/roles.md",
            contains: ["1000 ± 200"],
          },
          {
            file: ".opencode/skills/scrum-crew/references/git-quality.md",
            contains: ["Local Hand — 1000 ± 200"],
          },
          {
            file: ".opencode/skills/scrum-crew/runtime/src/loop.ts",
            contains: ["golden-runtime-patch: active time + explicit resume extensions"],
          },
        ],
      },
      null,
      2,
    ),
  );
  return root;
}

test("check-upgrade passes when project golden blocks are present", () => {
  const project = goldenProject();
  const result = runCli(project, ["check-upgrade"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /check-upgrade: OK/);
  assert.match(result.stdout, /checked: 4/);
});

test("check-upgrade fails when a project customisation block is lost", () => {
  const project = goldenProject();
  writeFile(
    project,
    ".opencode/agents/scrum-reviewer.md",
    "# Reviewer\n\nProject block was overwritten by an install.\n",
  );
  const result = runCli(project, ["check-upgrade"]);
  assert.equal(result.status, 3, result.stderr + result.stdout);
  assert.match(result.stderr, /\.opencode\/agents\/scrum-reviewer\.md/);
  assert.match(result.stderr, /Проектные T2-гейты/);

  const second = goldenProject();
  writeFile(second, ".opencode/skills/scrum-crew/references/roles.md", "# Roles\n");
  const lost = runCli(second, ["check-upgrade"]);
  assert.equal(lost.status, 3, lost.stderr + lost.stdout);
  assert.match(lost.stderr, /1000 ± 200/);

  const third = goldenProject();
  writeFile(third, ".opencode/skills/scrum-crew/runtime/src/loop.ts", "export const marker = false;\n");
  const runtimeLost = runCli(third, ["check-upgrade"]);
  assert.equal(runtimeLost.status, 3, runtimeLost.stderr + runtimeLost.stdout);
  assert.match(runtimeLost.stderr, /golden-runtime-patch/);
});

test("check-upgrade supports custom golden path and rejects unsafe paths", () => {
  const project = goldenProject();
  writeFile(
    project,
    ".scrum/custom-golden.json",
    JSON.stringify({ schema: 1, checks: [{ file: ".opencode/agents/scrum-reviewer.md", contains: ["T2-гейты"] }] }),
  );
  const custom = runCli(project, ["check-upgrade", "--golden", ".scrum/custom-golden.json"]);
  assert.equal(custom.status, 0, custom.stderr + custom.stdout);
  assert.match(custom.stdout, /checked: 1/);
  writeFile(
    project,
    ".scrum/unsafe.json",
    JSON.stringify({ schema: 1, checks: [{ file: "../outside.md", contains: ["x"] }] }),
  );
  const unsafe = runCli(project, ["check-upgrade", "--golden", ".scrum/unsafe.json"]);
  assert.equal(unsafe.status, 3, unsafe.stderr + unsafe.stdout);
  assert.match(unsafe.stderr, /escapes|relative|outside/);
  writeFile(
    project,
    ".scrum/directory-target.json",
    JSON.stringify({ schema: 1, checks: [{ file: ".opencode", contains: ["x"] }] }),
  );
  const directory = runCli(project, ["check-upgrade", "--golden", ".scrum/directory-target.json"]);
  assert.equal(directory.status, 3, directory.stderr + directory.stdout);
  assert.match(directory.stderr, /expected a file/);
});

test("upgrade guide requires golden check and full .opencode diff", () => {
  const guide = readFileSync(join(skillRoot, "references/upgrade.md"), "utf8");
  assert.match(guide, /check-upgrade/);
  assert.match(guide, /\.scrum\/upgrade-golden\.json/);
  assert.match(guide, /diff -ru[^\n]*opencode-before/);
  assert.match(guide, /весь `\.opencode`|всего `\.opencode`|\.opencode целиком/i);
});
