#!/usr/bin/env node
import { readFileSync } from "node:fs";
import {
  commandAnswer,
  commandApprove,
  commandCheckUpgrade,
  commandClose,
  commandInit,
  commandMetrics,
  commandResume,
  commandRun,
  commandStatus,
  commandStop,
  commandUi,
  commandValidate,
} from "./commands.ts";
import { EXIT } from "./loop.ts";

function readVersion(): string {
  try {
    return readFileSync(new URL("../../VERSION", import.meta.url), "utf8").trim() || "dev";
  } catch {
    return "dev";
  }
}

const VERSION = readVersion();

const HELP = `crew-loop ${VERSION} — deterministic control loop for scrum-crew

Usage:
  crew-loop init [--force]
  crew-loop validate
  crew-loop check-upgrade [--golden FILE]
  crew-loop close --sprint N [--dry-run]
  crew-loop metrics --sprint N [--json]
  crew-loop run --sprint N [--task ID] [--max-tasks K] [--dry-run]
  crew-loop status [--json]
  crew-loop resume [run-id]
  crew-loop stop [--reason TEXT]
  crew-loop answer <question-id> --text TEXT
  crew-loop approve <task-id> [--reason TEXT]
  crew-loop ui [--port N] [--no-open]

Exit codes:
  0  success
  1  operational error
  2  usage error
  3  validation/preflight failed
  4  paused, escalated or waiting for a human
  5  stopped (STOP file or stop command)
  6  budget threshold reached
  7  run lock is held by another process

Environment:
  CREW_LOOP_ROOT  optional working directory (defaults to cwd)
`;

function failUsage(message: string): number {
  console.error(`crew-loop: ${message}`);
  console.error("Run 'crew-loop --help' for usage.");
  return EXIT.USAGE;
}

function takeValue(args: string[], index: number, flag: string): { value?: string; next: number; error?: string } {
  const current = args[index] ?? "";
  if (current.startsWith(`${flag}=`)) return { value: current.slice(flag.length + 1), next: index + 1 };
  if (current === flag) {
    const value = args[index + 1];
    if (value === undefined) return { next: index + 1, error: `${flag} requires a value` };
    return { value, next: index + 2 };
  }
  return { next: index + 1 };
}

