import { runProcess } from "./process.ts";
import type { CommandResult } from "./types.ts";
import { sleep } from "./util.ts";

export interface PrInfo {
  number: number;
  state: string;
  mergeCommit: string | null;
  headRefOid: string | null;
  url: string | null;
}

export interface CheckSummary {
  ok: boolean;
  pending: boolean;
  failed: boolean;
  stopped?: boolean;
  buckets: Record<string, string>;
  detail: string;
}

async function sleepInterruptible(ms: number, shouldStop?: () => boolean): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (shouldStop?.()) return true;
    await sleep(Math.min(200, Math.max(0, deadline - Date.now())));
  }
  return Boolean(shouldStop?.());
}

function normalizeCheckBucket(value: string | undefined): string {
  const normalized = (value ?? "").trim().toLowerCase();
  if (["pass", "success"].includes(normalized)) return "pass";
  if (["skipping", "skip", "neutral"].includes(normalized)) return "skipping";
  if (["fail", "failure", "error", "timed_out"].includes(normalized)) return "fail";
  if (["cancel", "cancelled", "canceled", "action_required"].includes(normalized)) return "cancel";
  return "pending";
}

export class GitHubClient {
  readonly binary: string;
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;

  constructor(binary: string, cwd: string, env: NodeJS.ProcessEnv = process.env) {
    this.binary = binary;
    this.cwd = cwd;
    this.env = env;
  }

  private async gh(args: string[], allowFailure = false, timeoutMs = 60_000): Promise<CommandResult> {
    const result = await runProcess({
      command: this.binary,
      args,
      cwd: this.cwd,
      env: this.env,
      timeoutMs,
    });
    if (result.error) throw new Error(`gh ${args.join(" ")}: ${result.error}`);
    if (!allowFailure && result.exitCode !== 0) {
      throw new Error(`gh ${args.join(" ")} failed (${result.exitCode}): ${result.stderr.trim() || result.stdout.trim()}`);
    }
    return result;
  }

  async authStatus(): Promise<{ ok: boolean; detail: string }> {
    const result = await this.gh(["auth", "status"], true, 30_000);
    return {
      ok: result.exitCode === 0,
      detail: (result.stderr || result.stdout).trim(),
    };
  }

  async labelExists(label: string): Promise<boolean> {
    const result = await this.gh(["label", "list", "--search", label, "--json", "name"], false, 30_000);
    try {
      const parsed = JSON.parse(result.stdout) as { name?: string }[];
      return parsed.some((entry) => entry.name === label);
    } catch {
      return false;
    }
  }

  async findOpenPrByHead(branch: string): Promise<number | null> {
    const result = await this.gh(
      ["pr", "list", "--head", branch, "--state", "open", "--json", "number"],
      false,
      30_000,
    );
    try {
      const parsed = JSON.parse(result.stdout) as { number?: number }[];
      const number = parsed[0]?.number;
      return typeof number === "number" ? number : null;
    } catch {
      throw new Error(`cannot parse gh pr list output: ${result.stdout}`);
    }
  }

  async findPrByHead(branch: string): Promise<number | null> {
    const result = await this.gh(
      ["pr", "list", "--head", branch, "--state", "all", "--json", "number,state"],
      false,
      30_000,
    );
    try {
      const parsed = JSON.parse(result.stdout) as { number?: number; state?: string }[];
      const open = parsed.find((entry) => entry.state === "OPEN");
      const merged = parsed.find((entry) => entry.state === "MERGED");
      const candidate = open ?? merged ?? parsed[0];
      return typeof candidate?.number === "number" ? candidate.number : null;
    } catch {
      throw new Error(`cannot parse gh pr list output: ${result.stdout}`);
    }
  }

  async createPr(input: {
    base: string;
    head: string;
    title: string;
    bodyFile: string;
    labels?: string[];
  }): Promise<number> {
    const args = [
      "pr",
      "create",
      "--base",
      input.base,
      "--head",
      input.head,
      "--title",
      input.title,
      "--body-file",
      input.bodyFile,
    ];
    for (const label of input.labels ?? []) {
      args.push("--label", label);
    }
    const result = await this.gh(args);
    const url = result.stdout.trim().split(/\s+/).find((part) => part.includes("/pull/"));
    if (url) {
      const match = /\/pull\/(\d+)/.exec(url);
      if (match?.[1]) return Number.parseInt(match[1], 10);
    }
    const found = await this.findOpenPrByHead(input.head);
    if (found === null) throw new Error("PR was created but its number could not be determined");
    return found;
  }

