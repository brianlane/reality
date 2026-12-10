import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET, PUT } from "./route";

vi.mock("@/lib/auth", () => ({
  getAuthUser: vi.fn(),
  isAdminEmail: vi.fn(() => false),
}));

vi.mock("@/lib/applicant-helpers", () => ({
  getApplicantByEmail: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    agentConsent: { upsert: vi.fn() },
  },
}));

const ALL_DISABLED = {
  attachment: false,
  conflict: false,
  values: false,
  lifeArchitecture: false,
  readiness: false,
  family: false,
};

type StoredConsent = {
  dimensionToggles: Record<string, boolean> | null | undefined;
  pouchReviewMode: boolean;
  agentPaused: boolean;
};

function jsonRequest(body: unknown) {
  return new Request("http://localhost/api/applicant/agent/consent", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("/api/applicant/agent/consent", () => {
  let stored: StoredConsent;

  beforeEach(async () => {
    vi.clearAllMocks();
    stored = {
      dimensionToggles: {},
      pouchReviewMode: false,
      agentPaused: false,
    };

    const { getAuthUser } = await import("@/lib/auth");
    const { getApplicantByEmail } = await import("@/lib/applicant-helpers");
    const { db } = await import("@/lib/db");

    vi.mocked(getAuthUser).mockResolvedValue({
      userId: "user-1",
      email: "jane@example.com",
    });
    vi.mocked(getApplicantByEmail).mockResolvedValue({
      id: "app-1",
    } as never);

    vi.mocked(db.agentConsent.upsert).mockImplementation((async (args: {
      update?: Partial<StoredConsent>;
      create?: StoredConsent;
    }) => {
      const update = args.update ?? {};
      if (Object.prototype.hasOwnProperty.call(update, "dimensionToggles")) {
        stored.dimensionToggles = update.dimensionToggles;
      }
      if (update.pouchReviewMode !== undefined) {
        stored.pouchReviewMode = update.pouchReviewMode;
      }
      if (update.agentPaused !== undefined) {
        stored.agentPaused = update.agentPaused;
      }
      return {
        id: "consent-1",
        applicantId: "app-1",
        dimensionToggles: stored.dimensionToggles,
        pouchReviewMode: stored.pouchReviewMode,
        agentPaused: stored.agentPaused,
        updatedAt: new Date("2026-10-26T00:00:00.000Z"),
      };
    }) as never);
  });

  it("returns every dimension disabled when nothing has been saved", async () => {
    const { db } = await import("@/lib/db");
    stored.dimensionToggles = {};

    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.dimensionToggles).toEqual(ALL_DISABLED);

    expect(db.agentConsent.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          applicantId: "app-1",
          dimensionToggles: ALL_DISABLED,
          pouchReviewMode: false,
          agentPaused: false,
        }),
      }),
    );
  });

  it("treats an undefined toggle map as disabled", async () => {
    stored.dimensionToggles = undefined;

    const res = await GET();
    const body = await res.json();
    expect(body.dimensionToggles).toEqual(ALL_DISABLED);
  });

  it("persists an explicit opt-in and leaves the other dimensions disabled", async () => {
    const { db } = await import("@/lib/db");

    const res = await PUT(
      jsonRequest({ dimensionToggles: { attachment: true } }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.dimensionToggles).toEqual({
      ...ALL_DISABLED,
      attachment: true,
    });

    const update = vi.mocked(db.agentConsent.upsert).mock.calls.at(-1)?.[0]
      .update as { dimensionToggles: Record<string, boolean> };
    expect(update.dimensionToggles).toEqual({
      ...ALL_DISABLED,
      attachment: true,
    });

    const again = await GET();
    const persisted = await again.json();
    expect(persisted.dimensionToggles.attachment).toBe(true);
    expect(persisted.dimensionToggles.values).toBe(false);
  });

  it("rejects an unknown dimension without writing consent", async () => {
    const { db } = await import("@/lib/db");

    const res = await PUT(jsonRequest({ dimensionToggles: { secrets: true } }));
    expect(res.status).toBe(400);
    expect(db.agentConsent.upsert).not.toHaveBeenCalled();
  });
});
