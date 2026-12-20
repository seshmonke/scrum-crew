import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { validateEventsText } from "../src/schemas.ts";

test("appendEvent appends 10k events without rereading the whole log", () => {
  const root = mkdtempSync(join(tmpdir(), "crew-loop-events-perf-"));
  mkdirSync(join(root, ".scrum"), { recursive: true });
  const store = new Store(root);
  store.initControlFiles();
  const started = performance.now();
  for (let index = 0; index < 10_000; index += 1) {
    store.appendEvent({ run: "run-1", task: null, type: "perf", data: { index } });
  }
  const elapsed = performance.now() - started;
  const text = readFileSync(store.eventsPath, "utf8");
  assert.equal(text.trim().split("\n").length, 10_000);
  assert.deepEqual(validateEventsText(text), []);
  assert.ok(elapsed < 3500, `10k appends must stay linear, took ${Math.round(elapsed)}ms`);
});
