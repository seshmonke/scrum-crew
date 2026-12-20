import {
  closeSync,
  cpSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import os, { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import type {
  BoardFile,
  BoardTask,
  BriefMeta,
  BudgetFile,
  EventRecord,
  LoopConfig,
  RunState,
  StateFile,
} from "./types.ts";
import {
  asBoardFile,
  asBudgetFile,
  asStateFile,
  assertBriefMatches,
  parseBrief,
  validateBoardValue,
  validateBudgetValue,
  validateEventsText,
  validateRunValue,
  validateStateValue,
} from "./schemas.ts";
import {
  assertSafeId,
  atomicWriteFileSync,
  atomicWriteJsonSync,
  ensureDir,
  isWithin,
  nowIso,
  padSprint,
  readJsonFile,
  safeJoin,
  toPosix,
} from "./util.ts";
import { sanitizeLocalPaths } from "./public-rules.ts";

export const ACTIVE_TASK_STATUSES = new Set([
  "claimed",
  "in_progress",
  "changes_requested",
  "in_review",
  "approved",
  "merging",
]);

export class LockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LockError";
  }
}

interface LockFile {
  runId: string;
  pid: number;
  hostname: string;
  startedAt: string;
  updatedAt: string;
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "EPERM";
  }
}

export class Store {
  readonly root: string;
  readonly scrumDir: string;
  readonly statePath: string;
  readonly boardPath: string;
  readonly budgetPath: string;
  readonly eventsPath: string;
  readonly mapPath: string;
  readonly configPath: string;
  readonly lockPath: string;
  private eventsState: { size: number; mtimeMs: number } | null = null;

  constructor(root: string) {
    this.root = resolve(root);
    this.scrumDir = join(this.root, ".scrum");
    this.statePath = join(this.scrumDir, "state.json");
    this.boardPath = join(this.scrumDir, "board.json");
    this.budgetPath = join(this.scrumDir, "budget.json");
    this.eventsPath = join(this.scrumDir, "events.jsonl");
    this.mapPath = join(this.scrumDir, "README.md");
    this.configPath = join(this.scrumDir, "loop.json");
    this.lockPath = join(this.scrumDir, "locks", "run.lock");
  }

  runDir(runId: string): string {
    return safeJoin(join(this.scrumDir, "runs"), assertSafeId(runId, "run id"));
  }

  runStatePath(runId: string): string {
    return safeJoin(this.runDir(runId), "run.json");
  }

  runLogDir(runId: string, taskId: string | null): string {
    const base = this.runDir(runId);
    return taskId ? safeJoin(base, assertSafeId(taskId, "task id")) : base;
  }

  runCheckpointDir(runId: string, taskId: string): string {
    return safeJoin(safeJoin(this.runDir(runId), "checkpoints"), assertSafeId(taskId, "task id"));
  }

  taskDir(sprint: number, taskId: string): string {
    return safeJoin(
      join(this.scrumDir, "sprints", padSprint(sprint), "tasks"),
      assertSafeId(taskId, "task id"),
    );
  }

  worktreeTaskDir(worktree: string, sprint: number, taskId: string): string {
    return safeJoin(
      join(worktree, ".scrum", "sprints", padSprint(sprint), "tasks"),
      assertSafeId(taskId, "task id"),
    );
  }

  reviewPath(sprint: number, taskId: string, round: number, security = false): string {
    const suffix = security ? "-security" : "";
    const id = assertSafeId(taskId, "task id");
    return safeJoin(join(this.scrumDir, "reviews"), `${padSprint(sprint)}-${id}${suffix}-r${round}.md`);
  }

  reviewRelativePath(sprint: number, taskId: string, round: number, security = false): string {
    const suffix = security ? "-security" : "";
    const id = assertSafeId(taskId, "task id");
    return `.scrum/reviews/${padSprint(sprint)}-${id}${suffix}-r${round}.md`;
  }

  sprintFile(sprint: number): string {
    return join(this.scrumDir, "sprints", padSprint(sprint), "sprint.md");
  }

