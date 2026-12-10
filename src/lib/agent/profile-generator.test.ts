import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("ai", () => ({
  generateObject: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    questionnaireAnswer: { findMany: vi.fn() },
    agentProfile: { findUnique: vi.fn(), upsert: vi.fn() },
    applicant: { findUnique: vi.fn() },
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("./gemini", () => ({
  agentModel: vi.fn(() => "mock-model"),
  isAgentConfigured: vi.fn(() => true),
  AGENT_MODEL_ID: "gemini-test",
}));

import { generateObject } from "ai";
import { db } from "@/lib/db";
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
    vi.mocked(db.agentProfile.upsert).mockResolvedValue({} as never);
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
});

describe("scheduleAgentProfileAfterVoiceTranscript", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(isAgentConfigured).mockReturnValue(true);
    vi.mocked(generateObject).mockResolvedValue({
      object: dimensions,
    } as never);
    vi.mocked(db.agentProfile.upsert).mockResolvedValue({} as never);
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
    expect(db.agentProfile.upsert).toHaveBeenCalledOnce();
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
