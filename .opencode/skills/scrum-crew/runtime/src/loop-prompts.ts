import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LoopContext } from "./loop-context.ts";
import type { ReviewScopePlan } from "./review-scope.ts";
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

export function reviewPrompt(ctx: LoopContext, security: boolean, plan: ReviewScopePlan): string {
  const taskId = ctx.run.taskId ?? "";
  const sprint = padSprint(ctx.run.sprint);
  const taskDir = `.scrum/sprints/${sprint}/tasks/${taskId}`;
  const agent = security
    ? ctx.config.agent.opencode.securityReviewerAgent
    : ctx.config.agent.opencode.reviewerAgent;
  const rel = security
    ? `.scrum/reviews/${sprint}-${taskId}-security-r${ctx.run.reviewRound}.md`
    : `.scrum/reviews/${sprint}-${taskId}-r${ctx.run.reviewRound}.md`;
  const tier = ctx.brief?.tier ?? "T1";
  const lines = [
    `Ты — ${agent}, независимый ${security ? "security/a11y-ревьюер" : "ревьюер"} задачи ${taskId}.`,
    `Рабочая папка (worktree): ${ctx.run.worktree}.`,
    `Проверяемый HEAD: ${plan.head}. Запиши этот полный 40-символьный SHA в frontmatter head.`,
    `Tier задачи: ${tier}. Change: ${ctx.brief?.change ?? "—"}.`,
    "",
    "Источники:",
    `- ${taskDir}/brief.md (AC и границы), ${taskDir}/report.md, ${taskDir}/handoff.md, ${taskDir}/evidence/`,
    "- change/spec и diff относительно базового коммита, тесты.",
    "Пересказ в report.md не доказательство: сверяй claims с файлами, diff и evidence.",
    "Если report утверждает успешный verify, а evidence показывает exit != 0 или result != PASS — это blocking-находка.",
    "",
  ];
  if (plan.scope === "delta") {
    lines.push(
      `Режим ревью: delta (раунд ${ctx.run.reviewRound}).`,
      `previousHead: ${plan.previousHead ?? "—"}; текущий head: ${plan.head}.`,
      `Прошлый review: ${plan.previousReviewPath ?? "—"} (verdict: ${plan.previousVerdict ?? "—"}).`,
      `Изменённые файлы с прошлого ревью: ${plan.changedFiles.length > 0 ? plan.changedFiles.join(", ") : "нет"}.`,
      `Статистика delta: файлов ${plan.stats?.files ?? 0}, +${plan.stats?.additions ?? 0} / -${plan.stats?.deletions ?? 0}, строк ${plan.deltaLines ?? 0}.`,
    );
    if (plan.previousFindings.length > 0) {
      lines.push("Прошлые blocking-находки (проверь каждую):");
      for (const finding of plan.previousFindings) {
        lines.push(`- ${finding.severity} ${finding.file}: ${finding.finding}`);
      }
    } else {
      lines.push("Прошлых blocking-находок нет; проверь delta на регрессии.");
    }
    lines.push(
      "Проверь закрытие каждой прошлой находки и отсутствие регрессий в delta.",
      "Не повторяй уже исправленные находки. Если находка не исправлена — сошлись на неё как на unresolved.",
      "Можно открывать любой файл контекста, если это нужно для проверки.",
      security
        ? "Обязательно перепроверь прошлые security-находки и безопасность изменённых участков: authz, деньги, PII, внешние границы; при необходимости — threat model."
        : "Проверь затронутые тесты, evidence и AC в delta.",
      "Не открывай новые blocking по неизменённому коду без новых доказательств.",
      "",
    );
  } else {
    lines.push(
      `Режим ревью: full (раунд ${ctx.run.reviewRound}).`,
      plan.fallbackReason ? `Причина полного ревью: ${plan.fallbackReason}.` : "",
      "Проверь весь diff против базового коммита, AC и спеки.",
      "",
    );
  }
  if (security) {
    lines.push(
      "Фокус security/a11y (не дублируй общий чек-лист):",
      "- authz на каждой новой ручке, IDOR/enumeration, rate limit, валидация границы;",
      "- секреты/PII в коде и логах, зависимости и supply chain;",
      "- prompt injection для LLM-функций;",
      "- клавиатура, фокус, labels, контраст, семантика;",
      "- abuse cases: чужой id, повтор, обход, отмена.",
      "Для T2 без security APPROVE ревью не принимается.",
      "",
    );
  } else {
    lines.push(
      "Проверь высокосигнальные пункты:",
      "- каждый AC имеет проверяемое доказательство;",
      tier === "T0"
        ? "- T0: ссылки, факты, корректность `No spec change` при отсутствии change и прохождение verifyT0; TDD и security-ревью не требуются."
        : "- TDD/RED-evidence: тест падал без кода (для T1/T2);",
      "- тесты и CI не ослаблены, пороги не снижены;",
      "- ownership и защищённые пути не нарушены;",
      "- drift: старые имена, будущее как текущее, обещание теста без ссылки;",
      "- секреты и PII не попали в код, логи или артефакты;",
      "- откат реалистичен, спека и код совпадают;",
      tier === "T2"
        ? "- T2: threat model, contract/property-тесты, runbook/rollback, SLO/логи — по DoD проекта."
        : tier === "T1"
          ? "- T1: стандартный чек-лист AC, RED, тестов и регрессий."
          : "",
      "",
    );
  }
  lines.push(
    "Severity-дисциплина:",
    "- P0 — активная эксплуатация, утечка, потеря данных или сломанный прод;",
    "- P1 — критическая ошибка корректности, денег, безопасности или деплоя, которую нельзя мержить;",
    "- P2 — блокирующий пробел AC, спеки, тестов, безопасности или a11y;",
    "- P3 — неблокирующее замечание, не попадает в blocking.",
    "Максимум 1–3 blocking-находки. Каждая — с file:line, конкретным сценарием отказа/доказательством и требованием к исправлению.",
    "Запрещены размытые «добавить тесты», стилевые придирки и замечания без проверяемого основания. Стиль и форматирование — линтерам и verify.",
    "APPROVE требует пустой blocking. REQUEST_CHANGES требует 1–3 находки P0–P2; P3 не блокирует.",
    "",
    "Не правь код и не запускай merge/push. Единственная запись — review-файл.",
    `Создай ${rel} со строгим YAML frontmatter:`,
    "---",
    `task: ${JSON.stringify(taskId)}`,
    "verdict: APPROVE  # или REQUEST_CHANGES",
    "pr: null",
    `round: ${ctx.run.reviewRound}`,
    `reviewer: ${JSON.stringify(agent)}`,
    `head: ${JSON.stringify(plan.head)}`,
    "blocking: []  # при REQUEST_CHANGES: '- severity: P1 / file: path:line / finding: text'",
    "---",
    "",
    "В теле обязательно выдели раздел `## Перепроверено`: что перепроверено (прошлые находки, delta или полный diff, затронутые тесты/evidence, AC).",
    "Верни краткое резюме: вердикт, число blocking, путь к файлу.",
  );
  return lines.filter((line, index, arr) => !(line === "" && arr[index - 1] === "")).join("\n");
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