  approvalPath(taskId: string): string {
    return safeJoin(join(this.scrumDir, "approvals"), `${assertSafeId(taskId, "task id")}.json`);
  }

  questionPath(id: string): string {
    return safeJoin(join(this.scrumDir, "questions"), `${assertSafeId(id, "question id")}.md`);
  }

  readState(): StateFile {
    const value = readJsonFile<unknown>(this.statePath);
    const errors = validateStateValue(value);
    if (errors.length > 0) throw new Error(errors.join("; "));
    return asStateFile(value);
  }

  writeState(state: StateFile): void {
    const errors = validateStateValue(state);
    if (errors.length > 0) throw new Error(errors.join("; "));
    atomicWriteJsonSync(this.statePath, state);
  }

  readBoard(): BoardFile {
    const value = readJsonFile<unknown>(this.boardPath);
    const errors = validateBoardValue(value);
    if (errors.length > 0) throw new Error(errors.join("; "));
    return asBoardFile(value);
  }

  writeBoard(board: BoardFile): void {
    const errors = validateBoardValue(board);
    if (errors.length > 0) throw new Error(errors.join("; "));
    atomicWriteJsonSync(this.boardPath, board);
  }

  readBudget(): BudgetFile {
    const value = readJsonFile<unknown>(this.budgetPath);
    const errors = validateBudgetValue(value);
    if (errors.length > 0) throw new Error(errors.join("; "));
    return asBudgetFile(value);
  }

  writeBudget(budget: BudgetFile): void {
    const errors = validateBudgetValue(budget);
    if (errors.length > 0) throw new Error(errors.join("; "));
    atomicWriteJsonSync(this.budgetPath, budget);
  }

  private validateRunWorktree(run: RunState): void {
    if (run.worktree === null || run.worktree === "") return;
    if (!isWithin(this.root, run.worktree)) {
      throw new Error(`run.json worktree escapes repository: ${run.worktree}`);
    }
  }

  writeRunState(run: RunState): void {
    const errors = validateRunValue(run);
    if (errors.length > 0) throw new Error(errors.join("; "));
    this.validateRunWorktree(run);
    atomicWriteJsonSync(this.runStatePath(run.id), run);
  }

  readRunState(runId: string, options: { allowEscapingWorktree?: boolean } = {}): RunState {
    const id = assertSafeId(runId, "run id");
    const value = readJsonFile<unknown>(this.runStatePath(id));
    const errors = validateRunValue(value);
    if (errors.length > 0) throw new Error(errors.join("; "));
    const run = value as RunState;
    if (run.id !== id) throw new Error(`run.json id ${run.id} does not match ${id}`);
    if (!options.allowEscapingWorktree) this.validateRunWorktree(run);
    return run;
  }

  listRunIds(): string[] {
    const runsDir = join(this.scrumDir, "runs");
    if (!existsSync(runsDir)) return [];
    return readdirSync(runsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && existsSync(join(runsDir, entry.name, "run.json")))
      .map((entry) => entry.name)
      .sort();
  }

  latestRunId(): string | null {
    const runs = this.listRunIds().map((id) => {
      try {
        return this.readRunState(id);
      } catch {
        return null;
      }
    }).filter((run): run is RunState => run !== null);
    if (runs.length === 0) return null;
    runs.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return runs[runs.length - 1]?.id ?? null;
  }

