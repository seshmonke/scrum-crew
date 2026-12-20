import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { LoopConfig, Usage } from "./types.ts";
import { runProcess, sanitizedEnv } from "./process.ts";
import { agentLogName } from "./activity.ts";
import { revParse } from "./git.ts";
import { ensureDir, errorMessage, padSprint, safeJoin, sleep } from "./util.ts";

export interface AgentRunRequest {
  root: string;
  runId: string;
  cwd: string;
  taskId: string;
  sprint: number;
  phase: string;
  attempt: number;
  round: number;
  role: "worker" | "reviewer" | "security";
  key: string;
  agent: string;
  model: string | null;
  sessionId: string | null;
  prompt: string;
  logDir: string;
  timeoutMs: number;
  shouldStop: () => boolean;
  config: LoopConfig;
  usageBaseline?: Usage | null;
}

export interface AgentRunResult {
  sessionId: string | null;
  exitCode: number | null;
  timedOut: boolean;
  stopped: boolean;
  usage: Usage | null;
  usageSource: "export" | "stream" | "fake" | null;
  usageWarning: string | null;
  sessionUsage: Usage | null;
  stdoutLog: string;
  stderrLog: string;
  error: string | null;
}

export interface AgentRunner {
  run(request: AgentRunRequest): Promise<AgentRunResult>;
}

interface FakeWrite {
  path: string;
  content: string;
}

interface FakeAction {
  writes?: FakeWrite[];
  exitCode?: number;
  usage?: { tokens?: number | null; costUsd?: number | null } | null;
  killOnce?: boolean;
  stderr?: string;
  sleepMs?: number;
  error?: string;
}

interface FakeScenario {
  steps: Record<string, FakeAction>;
}

function applyPlaceholders(value: string, request: AgentRunRequest, head = ""): string {
  const sprint = padSprint(request.sprint);
  const taskDir = `.scrum/sprints/${sprint}/tasks/${request.taskId}`;
  const reviewPath = `.scrum/reviews/${sprint}-${request.taskId}-r${request.round}.md`;
  const securityPath = `.scrum/reviews/${sprint}-${request.taskId}-security-r${request.round}.md`;
  const replacements: Record<string, string> = {
    "{{taskDir}}": taskDir,
    "{{reviewPath}}": reviewPath,
    "{{securityReviewPath}}": securityPath,
    "{{task}}": request.taskId,
    "{{sprint}}": sprint,
    "{{round}}": String(request.round),
    "{{attempt}}": String(request.attempt),
    "{{role}}": request.role,
    "{{head}}": head,
  };
  let result = value;
  for (const [from, to] of Object.entries(replacements)) result = result.replaceAll(from, to);
  return result;
}

export class FakeAgentRunner implements AgentRunner {
  async run(request: AgentRunRequest): Promise<AgentRunResult> {
    const logName = agentLogName(request.key);
    const stdoutLog = join(request.logDir, `${logName}.stdout.jsonl`);
    const stderrLog = join(request.logDir, `${logName}.stderr.log`);
    ensureDir(request.logDir);
    const scenarioFile = request.config.agent.fake.scenarioFile;
    if (!scenarioFile) {
      return this.failure(stdoutLog, stderrLog, "fake scenarioFile is not configured");
    }
    const scenarioPath = resolve(request.root, scenarioFile);
    let scenario: FakeScenario;
    try {
      scenario = JSON.parse(readFileSync(scenarioPath, "utf8")) as FakeScenario;
    } catch (error) {
      return this.failure(stdoutLog, stderrLog, `cannot read fake scenario: ${errorMessage(error)}`);
    }
    const action = scenario.steps?.[request.key];
    if (!action) {
      return this.failure(stdoutLog, stderrLog, `fake scenario has no step for ${request.key}`);
    }
    if (action.killOnce) {
      const marker = join(request.logDir, `.killed-${request.key}`);
      if (!existsSync(marker)) {
        writeFileSync(marker, `${process.pid}\n`);
        process.kill(process.pid, "SIGKILL");
        await sleep(1000);
      }
    }
    if (action.sleepMs && action.sleepMs > 0) {
      const deadline = Date.now() + action.sleepMs;
      while (Date.now() < deadline) {
        if (request.shouldStop()) {
          writeFileSync(stdoutLog, "");
          writeFileSync(stderrLog, "stopped\n");
          return {
            sessionId: `fake-${request.role}-${request.taskId}`,
            exitCode: null,
            timedOut: false,
            stopped: true,
            usage: null,
            usageSource: null,
            usageWarning: null,
            sessionUsage: null,
            stdoutLog,
            stderrLog,
            error: null,
          };
        }
        await sleep(50);
      }
    }
    const head = (await revParse(request.cwd, "HEAD")) ?? "";
    try {
      for (const write of action.writes ?? []) {
        const rel = applyPlaceholders(write.path, request, head);
        const target = safeJoin(request.cwd, rel);
        ensureDir(dirname(target));
        writeFileSync(target, applyPlaceholders(write.content, request, head));
      }
    } catch (error) {
      return this.failure(stdoutLog, stderrLog, `fake write failed: ${errorMessage(error)}`);
    }
    writeFileSync(
      stdoutLog,
      `${JSON.stringify({
        type: "fake",
        sessionID: `fake-${request.role}-${request.taskId}`,
        agent: request.agent,
        key: request.key,
        timestamp: Date.now(),
      })}\n`,
    );
    writeFileSync(stderrLog, applyPlaceholders(action.stderr ?? "", request, head));
    const usage: Usage | null = action.usage
      ? {
          tokens: action.usage.tokens ?? null,
          costUsd: action.usage.costUsd ?? null,
        }
      : null;
    return {
      sessionId: `fake-${request.role}-${request.taskId}`,
      exitCode: action.exitCode ?? 0,
      timedOut: false,
      stopped: false,
      usage,
      usageSource: usage ? "fake" : null,
      usageWarning: usage ? null : "fake adapter returned no usage",
      sessionUsage: null,
      stdoutLog,
      stderrLog,
      error: action.error ?? null,
    };
  }

