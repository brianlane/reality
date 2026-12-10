// Tier 1 dimension keys the agent is allowed to share. Unknown keys are rejected.
export const SHARABLE_DIMENSIONS = [
  "attachment",
  "conflict",
  "values",
  "lifeArchitecture",
  "readiness",
  "family",
] as const;

export type DimensionKey = (typeof SHARABLE_DIMENSIONS)[number];

export type DimensionToggleMap = Record<DimensionKey, boolean>;

export type ConsentView = {
  dimensionToggles: DimensionToggleMap;
  pouchReviewMode: boolean;
  agentPaused: boolean;
  sharableDimensions: string[];
};

/**
 * A dimension is shared only after an explicit opt-in. Missing keys,
 * non-booleans, and `false` are disabled — silence is never consent.
 */
export function isDimensionEnabled(
  toggles: unknown,
  dimension: string,
): boolean {
  if (!toggles || typeof toggles !== "object" || Array.isArray(toggles)) {
    return false;
  }
  return (toggles as Record<string, unknown>)[dimension] === true;
}

/** Every sharable dimension is present. Absent or non-true values are false. */
export function normalizeDimensionToggles(
  toggles: unknown,
): DimensionToggleMap {
  const normalized = {} as DimensionToggleMap;
  for (const key of SHARABLE_DIMENSIONS) {
    normalized[key] = isDimensionEnabled(toggles, key);
  }
  return normalized;
}

export const DEFAULT_DIMENSION_TOGGLES: DimensionToggleMap =
  normalizeDimensionToggles(undefined);

export const DEFAULT_CONSENT = {
  dimensionToggles: DEFAULT_DIMENSION_TOGGLES,
  pouchReviewMode: false,
  agentPaused: false,
};

export function isSharableDimension(key: string): key is DimensionKey {
  return (SHARABLE_DIMENSIONS as readonly string[]).includes(key);
}

/** Map an API payload into UI state. Unset dimensions stay disabled. */
export function consentFromPayload(data: unknown): ConsentView {
  const payload =
    data && typeof data === "object" ? (data as Record<string, unknown>) : {};
  const listed = Array.isArray(payload.sharableDimensions)
    ? payload.sharableDimensions.filter(
        (dimension): dimension is string => typeof dimension === "string",
      )
    : [];

  return {
    dimensionToggles: normalizeDimensionToggles(payload.dimensionToggles),
    pouchReviewMode: payload.pouchReviewMode === true,
    agentPaused: payload.agentPaused === true,
    sharableDimensions: listed,
  };
}
