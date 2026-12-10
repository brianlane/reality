import { beforeEach, describe, expect, it, vi } from "vitest";
import { getAuthUser, isAdminEmail } from "@/lib/auth";
import { getApplicantByEmail } from "@/lib/applicant-helpers";
import { db } from "@/lib/db";
import { GET } from "./route";

vi.mock("@/lib/auth", () => ({
  getAuthUser: vi.fn(),
  isAdminEmail: vi.fn(),
}));

vi.mock("@/lib/applicant-helpers", () => ({
  getApplicantByEmail: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    briefing: { findMany: vi.fn() },
  },
}));

describe("GET /api/applicant/agent/briefings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getAuthUser).mockResolvedValue({
      userId: "user-1",
      email: "person@example.com",
    } as never);
    vi.mocked(isAdminEmail).mockReturnValue(false);
    vi.mocked(getApplicantByEmail).mockResolvedValue({
      id: "applicant-a",
    } as never);
  });

  it("surfaces which candidate each applicant-facing briefing describes", async () => {
    vi.mocked(db.briefing.findMany).mockResolvedValue([
      {
        id: "briefing-1",
        audience: "APPLICANT",
        content: {
          guidance: "Ask about repair.",
          candidateId: "candidate-b",
        },
        matchId: null,
        createdAt: new Date("2026-06-01T00:00:00.000Z"),
      },
      {
        id: "briefing-2",
        audience: "APPLICANT",
        content: {
          guidance: "Ask about pace.",
          candidateId: "candidate-c",
        },
        matchId: "match-2",
        createdAt: new Date("2026-05-01T00:00:00.000Z"),
      },
    ] as never);

    const res = await GET();
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      briefings: [
        { id: "briefing-1", candidateId: "candidate-b", matchId: null },
        { id: "briefing-2", candidateId: "candidate-c", matchId: "match-2" },
      ],
    });
  });
});
