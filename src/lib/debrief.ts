export type DebriefSide = "applicant" | "partner";

export type DebriefPatch = {
  rating?: number;
  feedback?: string;
  dateHappened?: boolean;
  wouldSeeAgain?: boolean;
};

export type SavedDebrief = {
  rating: number | null;
  feedback: string | null;
  dateHappened: boolean | null;
  wouldSeeAgain: boolean | null;
  submittedAt: string | null;
};

export type DebriefAnalytics = {
  applicantRating: number | null;
  applicantFeedback: string | null;
  partnerRating: number | null;
  partnerFeedback: string | null;
  dateCompleted: boolean | null;
};

export type DebriefFormValues = {
  rating: number;
  feedback: string;
  dateHappened: boolean;
  wouldSeeAgain: boolean;
};

export const EMPTY_DEBRIEF_FORM: DebriefFormValues = {
  rating: 5,
  feedback: "",
  dateHappened: true,
  wouldSeeAgain: false,
};

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readNullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function readNullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function readNullableBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

/**
 * Read one side's debrief out of day30FollowUp.debriefs.
 * Missing or non-object values become null so callers can tell "unset"
 * apart from an explicit false/empty save.
 */
export function readSideDebrief(
  day30FollowUp: unknown,
  side: DebriefSide,
): SavedDebrief | null {
  if (!isRecord(day30FollowUp) || !isRecord(day30FollowUp.debriefs)) {
    return null;
  }
  const sideValue = day30FollowUp.debriefs[side];
  if (!isRecord(sideValue)) {
    return null;
  }

  const saved: SavedDebrief = {
    rating: readNullableNumber(sideValue.rating),
    feedback: readNullableString(sideValue.feedback),
    dateHappened: readNullableBoolean(sideValue.dateHappened),
    wouldSeeAgain: readNullableBoolean(sideValue.wouldSeeAgain),
    submittedAt: readNullableString(sideValue.submittedAt),
  };

  const hasAny =
    saved.rating !== null ||
    saved.feedback !== null ||
    saved.dateHappened !== null ||
    saved.wouldSeeAgain !== null ||
    saved.submittedAt !== null;

  return hasAny ? saved : null;
}

/**
 * Prefer the JSON debrief, and fill gaps from MatchAnalytics.
 * A partial save used to write omitted JSON fields as null; analytics still
 * holds the rating, feedback, and date-completed flag from that earlier write.
 */
export function resolveSavedDebrief(input: {
  day30FollowUp: unknown;
  side: DebriefSide;
  analytics: DebriefAnalytics | null;
}): SavedDebrief | null {
  const fromJson = readSideDebrief(input.day30FollowUp, input.side);
  const analytics = input.analytics;
  const analyticsRating =
    input.side === "applicant"
      ? (analytics?.applicantRating ?? null)
      : (analytics?.partnerRating ?? null);
  const analyticsFeedback =
    input.side === "applicant"
      ? (analytics?.applicantFeedback ?? null)
      : (analytics?.partnerFeedback ?? null);

  const saved: SavedDebrief = {
    rating: fromJson?.rating ?? analyticsRating,
    feedback: fromJson?.feedback ?? analyticsFeedback,
    dateHappened: fromJson?.dateHappened ?? analytics?.dateCompleted ?? null,
    wouldSeeAgain: fromJson?.wouldSeeAgain ?? null,
    submittedAt: fromJson?.submittedAt ?? null,
  };

  const hasAny =
    saved.rating !== null ||
    saved.feedback !== null ||
    saved.dateHappened !== null ||
    saved.wouldSeeAgain !== null ||
    saved.submittedAt !== null;

  return hasAny ? saved : null;
}

/**
 * Merge a partial debrief into day30FollowUp without clearing fields the
 * caller left out, and without touching the other side's debrief.
 */
export function mergeDebriefFollowUp(
  day30FollowUp: unknown,
  side: DebriefSide,
  patch: DebriefPatch,
  submittedAt: string,
): JsonRecord {
  const existing = isRecord(day30FollowUp) ? { ...day30FollowUp } : {};
  const debriefs = isRecord(existing.debriefs) ? { ...existing.debriefs } : {};
  const previous = isRecord(debriefs[side]) ? { ...debriefs[side] } : {};

  const next: JsonRecord = { ...previous };
  if (patch.rating !== undefined) next.rating = patch.rating;
  if (patch.feedback !== undefined) next.feedback = patch.feedback;
  if (patch.dateHappened !== undefined) next.dateHappened = patch.dateHappened;
  if (patch.wouldSeeAgain !== undefined) {
    next.wouldSeeAgain = patch.wouldSeeAgain;
  }
  next.submittedAt = submittedAt;

  debriefs[side] = next;
  return { ...existing, debriefs };
}

/** Map a saved debrief onto the form, keeping defaults only for unset fields. */
export function formValuesFromSavedDebrief(
  saved: SavedDebrief | null,
): DebriefFormValues {
  if (!saved) {
    return { ...EMPTY_DEBRIEF_FORM };
  }

  const rating =
    saved.rating !== null &&
    Number.isInteger(saved.rating) &&
    saved.rating >= 1 &&
    saved.rating <= 5
      ? saved.rating
      : EMPTY_DEBRIEF_FORM.rating;

  return {
    rating,
    feedback: saved.feedback ?? "",
    dateHappened: saved.dateHappened ?? EMPTY_DEBRIEF_FORM.dateHappened,
    wouldSeeAgain: saved.wouldSeeAgain ?? EMPTY_DEBRIEF_FORM.wouldSeeAgain,
  };
}