  async updatePr(number: number, input: { title?: string; bodyFile?: string }): Promise<void> {
    const args = ["pr", "edit", String(number)];
    if (input.title) args.push("--title", input.title);
    if (input.bodyFile) args.push("--body-file", input.bodyFile);
    await this.gh(args);
  }

  async addLabel(number: number, label: string): Promise<void> {
    await this.gh(["pr", "edit", String(number), "--add-label", label]);
  }

  async checks(number: number): Promise<CheckSummary> {
    let result: CommandResult;
    try {
      result = await this.gh(["pr", "checks", String(number), "--json", "bucket,state,name"], true, 30_000);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        pending: true,
        failed: false,
        buckets: {},
        detail: `transient error: ${message}`,
      };
    }
    const buckets: Record<string, string> = {};
    let parsed: { bucket?: string; state?: string; name?: string }[] | null = null;
    try {
      const value = JSON.parse(result.stdout) as unknown;
      parsed = Array.isArray(value) ? (value as { bucket?: string; state?: string; name?: string }[]) : null;
    } catch {
      parsed = null;
    }
    if (parsed) {
      for (const check of parsed) {
        if (check.name) buckets[check.name] = normalizeCheckBucket(check.bucket ?? check.state);
      }
    }
    const values = Object.values(buckets);
    const failed = values.some((bucket) => ["fail", "cancel"].includes(bucket));
    const pending = values.some((bucket) => bucket === "pending");
    const detail = `exit=${String(result.exitCode)} checks=${JSON.stringify(buckets)}`;
    if (parsed && values.length > 0) {
      return {
        ok: values.every((bucket) => ["pass", "skipping"].includes(bucket)),
        pending,
        failed,
        buckets,
        detail,
      };
    }
    // Empty/unparseable/transient output means checks are not registered yet
    // or GitHub API is temporarily unavailable. It must be retried as pending,
    // never classified as ci_red.
    return { ok: false, pending: true, failed: false, buckets, detail };
  }

  async waitChecks(
    number: number,
    timeoutMinutes: number,
    pollSeconds: number,
    shouldStop?: () => boolean,
  ): Promise<CheckSummary> {
    const deadline = Date.now() + timeoutMinutes * 60_000;
    let last: CheckSummary = { ok: false, pending: true, failed: false, buckets: {}, detail: "not polled" };
    while (Date.now() <= deadline) {
      if (shouldStop?.()) {
        return { ...last, ok: false, pending: true, failed: false, stopped: true, detail: `${last.detail}; stopped` };
      }
      last = await this.checks(number);
      if (last.failed || (last.ok && !last.pending)) return last;
      if (await sleepInterruptible(pollSeconds * 1000, shouldStop)) {
        return { ...last, ok: false, pending: true, failed: false, stopped: true, detail: `${last.detail}; stopped` };
      }
    }
    return {
      ...last,
      ok: false,
      pending: true,
      detail: `${last.detail}; timed out after ${timeoutMinutes} minutes`,
    };
  }

  async mergeSquash(number: number, headSha: string): Promise<void> {
    await this.gh([
      "pr",
      "merge",
      String(number),
      "--squash",
      "--delete-branch",
      "--match-head-commit",
      headSha,
    ], false, 120_000);
  }

  async viewPr(number: number): Promise<PrInfo> {
    const result = await this.gh(
      ["pr", "view", String(number), "--json", "number,state,mergeCommit,headRefOid,url"],
      false,
      30_000,
    );
    let parsed: {
      number?: number;
      state?: string;
      mergeCommit?: { oid?: string } | null;
      headRefOid?: string | null;
      url?: string | null;
    };
    try {
      parsed = JSON.parse(result.stdout) as typeof parsed;
    } catch {
      throw new Error(`cannot parse gh pr view output: ${result.stdout}`);
    }
    return {
      number: typeof parsed.number === "number" ? parsed.number : number,
      state: parsed.state ?? "UNKNOWN",
      mergeCommit: typeof parsed.mergeCommit?.oid === "string" ? parsed.mergeCommit.oid : null,
      headRefOid: typeof parsed.headRefOid === "string" ? parsed.headRefOid : null,
      url: typeof parsed.url === "string" ? parsed.url : null,
    };
  }
}