async function main(): Promise<number> {
  const cwd = process.env.CREW_LOOP_ROOT ? process.env.CREW_LOOP_ROOT : process.cwd();
  const args = process.argv.slice(2);
  const command = args[0];
  if (!command || command === "--help" || command === "-h" || command === "help") {
    console.log(HELP);
    return EXIT.OK;
  }
  if (command === "--version" || command === "-v") {
    console.log(VERSION);
    return EXIT.OK;
  }
  const rest = args.slice(1);
  switch (command) {
    case "init": {
      const force = rest.includes("--force");
      if (rest.some((arg) => arg !== "--force")) return failUsage(`unknown init argument: ${rest.find((arg) => arg !== "--force")}`);
      return commandInit(cwd, force);
    }
    case "validate": {
      if (rest.length > 0) return failUsage(`unknown validate argument: ${rest[0]}`);
      return commandValidate(cwd);
    }
    case "check-upgrade": {
      let golden: string | undefined;
      for (let i = 0; i < rest.length; ) {
        const arg = rest[i] ?? "";
        if (arg === "--golden" || arg.startsWith("--golden=")) {
          const parsed = takeValue(rest, i, "--golden");
          if (parsed.error) return failUsage(parsed.error);
          golden = parsed.value;
          i = parsed.next;
        } else {
          return failUsage(`unknown check-upgrade argument: ${arg}`);
        }
      }
      return commandCheckUpgrade(cwd, golden);
    }
    case "close": {
      let sprint: number | undefined;
      let dryRun = false;
      for (let i = 0; i < rest.length; ) {
        const arg = rest[i] ?? "";
        if (arg === "--dry-run") {
          dryRun = true;
          i += 1;
        } else if (arg === "--sprint" || arg.startsWith("--sprint=")) {
          const parsed = takeValue(rest, i, "--sprint");
          if (parsed.error) return failUsage(parsed.error);
          sprint = Number(parsed.value);
          i = parsed.next;
        } else {
          return failUsage(`unknown close argument: ${arg}`);
        }
      }
      if (!sprint || !Number.isInteger(sprint) || sprint <= 0) return failUsage("--sprint N is required");
      return commandClose(cwd, sprint, dryRun);
    }
    case "metrics": {
      let sprint: number | undefined;
      let asJson = false;
      for (let i = 0; i < rest.length; ) {
        const arg = rest[i] ?? "";
        if (arg === "--json") {
          asJson = true;
          i += 1;
        } else if (arg === "--sprint" || arg.startsWith("--sprint=")) {
          const parsed = takeValue(rest, i, "--sprint");
          if (parsed.error) return failUsage(parsed.error);
          sprint = Number(parsed.value);
          i = parsed.next;
        } else {
          return failUsage(`unknown metrics argument: ${arg}`);
        }
      }
      if (!sprint || !Number.isInteger(sprint) || sprint <= 0) return failUsage("--sprint N is required");
      return commandMetrics(cwd, sprint, asJson);
    }
    case "run": {
      let sprint: number | undefined;
      let taskId: string | undefined;
      let maxTasks: number | undefined;
      let dryRun = false;
      for (let i = 0; i < rest.length; ) {
        const arg = rest[i] ?? "";
        if (arg === "--dry-run") {
          dryRun = true;
          i += 1;
        } else if (arg === "--sprint" || arg.startsWith("--sprint=")) {
          const parsed = takeValue(rest, i, "--sprint");
          if (parsed.error) return failUsage(parsed.error);
          sprint = Number(parsed.value);
          i = parsed.next;
        } else if (arg === "--task" || arg.startsWith("--task=")) {
          const parsed = takeValue(rest, i, "--task");
          if (parsed.error) return failUsage(parsed.error);
          taskId = parsed.value;
          i = parsed.next;
        } else if (arg === "--max-tasks" || arg.startsWith("--max-tasks=")) {
          const parsed = takeValue(rest, i, "--max-tasks");
          if (parsed.error) return failUsage(parsed.error);
          maxTasks = Number(parsed.value);
          i = parsed.next;
        } else {
          return failUsage(`unknown run argument: ${arg}`);
        }
      }
      if (!sprint || !Number.isInteger(sprint) || sprint <= 0) return failUsage("--sprint N is required");
      if (maxTasks !== undefined && (!Number.isInteger(maxTasks) || maxTasks <= 0)) {
        return failUsage("--max-tasks must be a positive integer");
      }
      return commandRun(cwd, { sprint, taskId, maxTasks, dryRun });
    }
    case "status": {
      if (rest.some((arg) => arg !== "--json")) return failUsage(`unknown status argument: ${rest.find((arg) => arg !== "--json")}`);
      return commandStatus(cwd, rest.includes("--json"));
    }
    case "resume": {
      if (rest.length > 1) return failUsage("resume accepts at most one run id");
      return commandResume(cwd, rest[0]);
    }
    case "stop": {
      let reason = "owner requested stop";
      for (let i = 0; i < rest.length; ) {
        const arg = rest[i] ?? "";
        if (arg === "--reason" || arg.startsWith("--reason=")) {
          const parsed = takeValue(rest, i, "--reason");
          if (parsed.error) return failUsage(parsed.error);
          reason = parsed.value ?? reason;
          i = parsed.next;
        } else {
          return failUsage(`unknown stop argument: ${arg}`);
        }
      }
      return commandStop(cwd, reason);
    }
    case "answer": {
      let questionId: string | undefined;
      let text: string | undefined;
      for (let i = 0; i < rest.length; ) {
        const arg = rest[i] ?? "";
        if (arg === "--text" || arg.startsWith("--text=")) {
          const parsed = takeValue(rest, i, "--text");
          if (parsed.error) return failUsage(parsed.error);
          text = parsed.value;
          i = parsed.next;
        } else if (!arg.startsWith("-") && !questionId) {
          questionId = arg;
          i += 1;
        } else {
          return failUsage(`unknown answer argument: ${arg}`);
        }
      }
      if (!questionId) return failUsage("answer requires a question id");
      if (!text) return failUsage("answer requires --text");
      return commandAnswer(cwd, questionId, text);
    }
    case "approve": {
      let taskId: string | undefined;
      let reason: string | undefined;
      for (let i = 0; i < rest.length; ) {
        const arg = rest[i] ?? "";
        if (arg === "--reason" || arg.startsWith("--reason=")) {
          const parsed = takeValue(rest, i, "--reason");
          if (parsed.error) return failUsage(parsed.error);
          reason = parsed.value;
          i = parsed.next;
        } else if (!arg.startsWith("-") && !taskId) {
          taskId = arg;
          i += 1;
        } else {
          return failUsage(`unknown approve argument: ${arg}`);
        }
      }
      if (!taskId) return failUsage("approve requires a task id");
      return commandApprove(cwd, taskId, reason);
    }
    case "ui": {
      let port = 4780;
      let open = true;
      for (let i = 0; i < rest.length; ) {
        const arg = rest[i] ?? "";
        if (arg === "--no-open") {
          open = false;
          i += 1;
        } else if (arg === "--port" || arg.startsWith("--port=")) {
          const parsed = takeValue(rest, i, "--port");
          if (parsed.error) return failUsage(parsed.error);
          port = Number(parsed.value);
          i = parsed.next;
        } else {
          return failUsage(`unknown ui argument: ${arg}`);
        }
      }
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        return failUsage("--port must be an integer between 1 and 65535");
      }
      return commandUi(cwd, { port, open });
    }
    default:
      return failUsage(`unknown command: ${command}`);
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    console.error(`crew-loop: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = EXIT.ERROR;
  });
