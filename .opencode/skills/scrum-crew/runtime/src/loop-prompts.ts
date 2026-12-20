import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LoopContext } from "./loop-context.ts";
import { event, freezeActiveTime, persist, updateTask } from "./loop-support.ts";
import { sanitizeLocalPaths } from "./public-rules.ts";
import { parseReview } from "./schemas.ts";
import { rolePrompt } from "./roles.ts";
import { atomicWriteFileSync, padSprint, readTextIfExists, toPosix } from "./util.ts";

export function promptHeader(ctx: LoopContext): string {
  const taskId = ctx.run.taskId ?? "";
  const taskDir = `.scrum/sprints/${padSprint(ctx.run.sprint)}/tasks/${taskId}`;
  const roleHeading = ctx.brief?.role ? rolePrompt(ctx.brief.role, ctx.brief.skills ?? []) : "";
  return [
    `Ты работаешь в git worktree: ${ctx.run.worktree}`,
    `Задача: ${taskId}. Tier: ${ctx.brief?.tier}. Change: ${ctx.brief?.change}.`,
    ...(roleHeading ? ["", roleHeading] : []),
    `Прочитай AGENTS.md, .scrum/README.md и ${taskDir}/brief.md.`,
    `Разрешённые пути (owns): ${(ctx.brief?.owns ?? []).join(", ")}.`,
    `Артефакты пиши в ${taskDir}/: report.md, handoff.md, evidence/.`,
    "Тестовые данные: только вымышленные; телефон собирай из частей/helper, не пиши полный 11-значный номер даже в комментариях/примерах/регулярках (check:public); email только example.com/example.org.",
    "Не пиши state/board/events/budget/README/reviews/questions, не делай push/merge/PR, не меняй чужие файлы.",
  ].join("\n");
}

export function workerPrompt(ctx: LoopContext, mode: "WORKING" | "FIXING"): string {
  const parts = [promptHeader(ctx)];
  parts.push("");
  parts.push("Выполни задачу по brief: RED → GREEN → REFACTOR, тесты и evidence. В конце оставь report.md, handoff.md и непустой evidence/.");
  if (ctx.run.lastError) {
    parts.push("");
    parts.push(`Предыдущая ошибка/причина исправления: ${ctx.run.lastError}`);
  }
  if (ctx.run.phase === "FIXING") {
    const reviewFiles = [
      ctx.store.reviewPath(ctx.run.sprint, ctx.run.taskId ?? "", ctx.run.reviewRound, false),
      ctx.store.reviewPath(ctx.run.sprint, ctx.run.taskId ?? "", ctx.run.reviewRound, true),
    ];
    for (const file of reviewFiles) {
      if (!existsSync(file)) continue;
      try {
        const { meta } = parseReview(readFileSync(file, "utf8"));
        if (meta.verdict === "REQUEST_CHANGES") {
          parts.push("");
          parts.push(`Блокирующие находки ревью (${toPosix(file)}):`);
          for (const finding of meta.blocking) {
            parts.push(`- ${finding.severity} ${finding.file}: ${finding.finding}`);
          }
        }
      } catch {
        // invalid review artifacts are handled before FIXING
      }
    }
    if (ctx.run.worktree) {
      const evidencePath = join(
        ctx.store.worktreeTaskDir(ctx.run.worktree, ctx.run.sprint, ctx.run.taskId ?? ""),
        "evidence",
        `verify-${ctx.run.attempt}.txt`,
      );
      const evidence = readTextIfExists(evidencePath);
      if (evidence) {
        parts.push("");
        parts.push("Последний verify:");
        parts.push(evidence.slice(-5000));
      }
    }
  }
  if (ctx.run.resumeAfterQuestion && ctx.run.pendingAnswer) {
    parts.push("");
    parts.push(`Ответ владельца на вопрос ${ctx.run.pendingAnswer.id}:`);
    parts.push(ctx.run.pendingAnswer.answer ?? "");
  }
  parts.push("");
  parts.push("Пиши файлы только в этом worktree. Не создавай вопрос через чат: если нужен человек, создай файл question.md в папке задачи.");
  return parts.join("\n");
}

