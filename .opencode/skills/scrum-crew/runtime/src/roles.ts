import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type RoleSlug =
  | "product-owner"
  | "scrum-master"
  | "architect"
  | "fullstack"
  | "frontend"
  | "backend"
  | "data-db"
  | "qa"
  | "tester"
  | "devsecops"
  | "white-hacker"
  | "designer"
  | "copywriter"
  | "user-proxy"
  | "delivery-pm"
  | "growth-content"
  | "support-community"
  | "legal-privacy"
  | "methodology-auditor"
  | "reviewer"
  | "worker";

export const ROLE_CARDS: Record<RoleSlug, string> = {
  "product-owner": "Product Owner",
  "scrum-master": "Scrum Master",
  "architect": "Architect / Tech Lead",
  fullstack: "Fullstack / Integrator",
  frontend: "Frontend",
  backend: "Backend",
  "data-db": "Data / DB",
  qa: "QA",
  tester: "Tester",
  devsecops: "DevSecOps / SRE",
  "white-hacker": "White Hacker",
  designer: "Designer",
  copywriter: "Copywriter",
  "user-proxy": "User Proxy",
  "delivery-pm": "Delivery / PM",
  "growth-content": "Growth / Content (on-demand)",
  "support-community": "Support / Community (on-demand)",
  "legal-privacy": "Legal / Privacy (on-demand)",
  "methodology-auditor": "Methodology Auditor (on-demand)",
  reviewer: "Reviewer (subagent, read-only)",
  worker: "Worker (исполнитель задачи)",
};

export const ROLE_SLUGS = Object.keys(ROLE_CARDS) as RoleSlug[];

export function isKnownRole(role: string): role is RoleSlug {
  return Object.hasOwn(ROLE_CARDS, role);
}

export function roleTitle(role: string): string | null {
  if (!isKnownRole(role)) return null;
  return ROLE_CARDS[role];
}

function rolesFilePath(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, "../../references/roles.md");
}

export function loadRoleCard(role: string): string {
  const title = roleTitle(role);
  if (!title) return "";
  const path = rolesFilePath();
  if (!existsSync(path)) return "";
  const source = readFileSync(path, "utf8");
  const lines = source.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === `## ${title}`);
  if (start < 0) return "";
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (lines[index]?.startsWith("## ")) {
      end = index;
      break;
    }
  }
  return lines.slice(start, end).join("\n").trim();
}

export function rolePrompt(role: string, skills: string[] = []): string {
  const title = roleTitle(role) ?? role;
  const lines = [
    `Роль: ${title} (${role}).`,
    `Карточка роли: .opencode/skills/scrum-crew/references/roles.md — раздел «${title}».`,
  ];
  const card = loadRoleCard(role);
  if (card) {
    lines.push("", card);
  }
  if (skills.length > 0) {
    lines.push("", `Навыки: ${skills.join(", ")}.`);
  }
  return lines.join("\n");
}
