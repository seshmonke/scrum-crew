import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyFixture, editFile, runCli } from "./helpers/fixture.ts";

const SECRET_ENV = {
  GITHUB_TOKEN: "ghp_test_secret_value",
  GH_TOKEN: "ghp_test_gh_value",
  SSH_AUTH_SOCK: "secret-agent.sock",
};

function assertNoSecretsScript(label: string): string {
  return `const leaked = ["GITHUB_TOKEN", "GH_TOKEN", "SSH_AUTH_SOCK"].filter((key) => Boolean(process.env[key]));\nif (leaked.length > 0) {\n  console.error("${label} leaked: " + leaked.join(","));\n  process.exit(1);\n}\n`;
}

test("verify does not receive GitHub or SSH credentials from the runtime environment", () => {
  const project = copyFixture((dir) => {
    editFile(dir, "verify.mjs", (content) => `${assertNoSecretsScript("verify")}\n${content}`);
  });
  const result = runCli(project, ["run", "--sprint", "1"], SECRET_ENV);
  assert.equal(result.status, 0, result.stderr + result.stdout);
});

test("setup commands do not receive GitHub or SSH credentials from the runtime environment", () => {
  const project = copyFixture((dir) => {
    editFile(dir, ".scrum/loop.json", (content) => {
      const config = JSON.parse(content) as { commands: { setup: string[] } };
      config.commands.setup = ["node setup-env-check.mjs"];
      return `${JSON.stringify(config, null, 2)}\n`;
    });
    writeFileSync(
      join(dir, "setup-env-check.mjs"),
      `${assertNoSecretsScript("setup")}\nprocess.exit(0);\n`,
    );
  });
  const result = runCli(project, ["run", "--sprint", "1"], SECRET_ENV);
  assert.equal(result.status, 0, result.stderr + result.stdout);
});

test("RED probe does not receive GitHub or SSH credentials from the runtime environment", () => {
  const project = copyFixture((dir) => {
    const script = [
      "#!/usr/bin/env node",
      'import { spawnSync } from "node:child_process";',
      "const leaked = ['GITHUB_TOKEN', 'GH_TOKEN', 'SSH_AUTH_SOCK'].filter((key) => Boolean(process.env[key]));",
      "if (leaked.length > 0) {",
      '  console.error("red probe leaked: " + leaked.join(","));',
      "  process.exit(0);",
      "}",
      "const result = spawnSync(process.execPath, ['--test', ...process.argv.slice(2)], { stdio: 'inherit' });",
      "process.exit(result.status ?? 1);",
      "",
    ].join("\n");
    writeFileSync(join(dir, "red-env-check.mjs"), script);
    chmodSync(join(dir, "red-env-check.mjs"), 0o755);
    editFile(dir, ".scrum/loop.json", (content) => {
      const config = JSON.parse(content) as { commands: { redProbe: string } };
      config.commands.redProbe = "node red-env-check.mjs {files}";
      return `${JSON.stringify(config, null, 2)}\n`;
    });
  });
  const result = runCli(project, ["run", "--sprint", "1"], SECRET_ENV);
  assert.equal(result.status, 0, result.stderr + result.stdout);
});

test("openspec validation does not receive GitHub or SSH credentials from the runtime environment", () => {
  const project = copyFixture((dir) => {
    const binary = join(dir, "openspec-env-check.mjs");
    const script = [
      "#!/usr/bin/env node",
      "if (process.argv.includes('--version')) {",
      "  console.log('2.2.0');",
      "  process.exit(0);",
      "}",
      "const leaked = ['GITHUB_TOKEN', 'GH_TOKEN', 'SSH_AUTH_SOCK'].filter((key) => Boolean(process.env[key]));",
      "if (leaked.length > 0) {",
      '  console.error("openspec leaked: " + leaked.join(","));',
      "  process.exit(1);",
      "}",
      'console.log(JSON.stringify({ valid: true }));',
      "",
    ].join("\n");
    writeFileSync(binary, script);
    chmodSync(binary, 0o755);
    editFile(dir, ".scrum/loop.json", (content) => {
      const config = JSON.parse(content) as { openspec: { enabled: boolean; binary?: string } };
      config.openspec.enabled = true;
      config.openspec.binary = binary;
      return `${JSON.stringify(config, null, 2)}\n`;
    });
    editFile(dir, ".scrum/sprints/01/tasks/01.1/brief.md", (content) =>
      content.replace('change: "No spec change: fixture"', 'change: "01-env-check"'),
    );
  });
  const result = runCli(project, ["run", "--sprint", "1"], SECRET_ENV);
  assert.equal(result.status, 0, result.stderr + result.stdout);
});

test("validate openspec probe does not receive GitHub or SSH credentials", () => {
  const project = copyFixture((dir) => {
    const binary = join(dir, "openspec-validate-check.mjs");
    writeFileSync(
      binary,
      [
        "#!/usr/bin/env node",
        "const leaked = ['GITHUB_TOKEN', 'GH_TOKEN', 'SSH_AUTH_SOCK'].filter((key) => Boolean(process.env[key]));",
        "if (leaked.length > 0) { console.error('validate probe leaked: ' + leaked.join(',')); process.exit(1); }",
        "if (process.argv.includes('--version')) console.log('2.2.0');",
        "",
      ].join("\n"),
    );
    chmodSync(binary, 0o755);
    editFile(dir, ".scrum/loop.json", (content) => {
      const config = JSON.parse(content) as { openspec: { enabled: boolean; binary?: string } };
      config.openspec.enabled = true;
      config.openspec.binary = binary;
      return `${JSON.stringify(config, null, 2)}\n`;
    });
  });
  const result = runCli(project, ["validate"], SECRET_ENV);
  assert.equal(result.status, 0, result.stderr + result.stdout);
});

test("init binary probes do not receive GitHub or SSH credentials", () => {
  const binDir = mkdtempSync(join(tmpdir(), "crew-loop-bin-probe-"));
  const probe = [
    "#!/bin/sh",
    'if [ -n "${GITHUB_TOKEN}${GH_TOKEN}${SSH_AUTH_SOCK}" ]; then echo leaked >&2; exit 1; fi',
    "echo 1.0.0",
    "",
  ].join("\n");
  for (const name of ["opencode", "openspec", "gh"]) {
    writeFileSync(join(binDir, name), probe);
    chmodSync(join(binDir, name), 0o755);
  }
  const project = copyFixture();
  const result = runCli(project, ["init", "--force"], { ...SECRET_ENV, PATH: `${binDir}:${process.env.PATH ?? ""}` });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /opencode: available/);
  assert.match(result.stdout, /openspec: available/);
});
