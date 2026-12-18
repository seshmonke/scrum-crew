import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentLogName, normalizeToolEvent, sanitizeLine, summarizeActivity } from "../src/activity.ts";
import { completeLines, readTailText } from "../src/tail.ts";

function toolLine(tool: string, input: Record<string, unknown>, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    type: "tool_use",
    timestamp: 1_767_036_061_199,
    sessionID: "ses_secret",
    part: {
      type: "tool",
      tool,
      state: {
        status: "completed",
        input,
        output: "RAW OUTPUT MUST NOT LEAK",
        title: "secret title",
        ...(extra.state as Record<string, unknown> | undefined),
      },
    },
    ...extra,
  });
}

const opts = { worktree: "/repo/.worktrees/01.1-slug", root: "/repo" };

test("normalizeToolEvent maps tool calls to short Russian labels and safe targets", () => {
  const bash = normalizeToolEvent(
    toolLine("bash", { command: "TOKEN=secret pnpm test -- --run", description: "run tests" }),
    opts,
  );
  assert.deepEqual(bash, {
    ts: "2025-12-29T19:21:01.199Z",
    kind: "command",
    tool: "bash",
    label: "запускает",
    target: "pnpm test",
    ok: true,
  });
  assert.equal(JSON.stringify(bash).includes("secret"), false);

  const read = normalizeToolEvent(toolLine("read", { filePath: "/repo/.worktrees/01.1-slug/src/ui.ts" }), opts);
  assert.equal(read?.label, "читает");
  assert.equal(read?.target, "src/ui.ts");

  const outside = normalizeToolEvent(toolLine("read", { filePath: "/etc/passwd" }), opts);
  assert.equal(outside?.target, "passwd");
  assert.equal(JSON.stringify(outside).includes("/etc/"), false);

  const markerPath = normalizeToolEvent(
    toolLine("edit", { filePath: "/other/project/.worktrees/task-a/lib/app.ts" }),
    opts,
  );
  assert.equal(markerPath?.label, "правит");
  assert.equal(markerPath?.target, "lib/app.ts");

  const written = normalizeToolEvent(toolLine("write", { path: "/repo/src/new.ts" }), opts);
  assert.equal(written?.label, "создаёт");
  assert.equal(written?.target, "src/new.ts");

  const grep = normalizeToolEvent(toolLine("grep", { pattern: "handleClick", path: "/repo/.worktrees/01.1-slug/src" }), opts);
  assert.equal(grep?.label, "ищет");
  assert.match(grep?.target ?? "", /handleClick/);
  assert.match(grep?.target ?? "", /src/);

  const fetched = normalizeToolEvent(toolLine("webfetch", { url: "https://user:pass@example.com/docs?q=1" }), opts);
  assert.equal(fetched?.label, "открывает");
  assert.equal(fetched?.target, "example.com");

  const todo = normalizeToolEvent(toolLine("todowrite", { todos: [] }), opts);
  assert.equal(todo?.label, "обновляет план");

  const other = normalizeToolEvent(toolLine("mcp.custom tool", { secretValue: "nope" }), opts);
  assert.equal(other?.label, "использует");
  assert.equal(other?.target, "mcp.custom_tool");

  const failed = normalizeToolEvent(toolLine("bash", { command: "npm test" }, { state: { status: "error", output: "boom" } }), opts);
  assert.equal(failed?.ok, false);
  assert.equal(JSON.stringify(failed).includes("boom"), false);
});

test("normalizeToolEvent ignores non-tool, malformed and partial lines", () => {
  assert.equal(normalizeToolEvent(toolLine("read", { path: "a.ts" }).replace('"type":"tool_use"', '"type":"text"')), null);
  assert.equal(normalizeToolEvent('{"type":"text","part":{"text":"model prose"}}'), null);
  assert.equal(normalizeToolEvent('{"type":"tool_use","part":'), null);
  assert.equal(normalizeToolEvent("not json"), null);
  assert.equal(normalizeToolEvent(""), null);
  const noTimestamp = normalizeToolEvent(
    JSON.stringify({ type: "tool_use", part: { tool: "read", state: { status: "completed", input: { path: "x.ts" } } } }),
    { ...opts, fallbackIso: "2026-12-18T10:00:00.000Z" },
  );
  assert.equal(noTimestamp?.ts, "2026-12-18T10:00:00.000Z");
});

test("summarizeActivity keeps the last five complete tool actions in order", () => {
  const lines = [
    toolLine("read", { path: "a.ts" }),
    toolLine("read", { path: "b.ts" }),
    toolLine("read", { path: "c.ts" }),
    toolLine("read", { path: "d.ts" }),
    toolLine("read", { path: "e.ts" }),
    toolLine("edit", { path: "f.ts" }),
    '{"type":"tool_use","part":',
  ];
  const summary = summarizeActivity(lines.join("\n"), "2026-01-01T00:00:00Z", opts);
  assert.equal(summary.available, true);
  assert.deepEqual(summary.recent.map((item) => item.target), ["b.ts", "c.ts", "d.ts", "e.ts", "f.ts"]);
  assert.equal(summary.current?.label, "правит");
  const empty = summarizeActivity("", "2026-01-01T00:00:00Z", opts);
  assert.deepEqual(empty, { available: false, current: null, recent: [] });
});

test("sanitizeLine strips control characters and truncates cleanly", () => {
  assert.equal(sanitizeLine("  a \u001b[31mred\u001b[0m\n\tb  ", 80), "a red b");
  const cut = sanitizeLine("абвгдеёжзийклмнопрстуфхцчшщъыьэюя", 10);
  assert.equal(cut.length, 10);
  assert.ok(cut.endsWith("…"));
});

test("readTailText returns the file tail and completeLines drops partial lines", () => {
  const dir = mkdtempSync(join(tmpdir(), "crew-loop-tail-"));
  const path = join(dir, "events.jsonl");
  writeFileSync(path, `${"x".repeat(100)}\nline-a\nline-b\npartial`);
  const tail = readTailText(path, 30);
  assert.ok(tail);
  assert.ok(tail.text.length <= 30);
  const lines = completeLines(tail.text);
  assert.ok(lines.length >= 1);
  assert.equal(lines.at(-1), "line-b");
  assert.equal(lines.some((line) => line === "partial"), false);
  appendFileSync(path, "-done\n");
  assert.equal(readTailText(join(dir, "missing.jsonl")), null);
});

test("agentLogName matches adapter log file naming", () => {
  assert.equal(agentLogName("worker:1"), "worker-1");
  assert.equal(agentLogName("reviewer:2"), "reviewer-2");
  assert.equal(agentLogName("worker:1-answer"), "worker-1-answer");
});
