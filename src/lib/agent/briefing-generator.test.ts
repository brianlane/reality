import { beforeEach, describe, expect, it, vi } from "vitest";
import { generateObject } from "ai";
import { db } from "@/lib/db";
import { calculateWeightedCompatibility } from "@/lib/matching/weighted-compatibility";
import { isAgentConfigured } from "./gemini";
import { BriefingError, generateBriefing } from "./briefing-generator";

vi.mock("ai", () => ({
  generateObject: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    applicant: { findFirst: vi.fn() },
    agentProfile: { findUnique: vi.fn() },
    agentConsent: { findUnique: vi.fn() },
    pouchExchange: { findFirst: vi.fn() },
    questionnaireQuestion: { findMany: vi.fn() },
    match: { findFirst: vi.fn() },
    briefing: { create: vi.fn() },
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/matching/weighted-compatibility", () => ({
  calculateWeightedCompatibility: vi.fn(),
}));

vi.mock("./gemini", () => ({
  agentModel: vi.fn(() => ({ id: "mock-model" })),
  isAgentConfigured: vi.fn(() => true),
  AGENT_MODEL_ID: "gemini-test",
}));

type ApplicantRow = { id: string; deletedAt: Date | null };

type Profile = {
  id: string;
  version: number;
  dimensions: Record<string, unknown> | null;
};

type Consent = {
  dimensionToggles: Record<string, unknown>;
  pouchReviewMode: boolean;
  agentPaused: boolean;
  deletedAt: Date | null;
};

type Exchange = {
  id: string;
  fromApplicantId: string;
  toApplicantId: string;
  dimensionsShared: string[];
  consentedAt: Date | null;
  createdAt: Date;
};

type MatchRow = {
  id: string;
  applicantId: string;
  partnerId: string;
  deletedAt: Date | null;
  createdAt: Date;
};

const applicants = new Map<string, ApplicantRow>();
const profiles = new Map<string, Profile | null>();
const consents = new Map<string, Consent | null>();
const exchanges: Exchange[] = [];
const questions = new Map<string, string>();
const matches: MatchRow[] = [];

const attachment = { summary: "secure-attach", signals: ["warm"] };
const conflict = { summary: "conflict-secret", signals: ["sharp"] };
const values = { summary: "values-only", signals: ["direct"] };
const narrative = { summary: "raw-narrative-secret", signals: ["unfiltered"] };

function keepApplicant(id: string, deletedAt: Date | null = null) {
  applicants.set(id, { id, deletedAt });
}

function standingConsent(
  toggles: Record<string, unknown>,
  extras: Partial<Consent> = {},
): Consent {
  return {
    dimensionToggles: toggles,
    pouchReviewMode: false,
    agentPaused: false,
    deletedAt: null,
    ...extras,
  };
}

function breakdown() {
  return [
    {
      questionId: "q-low-weight",
      prompt: "Favorite color",
      similarity: 0.95,
      weight: 0.1,
      effectiveWeight: 0.1,
      weightedScore: 0.095,
    },
    {
      questionId: "q-weak-heavy",
      prompt: "Do you want children?",
      similarity: 0.2,
      weight: 1,
      effectiveWeight: 4,
      weightedScore: 0.8,
    },
    {
      questionId: "q-weak-light",
      prompt: "Morning person",
      similarity: 0.2,
      weight: 1,
      effectiveWeight: 0.4,
      weightedScore: 0.08,
    },
    {
      questionId: "cm7dealbreaker",
      prompt: "[stale breakdown] relocate",
      similarity: 0.1,
      weight: 1,
      effectiveWeight: 1,
      weightedScore: 0.1,
    },
  ];
}

function seedProfiles() {
  keepApplicant("applicant-a");
  keepApplicant("candidate-b");
  profiles.set("applicant-a", {
    id: "profile-a",
    version: 2,
    dimensions: {
      attachment: { summary: "subject-side", signals: ["steady"] },
    },
  });
  profiles.set("candidate-b", {
    id: "profile-b",
    version: 4,
    dimensions: { attachment, conflict, values, narrative },
  });
}

function seedStandingShare() {
  seedProfiles();
  consents.set(
    "candidate-b",
    standingConsent({ attachment: true, conflict: false, values: false }),
  );
}

function promptText(): string {
  const call = vi.mocked(generateObject).mock.calls.at(-1)?.[0] as
    | { prompt?: string }
    | undefined;
  return call?.prompt ?? "";
}

