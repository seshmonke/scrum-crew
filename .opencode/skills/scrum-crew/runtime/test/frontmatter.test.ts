import test from "node:test";
import assert from "node:assert/strict";
import { parseFrontmatter } from "../src/frontmatter.ts";
import { parseBrief, parseReview } from "../src/schemas.ts";
import { validateReviewFile } from "../src/gates.ts";

const BRIEF = `---
task: "01.2"
sprint: 1
slug: "answer"
tier: T1
change: "No spec change: fixture"
owns:
  - "src/"
  - "tests/"
human_gates: []
---

# Brief
`;

const HEAD = "0123456789abcdef0123456789abcdef01234567";

const REVIEW = `---
task: "01.2"
verdict: REQUEST_CHANGES
pr: 12
round: 2
reviewer: "scrum-reviewer"
head: "${HEAD}"
blocking:
  - severity: P1
    file: src/a.ts:10
    finding: "Missing authz check"
  - severity: P2
    file: tests/a.test.ts
    finding: "Test does not cover error path"
---

# Review body
`;

test("parseFrontmatter supports maps, lists, nested list maps and quoted scalars", () => {
  const parsed = parseFrontmatter(REVIEW);
  assert.equal(parsed.data.task, "01.2");
  assert.equal(parsed.data.verdict, "REQUEST_CHANGES");
  assert.equal(parsed.data.pr, 12);
  const blocking = parsed.data.blocking as Record<string, unknown>[];
  assert.equal(blocking.length, 2);
  assert.equal(blocking[0]?.severity, "P1");
  assert.equal(blocking[0]?.file, "src/a.ts:10");
  assert.match(parsed.body, /Review body/);
});

test("parseFrontmatter handles CRLF, comments, booleans, null and inline arrays", () => {
  const parsed = parseFrontmatter("---\r\na: true # yes\r\nb: null\r\nc: [x, \"y\", 2]\r\n---\r\nbody\r\n");
  assert.equal(parsed.data.a, true);
  assert.equal(parsed.data.b, null);
  assert.deepEqual(parsed.data.c, ["x", "y", 2]);
  assert.equal(parseFrontmatter("plain text").raw, "");
  assert.throws(() => parseFrontmatter("---\na: 1\n"), /not closed/);
  assert.throws(() => parseFrontmatter("---\na: 1\na: 2\n---\n"), /duplicate/);
  assert.throws(() => parseFrontmatter("---\na:\n\tb: 1\n---\n"), /tabs/);
});

test("parseBrief validates the machine contract", () => {
  const brief = parseBrief(BRIEF);
  assert.equal(brief.task, "01.2");
  assert.equal(brief.sprint, 1);
  assert.equal(brief.tier, "T1");
  assert.equal(brief.change, "No spec change: fixture");
  assert.deepEqual(brief.owns, ["src/", "tests/"]);
  assert.deepEqual(brief.human_gates, []);
  assert.throws(() => parseBrief(BRIEF.replace("tier: T1", "tier: T9")), /tier/);
  assert.throws(() => parseBrief(BRIEF.replace('slug: "answer"', 'slug: "Bad Slug"')), /slug/);
  assert.throws(() => parseBrief(BRIEF.replace('change: "No spec change: fixture"', 'change: "free text"')), /change/);
  assert.throws(
    () => parseBrief(BRIEF.replace('owns:\n  - "src/"\n  - "tests/"', "owns: []")),
    /owns/,
  );
  assert.throws(() => parseBrief("# no frontmatter"), /task/);
});

test("parseReview accepts valid APPROVE and REQUEST_CHANGES artifacts", () => {
  const changes = parseReview(REVIEW);
  assert.equal(changes.meta.verdict, "REQUEST_CHANGES");
  assert.equal(changes.meta.pr, 12);
  assert.equal(changes.meta.round, 2);
  assert.equal(changes.meta.head, HEAD);
  assert.equal(changes.meta.blocking.length, 2);
  const approve = parseReview(
    REVIEW.replace("REQUEST_CHANGES", "APPROVE").replace(/blocking:[\s\S]*?\n---/, "blocking: []\n---"),
  );
  assert.equal(approve.meta.verdict, "APPROVE");
  assert.deepEqual(approve.meta.blocking, []);
});

