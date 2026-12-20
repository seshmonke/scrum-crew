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

function roleCardPath(role: RoleSlug): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, `../../references/roles/${role}.md`);
}

export function loadRoleCard(role: string): string {
  if (!isKnownRole(role)) return "";
  const path = roleCardPath(role);
  if (!existsSync(path)) return "";
  return readFileSync(path, "utf8").trim();
}

export function rolePrompt(role: string, skills: string[] = []): string {
  const title = roleTitle(role) ?? role;
  const cardPath = isKnownRole(role)
    ? `.opencode/skills/scrum-crew/references/roles/${role}.md`
    : ".opencode/skills/scrum-crew/references/roles.md";
  const lines = [
    `Роль: ${title} (${role}).`,
    `Карточка роли: ${cardPath}.`,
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