function createdData() {
  const call = vi.mocked(db.briefing.create).mock.calls.at(-1)?.[0] as {
    data: {
      applicantId: string;
      matchId: string | null;
      audience: string;
      content: {
        candidateId?: string;
        compatibilityScore?: number;
        guidance?: string;
      };
    };
  };
  return call.data;
}

beforeEach(() => {
  applicants.clear();
  profiles.clear();
  consents.clear();
  exchanges.length = 0;
  questions.clear();
  matches.length = 0;
  vi.clearAllMocks();
  vi.mocked(isAgentConfigured).mockReturnValue(true);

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

  vi.mocked(db.pouchExchange.findFirst).mockImplementation((async (args: {
    where?: {
      fromApplicantId?: string;
      toApplicantId?: string;
      consentedAt?: { not?: Date | null };
    };
  }) => {
    const where = args.where ?? {};
    const found = exchanges
      .filter((row) => {
        if (
          where.fromApplicantId &&
          row.fromApplicantId !== where.fromApplicantId
        ) {
          return false;
        }
        if (where.toApplicantId && row.toApplicantId !== where.toApplicantId) {
          return false;
        }
        if (where.consentedAt && "not" in where.consentedAt) {
          if (where.consentedAt.not === null && row.consentedAt === null) {
            return false;
          }
        }
        return true;
      })
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return found[0] ?? null;
  }) as never);

  vi.mocked(db.questionnaireQuestion.findMany).mockImplementation(
    (async (args: { where: { id: { in: string[] } } }) => {
      return args.where.id.in
        .filter((id) => questions.has(id))
        .map((id) => ({ id, prompt: questions.get(id) ?? "" }));
    }) as never,
  );

  vi.mocked(db.match.findFirst).mockImplementation((async (args: {
    where: {
      id?: string;
      deletedAt?: Date | null;
      OR?: Array<{ applicantId: string; partnerId: string }>;
    };
    orderBy?: { createdAt?: "asc" | "desc" };
  }) => {
    const where = args.where;
    const found = matches.filter((row) => {
      if (where.id && row.id !== where.id) return false;
      if (where.deletedAt === null && row.deletedAt !== null) return false;
      if (where.OR) {
        const paired = where.OR.some(
          (clause) =>
            row.applicantId === clause.applicantId &&
            row.partnerId === clause.partnerId,
        );
        if (!paired) return false;
      }
      return true;
    });
    if (args.orderBy?.createdAt === "desc") {
      found.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    }
    return found[0] ? { id: found[0].id } : null;
  }) as never);

  vi.mocked(db.briefing.create).mockImplementation((async (args: {
    data: Record<string, unknown>;
  }) => ({
    id: "briefing-1",
    ...args.data,
  })) as never);

  vi.mocked(generateObject).mockResolvedValue({
    object: {
      guidance: "Name the difference early.",
      faultLines: [{ title: "Pace", detail: "One of you decides faster." }],
      threads: [
        {
          prompt: "What does a good repair look like?",
          why: "Conflict styles are the live gap.",
        },
      ],
    },
  } as never);

  vi.mocked(calculateWeightedCompatibility).mockResolvedValue({
    score: 42,
    dealbreakersViolated: [],
    questionsScored: 4,
    breakdown: breakdown(),
  });
});

