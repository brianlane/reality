import { generateObject } from "ai";
import { z } from "zod";
import { db } from "@/lib/db";
import { logger } from "@/lib/logger";
import {
  calculateWeightedCompatibility,
  type ScoringResult,
} from "@/lib/matching/weighted-compatibility";
import { agentModel, isAgentConfigured, AGENT_MODEL_ID } from "./gemini";
import { buildPouch, PouchError, type Pouch } from "./pouch";
import {
  qualitativePairing,
  rankWeakSpots,
  resolveDealbreakerPrompts,
} from "./briefing-content";

const briefingContentSchema = z.object({
  guidance: z
    .string()
    .max(600)
    .describe("One-paragraph framing for the reader of this briefing"),
  faultLines: z
    .array(
      z.object({
        title: z.string().max(80),
        detail: z.string().max(300),
      }),
    )
    .max(5)
    .describe(
      "Where this pairing will be tested, derived from real differences",
    ),
  threads: z
    .array(
      z.object({
        prompt: z
          .string()
          .max(140)
          .describe("A conversation opener or question"),
        why: z
          .string()
          .max(200)
          .describe("Why this thread matters for this pair"),
      }),
    )
    .max(5)
    .describe("Conversation threads worth opening early"),
});

export type BriefingContent = z.infer<typeof briefingContentSchema>;

export type BriefingAudience = "CURATOR" | "APPLICANT";

const CURATOR_SYSTEM_PROMPT = `You are the briefing engine for a curated matchmaking service. Given two applicants' agent profiles (structured Tier 1 summaries) and their compatibility engine output, write a briefing.

Rules:
- Diagnose, don't decide. Name where the pairing will be tested and which conversations matter early. Never predict success or failure.
- Ground every fault line in a real difference between the two profiles or a low similarity — never invent tension.
- similarity is compatibility from 0 (no match) to 1 (full match). effectiveWeight is how much that question matters after importance modulation. Rank fault lines by low similarity, not by similarity times weight.
- Dealbreaker lines name the question that fired. Treat a violated dealbreaker as a real constraint on the pairing.
- Threads must be specific to this pair, not generic date advice.
- Warm, direct tone. No clinical language, no therapy-speak.
- Output valid JSON matching the schema exactly. No extra text.`;

const APPLICANT_SYSTEM_PROMPT = `You are the briefing engine for a curated matchmaking service. Given two applicants' Tier 1 summaries and a qualitative picture of where they align or may be tested, write a briefing the applicant will read.

Rules:
- Diagnose, don't decide. Name where the pairing will be tested and which conversations matter early. Never predict success or failure.
- Ground every fault line in a real difference between the two profiles or a named area of tension — never invent tension.
- Do not include numeric scores, percentages, weights, ratings, or counts. Write only in words.
- Dealbreaker lines name the question that fired, without numbers. Treat a violated dealbreaker as a real constraint on the pairing.
- Threads must be specific to this pair, not generic date advice.
- Warm, direct tone. No clinical language, no therapy-speak.
- Output valid JSON matching the schema exactly. No extra text.`;

type GenerateBriefingInput = {
  applicantId: string;
  candidateId: string;
  matchId?: string;
  audience: BriefingAudience;
};

export class BriefingError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = "BriefingError";
    this.code = code;
    this.status = status;
  }
}

const SYSTEM_NOT_CONFIGURED =
  "Gemini API key not configured (GOOGLE_GENERATIVE_AI_API_KEY)";

/**
 * Applicant-facing briefings are shown to the other person, so the
 * candidate's Tier 1 profile is included only with recorded consent.
 *
 * Standing consent is an active AgentConsent row: not paused, not
 * soft-deleted, and at least one sharable dimension explicitly enabled
 * (buildPouch drops everything else). Review-before-sharing is not
 * standing consent — it requires a PouchExchange from the candidate to
 * this applicant with consentedAt set. A prior exchange whose dimensions
 * are no longer enabled is treated as revoked.
 */
