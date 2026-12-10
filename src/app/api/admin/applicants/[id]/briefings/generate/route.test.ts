import { beforeEach, describe, expect, it, vi } from "vitest";
import { getAuthUser, requireAdmin } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  BriefingError,
  generateBriefing,
} from "@/lib/agent/briefing-generator";
import { POST } from "./route";

vi.mock("@/lib/auth", () => ({
  getAuthUser: vi.fn(),
  requireAdmin: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    applicant: { findUnique: vi.fn() },
  },
}));

vi.mock("@/lib/agent/briefing-generator", () => {
  class BriefingError extends Error {
    readonly code: string;
    readonly status: number;
    constructor(code: string, message: string, status: number) {
      super(message);
      this.name = "BriefingError";
      this.code = code;
      this.status = status;
    }
  }
  return {
    BriefingError,
    generateBriefing: vi.fn(),
  };
});

const routeCtx = { params: Promise.resolve({ id: "applicant-a" }) };

function makeRequest(body: unknown): Request {
  return new Request(
    "http://localhost/api/admin/applicants/applicant-a/briefings/generate",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}

function asAdmin() {
  vi.mocked(getAuthUser).mockResolvedValue({
    userId: "admin-1",
    email: "admin@example.com",
  } as never);
  vi.mocked(requireAdmin).mockReturnValue(undefined);
  vi.mocked(db.applicant.findUnique).mockImplementation((async (args: {
    where: { id?: string };
  }) => (args.where.id ? { id: args.where.id } : null)) as never);
}

describe("POST /api/admin/applicants/[id]/briefings/generate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("maps missing consent to 403", async () => {
    asAdmin();
    vi.mocked(generateBriefing).mockRejectedValue(
      new BriefingError(
        "CONSENT_REQUIRED",
        "Candidate has not recorded consent to share a Tier 1 profile",
        403,
      ),
    );

    const res = await POST(
      makeRequest({ candidateId: "candidate-b", audience: "APPLICANT" }),
      routeCtx,
    );
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toMatchObject({
      error: { code: "CONSENT_REQUIRED" },
    });
  });

  it("maps revoked consent to 409", async () => {
    asAdmin();
    vi.mocked(generateBriefing).mockRejectedValue(
      new BriefingError(
        "CONSENT_REVOKED",
        "Candidate has paused their agent and is not sharing a Tier 1 profile",
        409,
      ),
    );

    const res = await POST(
      makeRequest({ candidateId: "candidate-b", audience: "APPLICANT" }),
      routeCtx,
    );
    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({
      error: { code: "CONSENT_REVOKED" },
    });
  });

  it("maps a missing model configuration to 503", async () => {
    asAdmin();
    vi.mocked(generateBriefing).mockRejectedValue(
      new BriefingError(
        "AGENT_NOT_CONFIGURED",
        "Gemini API key not configured (GOOGLE_GENERATIVE_AI_API_KEY)",
        503,
      ),
    );

    const res = await POST(
      makeRequest({ candidateId: "candidate-b" }),
      routeCtx,
    );
    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toMatchObject({
      error: { code: "AGENT_NOT_CONFIGURED" },
    });
  });

  it("returns the saved briefing", async () => {
    asAdmin();
    vi.mocked(generateBriefing).mockResolvedValue({
      id: "briefing-1",
      matchId: "match-1",
      content: { candidateId: "candidate-b", guidance: "Look closely." },
    } as never);

    const res = await POST(
      makeRequest({
        candidateId: "candidate-b",
        audience: "CURATOR",
        matchId: "match-1",
      }),
      routeCtx,
    );
    expect(res.status).toBe(201);
    await expect(res.json()).resolves.toMatchObject({
      briefing: {
        id: "briefing-1",
        content: { candidateId: "candidate-b" },
      },
    });
    expect(generateBriefing).toHaveBeenCalledWith({
      applicantId: "applicant-a",
      candidateId: "candidate-b",
      matchId: "match-1",
      audience: "CURATOR",
    });
  });
});
