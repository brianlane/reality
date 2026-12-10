import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "./route";

vi.mock("@/lib/auth", () => ({
  getAuthUser: vi.fn(),
  isAdminEmail: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    match: { findFirst: vi.fn(), update: vi.fn() },
    matchAnalytics: { upsert: vi.fn() },
  },
}));

vi.mock("@/lib/applicant-helpers", () => ({
  getApplicantByEmail: vi.fn(),
}));

const context = { params: Promise.resolve({ id: "match-1" }) };

function post(body: unknown) {
  return POST(
    new Request("http://localhost/api/applicant/matches/match-1/debrief", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    context,
  );
}

describe("applicant match debrief", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  async function asApplicant() {
    const { getAuthUser, isAdminEmail } = await import("@/lib/auth");
    const { getApplicantByEmail } = await import("@/lib/applicant-helpers");
    vi.mocked(getAuthUser).mockResolvedValue({
      userId: "user-1",
      email: "ada@example.com",
    });
    vi.mocked(isAdminEmail).mockReturnValue(false);
    vi.mocked(getApplicantByEmail).mockResolvedValue({
      id: "applicant-1",
    } as never);
  }

  it("preserves previously saved debrief fields on a partial POST", async () => {
    await asApplicant();
    const { db } = await import("@/lib/db");

    vi.mocked(db.match.findFirst).mockResolvedValue({
      id: "match-1",
      applicantId: "applicant-1",
      partnerId: "partner-1",
      day30FollowUp: {
        source: "follow-up",
        debriefs: {
          applicant: {
            rating: 4,
            feedback: "Easy conversation",
            dateHappened: true,
            wouldSeeAgain: true,
            submittedAt: "2026-10-01T00:00:00.000Z",
          },
          partner: {
            rating: 2,
            feedback: "partner note",
            dateHappened: false,
            wouldSeeAgain: false,
          },
        },
      },
      analytics: {
        dateCompleted: true,
        applicantRating: 4,
        applicantFeedback: "Easy conversation",
        partnerRating: 2,
        partnerFeedback: "partner note",
      },
    } as never);
    vi.mocked(db.match.update).mockResolvedValue({} as never);
    vi.mocked(db.matchAnalytics.upsert).mockResolvedValue({} as never);

    const res = await post({ wouldSeeAgain: false });
    expect(res.status).toBe(200);

    expect(db.matchAnalytics.upsert).not.toHaveBeenCalled();
    expect(db.match.update).toHaveBeenCalledTimes(1);
    const updateArg = vi.mocked(db.match.update).mock.calls[0][0];
    expect(updateArg.where).toEqual({ id: "match-1" });
    expect(updateArg.data.day30FollowUp).toMatchObject({
      source: "follow-up",
      debriefs: {
        applicant: {
          rating: 4,
          feedback: "Easy conversation",
          dateHappened: true,
          wouldSeeAgain: false,
        },
        partner: {
          rating: 2,
          feedback: "partner note",
          dateHappened: false,
          wouldSeeAgain: false,
        },
      },
    });
    const followUp = updateArg.data.day30FollowUp as {
      debriefs: { applicant: { submittedAt: string } };
    };
    expect(followUp.debriefs.applicant.submittedAt).toEqual(expect.any(String));
    expect(followUp.debriefs.applicant.submittedAt).not.toBe(
      "2026-10-01T00:00:00.000Z",
    );
  });

  it("updates only the analytics fields included in the partial POST", async () => {
    await asApplicant();
    const { db } = await import("@/lib/db");

    vi.mocked(db.match.findFirst).mockResolvedValue({
      id: "match-1",
      applicantId: "applicant-1",
      partnerId: "partner-1",
      day30FollowUp: null,
      analytics: null,
    } as never);
    vi.mocked(db.match.update).mockResolvedValue({} as never);
    vi.mocked(db.matchAnalytics.upsert).mockResolvedValue({} as never);

    const res = await post({ rating: 3 });
    expect(res.status).toBe(200);

    expect(db.matchAnalytics.upsert).toHaveBeenCalledWith({
      where: { matchId: "match-1" },
      update: { applicantRating: 3 },
      create: { matchId: "match-1", applicantRating: 3 },
    });
    const followUp = vi.mocked(db.match.update).mock.calls[0][0].data
      .day30FollowUp as { debriefs: { applicant: Record<string, unknown> } };
    expect(followUp.debriefs.applicant.rating).toBe(3);
    expect(followUp.debriefs.applicant.feedback).toBeUndefined();
    expect(followUp.debriefs.applicant.wouldSeeAgain).toBeUndefined();
  });

  it("returns the saved debrief for the caller's side", async () => {
    await asApplicant();
    const { db } = await import("@/lib/db");
    vi.mocked(db.match.findFirst).mockResolvedValue({
      id: "match-1",
      applicantId: "someone-else",
      partnerId: "applicant-1",
      day30FollowUp: {
        debriefs: {
          applicant: { rating: 1, feedback: "not mine" },
          partner: {
            rating: 5,
            feedback: "Would go again",
            dateHappened: true,
            wouldSeeAgain: true,
            submittedAt: "2026-10-03T00:00:00.000Z",
          },
        },
      },
      analytics: null,
    } as never);

    const res = await GET(
      new Request("http://localhost/api/applicant/matches/match-1/debrief"),
      context,
    );
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      debrief: {
        rating: 5,
        feedback: "Would go again",
        dateHappened: true,
        wouldSeeAgain: true,
        submittedAt: "2026-10-03T00:00:00.000Z",
      },
    });
  });
});