test("parseReview rejects contradictory or malformed verdicts", () => {
  assert.throws(
    () => parseReview(REVIEW.replace(/blocking:[\s\S]*?\n---/, "blocking: []\n---")),
    /REQUEST_CHANGES requires/,
  );
  assert.throws(
    () => parseReview(REVIEW.replace("REQUEST_CHANGES", "APPROVE")),
    /APPROVE requires an empty blocking list/,
  );
  assert.throws(
    () => parseReview(REVIEW.replace("severity: P1", "severity: P3")),
    /P3 findings cannot be blocking/,
  );
  assert.throws(
    () => parseReview(REVIEW.replace("pr: 12", "pr: 0")),
    /pr must be/,
  );
  assert.throws(
    () => parseReview(REVIEW.replace("round: 2", "round: 0")),
    /round must be/,
  );
  assert.throws(
    () => parseReview(REVIEW.replace("reviewer: \"scrum-reviewer\"", "reviewer: \"\"")),
    /reviewer/,
  );
  assert.throws(
    () => parseReview(REVIEW.replace("reviewer: \"scrum-reviewer\"", "reviewer: \"x\"\nextra: 1")),
    /unknown key/,
  );
  const many = [1, 2, 3, 4]
    .map((n) => `  - severity: P1\n    file: f${n}.ts\n    finding: "f${n}"`)
    .join("\n");
  assert.throws(
    () => parseReview(REVIEW.replace(/blocking:[\s\S]*?\n---/, `blocking:\n${many}\n---`)),
    /at most 3/,
  );
});

test("parseReview accepts legacy review without head but rejects short or malformed head", () => {
  const legacy = REVIEW.replace(`head: "${HEAD}"\n`, "");
  assert.equal(parseReview(legacy).meta.head, null);
  assert.throws(
    () => parseReview(REVIEW.replace(HEAD, "0123456789ab")),
    /full 40-character git SHA/,
  );
  assert.throws(
    () => parseReview(REVIEW.replace(HEAD, "z".repeat(40))),
    /full 40-character git SHA/,
  );
  assert.throws(
    () => parseReview(REVIEW.replace(`head: "${HEAD}"`, "head: null")),
    /full 40-character git SHA/,
  );
});

test("validateReviewFile checks task, round, reviewer, PR and exact head", () => {
  const source = REVIEW;
  const expected = { task: "01.2", round: 2, reviewer: "scrum-reviewer", pr: 12, head: HEAD };
  assert.equal(validateReviewFile(source, expected).verdict, "REQUEST_CHANGES");
  assert.equal(
    validateReviewFile(source, { task: "01.2", round: 2, reviewer: "scrum-reviewer", pr: null }).round,
    2,
  );
  assert.throws(
    () => validateReviewFile(source, { ...expected, head: "f".repeat(40) }),
    /head .* !=/,
  );
  const legacy = REVIEW.replace(`head: "${HEAD}"\n`, "");
  assert.throws(
    () => validateReviewFile(legacy, expected),
    /head is missing/,
  );
  assert.throws(
    () => validateReviewFile(source, { task: "01.3", round: 2, reviewer: "scrum-reviewer" }),
    /task/,
  );
  assert.throws(
    () => validateReviewFile(source, { task: "01.2", round: 1, reviewer: "scrum-reviewer" }),
    /round/,
  );
  assert.throws(
    () => validateReviewFile(source, { task: "01.2", round: 2, reviewer: "other" }),
    /reviewer/,
  );
  assert.throws(
    () => validateReviewFile(source, { task: "01.2", round: 2, reviewer: "scrum-reviewer", pr: 13 }),
    /pr/,
  );
});
