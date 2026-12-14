import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);

describe("@sentry/nextjs v11 build config", () => {
  it("exports withSentryConfig from the config entry, not the runtime SDK", () => {
    const runtime = require("@sentry/nextjs") as Record<string, unknown>;
    const build = require("@sentry/nextjs/config") as {
      withSentryConfig?: unknown;
    };

    expect(runtime.withSentryConfig).toBeUndefined();
    expect(typeof build.withSentryConfig).toBe("function");
  });
});
