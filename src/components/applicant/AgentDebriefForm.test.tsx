import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentDebriefForm } from "./AgentDebriefForm";

const savedDebrief = {
  rating: 2,
  feedback: "Long walk, easy talk",
  dateHappened: true,
  wouldSeeAgain: true,
  submittedAt: "2026-10-03T00:00:00.000Z",
};

describe("AgentDebriefForm", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  async function renderForm(outcome = "FIRST_DATE_COMPLETED") {
    await act(async () => {
      root.render(<AgentDebriefForm matchId="match-1" outcome={outcome} />);
    });
  }

  function jsonResponse(body: unknown, status = 200) {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  }

  it("pre-populates the form from the saved debrief", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse({ debrief: savedDebrief }));
    vi.stubGlobal("fetch", fetchMock);

    await renderForm();
    await act(async () => {
      await Promise.resolve();
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/applicant/matches/match-1/debrief",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    const rating = container.querySelector(
      "#debrief-rating",
    ) as HTMLSelectElement;
    const feedback = container.querySelector(
      "#debrief-feedback",
    ) as HTMLTextAreaElement;
    const [dateHappened, wouldSeeAgain] = [
      ...container.querySelectorAll('input[type="checkbox"]'),
    ] as HTMLInputElement[];

    expect(rating.value).toBe("2");
    expect(feedback.value).toBe("Long walk, easy talk");
    expect(dateHappened.checked).toBe(true);
    expect(wouldSeeAgain.checked).toBe(true);
    expect(container.textContent).toContain("Your saved debrief is filled in");
    expect(container.textContent).toContain("Update debrief");
  });

  it("shows empty defaults when no debrief has been saved", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse({ debrief: null })),
    );

    await renderForm();
    await act(async () => {
      await Promise.resolve();
    });

    const rating = container.querySelector(
      "#debrief-rating",
    ) as HTMLSelectElement;
    const feedback = container.querySelector(
      "#debrief-feedback",
    ) as HTMLTextAreaElement;
    const [dateHappened, wouldSeeAgain] = [
      ...container.querySelectorAll('input[type="checkbox"]'),
    ] as HTMLInputElement[];

    expect(rating.value).toBe("5");
    expect(feedback.value).toBe("");
    expect(dateHappened.checked).toBe(true);
    expect(wouldSeeAgain.checked).toBe(false);
    expect(container.textContent).toContain("Submit debrief");
  });

  it("does not fetch or render before a first date", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await renderForm("PENDING");

    expect(container.textContent).toBe("");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