export function reviewPrompt(ctx: LoopContext, security: boolean): string {
  const taskId = ctx.run.taskId ?? "";
  const taskDir = `.scrum/sprints/${padSprint(ctx.run.sprint)}/tasks/${taskId}`;
  const agent = security
    ? ctx.config.agent.opencode.securityReviewerAgent
    : ctx.config.agent.opencode.reviewerAgent;
  const rel = security
    ? `.scrum/reviews/${padSprint(ctx.run.sprint)}-${taskId}-security-r${ctx.run.reviewRound}.md`
    : `.scrum/reviews/${padSprint(ctx.run.sprint)}-${taskId}-r${ctx.run.reviewRound}.md`;
  return [
    `Ты — ${agent}, независимый ${security ? "security/a11y-ревьюер" : "ревьюер"} задачи ${taskId}.`,
    `Рабочая папка (worktree): ${ctx.run.worktree}.`,
    "Прочитай brief.md, report.md, handoff.md, evidence/, diff относительно базового коммита и приложенный change.",
    "Не правь код и не запускай merge/push. Единственная запись — review-файл.",
    `Создай файл ${rel} со строгим YAML frontmatter и телом ревью.`,
    "Frontmatter:",
    "---",
    `task: ${JSON.stringify(taskId)}`,
    "verdict: APPROVE  # или REQUEST_CHANGES",
    "pr: null",
    `round: ${ctx.run.reviewRound}`,
    `reviewer: ${JSON.stringify(agent)}`,
    "blocking: []  # при REQUEST_CHANGES: 1–3 записи вида '- severity: P1 / file: path:line / finding: text'",
    "---",
    "Правила: APPROVE requires empty blocking. REQUEST_CHANGES requires 1–3 blocking findings severity P0–P2. P3 не блокирует.",
    `Tier задачи: ${ctx.brief?.tier}. Проверь AC, RED-evidence, drift, отсутствие ослабления тестов и секретов.`,
    `Пути: ${taskDir}/brief.md, ${taskDir}/report.md, ${taskDir}/evidence/.`,
  ].join("\n");
}

export async function checkTaskQuestion(ctx: LoopContext): Promise<boolean> {
  if (!ctx.run.worktree || !ctx.run.taskId) return false;
  const taskDir = ctx.store.worktreeTaskDir(ctx.run.worktree, ctx.run.sprint, ctx.run.taskId);
  const questionFile = join(taskDir, "question.md");
  if (!existsSync(questionFile)) return false;
  const content = sanitizeLocalPaths(readFileSync(questionFile, "utf8").trim(), [
    ctx.run.worktree,
    ctx.root,
    tmpdir(),
  ]);
  if (content === "") return false;
  const questionsDir = join(ctx.store.scrumDir, "questions");
  const existing = existsSync(questionsDir)
    ? readdirSync(questionsDir).filter((name) => /^\d+\.md$/.test(name))
    : [];
  const max = existing.reduce((acc, name) => Math.max(acc, Number.parseInt(name, 10)), 0);
  const id = String(max + 1).padStart(2, "0");
  const body = [
    "# Вопрос " + id,
    "",
    `> Run: ${ctx.run.id} · Task: ${ctx.run.taskId} · Sprint: ${padSprint(ctx.run.sprint)} · Tier: ${ctx.brief?.tier}`,
    "",
    content,
    "",
    "## Ответ",
    "",
    "<!-- crew-loop:answer -->",
    "",
  ].join("\n");
  atomicWriteFileSync(ctx.store.questionPath(id), body);
  rmSync(questionFile, { force: true });
  updateTask(ctx, ctx.run.taskId, { question: `.scrum/questions/${id}.md` });
  ctx.store.checkpointTask(ctx.run.id, ctx.run.taskId, taskDir);
  event(ctx, "question_asked", { questionId: id, artifact: `.scrum/questions/${id}.md` });
  freezeActiveTime(ctx.run);
  ctx.run.status = "paused";
  ctx.run.pause = { reason: "question", questionId: id, taskId: ctx.run.taskId };
  ctx.run.currentStep = null;
  event(ctx, "paused", { reason: "question", questionId: id });
  persist(ctx);
  return true;
}
