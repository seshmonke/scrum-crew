import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { copyFixture, RUNTIME_DIR } from "./helpers/fixture.ts";

test("git helper disables fsmonitor, external diff, textconv and implicit bare repositories", () => {
  const project = copyFixture();
  const binDir = mkdtempSync(join(tmpdir(), "crew-loop-git-wrapper-"));
  const wrapper = join(binDir, "git");
  const log = join(binDir, "args.log");
  const realGit = spawnSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  assert.ok(realGit, "git must be available");
  writeFileSync(
    wrapper,
    `#!/bin/sh
{
  echo CALL
  for arg in "$@"; do printf 'ARG:%s\\n' "$arg"; done
} >> "$GIT_ARGS_LOG"
exec "$REAL_GIT" "$@"
`,
  );
  chmodSync(wrapper, 0o755);
  const script = [
    `import { git } from ${JSON.stringify(join(RUNTIME_DIR, "src/git.ts"))};`,
    `await git(${JSON.stringify(project)}, ["status", "--porcelain"]);`,
    `await git(${JSON.stringify(project)}, ["diff", "--name-only"]);`,
  ].join("\n");
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: project,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH ?? ""}`,
      REAL_GIT: realGit,
      GIT_ARGS_LOG: log,
    },
  });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  const text = readFileSync(log, "utf8");
  assert.match(text, /ARG:core\.fsmonitor=false/);
  assert.match(text, /ARG:safe\.bareRepository=explicit/);
  assert.match(text, /ARG:--no-ext-diff/);
  assert.match(text, /ARG:--no-textconv/);
});
