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

function byHighestSimilarity(a: WeakSpotSource, b: WeakSpotSource): number {
  if (a.similarity !== b.similarity) return b.similarity - a.similarity;
  return b.effectiveWeight - a.effectiveWeight;
}

/**
 * Engine cross-pair rows look like `[Cross-pair: Pets] Do you have pets?`.
 * Status and preference share one combined similarity, so they are not two
 * independent misses.
 */
const CROSS_PAIR_PROMPT = /^\[Cross-pair: ([^\]]+)\]\s*(.*)$/;

function crossPairLabel(name: string, questions: readonly string[]): string {
  if (questions.length === 0) return name;
  return `${name}: ${questions.join(" ")}`;
}

/**
 * One entry per cross-pair, using the shared similarity and the sum of the
 * two question weights. The `[Cross-pair: …]` marker is dropped so applicant
 * copy does not repeat it.
 */
function collapseCrossPairRows(
  breakdown: readonly WeakSpotSource[],
): WeakSpotSource[] {
  const collapsed: WeakSpotSource[] = [];
  const drafts = new Map<
    string,
    { questions: string[]; similarity: number; at: number }
  >();

  for (const row of breakdown) {
    const match = CROSS_PAIR_PROMPT.exec(row.prompt.trim());
    if (!match) {
      collapsed.push(row);
      continue;
    }

    const name = match[1].trim();
    const question = match[2].trim();
    const draft = drafts.get(name);
    if (!draft) {
      const questions = question ? [question] : [];
      drafts.set(name, {
        questions,
        similarity: row.similarity,
        at: collapsed.length,
      });
      collapsed.push({
        prompt: crossPairLabel(name, questions),
        similarity: row.similarity,
        effectiveWeight: row.effectiveWeight,
      });
      continue;
    }

    if (question && !draft.questions.includes(question)) {
      draft.questions.push(question);
    }
    const existing = collapsed[draft.at];
    collapsed[draft.at] = {
      prompt: crossPairLabel(name, draft.questions),
      similarity: draft.similarity,
      effectiveWeight: existing.effectiveWeight + row.effectiveWeight,
    };
  }

  return collapsed;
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
 *
 * Cross-pair status and preference rows share one combined similarity, so
 * they collapse into a single entry before bucketing.
 */
export function qualitativePairing(
  breakdown: readonly WeakSpotSource[],
  limit = WEAK_SPOT_LIMIT,
): QualitativePairing {
  const rows = collapseCrossPairRows(breakdown);
  const tension = rows
    .filter((row) => row.similarity < TENSION_BELOW)
    .sort(byLowestSimilarity)
    .slice(0, limit)
    .map((row) => row.prompt);

  const alignment = rows
    .filter((row) => row.similarity >= ALIGNMENT_AT)
    .sort(byHighestSimilarity)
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