  private failure(stdoutLog: string, stderrLog: string, message: string): AgentRunResult {
    ensureDir(dirname(stdoutLog));
    writeFileSync(stdoutLog, "");
    writeFileSync(stderrLog, `${message}\n`);
    return {
      sessionId: null,
      exitCode: 1,
      timedOut: false,
      stopped: false,
      usage: null,
      usageSource: null,
      usageWarning: null,
      sessionUsage: null,
      stdoutLog,
      stderrLog,
      error: message,
    };
  }
}

function findObjectWithUsage(value: unknown, depth = 0): { cost?: unknown; tokens?: unknown; agent?: unknown } | null {
  if (depth > 5 || typeof value !== "object" || value === null) return null;
  const obj = value as Record<string, unknown>;
  if ("cost" in obj && "tokens" in obj && typeof obj.tokens === "object" && obj.tokens !== null) {
    return { cost: obj.cost, tokens: obj.tokens, agent: obj.agent };
  }
  if ("info" in obj) {
    const nested = findObjectWithUsage(obj.info, depth + 1);
    if (nested) return nested;
  }
  if ("session" in obj) {
    const nested = findObjectWithUsage(obj.session, depth + 1);
    if (nested) return nested;
  }
  return null;
}

export function extractUsageFromExport(value: unknown): { usage: Usage; agent: string | null } | null {
  const found = findObjectWithUsage(value);
  if (!found) return null;
  const tokens = found.tokens as Record<string, unknown>;
  const cache = typeof tokens.cache === "object" && tokens.cache !== null ? (tokens.cache as Record<string, unknown>) : {};
  const numeric = (input: unknown): number => (typeof input === "number" && Number.isFinite(input) ? input : 0);
  const total =
    numeric(tokens.input) +
    numeric(tokens.output) +
    numeric(tokens.reasoning) +
    numeric(cache.read) +
    numeric(cache.write);
  return {
    usage: {
      tokens: total,
      costUsd: typeof found.cost === "number" && Number.isFinite(found.cost) ? found.cost : null,
    },
    agent: typeof found.agent === "string" ? found.agent : null,
  };
}

function parseStreamUsage(stdout: string): Usage | null {
  let tokens = 0;
  let cost = 0;
  let seen = false;
  for (const line of stdout.split(/\r?\n/)) {
    if (line.trim() === "") continue;
    try {
      const event = JSON.parse(line) as { type?: string; part?: { cost?: unknown; tokens?: unknown; type?: string } };
      const isStepFinish = event.type === "step_finish" || event.type === "step-finish" || event.part?.type === "step-finish";
      if (!isStepFinish || !event.part) continue;
      seen = true;
      if (typeof event.part.cost === "number" && Number.isFinite(event.part.cost)) cost += event.part.cost;
      const t = event.part.tokens as Record<string, unknown> | undefined;
      if (t && typeof t === "object") {
        if (typeof t.total === "number") {
          tokens += t.total;
        } else {
          const cache = typeof t.cache === "object" && t.cache !== null ? (t.cache as Record<string, unknown>) : {};
          const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
          tokens += num(t.input) + num(t.output) + num(t.reasoning) + num(cache.read) + num(cache.write);
        }
      }
    } catch {
      // Ignore non-JSON lines in the stream.
    }
  }
  return seen ? { tokens, costUsd: cost } : null;
}

function subtractUsage(current: Usage, baseline: Usage): Usage {
  const subtract = (value: number | null, base: number | null): number | null =>
    value === null ? null : Math.max(0, value - (base ?? 0));
  return {
    tokens: subtract(current.tokens, baseline.tokens),
    costUsd: subtract(current.costUsd, baseline.costUsd),
  };
}

function addUsagePair(a: Usage, b: Usage): Usage {
  const add = (left: number | null, right: number | null): number | null =>
    left === null && right === null ? null : (left ?? 0) + (right ?? 0);
  return {
    tokens: add(a.tokens, b.tokens),
    costUsd: add(a.costUsd, b.costUsd),
  };
}

