import { createHash } from "node:crypto";
import { isDimensionEnabled, isSharableDimension } from "@/lib/agent-consent";
import { db } from "@/lib/db";
import { logger } from "@/lib/logger";

export type PouchDimension = {
  summary: string;
  signals: string[];
  confidence?: string;
};

export type Pouch = {
  fromApplicantId: string;
  profileVersion: number;
  dimensions: Record<string, PouchDimension>;
};

export class PouchError extends Error {
  code:
    | "PAUSED"
    | "REVIEW_REQUIRED"
    | "NO_PROFILE"
    | "NO_DIMENSIONS"
    | "APPLICANT_DELETED";
  constructor(code: PouchError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

const APPLICANT_DELETED_MESSAGE =
  "Exchange refused: one applicant has been deleted";

function activeApplicant(applicantId: string) {
  return db.applicant.findFirst({
    where: { id: applicantId, deletedAt: null },
    select: { id: true },
  });
}

/** Tier 1 signals are strings. Objects and other values never cross. */
function stringSignals(signals: unknown): string[] {
  if (!Array.isArray(signals)) return [];
  return signals.filter(
    (signal): signal is string => typeof signal === "string",
  );
}

/** Confidence is an optional string. Non-strings, including objects, are dropped. */
function stringConfidence(confidence: unknown): string | undefined {
  return typeof confidence === "string" && confidence.length > 0
    ? confidence
    : undefined;
}

function hashPayload(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

/**
 * Build the Tier 1 summary this applicant's agent is willing to share,
 * filtered by the principal's consent. A dimension is included only when
 * it is a sharable key and the toggle is explicitly true; an absent key
 * is not consent. Returns null when the agent is paused or the applicant
 * is soft-deleted (shares nothing). Never includes raw narrative —
 * dimensions are already structured summaries.
 */
export async function buildPouch(applicantId: string): Promise<Pouch | null> {
  const [applicant, profile, consent] = await Promise.all([
    activeApplicant(applicantId),
    db.agentProfile.findUnique({ where: { applicantId } }),
    db.agentConsent.findUnique({ where: { applicantId } }),
  ]);

  if (!applicant || consent?.agentPaused) {
    return null;
  }
  if (!profile?.dimensions) {
    throw new PouchError(
      "NO_PROFILE",
      `No agent profile for applicant ${applicantId}`,
    );
  }

  const toggles = consent?.dimensionToggles;
  const all = (profile.dimensions ?? {}) as Record<string, PouchDimension>;
  const dimensions: Record<string, PouchDimension> = {};
  for (const [key, dim] of Object.entries(all)) {
    if (!isSharableDimension(key) || !isDimensionEnabled(toggles, key)) {
      continue;
    }
    if (!dim || typeof dim.summary !== "string") continue;
    const confidence = stringConfidence(dim.confidence);
    dimensions[key] = {
      summary: dim.summary,
      signals: stringSignals(dim.signals),
      ...(confidence ? { confidence } : {}),
    };
  }

  if (Object.keys(dimensions).length === 0) {
    throw new PouchError(
      "NO_DIMENSIONS",
      `No consented dimensions for applicant ${applicantId}`,
    );
  }

  return {
    fromApplicantId: applicantId,
    profileVersion: profile.version,
    dimensions,
  };
}

/**
 * Run a two-way pouch exchange between two applicants' agents. Enforces
 * consent on both sides (paused agents share nothing; review-mode
 * principals must approve via UI first — no silent exchange), writes an
 * audit row per direction (dimension names + payload hash only), and
 * returns both pouches for the caller (e.g. briefing generation).
 *
 * A soft-deleted applicant refuses the exchange before any audit row is
 * written. This path only completes under standing consent, so
 * `consentedAt` is null. A timestamp would mean the principal approved
 * that exchange.
 */
export async function runPouchExchange(
  applicantAId: string,
  applicantBId: string,
): Promise<{ pouchAtoB: Pouch; pouchBtoA: Pouch }> {
  const [applicantA, applicantB, consentA, consentB] = await Promise.all([
    activeApplicant(applicantAId),
    activeApplicant(applicantBId),
    db.agentConsent.findUnique({ where: { applicantId: applicantAId } }),
    db.agentConsent.findUnique({ where: { applicantId: applicantBId } }),
  ]);

  if (!applicantA || !applicantB) {
    throw new PouchError("APPLICANT_DELETED", APPLICANT_DELETED_MESSAGE);
  }

  if (consentA?.agentPaused || consentB?.agentPaused) {
    throw new PouchError("PAUSED", "Exchange refused: one agent is paused");
  }
  if (consentA?.pouchReviewMode || consentB?.pouchReviewMode) {
    throw new PouchError(
      "REVIEW_REQUIRED",
      "Exchange requires principal review: one side has review-before-sharing on",
    );
  }

  const [pouchAtoB, pouchBtoA] = await Promise.all([
    buildPouch(applicantAId),
    buildPouch(applicantBId),
  ]);
  // Null here is a paused agent. A soft-deleted applicant already threw.
  if (!pouchAtoB || !pouchBtoA) {
    throw new PouchError("PAUSED", "Exchange refused: one agent is paused");
  }

  await db.$transaction([
    db.pouchExchange.create({
      data: {
        fromApplicantId: applicantAId,
        toApplicantId: applicantBId,
        dimensionsShared: Object.keys(pouchAtoB.dimensions),
        payloadHash: hashPayload(pouchAtoB),
        // Null is standing consent. A timestamp is explicit approval.
        consentedAt: null,
      },
    }),
    db.pouchExchange.create({
      data: {
        fromApplicantId: applicantBId,
        toApplicantId: applicantAId,
        dimensionsShared: Object.keys(pouchBtoA.dimensions),
        payloadHash: hashPayload(pouchBtoA),
        consentedAt: null,
      },
    }),
  ]);

  logger.info("Pouch exchange completed", {
    applicantAId,
    applicantBId,
    dimensionsAtoB: Object.keys(pouchAtoB.dimensions),
    dimensionsBtoA: Object.keys(pouchBtoA.dimensions),
  });

  return { pouchAtoB, pouchBtoA };
}
