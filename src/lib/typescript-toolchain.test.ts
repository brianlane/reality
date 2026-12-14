import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import ts from "typescript";

const bin = (name: string) =>
  path.join(process.cwd(), "node_modules", ".bin", name);

/**
 * TypeScript 7.0 ships a native `tsc` and no compiler API. typescript-eslint
 * (pulled in by eslint-config-next) still imports `typescript` and only
 * accepts the 6.0 API. The package.json aliases keep those two jobs apart:
 * `tsc` is 7, `import "typescript"` is 6.0.x.
 */
describe("TypeScript toolchain", () => {
  it("keeps the TypeScript 6.0 compiler API on the typescript import", () => {
    expect(ts.version).toMatch(/^6\.0\./);
    expect(typeof ts.createProgram).toBe("function");
  });

  it("typechecks with the TypeScript 7 native compiler", () => {
    const version = execFileSync(bin("tsc"), ["--version"], {
      encoding: "utf8",
    }).trim();
    expect(version).toMatch(/^Version 7\./);
  });

  it("keeps tsc6 available for the TypeScript 6 API", () => {
    const version = execFileSync(bin("tsc6"), ["--version"], {
      encoding: "utf8",
    }).trim();
    expect(version).toMatch(/^Version 6\.0\./);
  });
});
