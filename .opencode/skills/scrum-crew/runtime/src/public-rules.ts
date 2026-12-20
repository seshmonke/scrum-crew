export interface PublicViolation {
  line: number;
  label: string;
}

export interface PublicContentRule {
  label: string;
  pattern: RegExp;
  replacement: string;
}

export const FORBIDDEN_PATH_PATTERNS: RegExp[] = [
  /(^|\/)\.env($|\.)(?!example$)/,
  /(^|\/)(id_rsa|id_ed25519|kubeconfig)(\.|$)/,
  /\.(pem|key|p12|pfx|jks|keystore|sqlite|sqlite3|db|dump|bak|backup|har)$/i,
  /(^|\/)(secrets|\.secrets|\.aws|\.gcp|\.azure|dumps|backups|docs\/private|docs\/finance|notes|research|\.scrum\/questions|\.scrum\/private)(\/|$)/,
];

export const SKIP_CONTENT_FILES = new Set(["pnpm-lock.yaml"]);

export const ALLOWED_EMAIL_DOMAINS = new Set([
  "example.com",
  "example.org",
  "users.noreply.github.com",
]);

const PRIVATE_KEY_HEADER = /-----BEGIN (?:(?:RSA|EC|OPENSSH|DSA|ENCRYPTED) )?PRIVATE KEY-----/;
const PRIVATE_KEY_BLOCK =
  /-----BEGIN (?:(?:RSA|EC|OPENSSH|DSA|ENCRYPTED) )?PRIVATE KEY-----[\s\S]*?-----END (?:(?:RSA|EC|OPENSSH|DSA|ENCRYPTED) )?PRIVATE KEY-----/g;

export const CONTENT_RULES: PublicContentRule[] = [
  {
    label: "private key",
    pattern: PRIVATE_KEY_HEADER,
    replacement: "<secret>",
  },
  {
    label: "GitHub token",
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/,
    replacement: "<secret>",
  },
  { label: "AWS access key", pattern: /\bAKIA[0-9A-Z]{16}\b/, replacement: "<secret>" },
  {
    label: "Slack token",
    pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
    replacement: "<secret>",
  },
  {
    label: "Google API key",
    pattern: /\bAIza[0-9A-Za-z_-]{30,}\b/,
    replacement: "<secret>",
  },
  {
    label: "OpenAI/DeepSeek key",
    pattern: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}\b/,
    replacement: "<secret>",
  },
  {
    label: "JWT",
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
    replacement: "<jwt>",
  },
  {
    label: "database URL with password",
    pattern: /postgres(?:ql)?:\/\/[^:\s/]+:[^@\s]+@(?!localhost|127\.0\.0\.1|db[:/])[^\s"'`)]*/,
    replacement: "<database-url>",
  },
  {
    label: "absolute local path",
    pattern:
      /(\/home\/[A-Za-z0-9._-]+\/|\/Users\/[A-Za-z0-9._-]+\/|\/tmp\/|\/var\/tmp\/|\/root\/|[A-Za-z]:[\\/](?:Users|Documents and Settings)[\\/][^\\/\s]+\\)/,
    replacement: "<path>",
  },
  {
    label: "real-looking phone",
    pattern: /(?<!\d)(?:\+7|8)[\s-]?\(?\d{3}\)?[\s-]?\d{3}[\s-]?\d{2}[\s-]?\d{2}(?!\d)/,
    replacement: "<phone>",
  },
  {
    label: "email",
    pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/,
    replacement: "<email>",
  },
];

export function isForbiddenPublicPath(path: string): boolean {
  const normalized = path.replace(/\\/g, "/");
  return FORBIDDEN_PATH_PATTERNS.some((pattern) => pattern.test(normalized));
}

function globalPattern(pattern: RegExp): RegExp {
  return pattern.global ? pattern : new RegExp(pattern.source, `${pattern.flags}g`);
}

function isAllowedEmail(email: string): boolean {
  const domain = email.split("@")[1] ?? "";
  return ALLOWED_EMAIL_DOMAINS.has(domain);
}

export function findPublicViolations(text: string): PublicViolation[] {
  const violations: PublicViolation[] = [];
  const blockRegex = new RegExp(PRIVATE_KEY_BLOCK.source, "g");
  let blockMatch: RegExpExecArray | null;
  while ((blockMatch = blockRegex.exec(text)) !== null) {
    const line = text.slice(0, blockMatch.index).split(/\r?\n/).length;
    violations.push({ line, label: "private key" });
  }
  // Blank out complete PEM blocks while preserving line numbers; a partial
  // header without footer is still caught by the line rule below.
  const withoutBlocks = text.replace(new RegExp(PRIVATE_KEY_BLOCK.source, "g"), (match) =>
    match.replace(/[^\r\n]/g, " "),
  );
  const lines = withoutBlocks.split(/\r?\n/);
  lines.forEach((line, index) => {
    for (const rule of CONTENT_RULES) {
      if (rule.label === "email") {
        const matches = line.match(globalPattern(rule.pattern)) ?? [];
        if (matches.some((match) => !isAllowedEmail(match))) {
          violations.push({ line: index + 1, label: rule.label });
        }
        continue;
      }
      if (rule.pattern.test(line)) violations.push({ line: index + 1, label: rule.label });
    }
  });
  return violations;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Runtime evidence is committed to a public repository: never let absolute
 * local paths or PII/secrets leak into tracked artifacts. Exact runtime roots
 * are replaced on path boundaries, then generic absolute home/Users/tmp
 * patterns and shared public content rules are applied.
 */
export function sanitizeLocalPaths(text: string, paths: string[]): string {
  let output = text;
  const sorted = [...new Set(paths.filter(Boolean))]
    .map((raw) => raw.replace(/\/+$/, ""))
    .filter((normalized) => normalized !== "" && normalized !== "/")
    .sort((a, b) => b.length - a.length);
  for (const normalized of sorted) {
    const pattern = new RegExp(
      `(?<![A-Za-z0-9._-])${escapeRegExp(normalized)}(?=/|$|\\r?\\n)`,
      "g",
    );
    output = output.replace(pattern, "<path>");
  }
  output = output.replace(PRIVATE_KEY_BLOCK, "<secret>");
  output = output.replace(/\/var\/tmp\//g, "<tmp>/");
  output = output.replace(/\/home\/[A-Za-z0-9._-]+\//g, "<path>/");
  output = output.replace(/\/Users\/[A-Za-z0-9._-]+\//g, "<path>/");
  output = output.replace(/\/root\//g, "<path>/");
  output = output.replace(
    /[A-Za-z]:[\\/](?:Users|Documents and Settings)[\\/][^\\/\s]+[\\/]/g,
    "<path>\\",
  );
  output = output.replace(/\/tmp\//g, "<tmp>/");
  for (const rule of CONTENT_RULES) {
    if (rule.label === "absolute local path") continue;
    if (rule.label === "email") {
      output = output.replace(globalPattern(rule.pattern), (match) =>
        isAllowedEmail(match) ? match : rule.replacement,
      );
      continue;
    }
    output = output.replace(globalPattern(rule.pattern), rule.replacement);
  }
  return output;
}
