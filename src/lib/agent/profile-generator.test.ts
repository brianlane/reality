import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

const { db } = vi.hoisted(() => {
  const db = {
    questionnaireAnswer: { findMany: vi.fn() },
    agentProfile: {
      findUnique: vi.fn(),
      updateMany: vi.fn(),
      create: vi.fn(),
    },
    applicant: { findUnique: vi.fn() },
    $transaction: vi.fn(),
  };
  db.$transaction.mockImplementation(() => {
    throw new Error(
      "AgentProfile writes must not use an interactive transaction; PostgreSQL aborts it after a unique violation",
    );
  });
  return { db };
});

vi.mock("ai", () => ({
  generateObject: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ db }));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("./gemini", () => ({
  agentModel: vi.fn(() => "mock-model"),
  isAgentConfigured: vi.fn(() => true),
  AGENT_MODEL_ID: "gemini-test",
}));

import { generateObject } from "ai";
import { logger } from "@/lib/logger";
import { isAgentConfigured } from "./gemini";
import {
  formatAnswer,
  generateAgentProfile,
  scheduleAgentProfileAfterVoiceTranscript,
} from "./profile-generator";

const dimensions = {
  attachment: { summary: "s", signals: ["a"], confidence: "low" as const },
  conflict: { summary: "s", signals: ["a"], confidence: "low" as const },
  values: { summary: "s", signals: ["a"], confidence: "low" as const },
  lifeArchitecture: {
    summary: "s",
    signals: ["a"],
    confidence: "low" as const,
  },
  readiness: { summary: "s", signals: ["a"], confidence: "low" as const },
  family: { summary: "s", signals: ["a"], confidence: "low" as const },
};

function answer(
  overrides: Partial<{
    updatedAt: Date;
    value: unknown;
    richText: string | null;
    voiceTranscript: string | null;
  }> = {},
) {
  return {
    updatedAt: new Date("2026-06-01T00:00:00Z"),
    value: null,
    richText: null,
    voiceTranscript: null,
    question: {
      prompt: "What do you want in a partner?",
      type: "TEXTAREA",
      section: { title: "Values" },
    },
    ...overrides,
  };
}

describe("formatAnswer", () => {
  it("uses a voice transcript when typed text is empty", () => {
    expect(
      formatAnswer(null, null, "  I want a quiet life near family.  "),
    ).toBe("I want a quiet life near family.");
    expect(formatAnswer("", null, "spoken only")).toBe("spoken only");
  });

  it("includes typed text and the voice transcript together", () => {
    expect(
      formatAnswer(
        "I prefer cities.",
        "ignored when value is set",
        "And kids.",
      ),
    ).toBe("I prefer cities.\n\nVoice transcript: And kids.");
  });

  it("includes rich text with a transcript when value is empty", () => {
    expect(formatAnswer("", "Typed in the editor.", "Spoken aside.")).toBe(
      "Typed in the editor.\n\nVoice transcript: Spoken aside.",
    );
  });

  it("includes structured values with a transcript", () => {
    expect(formatAnswer(["honesty", "humor"], null, "Said out loud.")).toBe(
      '["honesty","humor"]\n\nVoice transcript: Said out loud.',
    );
  });

  it("keeps typed-only answers unchanged", () => {
    expect(formatAnswer("hello", null, null)).toBe("hello");
    expect(formatAnswer("  ", "from rich text", "   ")).toBe("from rich text");
  });

  it("returns a placeholder when nothing was answered", () => {
    expect(formatAnswer(null, null, null)).toBe("[no answer]");
    expect(formatAnswer("", "  ", "  ")).toBe("[no answer]");
  });

  it("keeps both sides when typed text and the transcript are long", () => {
    const formatted = formatAnswer("T".repeat(1000), null, "V".repeat(1000));
    expect(formatted.startsWith("T")).toBe(true);
    expect(formatted).toContain("\n\nVoice transcript: ");
    expect(formatted).toContain("V");
    expect(formatted.length).toBeLessThanOrEqual(602);
  });
});

