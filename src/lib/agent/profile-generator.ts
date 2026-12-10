import { generateObject } from "ai";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db";
import { logger } from "@/lib/logger";
import { agentModel, isAgentConfigured, AGENT_MODEL_ID } from "./gemini";

// Tier 1 dimensions the agent derives from the questionnaire. Structured
// summaries only — never raw narrative, never verbatim quotes at length.
const dimensionSchema = z.object({
  summary: z
    .string()
    .max(500)
    .describe("2-3 sentence structured summary of this dimension"),
  signals: z
    .array(z.string().max(120))
    .max(6)
    .describe("Short behavioral signals observed in the answers"),
  confidence: z
    .enum(["low", "medium", "high"])
    .describe("How much evidence the answers gave for this dimension"),
});

const profileDimensionsSchema = z.object({
  attachment: dimensionSchema.describe("Attachment style and closeness needs"),
  conflict: dimensionSchema.describe(
    "Conflict style, repair attempts, boundaries",
  ),
  values: dimensionSchema.describe("Core values, beliefs, life philosophy"),
  lifeArchitecture: dimensionSchema.describe(
    "Kids, location, career ambition, lifestyle, money psychology",
  ),
  readiness: dimensionSchema.describe("Relationship readiness and intent"),
  family: dimensionSchema.describe(
    "Family background and current entanglement",
  ),
});

export type ProfileDimensions = z.infer<typeof profileDimensionsSchema>;

const MAX_ANSWER_CHARS = 600;
const MAX_PROMPT_CHARS = 12000;

function typedAnswerText(value: unknown, richText: string | null): string {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (richText?.trim()) return richText.trim();
  // Blank strings are "no typed answer", not the JSON token `""`.
  if (typeof value === "string" || value == null) return "";
  return JSON.stringify(value);
}

function clip(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) + "…" : text;
}

/**
 * Render one answer for the profiling prompt.
 * Voice-only TEXTAREA responses store the transcript in `voiceTranscript`
 * while `value` and `richText` stay empty. When both typed text and a
 * transcript exist, both are included.
 */
export function formatAnswer(
  value: unknown,
  richText: string | null,
  voiceTranscript: string | null,
): string {
  const typed = typedAnswerText(value, richText);
  const transcript = voiceTranscript?.trim() ?? "";
  if (!typed && !transcript) return "[no answer]";
  if (!transcript) return clip(typed, MAX_ANSWER_CHARS);
  if (!typed) return clip(transcript, MAX_ANSWER_CHARS);

  const separator = "\n\nVoice transcript: ";
  const budget = Math.max(0, MAX_ANSWER_CHARS - separator.length);
  const typedBudget = Math.ceil(budget / 2);
  const transcriptBudget = Math.max(0, budget - typedBudget);
  return `${clip(typed, typedBudget)}${separator}${clip(transcript, transcriptBudget)}`;
}

const SYSTEM_PROMPT = `You are the profiling engine for a curated matchmaking service. Given an applicant's questionnaire answers, derive structured Tier 1 compatibility dimensions.

Rules:
- Write summaries, not stories. Never repeat the applicant's history, traumas, or identifying details.
- Each dimension: a short summary plus 2-6 behavioral signals you actually observed in the answers.
- Set confidence honestly: "low" when the answers gave little evidence for a dimension. Never invent evidence.
- Output valid JSON matching the schema exactly. No extra text.`;

/**
 * Generate (or refresh) an applicant's AgentProfile from their
 * questionnaire answers, including voice transcripts. Idempotent: skips the
 * LLM call when no answer changed since the profile was generated. Never
 * throws — safe for fire-and-forget use after submission.
 *
 * `generatedAt` is the time the answers were read, not when the model
 * returned. A transcript saved during the call stays newer than that stamp,
 * and a slower run cannot overwrite a profile written from a later snapshot.
 */
