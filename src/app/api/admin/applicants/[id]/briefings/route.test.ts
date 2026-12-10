import { beforeEach, describe, expect, it, vi } from "vitest";
import { getAuthUser, requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";
import { GET } from "./route";

vi.mock("@/lib/auth", () => ({
  getAuthUser: vi.fn(),
  requireAdmin: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    applicant: { findUnique: vi.fn() },
    briefing: { findMany: vi.fn() },
  },
}));

const routeCtx = { params: Promise.resolve({ id: "applicant-a" }) };

describe("GET /api/admin/applicants/[id]/briefings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getAuthUser).mockResolvedValue({
      userId: "admin-1",
      email: "admin@example.com",
    } as never);
    vi.mocked(requireAdmin).mockReturnValue(undefined);
    vi.mocked(db.applicant.findUnique).mockResolvedValue({
      id: "applicant-a",
    } as never);
  });

  it("surfaces the candidate stored on each briefing", async () => {
    vi.mocked(db.briefing.findMany).mockResolvedValue([
      {
        id: "briefing-1",
        audience: "APPLICANT",
        content: {
          guidance: "Start with repair.",
          candidateId: "candidate-b",
        },
        matchId: "match-1",
        model: "gemini-test",
        createdAt: new Date("2026-06-01T00:00:00.000Z"),
        agentProfile: { id: "profile-a", version: 2, depth: "THIN" },
      },
      {
        id: "briefing-2",
        audience: "CURATOR",
        content: { guidance: "Different pair." },
        matchId: null,
        model: "gemini-test",
        createdAt: new Date("2026-05-01T00:00:00.000Z"),
        agentProfile: null,
      },
    ] as never);

    const res = await GET(new Request("http://localhost/briefings"), routeCtx);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      briefings: [
        { id: "briefing-1", candidateId: "candidate-b", matchId: "match-1" },
        { id: "briefing-2", candidateId: null, matchId: null },
      ],
    });
  });
});
