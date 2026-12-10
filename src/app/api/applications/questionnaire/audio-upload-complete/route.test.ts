import { beforeEach, describe, expect, it, vi } from "vitest";

const { afterTasks, invoke, scheduleAgentProfileAfterVoiceTranscript } =
  vi.hoisted(() => ({
    afterTasks: [] as Array<() => Promise<void> | void>,
    invoke: vi.fn(),
    scheduleAgentProfileAfterVoiceTranscript: vi.fn(),
  }));

vi.mock("next/server", async () => {
  const actual =
    await vi.importActual<typeof import("next/server")>("next/server");
  return {
    ...actual,
    after: (task: () => Promise<void> | void) => {
      afterTasks.push(task);
    },
  };
});

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/questionnaire-access", () => ({
  requireInvitedApplicant: vi.fn(),
}));

vi.mock("@/lib/storage/client", () => ({
  getSupabaseClient: () => ({ functions: { invoke } }),
}));

vi.mock("@/lib/db", () => ({
  db: {
    questionnaireQuestion: { findFirst: vi.fn() },
    questionnaireAnswer: { updateMany: vi.fn(), findUnique: vi.fn() },
  },
}));

vi.mock("@/lib/agent/profile-generator", () => ({
  scheduleAgentProfileAfterVoiceTranscript,
}));

import { POST } from "./route";
import { db } from "@/lib/db";
import { requireInvitedApplicant } from "@/lib/questionnaire-access";

const body = {
  applicationId: "app-1",
  questionId: "q-1",
  storagePath: "app-1/q-1/123.webm",
  mimeType: "audio/webm",
  fileSize: 2048,
};

function makeRequest() {
  return new Request(
    "http://localhost/api/applications/questionnaire/audio-upload-complete",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}

describe("POST /api/applications/questionnaire/audio-upload-complete", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    afterTasks.length = 0;
    vi.mocked(requireInvitedApplicant).mockResolvedValue({
      applicant: { id: "app-1" },
      isResearchMode: false,
    } as never);
    vi.mocked(db.questionnaireQuestion.findFirst).mockResolvedValue({
      id: "q-1",
    } as never);
    vi.mocked(db.questionnaireAnswer.updateMany).mockResolvedValue({
      count: 1,
    } as never);
    vi.mocked(db.questionnaireAnswer.findUnique).mockResolvedValue({
      id: "answer-1",
      voiceAudioPath: body.storagePath,
    } as never);
    scheduleAgentProfileAfterVoiceTranscript.mockResolvedValue(undefined);
  });

  async function completeUpload() {
    const response = await POST(makeRequest() as never);
    expect(response.status).toBe(200);
    expect(afterTasks).toHaveLength(1);
    await afterTasks[0]();
  }

  it("schedules profile regeneration when the transcript is written", async () => {
    invoke.mockResolvedValue({
      error: null,
      data: {
        status: "transcribed",
        transcript: "I care about how we handle conflict.",
        provider: "groq",
      },
    });

    await completeUpload();

    expect(scheduleAgentProfileAfterVoiceTranscript).toHaveBeenCalledOnce();
    expect(scheduleAgentProfileAfterVoiceTranscript).toHaveBeenCalledWith(
      "app-1",
    );
  });

  it("does not regenerate when no transcript row was updated", async () => {
    vi.mocked(db.questionnaireAnswer.updateMany)
      .mockResolvedValueOnce({ count: 1 } as never)
      .mockResolvedValueOnce({ count: 0 } as never);
    invoke.mockResolvedValue({
      error: null,
      data: { status: "transcribed", transcript: "too late", provider: "groq" },
    });

    await completeUpload();

    expect(scheduleAgentProfileAfterVoiceTranscript).not.toHaveBeenCalled();
  });

  it("does not regenerate when transcription fails", async () => {
    invoke.mockResolvedValue({
      error: null,
      data: { status: "failed", errorCode: "TRANSCRIPTION_FAILED" },
    });

    await completeUpload();

    expect(scheduleAgentProfileAfterVoiceTranscript).not.toHaveBeenCalled();
  });

  it("does not regenerate when the transcription trigger fails", async () => {
    invoke.mockResolvedValue({ error: { message: "edge down" }, data: null });

    await completeUpload();

    expect(scheduleAgentProfileAfterVoiceTranscript).not.toHaveBeenCalled();
  });
});
