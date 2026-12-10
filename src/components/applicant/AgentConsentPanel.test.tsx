import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentConsentPanel } from "./AgentConsentPanel";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const DIMENSIONS = [
  "attachment",
  "conflict",
  "values",
  "lifeArchitecture",
  "readiness",
  "family",
];

function consentResponse(
  overrides: {
    dimensionToggles?: Record<string, boolean>;
    pouchReviewMode?: boolean;
    agentPaused?: boolean;
  } = {},
) {
  return new Response(
    JSON.stringify({
      dimensionToggles: overrides.dimensionToggles ?? {},
      pouchReviewMode: overrides.pouchReviewMode ?? false,
      agentPaused: overrides.agentPaused ?? false,
      sharableDimensions: DIMENSIONS,
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

describe("AgentConsentPanel", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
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
    vi.restoreAllMocks();
  });

  async function renderPanel() {
    await act(async () => {
      root.render(<AgentConsentPanel />);
    });
  }

  function dimensionBoxes() {
    return Array.from(
      container.querySelectorAll('fieldset input[type="checkbox"]'),
    ) as HTMLInputElement[];
  }

  it("shows every dimension unchecked when the applicant has no saved choice", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => consentResponse({ dimensionToggles: {} })),
    );

    await renderPanel();

    const boxes = dimensionBoxes();
    expect(boxes).toHaveLength(DIMENSIONS.length);
    for (const box of boxes) {
      expect(box.checked).toBe(false);
    }
  });

  it("saves an explicit dimension opt-in", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === "PUT") {
          const body = JSON.parse(String(init.body)) as {
            dimensionToggles: Record<string, boolean>;
          };
          return consentResponse({ dimensionToggles: body.dimensionToggles });
        }
        return consentResponse();
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    await renderPanel();

    const attachment = dimensionBoxes()[0];
    await act(async () => {
      attachment.click();
    });

    const putCall = fetchMock.mock.calls.find(
      (call) => call[1]?.method === "PUT",
    );
    expect(putCall).toBeTruthy();
    const body = JSON.parse(String(putCall?.[1]?.body)) as {
      dimensionToggles: Record<string, boolean>;
    };
    expect(body.dimensionToggles.attachment).toBe(true);
    expect(body.dimensionToggles.conflict).toBe(false);
    expect(body.dimensionToggles.family).toBe(false);
    expect(dimensionBoxes()[0].checked).toBe(true);
    expect(dimensionBoxes()[1].checked).toBe(false);
  });

  it("refreshes from the server with GET and does not write local state", async () => {
    let server: {
      dimensionToggles: Record<string, boolean>;
      agentPaused: boolean;
    } = { dimensionToggles: { attachment: true }, agentPaused: false };

    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === "PUT") {
          throw new Error("Refresh must not PUT");
        }
        return consentResponse(server);
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    await renderPanel();
    expect(dimensionBoxes()[0].checked).toBe(true);

    server = { dimensionToggles: {}, agentPaused: true };
    const callsBefore = fetchMock.mock.calls.length;
    const refresh = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "Refresh",
    );

    await act(async () => {
      refresh?.click();
    });

    const newCalls = fetchMock.mock.calls.slice(callsBefore);
    expect(newCalls.length).toBeGreaterThan(0);
    expect(newCalls.every((call) => call[1]?.method !== "PUT")).toBe(true);
    expect(
      newCalls.every((call) => call[1] == null || call[1].method == null),
    ).toBe(true);
    expect(dimensionBoxes()[0].checked).toBe(false);
    const pause = container.querySelectorAll('input[type="checkbox"]')[
      DIMENSIONS.length + 1
    ] as HTMLInputElement;
    expect(pause.checked).toBe(true);
  });
});