describe("generateAgentProfile", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(isAgentConfigured).mockReturnValue(true);
    vi.mocked(generateObject).mockResolvedValue({
      object: dimensions,
    } as never);
    vi.mocked(db.agentProfile.findUnique).mockResolvedValue(null as never);
    vi.mocked(db.agentProfile.updateMany).mockResolvedValue({
      count: 0,
    } as never);
    vi.mocked(db.agentProfile.create).mockResolvedValue({} as never);
  });

  it("sends a voice-only answer to the model instead of an empty answer", async () => {
    vi.mocked(db.questionnaireAnswer.findMany).mockResolvedValue([
      answer({ voiceTranscript: "I repair conflict by talking the same day." }),
    ] as never);

    await generateAgentProfile("app-1");

    expect(db.questionnaireAnswer.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          value: true,
          richText: true,
          voiceTranscript: true,
        }),
      }),
    );
    const prompt = vi.mocked(generateObject).mock.calls[0][0].prompt as string;
    expect(prompt).toContain("I repair conflict by talking the same day.");
    expect(prompt).not.toContain("[no answer]");
  });

  it("sends both typed text and the voice transcript", async () => {
    vi.mocked(db.questionnaireAnswer.findMany).mockResolvedValue([
      answer({
        value: "I want two kids.",
        voiceTranscript: "Location matters more than I typed.",
      }),
    ] as never);

    await generateAgentProfile("app-1");

    const prompt = vi.mocked(generateObject).mock.calls[0][0].prompt as string;
    expect(prompt).toContain("I want two kids.");
    expect(prompt).toContain(
      "Voice transcript: Location matters more than I typed.",
    );
  });

  it("stamps generatedAt with the snapshot time from before the model call", async () => {
    const snapshot = new Date("2026-06-01T12:00:00.000Z");
    const duringCall = new Date("2026-06-01T12:00:05.000Z");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(snapshot);

    vi.mocked(db.questionnaireAnswer.findMany).mockResolvedValue([
      answer({
        updatedAt: new Date("2026-06-01T11:00:00.000Z"),
        value: "answers read for this snapshot",
      }),
    ] as never);
    vi.mocked(generateObject).mockImplementation(async () => {
      vi.setSystemTime(duringCall);
      return { object: dimensions } as never;
    });

    try {
      await generateAgentProfile("app-1");
    } finally {
      vi.useRealTimers();
    }

    expect(db.agentProfile.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        applicantId: "app-1",
        generatedAt: snapshot,
        sources: { questionnaireAt: snapshot.toISOString() },
      }),
    });

    // Completion time would hide this answer: duringCall <= duringCall skips.
    // The stored stamp is the earlier snapshot, so the refresh still runs.
    vi.mocked(db.agentProfile.findUnique).mockResolvedValue({
      generatedAt: snapshot,
    } as never);
    vi.mocked(db.questionnaireAnswer.findMany).mockResolvedValue([
      answer({
        updatedAt: duringCall,
        voiceTranscript: "saved while Gemini was running",
      }),
    ] as never);
    vi.mocked(generateObject).mockClear();

    await generateAgentProfile("app-1");

    expect(generateObject).toHaveBeenCalledOnce();
  });

  it("does not let an older snapshot overwrite a newer profile", async () => {
    const older = new Date("2026-06-01T12:00:00.000Z");
    const newer = new Date("2026-06-01T12:00:02.000Z");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(older);

    const stored: { generatedAt: Date; dimensions: unknown } = {
      // Older than the answers, so this run is allowed to call the model.
      // The newer stamp is written by the other run while the model is in flight.
      generatedAt: new Date("2026-06-01T10:00:00.000Z"),
      dimensions: { previous: true },
    };

    vi.mocked(db.questionnaireAnswer.findMany).mockResolvedValue([
      answer({
        updatedAt: new Date("2026-06-01T11:00:00.000Z"),
        value: "answers from the older read",
      }),
    ] as never);
    vi.mocked(db.agentProfile.findUnique).mockImplementation(async () => ({
      id: "profile-1",
      generatedAt: stored.generatedAt,
    }));
    vi.mocked(db.agentProfile.updateMany).mockImplementation(async (args) => {
      const boundary = args.where?.generatedAt;
      const lt =
        boundary && typeof boundary === "object" && "lt" in boundary
          ? boundary.lt
          : undefined;
      const nextGeneratedAt = args.data?.generatedAt;
      if (
        stored.generatedAt &&
        lt instanceof Date &&
        nextGeneratedAt instanceof Date &&
        stored.generatedAt < lt
      ) {
        stored.generatedAt = nextGeneratedAt;
        stored.dimensions = args.data?.dimensions;
        return { count: 1 };
      }
      return { count: 0 };
    });
    vi.mocked(generateObject).mockImplementation(async () => {
      // A later run commits while this older call is still in flight.
      stored.generatedAt = newer;
      stored.dimensions = { newer: true };
      return { object: dimensions } as never;
    });

    try {
      await generateAgentProfile("app-1");
    } finally {
      vi.useRealTimers();
    }

    expect(stored.generatedAt).toEqual(newer);
    expect(stored.dimensions).toEqual({ newer: true });
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(db.agentProfile.create).not.toHaveBeenCalled();
    expect(db.agentProfile.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { applicantId: "app-1", generatedAt: { lt: older } },
        data: expect.objectContaining({ generatedAt: older }),
      }),
    );
  });

  it("keeps a newer profile when create loses a unique race", async () => {
    const older = new Date("2026-06-01T12:00:00.000Z");
    const newer = new Date("2026-06-01T12:00:02.000Z");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(older);

    const stored = {
      generatedAt: newer,
      dimensions: { newer: true } as unknown,
    };

    vi.mocked(db.questionnaireAnswer.findMany).mockResolvedValue([
      answer({
        updatedAt: new Date("2026-06-01T11:00:00.000Z"),
        value: "older snapshot",
      }),
    ] as never);
    // The read and the pre-create lookup both miss the row that the other
    // run inserts before create. The retry must be a new statement, not a
    // follow-up inside the aborted transaction.
    vi.mocked(db.agentProfile.findUnique).mockResolvedValue(null as never);
    vi.mocked(db.agentProfile.create).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
        code: "P2002",
        clientVersion: "test",
      }),
    );
    vi.mocked(db.agentProfile.updateMany).mockImplementation(async (args) => {
      const boundary = args.where?.generatedAt;
      const lt =
        boundary && typeof boundary === "object" && "lt" in boundary
          ? boundary.lt
          : undefined;
      const nextGeneratedAt = args.data?.generatedAt;
      if (
        lt instanceof Date &&
        nextGeneratedAt instanceof Date &&
        stored.generatedAt < lt
      ) {
        stored.generatedAt = nextGeneratedAt;
        stored.dimensions = args.data?.dimensions;
        return { count: 1 };
      }
      return { count: 0 };
    });

    try {
      await generateAgentProfile("app-1");
    } finally {
      vi.useRealTimers();
    }

    expect(stored.generatedAt).toEqual(newer);
    expect(stored.dimensions).toEqual({ newer: true });
    expect(db.$transaction).not.toHaveBeenCalled();
    const updateOrder = vi.mocked(db.agentProfile.updateMany).mock
      .invocationCallOrder;
    const createOrder = vi.mocked(db.agentProfile.create).mock
      .invocationCallOrder;
    expect(updateOrder).toHaveLength(2);
    expect(createOrder).toHaveLength(1);
    expect(updateOrder[0]).toBeLessThan(createOrder[0]);
    expect(createOrder[0]).toBeLessThan(updateOrder[1]);
    expect(logger.info).toHaveBeenCalledWith(
      "Agent profile write skipped: a newer snapshot is already stored",
      expect.objectContaining({ applicantId: "app-1" }),
    );
  });

  it("lands a newer snapshot after create loses a unique race", async () => {
    const older = new Date("2026-06-01T12:00:00.000Z");
    const newer = new Date("2026-06-01T12:00:02.000Z");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(newer);

    const stored = {
      present: false,
      generatedAt: older,
      dimensions: { previous: true } as unknown,
    };

    vi.mocked(db.questionnaireAnswer.findMany).mockResolvedValue([
      answer({
        updatedAt: new Date("2026-06-01T11:00:00.000Z"),
        voiceTranscript: "late transcript",
      }),
    ] as never);
    vi.mocked(db.agentProfile.findUnique).mockImplementation(
      async () =>
        (stored.present
          ? { id: "profile-1", generatedAt: stored.generatedAt }
          : null) as never,
    );
    vi.mocked(db.agentProfile.create).mockImplementation(async () => {
      // The other run inserted the first profile after our empty update.
      stored.present = true;
      stored.generatedAt = older;
      throw new Prisma.PrismaClientKnownRequestError(
        "Unique constraint failed",
        {
          code: "P2002",
          clientVersion: "test",
        },
      );
    });
    vi.mocked(db.agentProfile.updateMany).mockImplementation(async (args) => {
      const boundary = args.where?.generatedAt;
      const lt =
        boundary && typeof boundary === "object" && "lt" in boundary
          ? boundary.lt
          : undefined;
      const nextGeneratedAt = args.data?.generatedAt;
      if (
        !stored.present ||
        !(lt instanceof Date) ||
        !(nextGeneratedAt instanceof Date) ||
        !(stored.generatedAt < lt)
      ) {
        return { count: 0 };
      }
      stored.generatedAt = nextGeneratedAt;
      stored.dimensions = args.data?.dimensions;
      return { count: 1 };
    });

    try {
      await generateAgentProfile("app-1");
    } finally {
      vi.useRealTimers();
    }

    expect(db.$transaction).not.toHaveBeenCalled();
    expect(stored.present).toBe(true);
    expect(stored.generatedAt).toEqual(newer);
    expect(stored.dimensions).toEqual(
      expect.objectContaining({
        attachment: expect.objectContaining({ summary: "s" }),
      }),
    );
    expect(logger.info).toHaveBeenCalledWith(
      "Agent profile generated",
      expect.objectContaining({ applicantId: "app-1" }),
    );
  });
});

