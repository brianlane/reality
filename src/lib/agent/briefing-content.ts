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
export function rankWeakSpots(
  breakdown: readonly WeakSpotSource[],
  limit = WEAK_SPOT_LIMIT,
): WeakSpot[] {
  return [...breakdown]
    .sort((a, b) => {
      if (a.similarity !== b.similarity) return a.similarity - b.similarity;
      return b.effectiveWeight - a.effectiveWeight;
    })
    .slice(0, limit)
    .map((row) => ({
      question: row.prompt,
      similarity: roundMetric(row.similarity),
      effectiveWeight: roundMetric(row.effectiveWeight),
    }));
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