export async function generateAgentProfile(applicantId: string): Promise<void> {
  if (!isAgentConfigured()) {
    logger.info("Agent profile generation skipped: Gemini not configured", {
      applicantId,
    });
    return;
  }

  try {
    type AnswerWithQuestion = {
      updatedAt: Date;
      value: unknown;
      richText: string | null;
      voiceTranscript: string | null;
      question: {
        prompt: string;
        type: string;
        section: { title: string } | null;
      };
    };
    // Before the read, so the stamp is the snapshot sent to Gemini. An answer
    // written while the model runs has updatedAt > snapshotAt.
    const snapshotAt = new Date();
    const [answers, existing] = (await Promise.all([
      db.questionnaireAnswer.findMany({
        where: { applicantId },
        select: {
          updatedAt: true,
          value: true,
          richText: true,
          voiceTranscript: true,
          question: {
            select: {
              prompt: true,
              type: true,
              section: { select: { title: true } },
            },
          },
        },
        orderBy: { question: { order: "asc" } },
      }),
      db.agentProfile.findUnique({ where: { applicantId } }),
    ])) as [AnswerWithQuestion[], { generatedAt: Date | null } | null];

    if (answers.length === 0) {
      logger.info("Agent profile generation skipped: no answers", {
        applicantId,
      });
      return;
    }

    // Idempotency: skip when nothing changed since the last generation.
    const latestAnswerAt = answers.reduce<Date | null>(
      (max, a) => (!max || a.updatedAt > max ? a.updatedAt : max),
      null,
    );
    if (
      existing?.generatedAt &&
      latestAnswerAt &&
      latestAnswerAt <= existing.generatedAt
    ) {
      logger.info("Agent profile up to date, skipping regeneration", {
        applicantId,
      });
      return;
    }

    const qaPairs = answers
      .map(
        (a) =>
          `Q [${a.question.section?.title ?? "General"}]: ${a.question.prompt}\nA: ${formatAnswer(a.value, a.richText, a.voiceTranscript)}`,
      )
      .join("\n\n");
    const prompt =
      qaPairs.length > MAX_PROMPT_CHARS
        ? qaPairs.slice(0, MAX_PROMPT_CHARS) + "\n\n[truncated]"
        : qaPairs;

    const { object: dimensions } = await generateObject({
      model: agentModel(),
      schema: profileDimensionsSchema,
      system: SYSTEM_PROMPT,
      prompt: `Applicant questionnaire answers:\n\n${prompt}`,
    });

    const wrote = await persistProfileSnapshot(
      applicantId,
      snapshotAt,
      dimensions,
    );
    if (!wrote) {
      logger.info(
        "Agent profile write skipped: a newer snapshot is already stored",
        { applicantId, snapshotAt: snapshotAt.toISOString() },
      );
      return;
    }

    logger.info("Agent profile generated", {
      applicantId,
      model: AGENT_MODEL_ID,
      answersUsed: answers.length,
    });
  } catch (err) {
    logger.error("Agent profile generation failed", {
      applicantId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Store a profile computed from answers read at `snapshotAt`.
 * Returns false when a newer snapshot is already stored.
 *
 * Update only rows stamped earlier than this snapshot. Create when no row
 * exists. A unique conflict means another run inserted first; apply the same
 * "older snapshot loses" guard instead of overwriting it.
 *
 * These statements run on the top-level client, each in its own autocommit.
 * PostgreSQL aborts an interactive transaction on unique violation, so the
 * P2002 retry must not share a transaction with the failed create.
 */
async function persistProfileSnapshot(
  applicantId: string,
  snapshotAt: Date,
  dimensions: ProfileDimensions,
): Promise<boolean> {
  const snapshot = {
    depth: "THIN" as const,
    dimensions: dimensions as object,
    sources: { questionnaireAt: snapshotAt.toISOString() },
    generatedAt: snapshotAt,
  };
  const olderThanSnapshot = {
    where: { applicantId, generatedAt: { lt: snapshotAt } },
    data: { ...snapshot, version: { increment: 1 } },
  };

  const updated = await db.agentProfile.updateMany(olderThanSnapshot);
  if (updated.count > 0) return true;

  const current = await db.agentProfile.findUnique({
    where: { applicantId },
    select: { id: true },
  });
  if (current) return false;

  try {
    await db.agentProfile.create({
      data: { applicantId, version: 1, ...snapshot },
    });
    return true;
  } catch (err) {
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === "P2002"
    ) {
      const retry = await db.agentProfile.updateMany(olderThanSnapshot);
      return retry.count > 0;
    }
    throw err;
  }
}

/**
 * Schedule a profile refresh after a voice transcript is stored.
 *
 * Submission already schedules generation, but transcription often finishes
 * later. Refresh only when that submit-time job would already have run:
 * the applicant has submitted, or an agent profile already exists. No-ops
 * otherwise so in-progress questionnaires wait for submit. Never throws.
 * Callers inside `after()` should await this so the work stays alive without
 * blocking the HTTP response.
 */
export async function scheduleAgentProfileAfterVoiceTranscript(
  applicantId: string,
): Promise<void> {
  try {
    const [profile, applicant] = await Promise.all([
      db.agentProfile.findUnique({
        where: { applicantId },
        select: { id: true },
      }),
      db.applicant.findUnique({
        where: { id: applicantId },
        select: { submittedAt: true },
      }),
    ]);

    if (!profile && !applicant?.submittedAt) return;

    await generateAgentProfile(applicantId);
  } catch (err) {
    logger.error("Agent profile regeneration after voice transcript failed", {
      applicantId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
