import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { copyFixture, runCli } from "./helpers/fixture.ts";

const here = dirname(fileURLToPath(import.meta.url));
const orchestratorSource = resolve(here, "../../../../agents/scrum-orchestrator.md");

function withOrchestrator(content: string): string {
  return copyFixture((dir) => {
    writeFileSync(join(dir, ".opencode/agents/scrum-orchestrator.md"), content);
  });
}

test("validate rejects an allow-all scrum-orchestrator agent", () => {
  const project = withOrchestrator(
    "---\ndescription: Bad orchestrator\nmode: primary\npermissions:\n  - action: \"*\"\n    resource: \"*\"\n    effect: allow\n---\n\nBad.\n",
  );
  const result = runCli(project, ["validate"]);
  assert.equal(result.status, 3, result.stderr + result.stdout);
  assert.match(result.stderr, /scrum-orchestrator/);
  assert.match(result.stderr, /loop\.json|agents\/|permissions|deny/i);
});

test("the shipped scrum-orchestrator satisfies least-privilege validation", () => {
  const project = withOrchestrator(readFileSync(orchestratorSource, "utf8"));
  const result = runCli(project, ["validate"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
});
