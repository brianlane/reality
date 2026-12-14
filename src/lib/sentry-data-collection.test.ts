import { readFileSync } from "node:fs";
import path from "node:path";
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

describe("browser Sentry init", () => {
  it("ships the restrictive collection from instrumentation-client.ts", () => {
    const source = readFileSync(
      path.join(process.cwd(), "src/instrumentation-client.ts"),
      "utf8",
    );
    expect(source).toContain("dataCollection: restrictiveDataCollection");
    expect(source).not.toContain("sendDefaultPii");
  });
});
