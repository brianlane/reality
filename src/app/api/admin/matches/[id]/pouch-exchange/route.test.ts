import { beforeEach, describe, expect, it, vi } from "vitest";
import { PouchError, runPouchExchange } from "@/lib/agent/pouch";
import { POST } from "./route";

vi.mock("@/lib/auth", () => ({
  getAuthUser: vi.fn(),
  requireAdmin: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    match: { findUnique: vi.fn() },
  },
}));

vi.mock("@/lib/agent/pouch", () => {
  class PouchError extends Error {
    code: string;
    constructor(code: string, message: string) {
      super(message);
      this.name = "PouchError";
      this.code = code;
    }
  }
  return {
    PouchError,
    runPouchExchange: vi.fn(),
  };
});

const routeCtx = { params: Promise.resolve({ id: "match-1" }) };

function activeMatch(overrides: Record<string, unknown> = {}) {
  return {
    id: "match-1",
    applicantId: "applicant-a",
    partnerId: "applicant-b",
    applicant: { deletedAt: null },
    partner: { deletedAt: null },
    ...overrides,
  };
}

describe("POST /api/admin/matches/[id]/pouch-exchange", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    const { getAuthUser, requireAdmin } = await import("@/lib/auth");
    vi.mocked(getAuthUser).mockResolvedValue({
      userId: "admin-1",
      email: "admin@example.com",
    } as never);
    vi.mocked(requireAdmin).mockReturnValue(undefined as never);
  });

  it("returns 404 when the match is missing and does not exchange", async () => {
    const { db } = await import("@/lib/db");
    vi.mocked(db.match.findUnique).mockResolvedValue(null as never);

    const res = await POST(new Request("http://localhost"), routeCtx);

    expect(res.status).toBe(404);
    expect(runPouchExchange).not.toHaveBeenCalled();
  });

  it("returns 404 when a match participant is missing", async () => {
    const { db } = await import("@/lib/db");
    vi.mocked(db.match.findUnique).mockResolvedValue(
      activeMatch({ partner: null }) as never,
    );

    const res = await POST(new Request("http://localhost"), routeCtx);
    const body = await res.json();

    expect(res.status).toBe(404);
    expect(body.error.code).toBe("NOT_FOUND");
    expect(runPouchExchange).not.toHaveBeenCalled();
  });

  it("returns 409 and writes no exchange when an applicant is soft-deleted", async () => {
    const { db } = await import("@/lib/db");
    vi.mocked(db.match.findUnique).mockResolvedValue(
      activeMatch({
        applicant: { deletedAt: new Date("2026-12-01T00:00:00.000Z") },
      }) as never,
    );

    const res = await POST(new Request("http://localhost"), routeCtx);
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.error.code).toBe("APPLICANT_DELETED");
    expect(runPouchExchange).not.toHaveBeenCalled();
  });

  it("returns 409 when the exchange itself finds a soft-deleted applicant", async () => {
    const { db } = await import("@/lib/db");
    vi.mocked(db.match.findUnique).mockResolvedValue(activeMatch() as never);
    vi.mocked(runPouchExchange).mockRejectedValue(
      new PouchError(
        "APPLICANT_DELETED",
        "Exchange refused: one applicant has been deleted",
      ),
    );

    const res = await POST(new Request("http://localhost"), routeCtx);

    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({
      error: { code: "APPLICANT_DELETED" },
    });
  });

  it("exchanges active applicants", async () => {
    const { db } = await import("@/lib/db");
    vi.mocked(db.match.findUnique).mockResolvedValue(activeMatch() as never);
    vi.mocked(runPouchExchange).mockResolvedValue({
      pouchAtoB: { fromApplicantId: "applicant-a" },
      pouchBtoA: { fromApplicantId: "applicant-b" },
    } as never);

    const res = await POST(new Request("http://localhost"), routeCtx);

    expect(res.status).toBe(201);
    expect(runPouchExchange).toHaveBeenCalledWith("applicant-a", "applicant-b");
  });
});