async function loadShareableCandidatePouch(
  applicantId: string,
  candidateId: string,
): Promise<Pouch> {
  const [candidate, consent] = await Promise.all([
    db.applicant.findFirst({
      where: { id: candidateId, deletedAt: null },
      select: { id: true },
    }),
    db.agentConsent.findUnique({ where: { applicantId: candidateId } }),
  ]);

  if (!candidate) {
    throw new BriefingError(
      "CANDIDATE_DELETED",
      "Candidate is unavailable and cannot be included in an applicant-facing briefing",
      409,
    );
  }

  if (!consent) {
    throw new BriefingError(
      "CONSENT_REQUIRED",
      "Candidate has not recorded consent to share a Tier 1 profile",
      403,
    );
  }

  if (consent.deletedAt) {
    throw new BriefingError(
      "CONSENT_REVOKED",
      "Candidate consent to share a Tier 1 profile has been revoked",
      409,
    );
  }

  if (consent.agentPaused) {
    throw new BriefingError(
      "CONSENT_REVOKED",
      "Candidate has paused their agent and is not sharing a Tier 1 profile",
      409,
    );
  }

  let recordedDimensions: string[] | null = null;
  if (consent.pouchReviewMode) {
    const exchange = await db.pouchExchange.findFirst({
      where: {
        fromApplicantId: candidateId,
        toApplicantId: applicantId,
        consentedAt: { not: null },
      },
      orderBy: { createdAt: "desc" },
      select: { dimensionsShared: true },
    });
    if (!exchange) {
      throw new BriefingError(
        "CONSENT_REQUIRED",
        "Candidate requires review before sharing and has no recorded consent for this applicant",
        403,
      );
    }
    recordedDimensions = exchange.dimensionsShared;
  }

  let pouch: Pouch | null;
  try {
    pouch = await buildPouch(candidateId);
  } catch (error) {
    if (error instanceof PouchError && error.code === "NO_DIMENSIONS") {
      const priorExchange = await db.pouchExchange.findFirst({
        where: {
          fromApplicantId: candidateId,
          toApplicantId: applicantId,
        },
        select: { id: true },
      });
      if (priorExchange) {
        throw new BriefingError(
          "CONSENT_REVOKED",
          "Candidate revoked consent to share Tier 1 dimensions",
          409,
        );
      }
      throw new BriefingError(
        "CONSENT_REQUIRED",
        "Candidate has not consented to share any Tier 1 dimensions",
        403,
      );
    }
    if (error instanceof PouchError && error.code === "NO_PROFILE") {
      throw new BriefingError("NO_PROFILE", error.message, 409);
    }
    throw error;
  }

  if (!pouch) {
    throw new BriefingError(
      "CONSENT_REVOKED",
      "Candidate is not sharing a Tier 1 profile",
      409,
    );
  }

  if (recordedDimensions) {
    const allowed = new Set(recordedDimensions);
    const dimensions: Pouch["dimensions"] = {};
    for (const [key, value] of Object.entries(pouch.dimensions)) {
      if (allowed.has(key)) dimensions[key] = value;
    }
    if (Object.keys(dimensions).length === 0) {
      throw new BriefingError(
        "CONSENT_REVOKED",
        "Candidate's recorded consent does not cover any dimensions they currently share",
        409,
      );
    }
    return { ...pouch, dimensions };
  }

  return pouch;
}

async function promptsForDealbreakers(
  scoring: ScoringResult,
): Promise<Map<string, string>> {
  const prompts = new Map<string, string>();
  const violated = scoring.dealbreakersViolated;
  if (violated.length === 0) return prompts;

  const questions = await db.questionnaireQuestion.findMany({
    where: { id: { in: violated } },
    select: { id: true, prompt: true },
  });
  for (const question of questions) {
    const prompt = question.prompt.trim();
    if (prompt) prompts.set(question.id, prompt);
  }

  for (const id of violated) {
    if (prompts.has(id)) continue;
    const fromBreakdown = scoring.breakdown
      .find((row) => row.questionId === id)
      ?.prompt.trim();
    if (fromBreakdown) prompts.set(id, fromBreakdown);
  }

  return prompts;
}

function pairMatchWhere(applicantId: string, candidateId: string) {
  return {
    deletedAt: null,
    OR: [
      { applicantId, partnerId: candidateId },
      { applicantId: candidateId, partnerId: applicantId },
    ],
  };
}

/**
 * Persist matchId only when it belongs to this pair. A provided id that
 * points at a different pair is ignored, and the latest live match for
 * the pair is used when one exists.
 */