describe("generateBriefing applicant consent", () => {
  it("sends only the consent-filtered pouch for an applicant-facing briefing", async () => {
    seedStandingShare();

    await generateBriefing({
      applicantId: "applicant-a",
      candidateId: "candidate-b",
      audience: "APPLICANT",
    });

    const prompt = promptText();
    expect(prompt).toContain("consent-filtered Tier 1 pouch");
    expect(prompt).toContain("secure-attach");
    expect(prompt).not.toContain("conflict-secret");
    expect(prompt).not.toContain("values-only");
    expect(prompt).not.toContain("raw-narrative-secret");
    expect(createdData().content).not.toHaveProperty("compatibilityScore");
    expect(createdData().content.candidateId).toBe("candidate-b");
  });

  it("refuses when the candidate has no consent record", async () => {
    seedProfiles();
    consents.set("candidate-b", null);

    await expect(
      generateBriefing({
        applicantId: "applicant-a",
        candidateId: "candidate-b",
        audience: "APPLICANT",
      }),
    ).rejects.toMatchObject({
      name: "BriefingError",
      code: "CONSENT_REQUIRED",
      status: 403,
    });
    expect(generateObject).not.toHaveBeenCalled();
    expect(db.briefing.create).not.toHaveBeenCalled();
  });

  it("refuses when no Tier 1 dimension is explicitly enabled", async () => {
    seedProfiles();
    consents.set("candidate-b", standingConsent({ attachment: false }));

    await expect(
      generateBriefing({
        applicantId: "applicant-a",
        candidateId: "candidate-b",
        audience: "APPLICANT",
      }),
    ).rejects.toMatchObject({ code: "CONSENT_REQUIRED", status: 403 });
    expect(generateObject).not.toHaveBeenCalled();
  });

  it("treats a prior exchange with sharing now disabled as revoked", async () => {
    seedProfiles();
    consents.set("candidate-b", standingConsent({ attachment: false }));
    exchanges.push({
      id: "exchange-1",
      fromApplicantId: "candidate-b",
      toApplicantId: "applicant-a",
      dimensionsShared: ["attachment"],
      consentedAt: new Date("2026-01-01T00:00:00.000Z"),
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    });

    await expect(
      generateBriefing({
        applicantId: "applicant-a",
        candidateId: "candidate-b",
        audience: "APPLICANT",
      }),
    ).rejects.toMatchObject({ code: "CONSENT_REVOKED", status: 409 });
    expect(generateObject).not.toHaveBeenCalled();
  });

  it("refuses a paused candidate", async () => {
    seedProfiles();
    consents.set(
      "candidate-b",
      standingConsent({ attachment: true }, { agentPaused: true }),
    );

    await expect(
      generateBriefing({
        applicantId: "applicant-a",
        candidateId: "candidate-b",
        audience: "APPLICANT",
      }),
    ).rejects.toMatchObject({ code: "CONSENT_REVOKED", status: 409 });
    expect(generateObject).not.toHaveBeenCalled();
  });

  it("refuses a soft-deleted candidate", async () => {
    seedProfiles();
    keepApplicant("candidate-b", new Date("2026-12-01T00:00:00.000Z"));
    consents.set("candidate-b", standingConsent({ attachment: true }));

    await expect(
      generateBriefing({
        applicantId: "applicant-a",
        candidateId: "candidate-b",
        audience: "APPLICANT",
      }),
    ).rejects.toMatchObject({ code: "CANDIDATE_DELETED", status: 409 });
    expect(generateObject).not.toHaveBeenCalled();
  });

  it("refuses a soft-deleted consent row", async () => {
    seedProfiles();
    consents.set(
      "candidate-b",
      standingConsent(
        { attachment: true },
        { deletedAt: new Date("2026-11-01T00:00:00.000Z") },
      ),
    );

    await expect(
      generateBriefing({
        applicantId: "applicant-a",
        candidateId: "candidate-b",
        audience: "APPLICANT",
      }),
    ).rejects.toMatchObject({ code: "CONSENT_REVOKED", status: 409 });
    expect(generateObject).not.toHaveBeenCalled();
  });

  it("requires a recorded pouch exchange when review mode is on", async () => {
    seedProfiles();
    consents.set(
      "candidate-b",
      standingConsent({ attachment: true }, { pouchReviewMode: true }),
    );
    exchanges.push({
      id: "standing-only",
      fromApplicantId: "candidate-b",
      toApplicantId: "applicant-a",
      dimensionsShared: ["attachment"],
      consentedAt: null,
      createdAt: new Date("2026-02-01T00:00:00.000Z"),
    });

    await expect(
      generateBriefing({
        applicantId: "applicant-a",
        candidateId: "candidate-b",
        audience: "APPLICANT",
      }),
    ).rejects.toMatchObject({ code: "CONSENT_REQUIRED", status: 403 });
    expect(generateObject).not.toHaveBeenCalled();
  });

  it("limits a review-mode briefing to the dimensions on the recorded exchange", async () => {
    seedProfiles();
    consents.set(
      "candidate-b",
      standingConsent(
        { attachment: true, values: true },
        { pouchReviewMode: true },
      ),
    );
    exchanges.push({
      id: "approved",
      fromApplicantId: "candidate-b",
      toApplicantId: "applicant-a",
      dimensionsShared: ["attachment"],
      consentedAt: new Date("2026-03-01T00:00:00.000Z"),
      createdAt: new Date("2026-03-01T00:00:00.000Z"),
    });

    await generateBriefing({
      applicantId: "applicant-a",
      candidateId: "candidate-b",
      audience: "APPLICANT",
    });

    const prompt = promptText();
    expect(prompt).toContain("secure-attach");
    expect(prompt).not.toContain("values-only");
    expect(prompt).not.toContain("raw-narrative-secret");
  });

  it("still lets a curator briefing use the unfiltered profile without consent", async () => {
    seedProfiles();
    consents.set("candidate-b", null);

    await generateBriefing({
      applicantId: "applicant-a",
      candidateId: "candidate-b",
      audience: "CURATOR",
    });

    const prompt = promptText();
    expect(prompt).toContain("raw-narrative-secret");
    expect(prompt).toContain("conflict-secret");
    expect(prompt).not.toContain("consent-filtered");
    expect(db.agentConsent.findUnique).not.toHaveBeenCalled();
    expect(createdData().content.compatibilityScore).toBe(42);
  });
});

