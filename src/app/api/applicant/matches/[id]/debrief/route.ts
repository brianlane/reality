import type { Prisma } from "@prisma/client";
import { getAuthUser, isAdminEmail } from "@/lib/auth";
import { db } from "@/lib/db";
import { errorResponse, successResponse } from "@/lib/api-response";
import { getApplicantByEmail } from "@/lib/applicant-helpers";
import {
  atomicMergeSideDebrief,
  resolveSavedDebrief,
  type DebriefPatch,
  type DebriefSide,
} from "@/lib/debrief";

type RouteContext = {
  params: Promise<{ id: string }>;
};

type DebriefBody = {
  rating?: number;
  feedback?: string;
  dateHappened?: boolean;
  wouldSeeAgain?: boolean;
};

type MatchWithAnalytics = Prisma.MatchGetPayload<{
  include: { analytics: true };
}>;

type LoadedMatch =
  | { ok: false; response: Response }
  | { ok: true; match: MatchWithAnalytics; side: DebriefSide };

async function loadApplicantMatch(id: string): Promise<LoadedMatch> {
  const auth = await getAuthUser();
  if (!auth) {
    return {
      ok: false,
      response: errorResponse("UNAUTHORIZED", "User not authenticated", 401),
    };
  }
  if (isAdminEmail(auth.email)) {
    return {
      ok: false,
      response: errorResponse("FORBIDDEN", "Applicant access required", 403),
    };
  }
  if (!auth.email) {
    return {
      ok: false,
      response: errorResponse("UNAUTHORIZED", "Email not available", 401),
    };
  }

  const applicant = await getApplicantByEmail(auth.email);
  if (!applicant) {
    return {
      ok: false,
      response: errorResponse("UNAUTHORIZED", "Applicant not found", 401),
    };
  }

  const match = await db.match.findFirst({
    where: {
      id,
      OR: [{ applicantId: applicant.id }, { partnerId: applicant.id }],
      notifiedAt: { not: null },
      deletedAt: null,
    },
    include: { analytics: true },
  });
  if (!match) {
    return {
      ok: false,
      response: errorResponse("NOT_FOUND", "Match not found", 404),
    };
  }

  const side: DebriefSide =
    match.applicantId === applicant.id ? "applicant" : "partner";

  return { ok: true, match, side };
}

function parseDebriefBody(
  body: unknown,
): { ok: true; patch: DebriefPatch } | { ok: false; response: Response } {
  const { rating, feedback, dateHappened, wouldSeeAgain } = (body ??
    {}) as DebriefBody;

  if (
    rating !== undefined &&
    (!Number.isInteger(rating) || rating < 1 || rating > 5)
  ) {
    return {
      ok: false,
      response: errorResponse(
        "INVALID_BODY",
        "rating must be an integer 1-5",
        400,
      ),
    };
  }
  if (feedback !== undefined && typeof feedback !== "string") {
    return {
      ok: false,
      response: errorResponse("INVALID_BODY", "feedback must be a string", 400),
    };
  }
  if (dateHappened !== undefined && typeof dateHappened !== "boolean") {
    return {
      ok: false,
      response: errorResponse(
        "INVALID_BODY",
        "dateHappened must be a boolean",
        400,
      ),
    };
  }
  if (wouldSeeAgain !== undefined && typeof wouldSeeAgain !== "boolean") {
    return {
      ok: false,
      response: errorResponse(
        "INVALID_BODY",
        "wouldSeeAgain must be a boolean",
        400,
      ),
    };
  }
  if (
    rating === undefined &&
    feedback === undefined &&
    dateHappened === undefined &&
    wouldSeeAgain === undefined
  ) {
    return {
      ok: false,
      response: errorResponse("INVALID_BODY", "Nothing to save", 400),
    };
  }

  return {
    ok: true,
    patch: { rating, feedback, dateHappened, wouldSeeAgain },
  };
}

/**
 * The caller's saved post-date debrief, if any. Only this side is returned.
 */
export async function GET(
  _request: Request,
  { params }: RouteContext,
): Promise<Response> {
  const { id } = await params;
  const loaded = await loadApplicantMatch(id);
  if (!loaded.ok) {
    return loaded.response;
  }

  const { match, side } = loaded;
  const debrief = resolveSavedDebrief({
    day30FollowUp: match.day30FollowUp,
    side,
    analytics: match.analytics
      ? {
          applicantRating: match.analytics.applicantRating,
          applicantFeedback: match.analytics.applicantFeedback,
          partnerRating: match.analytics.partnerRating,
          partnerFeedback: match.analytics.partnerFeedback,
        }
      : null,
  });

  return successResponse({ debrief });
}

/**
 * Applicant post-date debrief. Captures structured feedback into
 * MatchAnalytics (side-aware) and merges a copy into the match's
 * day30FollowUp JSON. Omitted fields keep their previously saved values.
 * The JSON merge is one UPDATE against the current row, so a concurrent
 * submit from the other person cannot drop their side.
 * The conversational agent-led debrief is a later PR.
 */
export async function POST(
  request: Request,
  { params }: RouteContext,
): Promise<Response> {
  const { id } = await params;
  const loaded = await loadApplicantMatch(id);
  if (!loaded.ok) {
    return loaded.response;
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse("INVALID_JSON", "Request body must be JSON", 400);
  }

  const parsed = parseDebriefBody(body);
  if (!parsed.ok) {
    return parsed.response;
  }

  const { match, side } = loaded;
  const { rating, feedback, dateHappened } = parsed.patch;
  const isApplicantSide = side === "applicant";

  const analyticsData: {
    applicantRating?: number;
    applicantFeedback?: string;
    partnerRating?: number;
    partnerFeedback?: string;
    dateCompleted?: boolean;
    dateCompletedAt?: Date;
  } = {};
  if (rating !== undefined) {
    analyticsData[isApplicantSide ? "applicantRating" : "partnerRating"] =
      rating;
  }
  if (feedback !== undefined) {
    analyticsData[isApplicantSide ? "applicantFeedback" : "partnerFeedback"] =
      feedback;
  }
  if (dateHappened === true && !match.analytics?.dateCompleted) {
    analyticsData.dateCompleted = true;
    analyticsData.dateCompletedAt = new Date();
  }

  const submittedAt = new Date().toISOString();
  const wroteFollowUp = await db.$transaction(async (tx) => {
    if (Object.keys(analyticsData).length > 0) {
      await tx.matchAnalytics.upsert({
        where: { matchId: match.id },
        update: analyticsData,
        create: { matchId: match.id, ...analyticsData },
      });
    }

    return atomicMergeSideDebrief(
      tx,
      match.id,
      side,
      parsed.patch,
      submittedAt,
    );
  });
  if (wroteFollowUp !== 1) {
    return errorResponse("NOT_FOUND", "Match not found", 404);
  }

  return successResponse({ ok: true });
}