describe("scheduleAgentProfileAfterVoiceTranscript", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(isAgentConfigured).mockReturnValue(true);
    vi.mocked(generateObject).mockResolvedValue({
      object: dimensions,
    } as never);
    vi.mocked(db.agentProfile.updateMany).mockResolvedValue({
      count: 0,
    } as never);
    vi.mocked(db.agentProfile.create).mockResolvedValue({} as never);
    vi.mocked(db.questionnaireAnswer.findMany).mockResolvedValue([
      answer({ voiceTranscript: "Late transcript about family." }),
    ] as never);
  });

  it("regenerates when an agent profile already exists", async () => {
    vi.mocked(db.agentProfile.findUnique).mockResolvedValue({
      id: "profile-1",
      generatedAt: new Date("2026-05-01T00:00:00Z"),
    } as never);
    vi.mocked(db.applicant.findUnique).mockResolvedValue({
      submittedAt: null,
    } as never);

    await scheduleAgentProfileAfterVoiceTranscript("app-1");

    expect(generateObject).toHaveBeenCalledOnce();
    const prompt = vi.mocked(generateObject).mock.calls[0][0].prompt as string;
    expect(prompt).toContain("Late transcript about family.");
    expect(db.agentProfile.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          applicantId: "app-1",
          generatedAt: { lt: expect.any(Date) },
        }),
      }),
    );
  });

  it("regenerates after submission even before a profile row exists", async () => {
    vi.mocked(db.agentProfile.findUnique).mockResolvedValue(null as never);
    vi.mocked(db.applicant.findUnique).mockResolvedValue({
      submittedAt: new Date("2026-06-02T00:00:00Z"),
    } as never);

    await scheduleAgentProfileAfterVoiceTranscript("app-1");

    expect(generateObject).toHaveBeenCalledOnce();
  });

  it("does not generate for an unsubmitted applicant with no profile", async () => {
    vi.mocked(db.agentProfile.findUnique).mockResolvedValue(null as never);
    vi.mocked(db.applicant.findUnique).mockResolvedValue({
      submittedAt: null,
    } as never);

    await scheduleAgentProfileAfterVoiceTranscript("app-1");

    expect(db.questionnaireAnswer.findMany).not.toHaveBeenCalled();
    expect(generateObject).not.toHaveBeenCalled();
  });

  it("swallows lookup failures so transcription completion is unaffected", async () => {
    vi.mocked(db.agentProfile.findUnique).mockRejectedValue(
      new Error("db down"),
    );

    await expect(
      scheduleAgentProfileAfterVoiceTranscript("app-1"),
    ).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith(
      "Agent profile regeneration after voice transcript failed",
      expect.objectContaining({ applicantId: "app-1", error: "db down" }),
    );
    expect(generateObject).not.toHaveBeenCalled();
  });
});
