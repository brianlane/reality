/**
 * Pure briefing helpers shared by generation, the read APIs, and the
 * admin panel. No database or model imports, so the panel can use them.
 */

export type WeakSpotSource = {
  prompt: string;
  similarity: number;
  effectiveWeight: number;
};

export type WeakSpot = {
  question: string;
  similarity: number;
  effectiveWeight: number;
};

const WEAK_SPOT_LIMIT = 6;

function roundMetric(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Lowest compatibility first. Ties break toward the higher effective
 * weight so a small disagreement on an important question outranks an
 * equally small one on a minor question. Similarity and weight stay
 * separate — weightedScore (similarity × weight) is not a compatibility rank.
 */
function byLowestSimilarity(a: WeakSpotSource, b: WeakSpotSource): number {
  if (a.similarity !== b.similarity) return a.similarity - b.similarity;
  return b.effectiveWeight - a.effectiveWeight;
}

export function rankWeakSpots(
  breakdown: readonly WeakSpotSource[],
  limit = WEAK_SPOT_LIMIT,
): WeakSpot[] {
  return [...breakdown]
    .sort(byLowestSimilarity)
    .slice(0, limit)
    .map((row) => ({
      question: row.prompt,
      similarity: roundMetric(row.similarity),
      effectiveWeight: roundMetric(row.effectiveWeight),
    }));
}

/** Below this, a question is tension. The compatibility engine uses the same cut for dealbreakers. */
const TENSION_BELOW = 0.5;
/** At or above this, a question is alignment. The band in between is left unspoken. */
const ALIGNMENT_AT = 0.75;

export type QualitativePairing = {
  tension: string[];
  alignment: string[];
};

/**
 * Question prompts only. Similarity and weight decide the order and the
 * bucket, and neither number is returned — applicant prompts must not
 * carry a score the model can repeat.
 */
export function qualitativePairing(
  breakdown: readonly WeakSpotSource[],
  limit = WEAK_SPOT_LIMIT,
): QualitativePairing {
  const tension = breakdown
    .filter((row) => row.similarity < TENSION_BELOW)
    .sort(byLowestSimilarity)
    .slice(0, limit)
    .map((row) => row.prompt);

  const alignment = breakdown
    .filter((row) => row.similarity >= ALIGNMENT_AT)
    .sort((a, b) => {
      if (a.similarity !== b.similarity) return b.similarity - a.similarity;
      return b.effectiveWeight - a.effectiveWeight;
    })
    .slice(0, limit)
    .map((row) => row.prompt);

  return { tension, alignment };
}

/**
 * Map dealbreaker question ids to the prompts stored on the questionnaire.
 * Callers pass prompts loaded from those questions (breakdown text is only
 * a fallback when the row is already gone).
 */
export function resolveDealbreakerPrompts(
  violatedIds: readonly string[],
  promptsById: ReadonlyMap<string, string>,
): string[] {
  return violatedIds.map((id) => {
    const prompt = promptsById.get(id)?.trim() ?? "";
    if (!prompt) {
      throw new Error(`Dealbreaker question ${id} has no readable prompt`);
    }
    return prompt;
  });
}

export function candidateIdFromContent(content: unknown): string | null {
  if (!content || typeof content !== "object" || Array.isArray(content)) {
    return null;
  }
  const candidateId = (content as Record<string, unknown>).candidateId;
  return typeof candidateId === "string" && candidateId.length > 0
    ? candidateId
    : null;
}
