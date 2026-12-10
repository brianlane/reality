import { describe, expect, it } from "vitest";
import {
  candidateIdFromContent,
  qualitativePairing,
  rankWeakSpots,
  resolveDealbreakerPrompts,
  type WeakSpotSource,
} from "./briefing-content";

const breakdown: WeakSpotSource[] = [
  {
    prompt: "Favorite color",
    similarity: 0.95,
    effectiveWeight: 0.1,
  },
  {
    prompt: "Do you want children?",
    similarity: 0.2,
    effectiveWeight: 4,
  },
  {
    prompt: "Morning person",
    similarity: 0.2,
    effectiveWeight: 0.4,
  },
];

describe("rankWeakSpots", () => {
  it("ranks by ascending similarity and breaks ties with higher effective weight", () => {
    expect(rankWeakSpots(breakdown)).toEqual([
      {
        question: "Do you want children?",
        similarity: 0.2,
        effectiveWeight: 4,
      },
      {
        question: "Morning person",
        similarity: 0.2,
        effectiveWeight: 0.4,
      },
      {
        question: "Favorite color",
        similarity: 0.95,
        effectiveWeight: 0.1,
      },
    ]);
  });

  it("does not report weighted contribution as score", () => {
    const [weakest] = rankWeakSpots(breakdown);
    expect(weakest).not.toHaveProperty("score");
    expect(weakest).not.toHaveProperty("weightedScore");
    expect(weakest).not.toHaveProperty("weight");
  });

  it("keeps a low-similarity high-weight question ahead of a well-matched low-weight one", () => {
    const ranked = rankWeakSpots([
      {
        prompt: "Well matched, low weight",
        similarity: 0.95,
        effectiveWeight: 0.1,
      },
      {
        prompt: "Real disagreement, high weight",
        similarity: 0.2,
        effectiveWeight: 4,
      },
    ]);
    expect(ranked.map((row) => row.question)).toEqual([
      "Real disagreement, high weight",
      "Well matched, low weight",
    ]);
  });
});

describe("qualitativePairing", () => {
  it("names tension and alignment without similarity or weight", () => {
    expect(qualitativePairing(breakdown)).toEqual({
      tension: ["Do you want children?", "Morning person"],
      alignment: ["Favorite color"],
    });
    const described = qualitativePairing(breakdown);
    expect(JSON.stringify(described)).not.toMatch(/\d/);
  });
});

describe("resolveDealbreakerPrompts", () => {
  it("replaces question ids with questionnaire prompts", () => {
    const prompts = new Map([
      ["cm7dealbreakerchildren", "Do you want children?"],
      ["cm7dealbreakerfaith", "How important is shared faith?"],
    ]);

    expect(
      resolveDealbreakerPrompts(
        ["cm7dealbreakerchildren", "cm7dealbreakerfaith"],
        prompts,
      ),
    ).toEqual(["Do you want children?", "How important is shared faith?"]);
  });

  it("refuses to pass through an id that has no prompt", () => {
    expect(() => resolveDealbreakerPrompts(["cm7unknown"], new Map())).toThrow(
      /no readable prompt/,
    );
  });
});

describe("candidateIdFromContent", () => {
  it("reads a stored candidate id and ignores other shapes", () => {
    expect(
      candidateIdFromContent({
        guidance: "hello",
        candidateId: "candidate-b",
      }),
    ).toBe("candidate-b");
    expect(candidateIdFromContent({ candidateId: "" })).toBeNull();
    expect(candidateIdFromContent(null)).toBeNull();
    expect(candidateIdFromContent(["candidate-b"])).toBeNull();
  });
});