describe("generateBriefing audience numbers", () => {
  it("keeps the compatibility score off the applicant prompt and on the curator prompt", async () => {
    seedStandingShare();

    await generateBriefing({
      applicantId: "applicant-a",
      candidateId: "candidate-b",
      audience: "APPLICANT",
    });

    const applicantCall = vi.mocked(generateObject).mock.calls.at(-1)?.[0] as {
      prompt: string;
      system: string;
    };
    const applicantPrompt = applicantCall.prompt;
    expect(applicantPrompt).not.toContain("score 42/100");
    expect(applicantPrompt).not.toContain("/100");
    expect(applicantPrompt).not.toContain('"similarity"');
    expect(applicantPrompt).not.toContain('"effectiveWeight"');
    expect(applicantPrompt).not.toContain("0.2");
    expect(applicantPrompt).not.toContain("0.95");
    expect(applicantPrompt).toContain("consent-filtered Tier 1 pouch");
    expect(applicantPrompt).toContain("secure-attach");
    expect(applicantPrompt).toContain("Where this pairing is in tension:");
    expect(applicantPrompt).toContain("- Do you want children?");
    expect(applicantPrompt).toContain("Where this pairing aligns:");
    expect(applicantPrompt).toContain("- Favorite color");
    expect(applicantPrompt).toContain("Do not include numeric scores");
    expect(applicantCall.system).toContain("Do not include numeric scores");
    expect(applicantCall.system).not.toContain("42");
    expect(applicantCall.system).not.toContain("/100");

    await generateBriefing({
      applicantId: "applicant-a",
      candidateId: "candidate-b",
      audience: "CURATOR",
    });

    const curatorPrompt = promptText();
    expect(curatorPrompt).toContain("score 42/100");
    expect(curatorPrompt).toContain('"similarity": 0.2');
    expect(curatorPrompt).toContain('"effectiveWeight": 4');
  });
});

describe("generateBriefing weak spots and dealbreakers", () => {
  it("ranks weak spots by similarity and reports weight separately", async () => {
    seedProfiles();

    await generateBriefing({
      applicantId: "applicant-a",
      candidateId: "candidate-b",
      audience: "CURATOR",
    });

    const prompt = promptText();
    const weakest = prompt.indexOf("Do you want children?");
    const tiedLighter = prompt.indexOf("Morning person");
    const wellMatched = prompt.indexOf("Favorite color");
    expect(weakest).toBeGreaterThan(-1);
    expect(weakest).toBeLessThan(tiedLighter);
    expect(tiedLighter).toBeLessThan(wellMatched);
    expect(prompt).toContain('"similarity": 0.2');
    expect(prompt).toContain('"effectiveWeight": 4');
    expect(prompt).not.toContain('"weightedScore"');
    expect(prompt).not.toContain('"score":');
  });

  it("sends questionnaire prompts for violated dealbreakers instead of ids", async () => {
    seedProfiles();
    questions.set("cm7dealbreaker", "Will you relocate for a partner?");
    vi.mocked(calculateWeightedCompatibility).mockResolvedValue({
      score: 0,
      dealbreakersViolated: ["cm7dealbreaker"],
      questionsScored: 4,
      breakdown: breakdown(),
    });

    await generateBriefing({
      applicantId: "applicant-a",
      candidateId: "candidate-b",
      audience: "CURATOR",
    });

    const dealbreakerSection =
      promptText().split("Weakest dimensions")[0] ?? "";
    expect(dealbreakerSection).toContain("- Will you relocate for a partner?");
    expect(dealbreakerSection).not.toContain("cm7dealbreaker");
    expect(dealbreakerSection).not.toContain("[stale breakdown]");
  });

  it("falls back to the scored prompt when the question row is gone", async () => {
    seedProfiles();
    vi.mocked(calculateWeightedCompatibility).mockResolvedValue({
      score: 0,
      dealbreakersViolated: ["cm7dealbreaker"],
      questionsScored: 4,
      breakdown: breakdown(),
    });

    await generateBriefing({
      applicantId: "applicant-a",
      candidateId: "candidate-b",
      audience: "CURATOR",
    });

    expect(promptText()).toContain("- [stale breakdown] relocate");
    expect(promptText()).not.toContain("cm7dealbreaker");
  });
});

