import { describe, expect, it, vi } from "vitest";
import {
  EMPTY_DEBRIEF_FORM,
  atomicMergeSideDebrief,
  debriefSidePatch,
  formValuesFromSavedDebrief,
  mergeDebriefFollowUp,
  resolveSavedDebrief,
  type SavedDebrief,
} from "./debrief";

const savedApplicant: SavedDebrief = {
  rating: 4,
  feedback: "Easy conversation",
  dateHappened: true,
  wouldSeeAgain: true,
  submittedAt: "2026-10-01T00:00:00.000Z",
};

describe("mergeDebriefFollowUp", () => {
  it("keeps previously saved fields when a later update omits them", () => {
    const existing = {
      notes: "keep me",
      debriefs: {
        applicant: { ...savedApplicant },
        partner: {
          rating: 2,
          feedback: "partner note",
          dateHappened: false,
          wouldSeeAgain: false,
          submittedAt: "2026-09-01T00:00:00.000Z",
        },
      },
    };

    const merged = mergeDebriefFollowUp(
      existing,
      "applicant",
      { wouldSeeAgain: false },
      "2026-10-02T00:00:00.000Z",
    );

    expect(merged.notes).toBe("keep me");
    expect(merged.debriefs).toMatchObject({
      applicant: {
        rating: 4,
        feedback: "Easy conversation",
        dateHappened: true,
        wouldSeeAgain: false,
        submittedAt: "2026-10-02T00:00:00.000Z",
      },
      partner: existing.debriefs.partner,
    });
  });

  it("does not write nulls for fields that were not sent", () => {
    const merged = mergeDebriefFollowUp(
      { debriefs: { applicant: { rating: 3, feedback: "kept" } } },
      "applicant",
      { dateHappened: true },
      "2026-10-02T00:00:00.000Z",
    );

    const applicant = (
      merged.debriefs as { applicant: Record<string, unknown> }
    ).applicant;
    expect(applicant.rating).toBe(3);
    expect(applicant.feedback).toBe("kept");
    expect(applicant).not.toHaveProperty("wouldSeeAgain");
    expect(applicant.dateHappened).toBe(true);
  });
});

describe("formValuesFromSavedDebrief", () => {
  it("pre-populates every saved field instead of the empty defaults", () => {
    expect(formValuesFromSavedDebrief(savedApplicant)).toEqual({
      rating: 4,
      feedback: "Easy conversation",
      dateHappened: true,
      wouldSeeAgain: true,
    });
  });

  it("uses form defaults only for fields that were never saved", () => {
    expect(
      formValuesFromSavedDebrief({
        rating: null,
        feedback: "Just the note",
        dateHappened: null,
        wouldSeeAgain: null,
        submittedAt: "2026-10-01T00:00:00.000Z",
      }),
    ).toEqual({
      ...EMPTY_DEBRIEF_FORM,
      feedback: "Just the note",
    });
  });

  it("returns the empty form when nothing has been saved", () => {
    expect(formValuesFromSavedDebrief(null)).toEqual(EMPTY_DEBRIEF_FORM);
  });
});

describe("resolveSavedDebrief", () => {
  it("fills this side's rating and feedback from match analytics", () => {
    const saved = resolveSavedDebrief({
      day30FollowUp: {
        debriefs: {
          applicant: {
            rating: null,
            feedback: null,
            dateHappened: null,
            wouldSeeAgain: true,
            submittedAt: "2026-10-01T00:00:00.000Z",
          },
        },
      },
      side: "applicant",
      analytics: {
        applicantRating: 5,
        applicantFeedback: "Still in analytics",
        partnerRating: 1,
        partnerFeedback: "other side",
      },
    });

    expect(saved).toEqual({
      rating: 5,
      feedback: "Still in analytics",
      dateHappened: null,
      wouldSeeAgain: true,
      submittedAt: "2026-10-01T00:00:00.000Z",
    });
  });

  it("does not copy the shared dateCompleted flag onto a side that has not answered", () => {
    expect(
      resolveSavedDebrief({
        day30FollowUp: {
          debriefs: {
            applicant: {
              rating: 5,
              feedback: "Great",
              dateHappened: true,
              wouldSeeAgain: true,
              submittedAt: "2026-10-01T00:00:00.000Z",
            },
          },
        },
        side: "partner",
        analytics: {
          applicantRating: 5,
          applicantFeedback: "Great",
          partnerRating: null,
          partnerFeedback: null,
        },
      }),
    ).toBeNull();
  });
});

describe("atomicMergeSideDebrief", () => {
  it("merges only this side's patch into the current row JSON", async () => {
    const executeRaw = vi.fn().mockResolvedValue(1);

    const updated = await atomicMergeSideDebrief(
      { $executeRaw: executeRaw },
      "match-1",
      "partner",
      { wouldSeeAgain: true },
      "2026-10-04T00:00:00.000Z",
    );

    expect(updated).toBe(1);
    expect(
      debriefSidePatch({ wouldSeeAgain: true }, "2026-10-04T00:00:00.000Z"),
    ).toEqual({
      wouldSeeAgain: true,
      submittedAt: "2026-10-04T00:00:00.000Z",
    });

    const [strings, ...values] = executeRaw.mock.calls[0] as [
      TemplateStringsArray,
      ...unknown[],
    ];
    const sql = Array.from(strings).join(" ");
    expect(sql).toContain("jsonb_build_object");
    expect(sql).toContain("'debriefs'");
    expect(sql).toContain("doc.value->'debriefs'");
    expect(sql).toContain('"day30FollowUp"');
    expect(sql).toContain("||");
    expect(sql).not.toMatch(/jsonb_set/);
    expect(sql).not.toMatch(/FOR UPDATE/i);
    expect(values).toContain("match-1");
    expect(values).toContain("partner");
    const patchJson = values.find(
      (value) => typeof value === "string" && value.startsWith("{"),
    );
    expect(JSON.parse(String(patchJson))).toEqual({
      wouldSeeAgain: true,
      submittedAt: "2026-10-04T00:00:00.000Z",
    });
    expect(JSON.parse(String(patchJson))).not.toHaveProperty("rating");
    expect(JSON.parse(String(patchJson))).not.toHaveProperty("feedback");
    expect(JSON.parse(String(patchJson))).not.toHaveProperty("dateHappened");
  });
});
