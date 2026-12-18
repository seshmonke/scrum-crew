import { completeLines } from "./tail.ts";

export type ToolKind =
  | "read"
  | "edit"
  | "write"
  | "command"
  | "search"
  | "list"
  | "fetch"
  | "web"
  | "task"
  | "plan"
  | "other";

export interface ToolActivity {
  ts: string;
  kind: ToolKind;
  tool: string;
  label: string;
  target: string;
  ok: boolean;
}

export interface ActivitySummary {
  available: boolean;
  current: ToolActivity | null;
  recent: ToolActivity[];
}

export interface ActivityOptions {
  worktree?: string | null;
  root?: string | null;
  fallbackIso?: string;
}

function truncateChars(value: string, maxLength: number): string {
  const chars = Array.from(value);
  if (chars.length <= maxLength) return value;
  if (maxLength <= 1) return chars.slice(0, Math.max(0, maxLength)).join("");
  return `${chars.slice(0, maxLength - 1).join("").trimEnd()}…`;
}

function cleanText(value: string): string {
  return value
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function sanitizeLine(value: string, maxLength: number): string {
  return truncateChars(cleanText(value), maxLength);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function basenameForDisplay(value: string): string {
  const trimmed = value.replace(/[\\/]+$/, "");
  const index = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return index >= 0 ? trimmed.slice(index + 1) : trimmed;
}

export function redactText(value: string, options: ActivityOptions & { maxLength?: number } = {}): string {
  let text = cleanText(value);
  const maxLength = options.maxLength ?? 240;
  for (const [base, placeholder] of [
    [options.worktree, "<worktree>"],
    [options.root, "<project>"],
  ] as const) {
    if (!base) continue;
    const normalized = base.trim().replace(/\\/g, "/").replace(/\/+$/, "");
    if (!normalized) continue;
    for (const variant of new Set([normalized, normalized.replace(/\//g, "\\")])) {
      if (!variant) continue;
      text = text.replace(new RegExp(escapeRegExp(variant), "g"), placeholder);
    }
  }
  // Remaining absolute POSIX paths (not URL segments: those are preceded by ":" or "/").
  text = text.replace(/(?<![A-Za-z0-9._:/\\-])\/(?:[A-Za-z0-9._@+-]+\/)+[A-Za-z0-9._@+-]+/g, (match) => {
    return `…/${basenameForDisplay(match)}`;
  });
  text = text.replace(/(?<![A-Za-z0-9_])([A-Za-z]:\\(?:[^\\\s"'`]+\\)*[^\\\s"'`]+)/g, (match) => {
    return `…/${basenameForDisplay(match)}`;
  });
  // Credentials in URLs, bearer tokens and secret-looking KEY=value pairs.
  text = text.replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^/\s@]+@/gi, "$1***@");
  text = text.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, "$1***");
  text = text.replace(
    /\b([A-Za-z0-9_]*(?:token|secret|password|passwd|api[_-]?key|access[_-]?key)[A-Za-z0-9_]*)=([^\s,;]+)/gi,
    "$1=***",
  );
  return truncateChars(cleanText(text), maxLength);
}

export function agentLogName(key: string): string {
  return key.replace(/[^A-Za-z0-9._-]/g, "-");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pickString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value;
  }
  return "";
}

function sanitizeToolName(value: string): string {
  return sanitizeLine(value, 64)
    .toLowerCase()
    .replace(/[^a-z0-9_.:-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32);
}

function basenameAny(value: string): string {
  const trimmed = value.replace(/\/+$/, "");
  const index = trimmed.lastIndexOf("/");
  return index >= 0 ? trimmed.slice(index + 1) : trimmed;
}

function trimTail(value: string, maxLength: number): string {
  const chars = Array.from(value);
  if (chars.length <= maxLength) return value;
  return `…${chars.slice(chars.length - (maxLength - 1)).join("")}`;
}

function displayPath(raw: string, options: ActivityOptions): string {
  let value = raw.trim().replace(/\\/g, "/");
  if (!value) return "";
  for (const base of [options.worktree, options.root]) {
    if (!base) continue;
    const normalized = base.trim().replace(/\\/g, "/").replace(/\/+$/, "");
    if (!normalized) continue;
    if (value === normalized) {
      value = "";
      break;
    }
    if (value.startsWith(`${normalized}/`)) {
      value = value.slice(normalized.length + 1);
      break;
    }
  }
  if (value.startsWith("./")) value = value.slice(2);
  const absolute = value.startsWith("/") || /^[A-Za-z]:\//.test(value);
  if (absolute) {
    const worktreeMatch = /\/\.worktrees\/[^/]+\/(.+)$/.exec(value);
    const scrumMatch = /(?:^|\/)(\.scrum\/.+)$/.exec(value);
    if (worktreeMatch?.[1]) value = worktreeMatch[1];
    else if (scrumMatch?.[1]) value = scrumMatch[1];
    else value = basenameAny(value);
  } else if (value.split("/").includes("..")) {
    value = basenameAny(value);
  }
  const clean = sanitizeLine(value, 500);
  return trimTail(clean, 64);
}

function isSecretToken(token: string): boolean {
  if (token.includes("=")) return true;
  if (/(?:^|[^a-z])(?:token|secret|password|passwd|api[_-]?key|authorization|bearer|access[_-]?key)(?:[^a-z]|$)/i.test(token)) {
    return true;
  }
  return /:\/\/[^/\s]*@/.test(token);
}

function normalizeCommandToken(token: string, options: ActivityOptions): string {
  let value = token;
  if (value.startsWith("file://")) value = value.slice(7);
  const absolute = value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value);
  const bases = [options.worktree, options.root].filter((base): base is string => Boolean(base));
  const normalizedValue = value.replace(/\\/g, "/");
  const underBase = bases.some((base) => {
    const normalizedBase = base.trim().replace(/\\/g, "/").replace(/\/+$/, "");
    return normalizedBase !== "" && (normalizedValue === normalizedBase || normalizedValue.startsWith(`${normalizedBase}/`));
  });
  if (!absolute && !underBase) return token;
  return displayPath(value, options) || ".";
}

function safeCommandLabel(raw: string, options: ActivityOptions = {}): string {
  const clean = sanitizeLine(raw, 400);
  if (!clean) return "";
  const firstSimple = clean.split(/\s*(?:&&|\|\||;|\|)\s*/)[0] ?? "";
  const tokens = firstSimple.split(/\s+/).filter(Boolean);
  while (tokens.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0] ?? "")) tokens.shift();
  const picked: string[] = [];
  for (const rawToken of tokens) {
    if (picked.length > 0 && rawToken.startsWith("-")) break;
    let token = rawToken.replace(/^["']+|["']+$/g, "");
    token = normalizeCommandToken(token, options);
    if (isSecretToken(token)) token = "***";
    picked.push(truncateChars(token, 24));
    if (picked.length >= 3) break;
  }
  return sanitizeLine(picked.join(" "), 64);
}

function hostOf(raw: string): string {
  if (!raw.trim()) return "";
  try {
    return sanitizeLine(new URL(raw).hostname, 48);
  } catch {
    try {
      return sanitizeLine(new URL(`https://${raw}`).hostname, 48);
    } catch {
      return "";
    }
  }
}

function eventTimestamp(event: Record<string, unknown>, fallbackIso: string | undefined): string {
  const raw = event.timestamp;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const ms = raw < 100_000_000_000 ? raw * 1000 : raw;
    const date = new Date(ms);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  if (fallbackIso) {
    const date = new Date(fallbackIso);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
    return fallbackIso;
  }
  return new Date().toISOString();
}

function mapTool(
  tool: string,
  input: Record<string, unknown>,
  options: ActivityOptions,
): { kind: ToolKind; label: string; target: string } {
  const filePath = pickString(input.filePath, input.path, input.file, input.target);
  switch (tool) {
    case "read":
      return { kind: "read", label: "читает", target: displayPath(filePath, options) };
    case "edit":
    case "patch":
    case "apply_patch":
    case "multiedit":
      return { kind: "edit", label: "правит", target: displayPath(filePath, options) };
    case "write":
      return { kind: "write", label: "создаёт", target: displayPath(filePath, options) };
    case "bash":
    case "shell":
    case "terminal": {
      const command = pickString(input.command, input.cmd);
      return { kind: "command", label: "запускает", target: safeCommandLabel(command, options) };
    }
    case "grep": {
      const pattern = pickString(input.pattern, input.query);
      const dir = displayPath(pickString(input.path, input.include), options);
      const quoted = pattern ? `«${sanitizeLine(pattern, 28)}»` : "";
      const target = [quoted, dir ? `${quoted ? "в " : ""}${dir}` : ""].filter(Boolean).join(" ");
      return { kind: "search", label: "ищет", target: sanitizeLine(target, 64) };
    }
    case "glob":
    case "list":
    case "ls":
    case "find": {
      const pattern = sanitizeLine(pickString(input.pattern, input.query), 32);
      const dir = displayPath(pickString(input.path, input.directory), options);
      const target = [pattern, dir].filter(Boolean).join(" в ");
      return { kind: "list", label: "смотрит файлы", target: sanitizeLine(target, 64) };
    }
    case "webfetch": {
      const host = hostOf(pickString(input.url));
      return { kind: "fetch", label: "открывает", target: host || "сайт" };
    }
    case "websearch": {
      const query = sanitizeLine(pickString(input.query), 48);
      return { kind: "web", label: "ищет в интернете", target: query };
    }
    case "todowrite":
      return { kind: "plan", label: "обновляет план", target: "" };
    case "todoread":
      return { kind: "plan", label: "смотрит план", target: "" };
    case "task": {
      const description = sanitizeLine(pickString(input.description, input.subagent_type, input.prompt), 48);
      return { kind: "task", label: "передаёт подзадачу", target: description };
    }
    default:
      return { kind: "other", label: "использует", target: tool };
  }
}

export function normalizeToolEvent(line: string, options: ActivityOptions = {}): ToolActivity | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.type !== "tool_use") return null;
  const part = isRecord(parsed.part) ? parsed.part : null;
  if (!part) return null;
  const rawTool = pickString(part.tool, parsed.tool);
  const tool = sanitizeToolName(rawTool);
  if (!tool) return null;
  const state = isRecord(part.state) ? part.state : {};
  const input = isRecord(state.input) ? state.input : {};
  const status = typeof state.status === "string" ? state.status : "";
  const mapped = mapTool(tool, input, options);
  return {
    ts: eventTimestamp(parsed, options.fallbackIso),
    kind: mapped.kind,
    tool,
    label: mapped.label,
    target: mapped.target,
    ok: status !== "error" && status !== "failed",
  };
}

export function summarizeActivity(text: string, fallbackIso: string, options: ActivityOptions = {}): ActivitySummary {
  const activities: ToolActivity[] = [];
  for (const line of completeLines(text)) {
    if (!line.trim()) continue;
    const activity = normalizeToolEvent(line, { ...options, fallbackIso });
    if (!activity) continue;
    activities.push(activity);
    if (activities.length > 5) activities.shift();
  }
  return {
    available: activities.length > 0,
    current: activities.at(-1) ?? null,
    recent: activities,
  };
}
