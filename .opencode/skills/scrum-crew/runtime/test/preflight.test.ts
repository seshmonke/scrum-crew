import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyFixture, editFile, readJson, runCli, writeJson } from "./helpers/fixture.ts";
import { defaultConfig } from "../src/config.ts";
import { preflightTask } from "../src/preflight.ts";
import { parseBrief } from "../src/schemas.ts";

function writeFile(dir: string, path: string, content: string): void {
  const full = join(dir, path);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content);
}

test("preflight fails when owns intersects protectedPaths", () => {
  const project = copyFixture((dir) => {
    editFile(dir, ".scrum/sprints/01/tasks/01.1/brief.md", (content) =>
      content.replace('  - "src/"\n', '  - "src/"\n  - ".env.example"\n'),
    );
  });
  const result = runCli(project, ["validate"]);
  assert.equal(result.status, 3, result.stderr + result.stdout);
  assert.match(result.stderr, /owns/);
  assert.match(result.stderr, /\.env\.example/);
  assert.match(result.stderr, /protectedPaths/);
  assert.match(result.stderr, /brief\.md/);
});

test("done tasks with old owns are not blocked by new preflight", () => {
  const project = copyFixture((dir) => {
    editFile(dir, ".scrum/sprints/01/tasks/01.1/brief.md", (content) =>
      content.replace('  - "src/"\n', '  - "src/"\n  - ".env.example"\n'),
    );
    const board = readJson<{ tasks: { status: string }[] }>(dir, ".scrum/board.json");
    if (board.tasks[0]) board.tasks[0].status = "done";
    writeJson(dir, ".scrum/board.json", board);
  });
  const result = runCli(project, ["validate"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
});

test("preflight reports missing contract fields unless an explicit residual PBI is registered", () => {
  const prepare = (withResidual: boolean): string =>
    copyFixture((dir) => {
      editFile(dir, ".scrum/sprints/01/tasks/01.1/brief.md", (content) => {
        let next = content
          .replace('change: "No spec change: fixture"', 'change: "01-test-change"')
          .replace('  - "src/"\n  - "tests/"\n', '  - "src/"\n  - "tests/"\n  - "packages/shared/"\n')
          .replace("## Output format", "- AC-3: returns `missingFromAc`.\n\n## Output format");
        if (withResidual) next = next.replace("## Output format", "Residual PBI: PBI-TEST-1\n\n## Output format");
        return next;
      });
      writeFile(
        dir,
        "openspec/changes/01-test-change/specs/cap/spec.md",
        "# Spec Delta: cap\n\n## MODIFIED Requirements\n\n### Requirement: Order read\n\nThe system SHALL return `refundedKopecks` and `orderId`.\n",
      );
      writeFile(dir, "packages/shared/package.json", JSON.stringify({ name: "@test/shared", type: "module" }));
      writeFile(
        dir,
        "packages/shared/src/contracts/order.ts",
        "export const OrderSchema = { orderId: 1 };\n",
      );
      writeFile(dir, "apps/web/src/consumer.ts", 'import { OrderSchema } from "@test/shared";\nconsole.log(OrderSchema);\n');
      if (withResidual) {
        writeFile(
          dir,
          "docs/tasks/backlog.md",
          "# Backlog\n\n- [ ] PBI-TEST-1. Довести поле.\n  Owner: Backend; срок: 31.12.2026.\n",
        );
      }
    });
  const missing = runCli(prepare(false), ["validate"]);
  assert.equal(missing.status, 3, missing.stderr + missing.stdout);
  assert.match(missing.stderr, /refundedKopecks/);
  assert.match(missing.stderr, /missingFromAc/);
  assert.match(missing.stderr, /not found in shared\/API schemas/);
  assert.match(missing.stderr, /Residual PBI/);
  assert.match(missing.stderr, /warning: task 01\.1: changes shared contract/);
  assert.match(missing.stderr, /apps\/web\/src\/consumer\.ts/);
  const withResidual = runCli(prepare(true), ["validate"]);
  assert.equal(withResidual.status, 0, withResidual.stderr + withResidual.stdout);
  assert.match(withResidual.stdout, /warning: task 01\.1: changes shared contract/);
});

test("preflight warns about hard-coded dates in time-dependent tests of owned zones", () => {
  const project = copyFixture((dir) => {
    writeFile(
      dir,
      "tests/clock.test.mjs",
      'const fixed = "2026-12-20T10:00:00.000Z";\nconsole.log(fixed);\n',
    );
  });
  const result = runCli(project, ["validate"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /warning: task 01\.1: time-dependent test/);
  assert.match(result.stdout, /tests\/clock\.test\.mjs:1/);
  assert.match(readFileSync(join(project, ".scrum/board.json"), "utf8"), /01\.1/);
});

test("validate rejects a size policy that matches no repository files", () => {
  const project = copyFixture((dir) => {
    editFile(dir, ".scrum/loop.json", (content) => {
      const config = JSON.parse(content) as { gates: { sizePolicy: { include: string[]; exclude: string[] } } };
      config.gates = config.gates ?? ({} as never);
      config.gates.sizePolicy = { include: ["does-not-exist/**"], exclude: ["docs/**"] };
      return `${JSON.stringify(config, null, 2)}\n`;
    });
  });
  const result = runCli(project, ["validate"]);
  assert.equal(result.status, 3, result.stderr + result.stdout);
  assert.match(result.stderr, /sizePolicy|matches no files/i);
});

test("preflight contract check works in a generic src/ project", () => {
  const project = copyFixture((dir) => {
    editFile(dir, ".scrum/sprints/01/tasks/01.1/brief.md", (content) =>
      content.replace("## Output format", "- AC-3: returns `missingFromSrc`.\n\n## Output format"),
    );
    writeFile(dir, "src/contracts/order.ts", "export type Order = { orderId: string };\n");
  });
  const result = runCli(project, ["validate"]);
  assert.equal(result.status, 3, result.stderr + result.stdout);
  assert.match(result.stderr, /missingFromSrc/);
  assert.match(result.stderr, /not found in shared\/API schemas/);
});

test("preflight uses configured schema paths and backlog path", () => {
  const project = copyFixture((dir) => {
    editFile(dir, ".scrum/loop.json", (content) => {
      const config = JSON.parse(content) as Record<string, any>;
      config.gates = config.gates ?? {};
      config.gates.preflight = {
        schemaPaths: ["domain/model"],
        backlogPath: "docs/tasks/ideas.md",
      };
      config.gates.sizePolicy = { include: ["**"], exclude: [".scrum/**", "openspec/**", "docs/**", "**/*.md", "**/lock.yaml"] };
      return `${JSON.stringify(config, null, 2)}\n`;
    });
    editFile(dir, ".scrum/sprints/01/tasks/01.1/brief.md", (content) =>
      content
        .replace('change: "No spec change: fixture"', 'change: "01-test-change"')
        .replace("## Output format", "- AC-3: returns `missingFromDomain`.\nResidual PBI: PBI-CUSTOM-1\n\n## Output format"),
    );
    writeFile(dir, "domain/model/order.ts", "export type Order = { orderId: string };\n");
    writeFile(dir, "openspec/changes/01-test-change/specs/cap/spec.md", "# Spec\n");
    writeFile(dir, "docs/tasks/ideas.md", "# Ideas\n\n- [ ] PBI-CUSTOM-1. Fix.\n  Owner: Backend; срок: 31.12.2026.\n");
  });
  const result = runCli(project, ["validate"]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
});

test("preflight refuses unsafe configured paths before reading outside the repo", () => {
  const base = mkdtempSync(join(tmpdir(), "crew-loop-preflight-outside-"));
  const project = join(base, "project");
  mkdirSync(join(project, ".scrum"), { recursive: true });
  const outside = join(base, "outside");
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, "model.ts"), "export type Order = { leakedField: string };\n");
  const config = defaultConfig();
  config.commands.verify = "true";
  config.gates.preflight = { schemaPaths: ["../outside"], backlogPath: "../outside/backlog.md" };
  const brief = `---\ntask: "01.1"\nsprint: 1\nslug: "answer"\ntier: T1\nchange: "No spec change: test"\nowns:\n  - "src/"\nhuman_gates: []\n---\n\n## AC\n\n- AC-1: returns \`leakedField\`.\n`;
  const task = { id: "01.1", title: "Task", status: "ready", sprint: 1, brief: "sprints/01/tasks/01.1/brief.md" };
  assert.throws(() => preflightTask(project, task, parseBrief(brief), brief, config), /saferelative|safe relative|escapes|outside/i);
});
