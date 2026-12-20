import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const uiDir = resolve(here, "../ui");

function luminance(hex: string): number {
  const channels = hex.replace("#", "").match(/../g)?.map((part) => Number.parseInt(part, 16) / 255) ?? [];
  const linear = channels.map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return 0.2126 * (linear[0] ?? 0) + 0.7152 * (linear[1] ?? 0) + 0.0722 * (linear[2] ?? 0);
}

function contrast(foreground: string, background: string): number {
  const [light, dark] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

function cssVariables(): Record<string, string> {
  const style = readFileSync(join(uiDir, "style.css"), "utf8");
  const root = /:root\s*\{([\s\S]*?)\}/.exec(style)?.[1] ?? "";
  const vars: Record<string, string> = {};
  for (const match of root.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})/g)) {
    if (match[1] && match[2]) vars[match[1]] = match[2];
  }
  return vars;
}

test("UI text and focus tokens meet WCAG AA contrast", () => {
  const vars = cssVariables();
  const backgrounds = ["paper", "panel", "paper-deep", "butter-soft", "sage-soft", "terracotta-soft", "blue-soft"]
    .map((name) => vars[name])
    .filter((value): value is string => Boolean(value));
  for (const foreground of ["ink", "muted", "butter-dark", "sage-dark", "terracotta-dark", "blue-dark"]) {
    const color = vars[foreground];
    assert.ok(color, `missing color token ${foreground}`);
    for (const background of backgrounds) {
      assert.ok(
        contrast(color, background) >= 4.5,
        `${foreground} ${color} on ${background} contrast ${contrast(color, background).toFixed(2)} < 4.5`,
      );
    }
  }
  const focus = vars.blue;
  assert.ok(focus, "missing focus color token blue");
  for (const bgName of ["paper", "panel"]) {
    const background = vars[bgName];
    assert.ok(background);
    assert.ok(contrast(focus, background) >= 3, `focus ${focus} on ${bgName} contrast < 3`);
  }
});

test("UI stylesheet never uses text smaller than 12px", () => {
  for (const file of ["style.css", "timeline.css"]) {
    const css = readFileSync(join(uiDir, file), "utf8");
    for (const match of css.matchAll(/font-size:\s*([0-9.]+)px/g)) {
      const size = Number.parseFloat(match[1] ?? "0");
      assert.ok(size >= 12, `${file} has font-size ${size}px`);
    }
  }
});

test("view tabs support Home and End keyboard navigation", () => {
  const app = readFileSync(join(uiDir, "app.js"), "utf8");
  const keydown = /for \(const tab of els\.tabs\)[\s\S]*?addEventListener\("keydown"[\s\S]*?\}\);\n\}/.exec(app)?.[0] ?? "";
  assert.match(keydown, /"Home"|Home/);
  assert.match(keydown, /"End"|End/);
});
