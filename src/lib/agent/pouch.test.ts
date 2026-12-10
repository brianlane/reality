import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { buildPouch, PouchError, runPouchExchange } from "./pouch";

vi.mock("@/lib/db", () => ({
  db: {
    applicant: { findFirst: vi.fn() },
    agentProfile: { findUnique: vi.fn() },
    agentConsent: { findUnique: vi.fn() },
    pouchExchange: { create: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

type ApplicantRow = { id: string; deletedAt: Date | null };

type Profile = {
  version: number;
  dimensions: Record<string, unknown> | null;
};

type Consent = {
  dimensionToggles: Record<string, unknown>;
  pouchReviewMode: boolean;
  agentPaused: boolean;
};

const applicants = new Map<string, ApplicantRow>();
const profiles = new Map<string, Profile | null>();
const consents = new Map<string, Consent | null>();

function keepApplicant(id: string, deletedAt: Date | null = null) {
  applicants.set(id, { id, deletedAt });
}

const attachment = { summary: "secure", signals: ["warm"] };
const conflict = { summary: "repairs quickly", signals: ["names the issue"] };
const values = { summary: "direct", signals: ["honesty"], confidence: "high" };

function hashPayload(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function standingConsent(
  toggles: Record<string, unknown>,
  extras: Partial<Consent> = {},
): Consent {
  return {
    dimensionToggles: toggles,
    pouchReviewMode: false,
    agentPaused: false,
    ...extras,
  };
}

beforeEach(() => {
  applicants.clear();
  profiles.clear();
  consents.clear();
  vi.clearAllMocks();

  vi.mocked(db.applicant.findFirst).mockImplementation((async (args: {
    where: { id?: string; deletedAt?: Date | null };
  }) => {
    const id = args.where.id;
    if (!id) return null;
    const row = applicants.get(id);
    if (!row) return null;
    if (args.where.deletedAt === null && row.deletedAt !== null) return null;
    return row;
  }) as never);
  vi.mocked(db.agentProfile.findUnique).mockImplementation((async (args: {
    where: { applicantId?: string };
  }) => {
    const applicantId = args.where.applicantId;
    return applicantId ? (profiles.get(applicantId) ?? null) : null;
  }) as never);
  vi.mocked(db.agentConsent.findUnique).mockImplementation((async (args: {
    where: { applicantId?: string };
  }) => {
    const applicantId = args.where.applicantId;
    return applicantId ? (consents.get(applicantId) ?? null) : null;
  }) as never);
  vi.mocked(db.pouchExchange.create).mockImplementation((async (args: {
    data: Record<string, unknown>;
  }) => ({
    id: "exchange",
    ...args.data,
  })) as never);
  vi.mocked(db.$transaction).mockResolvedValue([] as never);
});

describe("buildPouch", () => {
  it("shares only sharable dimensions with an explicit opt-in", async () => {
    keepApplicant("applicant-a");
    profiles.set("applicant-a", {
      version: 3,
      dimensions: {
        attachment,
        conflict,
        values,
        narrative: { summary: "raw story", signals: [] },
        malformed: { signals: ["no summary"] },
      },
    });
    consents.set(
      "applicant-a",
      standingConsent({
        attachment: true,
        conflict: false,
        narrative: true,
        malformed: true,
        values: "yes",
      }),
    );

    const pouch = await buildPouch("applicant-a");

    expect(pouch).toEqual({
      fromApplicantId: "applicant-a",
      profileVersion: 3,
      dimensions: { attachment },
    });
  });

  it("treats a missing consent record and absent keys as not shared", async () => {
    keepApplicant("applicant-a");
    profiles.set("applicant-a", {
      version: 1,
      dimensions: { attachment, values },
    });
    consents.set("applicant-a", null);

    await expect(buildPouch("applicant-a")).rejects.toMatchObject({
      code: "NO_DIMENSIONS",
    });

    consents.set("applicant-a", standingConsent({}));
    await expect(buildPouch("applicant-a")).rejects.toBeInstanceOf(PouchError);
  });

  it("shares nothing while the agent is paused", async () => {
    keepApplicant("applicant-a");
    profiles.set("applicant-a", {
      version: 1,
      dimensions: { attachment },
    });
    consents.set(
      "applicant-a",
      standingConsent({ attachment: true }, { agentPaused: true }),
    );

    await expect(buildPouch("applicant-a")).resolves.toBeNull();
  });

  it("returns null for a soft-deleted applicant and shares nothing", async () => {
    keepApplicant("applicant-a", new Date("2026-12-01T00:00:00.000Z"));
    profiles.set("applicant-a", {
      version: 1,
      dimensions: { attachment },
    });
    consents.set("applicant-a", standingConsent({ attachment: true }));

    await expect(buildPouch("applicant-a")).resolves.toBeNull();
  });

  it("drops non-string signals and confidence before they cross the boundary", async () => {
    keepApplicant("applicant-a");
    profiles.set("applicant-a", {
      version: 5,
      dimensions: {
        attachment: {
          summary: "secure",
          signals: ["warm", { leak: true }, 1, null, "steady"],
          confidence: { level: "high" },
        },
        values: {
          summary: "direct",
          signals: "not-an-array",
          confidence: "high",
        },
        conflict: {
          summary: "repairs",
          signals: [],
          confidence: 0.9,
        },
      },
    });
    consents.set(
      "applicant-a",
      standingConsent({ attachment: true, values: true, conflict: true }),
    );

    const pouch = await buildPouch("applicant-a");

    expect(pouch?.dimensions).toEqual({
      attachment: { summary: "secure", signals: ["warm", "steady"] },
      values: { summary: "direct", signals: [], confidence: "high" },
      conflict: { summary: "repairs", signals: [] },
    });
  });

  it("rejects an applicant with no profile", async () => {
    keepApplicant("applicant-a");
    profiles.set("applicant-a", null);
    consents.set("applicant-a", standingConsent({ attachment: true }));

    await expect(buildPouch("applicant-a")).rejects.toMatchObject({
      code: "NO_PROFILE",
    });
  });
});

describe("runPouchExchange", () => {
  function seedPair() {
    keepApplicant("applicant-a");
    keepApplicant("applicant-b");
    profiles.set("applicant-a", {
      version: 2,
      dimensions: { attachment, conflict, values },
    });
    profiles.set("applicant-b", {
      version: 4,
      dimensions: { attachment, values },
    });
    consents.set(
      "applicant-a",
      standingConsent({ attachment: true, conflict: false }),
    );
    consents.set("applicant-b", standingConsent({ values: true }));
  }

  it("records standing consent as a null consentedAt on both audit rows", async () => {
    seedPair();

    const result = await runPouchExchange("applicant-a", "applicant-b");

    expect(result.pouchAtoB.dimensions).toEqual({ attachment });
    expect(result.pouchBtoA.dimensions).toEqual({ values });
    expect(db.pouchExchange.create).toHaveBeenNthCalledWith(1, {
      data: {
        fromApplicantId: "applicant-a",
        toApplicantId: "applicant-b",
        dimensionsShared: ["attachment"],
        payloadHash: hashPayload(result.pouchAtoB),
        consentedAt: null,
      },
    });
    expect(db.pouchExchange.create).toHaveBeenNthCalledWith(2, {
      data: {
        fromApplicantId: "applicant-b",
        toApplicantId: "applicant-a",
        dimensionsShared: ["values"],
        payloadHash: hashPayload(result.pouchBtoA),
        consentedAt: null,
      },
    });
    expect(db.$transaction).toHaveBeenCalledOnce();
  });

  it("refuses the exchange when either principal requires review", async () => {
    seedPair();
    consents.set(
      "applicant-b",
      standingConsent({ values: true }, { pouchReviewMode: true }),
    );

    await expect(
      runPouchExchange("applicant-a", "applicant-b"),
    ).rejects.toMatchObject({ code: "REVIEW_REQUIRED" });
    expect(db.pouchExchange.create).not.toHaveBeenCalled();
  });

  it("refuses the exchange and writes no audit rows when either applicant is soft-deleted", async () => {
    seedPair();
    keepApplicant("applicant-b", new Date("2026-12-01T00:00:00.000Z"));

    await expect(
      runPouchExchange("applicant-a", "applicant-b"),
    ).rejects.toMatchObject({ code: "APPLICANT_DELETED" });
    expect(db.pouchExchange.create).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("refuses the exchange when either agent is paused", async () => {
    seedPair();
    consents.set(
      "applicant-a",
      standingConsent({ attachment: true }, { agentPaused: true }),
    );

    await expect(
      runPouchExchange("applicant-a", "applicant-b"),
    ).rejects.toMatchObject({ code: "PAUSED" });
    expect(db.pouchExchange.create).not.toHaveBeenCalled();
  });
});