  appendEvent(event: Omit<EventRecord, "ts" | "actor"> & { ts?: string }): EventRecord {
    this.ensureEventsReady();
    const sanitizeValue = (value: unknown): unknown => {
      if (typeof value === "string") return sanitizeLocalPaths(value, [this.root, tmpdir()]);
      if (Array.isArray(value)) return value.map((entry) => sanitizeValue(entry));
      if (typeof value === "object" && value !== null) {
        return Object.fromEntries(
          Object.entries(value as Record<string, unknown>).map(([key, entry]) => [key, sanitizeValue(entry)]),
        );
      }
      return value;
    };
    const record: EventRecord = {
      ts: event.ts ?? nowIso(),
      run: event.run,
      task: event.task,
      type: event.type,
      actor: "runtime",
      data: sanitizeValue(event.data) as Record<string, unknown>,
    };
    const fd = openSync(this.eventsPath, "a", 0o644);
    try {
      writeSync(fd, `${JSON.stringify(record)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    const next = statSync(this.eventsPath);
    this.eventsState = { size: next.size, mtimeMs: next.mtimeMs };
    return record;
  }

  private ensureEventsReady(): void {
    ensureDir(dirname(this.eventsPath));
    if (!existsSync(this.eventsPath)) {
      writeFileSync(this.eventsPath, "");
      const created = statSync(this.eventsPath);
      this.eventsState = { size: created.size, mtimeMs: created.mtimeMs };
      return;
    }
    const stat = statSync(this.eventsPath);
    if (this.eventsState && this.eventsState.size === stat.size && this.eventsState.mtimeMs === stat.mtimeMs) {
      return;
    }
    if (stat.size === 0) {
      this.eventsState = { size: 0, mtimeMs: stat.mtimeMs };
      return;
    }
    const fd = openSync(this.eventsPath, "r");
    const last = Buffer.alloc(1);
    try {
      readSync(fd, last, 0, 1, stat.size - 1);
    } finally {
      closeSync(fd);
    }
    if (last[0] === 0x0a) {
      this.eventsState = { size: stat.size, mtimeMs: stat.mtimeMs };
      return;
    }
    const text = readFileSync(this.eventsPath, "utf8");
    const lastNewline = text.lastIndexOf("\n");
    const tail = text.slice(lastNewline + 1);
    let repaired = text.slice(0, lastNewline + 1);
    try {
      const parsed = JSON.parse(tail) as unknown;
      if (typeof parsed === "object" && parsed !== null) repaired = `${text}\n`;
    } catch {
      // Truncate only an incomplete trailing record.
    }
    atomicWriteFileSync(this.eventsPath, repaired);
    const after = statSync(this.eventsPath);
    this.eventsState = { size: after.size, mtimeMs: after.mtimeMs };
  }

  resolveBoardBrief(task: BoardTask): string {
    const brief = task.brief;
    if (typeof brief !== "string" || brief.trim() === "") throw new Error("task brief path must be a non-empty string");
    const target = brief.startsWith(".scrum/")
      ? safeJoin(this.root, brief)
      : safeJoin(this.scrumDir, brief);
    if (!isWithin(this.scrumDir, target)) {
      throw new Error(`brief path escapes .scrum: ${brief}`);
    }
    return target;
  }

  loadBrief(task: BoardTask, sprint: number, options: { requireRole?: boolean } = {}): BriefMeta {
    const path = this.resolveBoardBrief(task);
    if (!existsSync(path)) throw new Error(`brief.md not found for task ${task.id}: ${toPosix(relative(this.root, path))}`);
    const source = readFileSync(path, "utf8");
    if (source.trim() === "") throw new Error(`brief.md is empty for task ${task.id}`);
    const meta = parseBrief(source, options);
    assertBriefMatches(meta, task.id, sprint);
    return meta;
  }

  checkpointTask(runId: string, taskId: string, worktreeTaskDir: string): void {
    const target = this.runCheckpointDir(runId, taskId);
    rmSync(target, { recursive: true, force: true });
    ensureDir(target);
    for (const name of ["brief.md", "report.md", "handoff.md", "evidence", "question.md"]) {
      const source = join(worktreeTaskDir, name);
      if (existsSync(source)) {
        cpSync(source, join(target, name), { recursive: true });
      }
    }
  }

  acquireRunLock(runId: string): void {
    ensureDir(dirname(this.lockPath));
    if (existsSync(this.lockPath)) {
      let lock: LockFile | null = null;
      try {
        lock = JSON.parse(readFileSync(this.lockPath, "utf8")) as LockFile;
      } catch {
        throw new LockError(`lock file is unreadable: ${this.lockPath}`);
      }
      if (lock.hostname !== os.hostname()) {
        throw new LockError(`run lock is held by another host: ${lock.hostname} (pid ${lock.pid}, run ${lock.runId})`);
      }
      if (processAlive(lock.pid)) {
        throw new LockError(`another crew-loop process is active: pid ${lock.pid}, run ${lock.runId}`);
      }
      rmSync(this.lockPath, { force: true });
    }
    const lock: LockFile = {
      runId,
      pid: process.pid,
      hostname: os.hostname(),
      startedAt: nowIso(),
      updatedAt: nowIso(),
    };
    try {
      writeFileSync(this.lockPath, `${JSON.stringify(lock, null, 2)}\n`, { flag: "wx", mode: 0o644 });
    } catch (error) {
      throw new LockError(`cannot acquire run lock: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  heartbeatLock(runId: string): void {
    if (!existsSync(this.lockPath)) return;
    try {
      const lock = JSON.parse(readFileSync(this.lockPath, "utf8")) as LockFile;
      if (lock.runId !== runId || lock.pid !== process.pid) return;
      lock.updatedAt = nowIso();
      atomicWriteJsonSync(this.lockPath, lock);
    } catch {
      // A lock heartbeat is advisory; stale detection still uses pid liveness.
    }
  }

  releaseLock(runId: string): void {
    if (!existsSync(this.lockPath)) return;
    try {
      const lock = JSON.parse(readFileSync(this.lockPath, "utf8")) as LockFile;
      if (lock.runId === runId && lock.pid === process.pid) rmSync(this.lockPath, { force: true });
    } catch {
      // Leave unreadable locks for explicit validation.
    }
  }

  isLockLive(): boolean {
    if (!existsSync(this.lockPath)) return false;
    try {
      const lock = JSON.parse(readFileSync(this.lockPath, "utf8")) as LockFile;
      return lock.hostname === os.hostname() && processAlive(lock.pid);
    } catch {
      return false;
    }
  }

  readLockRunId(): string | null {
    if (!existsSync(this.lockPath)) return null;
    try {
      return (JSON.parse(readFileSync(this.lockPath, "utf8")) as LockFile).runId;
    } catch {
      return null;
    }
  }

  updateBoardTask(board: BoardFile, taskId: string, patch: Partial<BoardTask>): BoardFile {
    const index = board.tasks.findIndex((task) => task.id === taskId);
    if (index < 0) throw new Error(`task ${taskId} not found in board.json`);
    const current = board.tasks[index];
    if (!current) throw new Error(`task ${taskId} not found in board.json`);
    board.tasks[index] = { ...current, ...patch, updated_at: nowIso() };
    board.updated_at = nowIso();
    return board;
  }

  updateMap(state: StateFile, board: BoardFile): void {
    const active = board.tasks.filter((task) => ACTIVE_TASK_STATUSES.has(task.status)).map((task) => task.id);
    const links: string[] = [
      `[state.json](state.json)`,
      `[board.json](board.json)`,
    ];
    if (state.sprint !== null) {
      const sprintRel = `sprints/${padSprint(state.sprint)}/sprint.md`;
      if (existsSync(join(this.scrumDir, sprintRel))) links.push(`[sprint.md](${sprintRel})`);
    }
    const activeTask = board.tasks.find((task) => task.id === active[0]);
    if (activeTask) {
      const briefPath = this.resolveBoardBrief(activeTask);
      if (existsSync(briefPath)) {
        links.push(`[brief ${activeTask.id}](${toPosix(relative(this.scrumDir, briefPath))})`);
      }
    }
    if (existsSync(join(this.root, "docs/quality/dod.md"))) links.push(`[DoD](../docs/quality/dod.md)`);
    if (existsSync(join(this.root, "AGENTS.md"))) links.push(`[AGENTS.md](../AGENTS.md)`);
    const snapshot = {
      phase: state.phase,
      sprint: state.sprint,
      active_tasks: active,
      active_run: state.active_run ?? null,
    };
    const lines = [
      "# Карта проекта",
      "",
      `<!-- crew-loop:map ${JSON.stringify(snapshot)} -->`,
      "",
      "> **Context:** `status: active` · `updated: ${nowIso().slice(0, 10)}` · `owner: crew-loop` ·",
      `> \`sprint: ${state.sprint === null ? "—" : padSprint(state.sprint)}\` · links: ${links.join(" · ")}`,
      "",
      "## Сейчас",
      "",
      `- Phase: ${state.phase}`,
      `- Sprint: ${state.sprint === null ? "—" : padSprint(state.sprint)}`,
      `- Next gate: runtime gate`,
      `- Active tasks: ${active.length > 0 ? active.join(", ") : "—"}`,
      `- Active run: ${state.active_run ?? "—"}`,
      "",
      "## Начни здесь",
      "",
      ...links.map((link, index) => `${index + 1}. ${link}`),
      "",
      "## Что не читать",
      "",
      "- `events.jsonl` как нарратив — только `tail`/`grep` по событию.",
      "- Логи сессий и `/tmp` как источник истины.",
      "",
    ];
    atomicWriteFileSync(this.mapPath, lines.join("\n"));
  }

  validateMap(state: StateFile, board: BoardFile): string[] {
    const errors: string[] = [];
    if (!existsSync(this.mapPath)) return ["README.md: .scrum/README.md not found"];
    const text = readFileSync(this.mapPath, "utf8");
    const active = board.tasks
      .filter((task) => ACTIVE_TASK_STATUSES.has(task.status))
      .map((task) => task.id)
      .sort();
    const marker = /<!--\s*crew-loop:map\s+(\{.*\})\s*-->/.exec(text);
    if (marker?.[1]) {
      try {
        const snap = JSON.parse(marker[1]) as { phase?: string; sprint?: number | null; active_tasks?: string[] };
        if (snap.phase !== state.phase) errors.push(`README.md: phase ${String(snap.phase)} != state ${state.phase}`);
        if ((snap.sprint ?? null) !== state.sprint) {
          errors.push(`README.md: sprint ${String(snap.sprint)} != state ${String(state.sprint)}`);
        }
        const mapActive = [...(snap.active_tasks ?? [])].sort();
        if (JSON.stringify(mapActive) !== JSON.stringify(active)) {
          errors.push(`README.md: active tasks ${mapActive.join(",") || "—"} != board ${active.join(",") || "—"}`);
        }
      } catch {
        errors.push("README.md: invalid crew-loop map marker");
      }
    } else {
      const phase = /^- Phase:\s*(.+)$/m.exec(text)?.[1]?.trim();
      const sprintRaw = /^- Sprint:\s*(.+)$/m.exec(text)?.[1]?.trim();
      const activeRaw = /^- Active tasks:\s*(.+)$/m.exec(text)?.[1]?.trim() ?? "";
      if (phase !== state.phase) errors.push(`README.md: phase ${phase ?? "missing"} != state ${state.phase}`);
      const sprintText = state.sprint === null ? "—" : padSprint(state.sprint);
      const normalizedSprint = sprintRaw === "—" || sprintRaw === "-" ? "—" : sprintRaw;
      if (normalizedSprint !== sprintText && String(state.sprint) !== sprintRaw) {
        errors.push(`README.md: sprint ${sprintRaw ?? "missing"} != state ${sprintText}`);
      }
      const mapActive = activeRaw === "—" || activeRaw === "-" || activeRaw === ""
        ? []
        : activeRaw.split(",").map((entry) => entry.trim()).filter(Boolean).sort();
      if (JSON.stringify(mapActive) !== JSON.stringify(active)) {
        errors.push(`README.md: active tasks ${mapActive.join(",") || "—"} != board ${active.join(",") || "—"}`);
      }
    }
    const linkRegex = /\[[^\]]*\]\(([^)]+)\)/g;
    let match: RegExpExecArray | null;
    while ((match = linkRegex.exec(text)) !== null) {
      const target = (match[1] ?? "").trim().split("#")[0] ?? "";
      if (target === "" || /^(https?:|mailto:)/.test(target)) continue;
      const resolved = resolve(this.scrumDir, target);
      if (!resolved.startsWith(this.root + sep) && resolved !== this.root) {
        errors.push(`README.md: link escapes repository: ${target}`);
      } else if (!existsSync(resolved)) {
        errors.push(`README.md: broken link: ${target}`);
      }
    }
    return errors;
  }

  validateControlFiles(): string[] {
    const errors: string[] = [];
    for (const [name, path] of [
      ["state.json", this.statePath],
      ["board.json", this.boardPath],
    ] as const) {
      if (!existsSync(path)) errors.push(`${name}: file not found`);
    }
    if (existsSync(this.statePath)) {
      try {
        errors.push(...validateStateValue(JSON.parse(readFileSync(this.statePath, "utf8"))));
      } catch (error) {
        errors.push(`state.json: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (existsSync(this.boardPath)) {
      try {
        errors.push(...validateBoardValue(JSON.parse(readFileSync(this.boardPath, "utf8"))));
      } catch (error) {
        errors.push(`board.json: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (existsSync(this.budgetPath)) {
      try {
        errors.push(...validateBudgetValue(JSON.parse(readFileSync(this.budgetPath, "utf8"))));
      } catch (error) {
        errors.push(`budget.json: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (existsSync(this.eventsPath)) {
      errors.push(...validateEventsText(readFileSync(this.eventsPath, "utf8")));
    }
    return errors;
  }

  writeBudgetFromRun(run: RunState, config: LoopConfig): void {
    const existing = existsSync(this.budgetPath) ? this.readBudget() : null;
    const budget: BudgetFile = {
      schema: 1,
      updated_at: nowIso(),
      sprint_limit_usd: existing?.sprint_limit_usd ?? null,
      sprint_limit_tokens: existing?.sprint_limit_tokens ?? null,
      spent_usd: run.usage.costUsd ?? 0,
      spent_tokens: run.usage.tokens ?? 0,
      by_role:
        run.usage.byRole && Object.keys(run.usage.byRole).length > 0
          ? Object.fromEntries(
              Object.entries(run.usage.byRole).map(([role, usage]) => [
                role,
                { tokens: usage.tokens, cost_usd: usage.costUsd },
              ]),
            )
          : (existing?.by_role ?? {}),
      by_task: Object.fromEntries(
        Object.entries(run.usage.byTask).map(([task, usage]) => [task, { tokens: usage.tokens, cost_usd: usage.costUsd }]),
      ),
      policy: {
        soft_stop_at: 0.7,
        finish_only_at: config.limits.pauseAtBudgetRatio,
        hard_stop_at: 1,
      },
      run: run.id,
      usage_missing: run.usage.usageMissing,
    };
    this.writeBudget(budget);
  }

  initControlFiles(): string[] {
    const created: string[] = [];
    ensureDir(this.scrumDir);
    if (!existsSync(this.statePath)) {
      this.writeState({
        schema: 1,
        phase: "INIT",
        sprint: null,
        cycle: 0,
        updated_at: nowIso(),
        stop: false,
        human_gate: null,
        notes: "Создано crew-loop init. Продукт и спринт ещё не выбраны.",
        active_run: null,
        last_run: null,
      });
      created.push(".scrum/state.json");
    }
    if (!existsSync(this.boardPath)) {
      this.writeBoard({ schema: 1, updated_at: nowIso(), tasks: [] });
      created.push(".scrum/board.json");
    }
    if (!existsSync(this.eventsPath)) {
      mkdirSync(dirname(this.eventsPath), { recursive: true });
      writeFileSync(this.eventsPath, "");
      created.push(".scrum/events.jsonl");
    }
    if (!existsSync(this.budgetPath)) {
      this.writeBudget({
        schema: 1,
        updated_at: nowIso(),
        sprint_limit_usd: null,
        sprint_limit_tokens: null,
        spent_usd: 0,
        spent_tokens: 0,
        by_role: {},
        policy: { soft_stop_at: 0.7, finish_only_at: 0.9, hard_stop_at: 1 },
      });
      created.push(".scrum/budget.json");
    }
    return created;
  }
}