describe("generateBriefing candidate association", () => {
  it("stores candidateId and a provided match that belongs to the pair", async () => {
    seedProfiles();
    matches.push(
      {
        id: "match-old",
        applicantId: "applicant-a",
        partnerId: "candidate-b",
        deletedAt: null,
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
      },
      {
        id: "match-new",
        applicantId: "candidate-b",
        partnerId: "applicant-a",
        deletedAt: null,
        createdAt: new Date("2026-06-01T00:00:00.000Z"),
      },
    );

    await generateBriefing({
      applicantId: "applicant-a",
      candidateId: "candidate-b",
      matchId: "match-old",
      audience: "CURATOR",
    });

    expect(createdData().matchId).toBe("match-old");
    expect(createdData().content.candidateId).toBe("candidate-b");
  });

  it("resolves the latest live match when the provided id is for another pair", async () => {
    seedProfiles();
    matches.push(
      {
        id: "match-other",
        applicantId: "applicant-a",
        partnerId: "someone-else",
        deletedAt: null,
        createdAt: new Date("2026-08-01T00:00:00.000Z"),
      },
      {
        id: "match-dead",
        applicantId: "applicant-a",
        partnerId: "candidate-b",
        deletedAt: new Date("2026-07-01T00:00:00.000Z"),
        createdAt: new Date("2026-07-01T00:00:00.000Z"),
      },
      {
        id: "match-live",
        applicantId: "candidate-b",
        partnerId: "applicant-a",
        deletedAt: null,
        createdAt: new Date("2026-02-01T00:00:00.000Z"),
      },
    );

    await generateBriefing({
      applicantId: "applicant-a",
      candidateId: "candidate-b",
      matchId: "match-other",
      audience: "CURATOR",
    });

    expect(createdData().matchId).toBe("match-live");
    expect(createdData().content.candidateId).toBe("candidate-b");
  });

  it("stores candidateId with a null match when the pair has no match", async () => {
    seedProfiles();

    await generateBriefing({
      applicantId: "applicant-a",
      candidateId: "candidate-b",
      audience: "CURATOR",
    });

    expect(createdData().matchId).toBeNull();
    expect(createdData().content.candidateId).toBe("candidate-b");
  });
});

describe("generateBriefing preconditions", () => {
  it("reports a missing Gemini configuration as a domain error", async () => {
    vi.mocked(isAgentConfigured).mockReturnValue(false);

    await expect(
      generateBriefing({
        applicantId: "applicant-a",
        candidateId: "candidate-b",
        audience: "CURATOR",
      }),
    ).rejects.toBeInstanceOf(BriefingError);
    await expect(
      generateBriefing({
        applicantId: "applicant-a",
        candidateId: "candidate-b",
        audience: "CURATOR",
      }),
    ).rejects.toMatchObject({ code: "AGENT_NOT_CONFIGURED", status: 503 });
    expect(db.agentProfile.findUnique).not.toHaveBeenCalled();
  });

  it("refuses when the subject has no agent profile", async () => {
    seedProfiles();
    profiles.set("applicant-a", null);

    await expect(
      generateBriefing({
        applicantId: "applicant-a",
        candidateId: "candidate-b",
        audience: "CURATOR",
      }),
    ).rejects.toMatchObject({ code: "NO_PROFILE", status: 409 });
  });
});