async function resolvePairMatchId(
  applicantId: string,
  candidateId: string,
  matchId: string | undefined,
): Promise<string | null> {
  const pair = pairMatchWhere(applicantId, candidateId);

  if (matchId) {
    const provided = await db.match.findFirst({
      where: { id: matchId, ...pair },
      select: { id: true },
    });
    if (provided) return provided.id;
  }

  const resolved = await db.match.findFirst({
    where: pair,
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  return resolved?.id ?? null;
}

function formatDealbreakers(labels: string[]): string {
  if (labels.length === 0) return "No dealbreakers violated.";
  return `Dealbreakers violated:\n${labels.map((label) => `- ${label}`).join("\n")}`;
}

function formatNamedList(
  title: string,
  items: string[],
  empty: string,
): string {
  if (items.length === 0) return empty;
  return `${title}\n${items.map((item) => `- ${item}`).join("\n")}`;
}

/**
 * Applicant copy must not see engine numbers. This builder is not given
 * the score, similarities, or weights, so it cannot place them in the prompt.
 */
function buildApplicantPrompt(input: {
  applicantDimensions: unknown;
  candidateDimensions: unknown;
  tension: string[];
  alignment: string[];
  dealbreakerLabels: string[];
}): string {
  const { tension, alignment } = input;
  return [
    `Applicant A profile (Tier 1 dimensions):`,
    JSON.stringify(input.applicantDimensions ?? {}, null, 1),
    "",
    `Applicant B profile (consent-filtered Tier 1 pouch):`,
    JSON.stringify(input.candidateDimensions ?? {}, null, 1),
    "",
    formatNamedList(
      "Where this pairing is in tension:",
      tension,
      "No sharp tension stood out from the questionnaire comparison.",
    ),
    "",
    formatNamedList(
      "Where this pairing aligns:",
      alignment,
      "No strong alignment stood out from the questionnaire comparison.",
    ),
    "",
    formatDealbreakers(input.dealbreakerLabels),
    "",
    "Audience: APPLICANT. Write for the applicant: warm, encouraging, never clinical. Do not include numeric scores, percentages, weights, ratings, or counts.",
  ].join("\n");
}

function buildCuratorPrompt(input: {
  applicantDimensions: unknown;
  candidateSection: string;
  score: number;
  questionsScored: number;
  dealbreakerLabels: string[];
  weakSpots: ReturnType<typeof rankWeakSpots>;
}): string {
  return [
    `Applicant A profile (Tier 1 dimensions):`,
    JSON.stringify(input.applicantDimensions ?? {}, null, 1),
    "",
    input.candidateSection,
    "",
    `Compatibility engine: score ${Math.round(input.score)}/100 across ${input.questionsScored} questions.`,
    formatDealbreakers(input.dealbreakerLabels),
    "",
    "Weakest dimensions (lowest similarity first; similarity and effectiveWeight are separate):",
    JSON.stringify(input.weakSpots, null, 1),
    "",
    "Audience: CURATOR. Write for a professional matchmaker: candid, specific, decision-useful.",
  ].join("\n");
}

/**
 * Generate a compatibility briefing for a pair. Consumes the weighted
 * compatibility engine output (score, dealbreakers, per-question
 * breakdown) and narrates it into fault lines + conversation threads.
 * Saves a Briefing row and returns it.
 *
 * Applicant-facing generation refuses unless the candidate has recorded
 * consent to share Tier 1. That prompt receives the consent-filtered pouch
 * and qualitative tension or alignment only — never the engine score or
 * per-question numbers. Curator briefings include the full profile and the
 * numeric breakdown.
 */
export async function generateBriefing(input: GenerateBriefingInput) {
  const { applicantId, candidateId, matchId, audience } = input;

  if (!isAgentConfigured()) {
    throw new BriefingError("AGENT_NOT_CONFIGURED", SYSTEM_NOT_CONFIGURED, 503);
  }

  const profileA = await db.agentProfile.findUnique({
    where: { applicantId },
  });
  if (!profileA) {
    throw new BriefingError(
      "NO_PROFILE",
      `No agent profile for applicant ${applicantId}`,
      409,
    );
  }

  let candidateDimensions: unknown = null;
  let candidateMissing = false;
  if (audience === "APPLICANT") {
    const pouch = await loadShareableCandidatePouch(applicantId, candidateId);
    candidateDimensions = pouch.dimensions;
  } else {
    const profileB = await db.agentProfile.findUnique({
      where: { applicantId: candidateId },
    });
    if (profileB?.dimensions) {
      candidateDimensions = profileB.dimensions;
    } else {
      candidateMissing = true;
    }
  }

  const scoring = await calculateWeightedCompatibility(
    applicantId,
    candidateId,
  );
  const weakSpots = rankWeakSpots(scoring.breakdown);
  const dealbreakerLabels = resolveDealbreakerPrompts(
    scoring.dealbreakersViolated,
    await promptsForDealbreakers(scoring),
  );

  const pairing = qualitativePairing(scoring.breakdown);
  const prompt =
    audience === "APPLICANT"
      ? buildApplicantPrompt({
          applicantDimensions: profileA.dimensions,
          candidateDimensions,
          tension: pairing.tension,
          alignment: pairing.alignment,
          dealbreakerLabels,
        })
      : buildCuratorPrompt({
          applicantDimensions: profileA.dimensions,
          candidateSection: candidateMissing
            ? "Applicant B has no agent profile yet — brief on Applicant A alone, noting the gap."
            : `Applicant B profile (Tier 1 dimensions):\n${JSON.stringify(candidateDimensions ?? {}, null, 1)}`,
          score: scoring.score,
          questionsScored: scoring.questionsScored,
          dealbreakerLabels,
          weakSpots,
        });

  const { object: content } = await generateObject({
    model: agentModel(),
    schema: briefingContentSchema,
    system:
      audience === "APPLICANT"
        ? APPLICANT_SYSTEM_PROMPT
        : CURATOR_SYSTEM_PROMPT,
    prompt,
  });

  const resolvedMatchId = await resolvePairMatchId(
    applicantId,
    candidateId,
    matchId,
  );

  const briefing = await db.briefing.create({
    data: {
      applicantId,
      agentProfileId: profileA.id,
      matchId: resolvedMatchId,
      audience,
      content: {
        ...content,
        candidateId,
        ...(audience === "CURATOR"
          ? { compatibilityScore: Math.round(scoring.score) }
          : {}),
      } as object,
      model: AGENT_MODEL_ID,
    },
  });

  logger.info("Briefing generated", {
    applicantId,
    candidateId,
    matchId: resolvedMatchId,
    audience,
    briefingId: briefing.id,
    model: AGENT_MODEL_ID,
  });

  return briefing;
}
