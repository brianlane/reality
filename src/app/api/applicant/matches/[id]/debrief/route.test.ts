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
    $transaction: vi.fn(),
    $executeRaw: vi.fn(),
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

function readRawCall(executeRaw: { mock: { calls: unknown[][] } }): {
  sql: string;
  values: unknown[];
} {
  const call = executeRaw.mock.calls[0];
  if (!call) {
    throw new Error("expected $executeRaw to be called");
  }
  const [strings, ...values] = call as [TemplateStringsArray, ...unknown[]];
  return { sql: Array.from(strings).join(" "), values };
}

describe("applicant match debrief", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    const { db } = await import("@/lib/db");
    vi.mocked(db.$transaction).mockImplementation((async (
      callback: (tx: typeof db) => unknown,
    ) => callback(db)) as never);
    vi.mocked(db.$executeRaw).mockResolvedValue(1 as never);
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
    vi.mocked(db.matchAnalytics.upsert).mockResolvedValue({} as never);

    const res = await post({ wouldSeeAgain: false });
    expect(res.status).toBe(200);

    expect(db.matchAnalytics.upsert).not.toHaveBeenCalled();
    expect(db.match.update).not.toHaveBeenCalled();
    expect(db.$transaction).toHaveBeenCalledTimes(1);

    const { sql, values } = readRawCall(vi.mocked(db.$executeRaw));
    expect(sql).toContain("jsonb_build_object");
    expect(sql).toContain("'debriefs'");
    expect(sql).toContain('"day30FollowUp"');
    expect(sql).toContain("||");
    expect(sql).not.toMatch(/jsonb_set/);
    expect(values).toContain("match-1");
    expect(values).toContain("applicant");
    const patch = values.find(
      (value) => typeof value === "string" && value.includes("wouldSeeAgain"),
    );
    expect(JSON.parse(String(patch))).toEqual({
      wouldSeeAgain: false,
      submittedAt: expect.any(String),
    });
    expect(
      values.some(
        (value) => typeof value === "string" && value.includes("partner note"),
      ),
    ).toBe(false);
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
    vi.mocked(db.matchAnalytics.upsert).mockResolvedValue({} as never);

    const res = await post({ rating: 3 });
    expect(res.status).toBe(200);

    expect(db.matchAnalytics.upsert).toHaveBeenCalledWith({
      where: { matchId: "match-1" },
      update: { applicantRating: 3 },
      create: { matchId: "match-1", applicantRating: 3 },
    });
    const { values } = readRawCall(vi.mocked(db.$executeRaw));
    const patch = values.find(
      (value) => typeof value === "string" && value.includes("rating"),
    );
    expect(JSON.parse(String(patch))).toMatchObject({ rating: 3 });
    expect(JSON.parse(String(patch))).not.toHaveProperty("feedback");
    expect(JSON.parse(String(patch))).not.toHaveProperty("wouldSeeAgain");
    expect(db.match.update).not.toHaveBeenCalled();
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

  it("does not prefill dateHappened from the shared dateCompleted flag", async () => {
    await asApplicant();
    const { db } = await import("@/lib/db");
    vi.mocked(db.match.findFirst).mockResolvedValue({
      id: "match-1",
      applicantId: "someone-else",
      partnerId: "applicant-1",
      day30FollowUp: {
        debriefs: {
          applicant: {
            rating: 4,
            feedback: "Theirs",
            dateHappened: true,
            wouldSeeAgain: true,
          },
        },
      },
      analytics: {
        dateCompleted: true,
        applicantRating: 4,
        applicantFeedback: "Theirs",
        partnerRating: null,
        partnerFeedback: null,
      },
    } as never);

    const res = await GET(
      new Request("http://localhost/api/applicant/matches/match-1/debrief"),
      context,
    );
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ debrief: null });
  });
});