function parseStreamSessionAndAgent(stdout: string): { sessionId: string | null; agent: string | null } {
  let sessionId: string | null = null;
  let agent: string | null = null;
  for (const line of stdout.split(/\r?\n/)) {
    if (line.trim() === "") continue;
    try {
      const event = JSON.parse(line) as Record<string, unknown>;
      if (!sessionId && typeof event.sessionID === "string") sessionId = event.sessionID;
      if (!agent && typeof event.agent === "string") agent = event.agent;
    } catch {
      // ignore non-JSON lines
    }
  }
  return { sessionId, agent };
}

export class OpenCodeAgentRunner implements AgentRunner {
  async run(request: AgentRunRequest): Promise<AgentRunResult> {
    const { config } = request;
    const binary = config.agent.opencode.binary;
    const logName = agentLogName(request.key);
    const stdoutLog = join(request.logDir, `${logName}.stdout.jsonl`);
    const stderrLog = join(request.logDir, `${logName}.stderr.log`);
    ensureDir(request.logDir);
    const args = [
      "run",
      "--agent",
      request.agent,
      "--format",
      "json",
      "--auto",
      "--standalone",
      "--archived",
    ];
    if (request.model) args.push("--model", request.model);
    if (request.sessionId) args.push("--session", request.sessionId);
    args.push(request.prompt);
    const result = await runProcess({
      command: binary,
      args,
      cwd: request.cwd,
      env: sanitizedEnv(),
      timeoutMs: request.timeoutMs,
      shouldStop: request.shouldStop,
      stdoutPath: stdoutLog,
      stderrPath: stderrLog,
      maxBufferBytes: 16 * 1024 * 1024,
    });
    const warnings: string[] = [];
    if (/Falling back to default agent/i.test(result.stderr)) {
      warnings.push("OpenCode fell back to the default agent; requested agent was not applied");
    }
    const parsed = parseStreamSessionAndAgent(result.stdout);
    const sessionId = parsed.sessionId ?? request.sessionId;
    if (!sessionId) warnings.push("OpenCode did not report a sessionID");
    if (parsed.agent && parsed.agent !== request.agent) {
      warnings.push(`OpenCode session agent ${parsed.agent} != requested ${request.agent}`);
    }
    let usage: Usage | null = null;
    let usageSource: AgentRunResult["usageSource"] = null;
    let usageWarning: string | null = null;
    let sessionUsage: Usage | null = null;
    const baselineKnown = request.sessionId === null || request.usageBaseline !== null && request.usageBaseline !== undefined;
    const baseline: Usage = request.usageBaseline ?? { tokens: 0, costUsd: 0 };
    if (sessionId) {
      const exported = await runProcess({
        command: binary,
        args: ["session", "export", sessionId, "--standalone"],
        cwd: request.cwd,
        env: sanitizedEnv(),
        timeoutMs: 30_000,
        shouldStop: request.shouldStop,
        maxBufferBytes: 16 * 1024 * 1024,
      });
      if (exported.exitCode === 0 && baselineKnown) {
        try {
          const parsedExport = extractUsageFromExport(JSON.parse(exported.stdout));
          if (parsedExport) {
            usage = subtractUsage(parsedExport.usage, baseline);
            usageSource = "export";
            sessionUsage = parsedExport.usage;
            if (parsedExport.agent && parsedExport.agent !== request.agent) {
              warnings.push(`OpenCode exported agent ${parsedExport.agent} != requested ${request.agent}`);
            }
          }
        } catch {
          // fall through to stream usage
        }
      }
    }
    if (!usage) {
      const streamed = parseStreamUsage(result.stdout);
      if (streamed) {
        usage = streamed;
        usageSource = "stream";
        if (baselineKnown) sessionUsage = addUsagePair(baseline, streamed);
        if (sessionId && !baselineKnown) {
          usageWarning = "usage taken from JSON stream because session export cumulative baseline is unknown";
        } else {
          usageWarning = "usage taken from JSON stream because session export was unavailable";
        }
      } else if (sessionId && !baselineKnown) {
        usageWarning = "session export baseline is unknown and JSON stream reported no usage; cost and token budget cannot be enforced";
      } else {
        usageWarning = "OpenCode reported no usage; cost and token budget cannot be enforced";
      }
    }
    let error: string | null = result.error;
    if (result.timedOut) error = error ?? "agent timed out";
    if (result.stopped) error = error ?? "agent stopped";
    if (warnings.length > 0) error = warnings.join("; ");
    return {
      sessionId,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      stopped: result.stopped,
      usage,
      usageSource,
      usageWarning,
      sessionUsage,
      stdoutLog,
      stderrLog,
      error,
    };
  }
}

export function createRunner(config: LoopConfig): AgentRunner {
  return config.agent.adapter === "fake" ? new FakeAgentRunner() : new OpenCodeAgentRunner();
}
