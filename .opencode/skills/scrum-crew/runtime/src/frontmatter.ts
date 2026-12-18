type YamlValue = string | number | boolean | null | YamlValue[] | { [key: string]: YamlValue };

export interface ParsedFrontmatter {
  data: Record<string, YamlValue>;
  body: string;
  raw: string;
}

function stripInlineComment(value: string): string {
  let quote: string | null = null;
  for (let i = 0; i < value.length; i += 1) {
    const char = value[i] ?? "";
    if (quote) {
      if (char === "\\" && quote === '"') i += 1;
      else if (char === quote) quote = null;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === "#" && i > 0 && /\s/.test(value[i - 1] ?? "")) {
      return value.slice(0, i).trimEnd();
    }
  }
  return value.trimEnd();
}

function splitInline(value: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote: string | null = null;
  let depth = 0;
  for (let i = 0; i < value.length; i += 1) {
    const char = value[i] ?? "";
    if (quote) {
      current += char;
      if (char === "\\" && quote === '"' && i + 1 < value.length) {
        current += value[i + 1] ?? "";
        i += 1;
      } else if (char === quote) {
        quote = null;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
    } else if (char === "[" || char === "{") {
      depth += 1;
      current += char;
    } else if (char === "]" || char === "}") {
      depth -= 1;
      current += char;
    } else if (char === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  if (quote) throw new Error("unterminated quote in YAML frontmatter");
  if (current.trim() !== "") parts.push(current.trim());
  return parts;
}

function parseScalar(raw: string): YamlValue {
  const value = stripInlineComment(raw).trim();
  if (value === "" || value === "null" || value === "~") return null;
  if (value === "true") return true;
  if (value === "false") return false;
  if (value.startsWith('"')) {
    if (!value.endsWith('"') || value.length < 2) throw new Error(`invalid quoted scalar: ${value}`);
    return JSON.parse(value) as string;
  }
  if (value.startsWith("'")) {
    if (!value.endsWith("'") || value.length < 2) throw new Error(`invalid quoted scalar: ${value}`);
    return value.slice(1, -1).replaceAll("''", "'");
  }
  if (value.startsWith("[") && value.endsWith("]")) {
    const inner = value.slice(1, -1).trim();
    if (inner === "") return [];
    return splitInline(inner).map((part) => parseScalar(part));
  }
  if (/^-?\d+$/.test(value)) return Number.parseInt(value, 10);
  if (/^-?\d+\.\d+$/.test(value)) return Number.parseFloat(value);
  return value;
}

interface Line {
  indent: number;
  text: string;
}

function tokenize(source: string): Line[] {
  const lines: Line[] = [];
  for (const rawLine of source.split(/\r?\n/)) {
    if (rawLine.trim() === "" || rawLine.trim().startsWith("#")) continue;
    const indentMatch = /^( *)/.exec(rawLine);
    const indent = indentMatch?.[1]?.length ?? 0;
    if (rawLine.slice(0, indent).includes("\t") || rawLine.includes("\t")) {
      throw new Error("tabs are not supported in YAML frontmatter");
    }
    lines.push({ indent, text: rawLine.slice(indent).trimEnd() });
  }
  return lines;
}

function parseKeyValue(text: string): [string, string] {
  const colon = text.indexOf(":");
  if (colon <= 0) throw new Error(`expected key: value, got: ${text}`);
  const key = text.slice(0, colon).trim();
  if (!/^[A-Za-z0-9_.-]+$/.test(key)) throw new Error(`invalid YAML key: ${key}`);
  return [key, text.slice(colon + 1).trim()];
}

function parseBlock(lines: Line[], start: number, indent: number): [YamlValue, number] {
  const first = lines[start];
  if (!first) return [null, start];
  if (first.text.startsWith("- ") || first.text === "-") {
    return parseList(lines, start, indent);
  }
  return parseMap(lines, start, indent);
}

function parseMap(lines: Line[], start: number, indent: number): [Record<string, YamlValue>, number] {
  const result: Record<string, YamlValue> = {};
  let index = start;
  while (index < lines.length) {
    const line = lines[index];
    if (!line) break;
    if (line.indent < indent) break;
    if (line.indent > indent) throw new Error(`unexpected indentation near: ${line.text}`);
    if (line.text.startsWith("- ")) break;
    const [key, rest] = parseKeyValue(line.text);
    if (Object.hasOwn(result, key)) throw new Error(`duplicate YAML key: ${key}`);
    index += 1;
    if (rest !== "") {
      result[key] = parseScalar(rest);
      continue;
    }
    const next = lines[index];
    if (!next || next.indent <= indent) {
      result[key] = null;
      continue;
    }
    const [value, nextIndex] = parseBlock(lines, index, next.indent);
    result[key] = value;
    index = nextIndex;
  }
  return [result, index];
}

function parseList(lines: Line[], start: number, indent: number): [YamlValue[], number] {
  const result: YamlValue[] = [];
  let index = start;
  while (index < lines.length) {
    const line = lines[index];
    if (!line) break;
    if (line.indent < indent) break;
    if (line.indent > indent) throw new Error(`unexpected indentation near: ${line.text}`);
    if (!(line.text.startsWith("- ") || line.text === "-")) break;
    const rest = line.text === "-" ? "" : line.text.slice(2).trim();
    index += 1;
    if (rest === "") {
      const next = lines[index];
      if (!next || next.indent <= indent) {
        result.push(null);
      } else {
        const [value, nextIndex] = parseBlock(lines, index, next.indent);
        result.push(value);
        index = nextIndex;
      }
      continue;
    }
    if (rest.includes(":") && !rest.startsWith('"') && !rest.startsWith("'")) {
      const [key, valueRest] = parseKeyValue(rest);
      const item: Record<string, YamlValue> = {};
      if (valueRest !== "") {
        item[key] = parseScalar(valueRest);
      } else {
        const next = lines[index];
        if (next && next.indent > indent) {
          const [value, nextIndex] = parseBlock(lines, index, next.indent);
          item[key] = value;
          index = nextIndex;
        } else {
          item[key] = null;
        }
      }
      const next = lines[index];
      if (next && next.indent > indent) {
        const [continuation, nextIndex] = parseMap(lines, index, next.indent);
        for (const [extraKey, extraValue] of Object.entries(continuation)) {
          if (Object.hasOwn(item, extraKey)) throw new Error(`duplicate YAML key: ${extraKey}`);
          item[extraKey] = extraValue;
        }
        index = nextIndex;
      }
      result.push(item);
    } else {
      result.push(parseScalar(rest));
    }
  }
  return [result, index];
}

export function parseFrontmatter(source: string): ParsedFrontmatter {
  const text = source.replace(/^\uFEFF/, "");
  if (!text.startsWith("---\n") && !text.startsWith("---\r\n")) {
    return { data: {}, body: text, raw: "" };
  }
  const lines = text.split(/\r?\n/);
  let end = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i] === "---") {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error("frontmatter is not closed with ---");
  const raw = lines.slice(1, end).join("\n");
  const body = lines.slice(end + 1).join("\n");
  const parsedLines = tokenize(raw);
  if (parsedLines.length === 0) return { data: {}, body, raw };
  const first = parsedLines[0];
  if (!first || first.indent !== 0) throw new Error("frontmatter must start at column 0");
  const [value, nextIndex] = parseMap(parsedLines, 0, 0);
  if (nextIndex !== parsedLines.length) throw new Error("could not parse all frontmatter lines");
  return { data: value as Record<string, YamlValue>, body, raw };
}
