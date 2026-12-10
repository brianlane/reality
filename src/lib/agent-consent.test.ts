import { describe, expect, it } from "vitest";
import {
  DEFAULT_DIMENSION_TOGGLES,
  SHARABLE_DIMENSIONS,
  consentFromPayload,
  isDimensionEnabled,
  normalizeDimensionToggles,
} from "./agent-consent";

const ALL_DISABLED = {
  attachment: false,
  conflict: false,
  values: false,
  lifeArchitecture: false,
  readiness: false,
  family: false,
};

describe("agent consent defaults", () => {
  it("treats a missing toggle map as every dimension disabled", () => {
    expect(normalizeDimensionToggles(undefined)).toEqual(ALL_DISABLED);
    expect(normalizeDimensionToggles(null)).toEqual(ALL_DISABLED);
    expect(normalizeDimensionToggles({})).toEqual(ALL_DISABLED);
    expect(DEFAULT_DIMENSION_TOGGLES).toEqual(ALL_DISABLED);
  });

  it("treats an absent or non-true value as disabled", () => {
    for (const dimension of SHARABLE_DIMENSIONS) {
      expect(isDimensionEnabled({}, dimension)).toBe(false);
      expect(isDimensionEnabled(undefined, dimension)).toBe(false);
      expect(isDimensionEnabled({ [dimension]: false }, dimension)).toBe(false);
      expect(isDimensionEnabled({ [dimension]: "yes" }, dimension)).toBe(false);
    }
  });

  it("keeps an explicit opt-in and leaves the other dimensions disabled", () => {
    expect(
      normalizeDimensionToggles({ attachment: true, conflict: false }),
    ).toEqual({
      ...ALL_DISABLED,
      attachment: true,
    });
    expect(isDimensionEnabled({ values: true }, "values")).toBe(true);
  });

  it("maps an empty API payload to disabled dimensions", () => {
    expect(consentFromPayload({ dimensionToggles: {} })).toMatchObject({
      dimensionToggles: ALL_DISABLED,
      pouchReviewMode: false,
      agentPaused: false,
    });
    expect(consentFromPayload(undefined).dimensionToggles.family).toBe(false);
  });
});
