import test from "node:test";
import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startUiServer } from "../src/ui-server.ts";
import { runCli } from "./helpers/fixture.ts";

interface RawResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function rawRequest(
  port: number,
  path: string,
  options: { method?: string; headers?: Record<string, string> } = {},
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path,
        method: options.method ?? "GET",
        headers: options.headers,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          body += chunk;
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

function emptyProject(): string {
  const root = mkdtempSync(join(tmpdir(), "crew-loop-ui-server-"));
  mkdirSync(join(root, ".scrum"), { recursive: true });
  return root;
}

function snapshotTree(root: string): string[] {
  const out: string[] = [];
  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir).sort()) {
      const full = join(dir, entry);
      const stat = statSync(full);
      if (stat.isDirectory()) {
        out.push(`d ${full}`);
        visit(full);
      } else {
        out.push(`f ${full} ${stat.mtimeMs} ${readFileSync(full, "utf8")}`);
      }
    }
  };
  visit(root);
  return out;
}

test("ui server serves a read-only snapshot with no-store and security headers", async () => {
  const root = emptyProject();
  const server = await startUiServer({ root, port: 0 });
  try {
    assert.match(server.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    const res = await rawRequest(server.port, "/api/snapshot");
    assert.equal(res.status, 200);
    assert.equal(res.headers["cache-control"], "no-store");
    assert.match(String(res.headers["content-type"]), /application\/json/);
    const csp = String(res.headers["content-security-policy"]);
    assert.match(csp, /default-src 'self'/);
    assert.equal(csp.includes("unsafe-inline"), false);
    assert.equal(res.headers["x-content-type-options"], "nosniff");
    assert.equal(res.headers["referrer-policy"], "no-referrer");
    const snapshot = JSON.parse(res.body) as { version: number; mode: string; warnings: string[] };
    assert.equal(snapshot.version, 1);
    assert.equal(snapshot.mode, "empty");
    assert.ok(snapshot.warnings.length > 0);
  } finally {
    await server.close();
  }
});

test("ui server rejects POST, unknown paths, traversal and foreign Host headers", async () => {
  const root = emptyProject();
  const server = await startUiServer({ root, port: 0 });
  try {
    const post = await rawRequest(server.port, "/api/snapshot", { method: "POST" });
    assert.equal(post.status, 405);
    assert.equal(post.headers.allow, "GET");

    const missing = await rawRequest(server.port, "/nope");
    assert.equal(missing.status, 404);

    const traversal = await rawRequest(server.port, "/../package.json");
    assert.equal(traversal.status, 404);

    const foreign = await rawRequest(server.port, "/api/snapshot", { headers: { Host: "evil.test" } });
    assert.equal(foreign.status, 421);
    const foreignGet = await rawRequest(server.port, "/", { headers: { Host: "evil.test" } });
    assert.equal(foreignGet.status, 421);
    const ipv6 = await rawRequest(server.port, "/api/snapshot", { headers: { Host: `[::1]:${server.port}` } });
    assert.equal(ipv6.status, 421);

    const localhost = await rawRequest(server.port, "/api/snapshot", { headers: { Host: `localhost:${server.port}` } });
    assert.equal(localhost.status, 200);
  } finally {
    await server.close();
  }
});

test("ui server serves the fixed static assets with strict content types", async () => {
  const root = emptyProject();
  const server = await startUiServer({ root, port: 0 });
  try {
    const expectations: [string, RegExp][] = [
      ["/", /text\/html/],
      ["/style.css", /text\/css/],
      ["/app.js", /javascript/],
      ["/scene.js", /javascript/],
    ];
    for (const [path, type] of expectations) {
      const res = await rawRequest(server.port, path);
      assert.equal(res.status, 200, `${path} should be served`);
      assert.match(String(res.headers["content-type"]), type);
      assert.equal(res.headers["cache-control"], "no-store");
      assert.equal(String(res.headers["content-security-policy"]).includes("unsafe-inline"), false);
      assert.ok(res.body.length > 100, `${path} should not be empty`);
    }
    const html = await rawRequest(server.port, "/");
    assert.match(html.body, /Scrum Crew/);
    assert.equal(/https?:\/\//.test(html.body), false);
  } finally {
    await server.close();
  }
});

test("ui server degrades on malformed state and never writes to .scrum", async () => {
  const root = emptyProject();
  writeFileSync(join(root, ".scrum", "state.json"), "{broken");
  const before = snapshotTree(root);
  const server = await startUiServer({ root, port: 0 });
  try {
    const res = await rawRequest(server.port, "/api/snapshot");
    assert.equal(res.status, 200);
    const snapshot = JSON.parse(res.body) as { mode: string; warnings: string[] };
    assert.equal(snapshot.mode, "empty");
    assert.ok(snapshot.warnings.some((warning) => warning.includes("state.json")));
    await rawRequest(server.port, "/api/snapshot", { method: "POST" });
    assert.deepEqual(snapshotTree(root), before);
  } finally {
    await server.close();
  }
});

test("ui server returns 200 with a warning for a malformed active run.json", async () => {
  const root = emptyProject();
  writeFileSync(
    join(root, ".scrum", "state.json"),
    JSON.stringify({
      schema: 1,
      phase: "BUILDING",
      sprint: 1,
      cycle: 1,
      updated_at: "2026-12-18T00:00:00Z",
      stop: false,
      human_gate: null,
      notes: "",
      active_run: "run-1",
      last_run: "run-1",
    }),
  );
  mkdirSync(join(root, ".scrum", "runs", "run-1"), { recursive: true });
  writeFileSync(join(root, ".scrum", "runs", "run-1", "run.json"), "{}");
  const server = await startUiServer({ root, port: 0 });
  try {
    const res = await rawRequest(server.port, "/api/snapshot");
    assert.equal(res.status, 200);
    const snapshot = JSON.parse(res.body) as { mode: string; warnings: string[] };
    assert.equal(snapshot.mode, "empty");
    assert.ok(snapshot.warnings.some((warning) => warning.includes("активного запуска")));
  } finally {
    await server.close();
  }
});

test("ui server releases its port on close", async () => {
  const root = emptyProject();
  const first = await startUiServer({ root, port: 0 });
  const port = first.port;
  await first.close();
  const second = await startUiServer({ root, port });
  try {
    assert.equal(second.port, port);
    const res = await rawRequest(port, "/api/snapshot");
    assert.equal(res.status, 200);
  } finally {
    await second.close();
  }
});

test("crew-loop ui validates flags and is listed in help", () => {
  const root = emptyProject();
  const help = runCli(root, ["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /crew-loop ui/);
  const badPort = runCli(root, ["ui", "--port", "0"]);
  assert.equal(badPort.status, 2);
  const badArg = runCli(root, ["ui", "--bogus"]);
  assert.equal(badArg.status, 2);
  const missingPort = runCli(root, ["ui", "--port"]);
  assert.equal(missingPort.status, 2);
});
