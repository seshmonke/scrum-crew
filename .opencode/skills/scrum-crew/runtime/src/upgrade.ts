import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

export interface UpgradeGoldenCheck {
  file: string;
  contains?: string[];
  notContains?: string[];
}

export interface UpgradeGolden {
  schema: 1;
  checks: UpgradeGoldenCheck[];
}

export interface UpgradeCheckResult {
  ok: boolean;
  errors: string[];
  checked: number;
}

export const DEFAULT_UPGRADE_GOLDEN_PATH = ".scrum/upgrade-golden.json";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function validateUpgradeGolden(rootInput: string, goldenPath = DEFAULT_UPGRADE_GOLDEN_PATH): UpgradeCheckResult {
  const root = resolve(rootInput);
  const absoluteGolden = resolve(root, goldenPath);
  if (absoluteGolden !== root && !absoluteGolden.startsWith(root + sep)) {
    return { ok: false, errors: [`golden path escapes repository: ${goldenPath}`], checked: 0 };
  }
  if (!existsSync(absoluteGolden)) {
    return { ok: false, errors: [`golden file not found: ${goldenPath}`], checked: 0 };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(absoluteGolden, "utf8"));
  } catch (error) {
    return {
      ok: false,
      errors: [`cannot parse golden file ${goldenPath}: ${error instanceof Error ? error.message : String(error)}`],
      checked: 0,
    };
  }
  if (!isRecord(parsed) || parsed.schema !== 1 || !Array.isArray(parsed.checks)) {
    return { ok: false, errors: [`${goldenPath}: expected { schema: 1, checks: [...] }`], checked: 0 };
  }
  const errors: string[] = [];
  let checked = 0;
  parsed.checks.forEach((raw, index) => {
    const prefix = `${goldenPath}: checks[${index}]`;
    if (!isRecord(raw) || typeof raw.file !== "string" || raw.file.trim() === "") {
      errors.push(`${prefix}.file must be a non-empty relative path`);
      return;
    }
    if (isAbsolute(raw.file)) {
      errors.push(`${prefix}.file must be relative: ${raw.file}`);
      return;
    }
    const target = resolve(root, raw.file);
    if (target !== root && !target.startsWith(root + sep)) {
      errors.push(`${prefix}.file escapes repository: ${raw.file}`);
      return;
    }
    const contains = raw.contains === undefined ? [] : raw.contains;
    const notContains = raw.notContains === undefined ? [] : raw.notContains;
    if (!Array.isArray(contains) || contains.some((entry) => typeof entry !== "string" || entry === "")) {
      errors.push(`${prefix}.contains must be a string array`);
      return;
    }
    if (!Array.isArray(notContains) || notContains.some((entry) => typeof entry !== "string" || entry === "")) {
      errors.push(`${prefix}.notContains must be a string array`);
      return;
    }
    if (!existsSync(target)) {
      errors.push(`${raw.file}: file is missing (project block lost?)`);
      return;
    }
    let realRoot: string;
    let realTarget: string;
    try {
      realRoot = realpathSync(root);
      realTarget = realpathSync(target);
    } catch (error) {
      errors.push(`${raw.file}: cannot resolve path: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    if (realTarget !== realRoot && !realTarget.startsWith(realRoot + sep)) {
      errors.push(`${raw.file}: resolves outside repository via symlink`);
      return;
    }
    if (!statSync(target).isFile()) {
      errors.push(`${raw.file}: expected a file, got a directory or special path`);
      return;
    }
    let text: string;
    try {
      text = readFileSync(target, "utf8");
    } catch (error) {
      errors.push(`${raw.file}: cannot read file: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    const rel = relative(root, target).split(sep).join("/");
    for (const needle of contains as string[]) {
      if (!text.includes(needle)) {
        errors.push(`${rel}: missing required project block: ${JSON.stringify(needle)}`);
      }
    }
    for (const needle of notContains as string[]) {
      if (text.includes(needle)) {
        errors.push(`${rel}: contains forbidden content: ${JSON.stringify(needle)}`);
      }
    }
    checked += 1;
  });
  if (parsed.checks.length === 0) errors.push(`${goldenPath}: checks must not be empty`);
  return { ok: errors.length === 0, errors, checked };
}
