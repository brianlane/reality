import { describe, expect, it } from "vitest";
import { restrictiveDataCollection } from "./sentry-data-collection";

describe("restrictiveDataCollection", () => {
  it("keeps the pre-v11 decision not to send PII or model payloads", () => {
    expect(restrictiveDataCollection.userInfo).toBe(false);
    expect(restrictiveDataCollection.cookies).toBe(false);
    expect(restrictiveDataCollection.httpBodies).toEqual([]);
    expect(restrictiveDataCollection.databaseQueryData).toBe(false);
    expect(restrictiveDataCollection.genAI).toEqual({
      inputs: false,
      outputs: false,
    });
  });
});
