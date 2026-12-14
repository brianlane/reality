import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AdminBriefingPanel from "./AdminBriefingPanel";

vi.mock("@/lib/supabase/auth-headers", () => ({
  getAuthHeaders: vi.fn(async () => ({ Authorization: "Bearer test" })),
}));

type PendingRequest = {
  url: string;
  signal: AbortSignal;
  resolve: (response: Response) => void;
  reject: (error: unknown) => void;
};

const pending: PendingRequest[] = [];

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function briefing(id: string, title: string) {
  return {
    id,
    audience: "CURATOR" as const,
    content: {
      faultLines: [{ title, detail: `${title} detail` }],
    },
    matchId: null,
    model: "test-model",
    createdAt: "2026-10-23T00:00:00.000Z",
    agentProfile: { id: `profile-${id}`, version: 2, depth: "THIN" },
  };
}

describe("AdminBriefingPanel", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    pending.length = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const signal = init?.signal;
        if (!(signal instanceof AbortSignal)) {
          throw new Error("expected an AbortSignal");
        }
        return new Promise<Response>((resolve, reject) => {
          pending.push({
            url: String(input),
            signal,
            resolve,
            reject,
          });
        });
      }),
    );

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.unstubAllGlobals();
  });

  async function renderPanel(applicantId: string) {
    await act(async () => {
      root.render(<AdminBriefingPanel applicantId={applicantId} />);
    });
  }

  async function settle(request: PendingRequest, response: Response | Error) {
    await act(async () => {
      if (response instanceof Error) {
        request.reject(response);
      } else {
        request.resolve(response);
      }
    });
  }

  it("loads and renders briefings for the current applicant", async () => {
    await renderPanel("applicant-a");

    expect(pending).toHaveLength(1);
    expect(pending[0]?.url).toBe("/api/admin/applicants/applicant-a/briefings");
    expect(container.textContent).toContain("Loading");

    await settle(
      pending[0]!,
      jsonResponse({ briefings: [briefing("b-a", "Alpha fault")] }),
    );

    expect(container.textContent).toContain("Alpha fault");
    expect(container.textContent).toContain("Alpha fault detail");
    expect(container.textContent).not.toContain("Loading");
  });

  it("clears the previous applicant's briefings and error as soon as the id changes", async () => {
    await renderPanel("applicant-a");
    await settle(
      pending[0]!,
      jsonResponse({ briefings: [briefing("b-a", "Alpha fault")] }),
    );
    expect(container.textContent).toContain("Alpha fault");

    let started = pending.length;
    await renderPanel("applicant-b");

    expect(container.textContent).not.toContain("Alpha fault");
    expect(container.textContent).toContain("Loading");
    expect(pending[0]?.signal.aborted).toBe(true);
    expect(pending.length).toBe(started + 1);

    await settle(pending.at(-1)!, jsonResponse({ briefings: [] }, 500));
    expect(container.textContent).toContain("Failed to load briefings");

    started = pending.length;
    await renderPanel("applicant-c");

    expect(container.textContent).not.toContain("Failed to load briefings");
    expect(container.textContent).not.toContain("Alpha fault");
    expect(container.textContent).toContain("Loading");
    expect(pending.length).toBe(started + 1);
    expect(pending.at(-1)?.url).toBe(
      "/api/admin/applicants/applicant-c/briefings",
    );
  });

  it("aborts the in-flight request and ignores a late response from the previous applicant", async () => {
    await renderPanel("applicant-a");
    const requestA = pending[0]!;

    await renderPanel("applicant-b");
    const requestB = pending.at(-1)!;

    expect(requestA.signal.aborted).toBe(true);
    expect(requestB.signal.aborted).toBe(false);
    expect(requestB.url).toBe("/api/admin/applicants/applicant-b/briefings");
    expect(container.textContent).not.toContain("Alpha fault");
    expect(container.textContent).toContain("Loading");

    await settle(
      requestB,
      jsonResponse({ briefings: [briefing("b-b", "Beta fault")] }),
    );
    expect(container.textContent).toContain("Beta fault");

    // A's body arrives after B has already rendered. It must not replace B.
    await settle(
      requestA,
      jsonResponse({ briefings: [briefing("b-a", "Alpha fault")] }),
    );

    expect(container.textContent).toContain("Beta fault");
    expect(container.textContent).not.toContain("Alpha fault");
    expect(container.textContent).not.toContain("Failed to load briefings");
  });

  it("ignores a late failure from the previous applicant", async () => {
    await renderPanel("applicant-a");
    const requestA = pending[0]!;

    await renderPanel("applicant-b");
    const requestB = pending.at(-1)!;

    expect(requestA.signal.aborted).toBe(true);

    await settle(requestA, new Error("Failed to load briefings"));
    expect(container.textContent).not.toContain("Failed to load briefings");
    expect(container.textContent).toContain("Loading");

    await settle(requestB, jsonResponse({ briefings: [] }, 500));
    expect(container.textContent).toContain("Failed to load briefings");
    expect(container.textContent).not.toContain("Alpha fault");
  });

  it("aborts an in-flight refresh so an older response cannot overwrite the newer one", async () => {
    await renderPanel("applicant-a");
    await settle(
      pending[0]!,
      jsonResponse({ briefings: [briefing("b-1", "First fault")] }),
    );

    const refresh = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "Refresh",
    );
    expect(refresh).toBeTruthy();

    await act(async () => {
      refresh!.click();
    });

    const first = pending[0]!;
    const refreshRequest = pending.at(-1)!;
    expect(pending).toHaveLength(2);
    expect(first.signal.aborted).toBe(true);
    expect(refreshRequest.signal.aborted).toBe(false);
    expect(container.textContent).toContain("First fault");

    await act(async () => {
      refresh!.click();
    });

    const secondRefresh = pending.at(-1)!;
    expect(refreshRequest.signal.aborted).toBe(true);
    expect(container.textContent).toContain("First fault");

    await settle(
      refreshRequest,
      jsonResponse({ briefings: [briefing("b-stale", "Stale fault")] }),
    );
    expect(container.textContent).toContain("First fault");
    expect(container.textContent).not.toContain("Stale fault");

    await settle(
      secondRefresh,
      jsonResponse({ briefings: [briefing("b-new", "Refreshed fault")] }),
    );
    expect(container.textContent).toContain("Refreshed fault");
    expect(container.textContent).not.toContain("Stale fault");
  });

  it("shows which candidate each briefing describes", async () => {
    await renderPanel("applicant-a");
    await settle(
      pending[0]!,
      jsonResponse({
        briefings: [
          {
            ...briefing("b-1", "Alpha fault"),
            candidateId: "candidate-alpha",
          },
          {
            ...briefing("b-2", "Beta fault"),
            matchId: "match-beta-1",
            content: {
              faultLines: [
                { title: "Beta fault", detail: "Beta fault detail" },
              ],
              candidateId: "candidate-from-content",
            },
          },
        ],
      }),
    );

    expect(container.textContent).toContain("Candidate candidate-alpha");
    expect(container.textContent).toContain("Candidate candidate-from-content");
    expect(container.textContent).toContain("Match match-be");
    expect(container.textContent).toContain("Generate briefing");
  });

  it("ignores a late generate failure after the applicant changes", async () => {
    await renderPanel("applicant-a");
    await settle(
      pending[0]!,
      jsonResponse({ briefings: [briefing("b-a", "Alpha fault")] }),
    );

    const input = container.querySelector(
      "#briefing-candidate",
    ) as HTMLInputElement;
    const valueSetter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    await act(async () => {
      valueSetter?.call(input, "candidate-1");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const generate = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "Generate briefing",
    );
    expect(generate).toBeTruthy();
    await act(async () => {
      generate!.click();
    });

    const generateRequest = pending.find((request) =>
      request.url.endsWith("/briefings/generate"),
    );
    expect(generateRequest).toBeTruthy();
    expect(container.textContent).toContain("Generating…");

    await renderPanel("applicant-b");
    expect(container.textContent).not.toContain("Generating…");

    await settle(
      generateRequest!,
      jsonResponse({ error: { message: "Failed to generate briefing" } }, 500),
    );

    expect(container.textContent).not.toContain("Failed to generate briefing");
    expect(container.textContent).not.toContain("Generating…");
    expect(container.textContent).toContain("Loading");
  });
});
