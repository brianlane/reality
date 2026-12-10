import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { atomicMergeSideDebrief, type DebriefSide } from "./debrief";

/**
 * Runs the real atomicMergeSideDebrief statement against PostgreSQL.
 * Set DEBRIEF_DATABASE_URL (PostgreSQL 16) to enable it. Unit tests skip it
 * when the variable is unset so CI without a database still passes.
 */
const databaseUrl = process.env.DEBRIEF_DATABASE_URL;
const describePg = databaseUrl ? describe : describe.skip;

type FollowUp = {
  debriefs?: {
    applicant?: Record<string, unknown>;
    partner?: Record<string, unknown>;
  };
};

function executor(client: Client) {
  return {
    async $executeRaw(strings: TemplateStringsArray, ...values: unknown[]) {
      const text = strings.reduce(
        (sql, part, index) =>
          sql + part + (index < values.length ? `$${index + 1}` : ""),
        "",
      );
      const result = await client.query(text, values);
      return result.rowCount;
    },
  };
}

async function followUp(client: Client, id: string): Promise<FollowUp | null> {
  const result = await client.query<{ day30FollowUp: FollowUp | null }>(
    `SELECT "day30FollowUp" FROM "Match" WHERE id = $1`,
    [id],
  );
  return result.rows[0]?.day30FollowUp ?? null;
}

async function save(
  client: Client,
  id: string,
  side: DebriefSide,
  patch: { dateHappened?: boolean; wouldSeeAgain?: boolean; feedback?: string },
  submittedAt: string,
) {
  const updated = await atomicMergeSideDebrief(
    executor(client),
    id,
    side,
    patch,
    submittedAt,
  );
  expect(updated).toBe(1);
}

describePg("atomicMergeSideDebrief against PostgreSQL", () => {
  const client = new Client({ connectionString: databaseUrl });

  beforeAll(async () => {
    await client.connect();
    await client.query(`DROP TABLE IF EXISTS "Match"`);
    await client.query(`
      CREATE TABLE "Match" (
        id TEXT PRIMARY KEY,
        "day30FollowUp" JSONB,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);
  });

  afterAll(async () => {
    await client.end();
  });

  it("stores the first debrief when day30FollowUp is null", async () => {
    await client.query(
      `INSERT INTO "Match" (id, "day30FollowUp") VALUES ('null-row', NULL)`,
    );

    await save(
      client,
      "null-row",
      "applicant",
      { dateHappened: true, wouldSeeAgain: true },
      "2026-10-05T00:00:00.000Z",
    );

    const stored = await followUp(client, "null-row");
    expect(stored).toEqual({
      debriefs: {
        applicant: {
          dateHappened: true,
          wouldSeeAgain: true,
          submittedAt: "2026-10-05T00:00:00.000Z",
        },
      },
    });
  });

  it("stores the first debrief when day30FollowUp is an empty object", async () => {
    await client.query(
      `INSERT INTO "Match" (id, "day30FollowUp") VALUES ('empty-row', '{}'::jsonb)`,
    );

    await save(
      client,
      "empty-row",
      "applicant",
      { dateHappened: true, wouldSeeAgain: true },
      "2026-10-05T00:00:00.000Z",
    );

    const stored = await followUp(client, "empty-row");
    expect(stored?.debriefs?.applicant).toEqual({
      dateHappened: true,
      wouldSeeAgain: true,
      submittedAt: "2026-10-05T00:00:00.000Z",
    });
  });

  it("replaces a non-object day30FollowUp with the saved debrief", async () => {
    await client.query(
      `INSERT INTO "Match" (id, "day30FollowUp") VALUES ('bad-row', '"not-an-object"'::jsonb)`,
    );

    await save(
      client,
      "bad-row",
      "applicant",
      { dateHappened: true, wouldSeeAgain: false },
      "2026-10-05T00:00:00.000Z",
    );

    const stored = await followUp(client, "bad-row");
    expect(stored).toEqual({
      debriefs: {
        applicant: {
          dateHappened: true,
          wouldSeeAgain: false,
          submittedAt: "2026-10-05T00:00:00.000Z",
        },
      },
    });
  });

  it("keeps both sides, then preserves them on a partial update", async () => {
    await client.query(
      `INSERT INTO "Match" (id, "day30FollowUp") VALUES ('both-row', '{}'::jsonb)`,
    );

    await save(
      client,
      "both-row",
      "applicant",
      { dateHappened: true, wouldSeeAgain: true },
      "2026-10-05T00:00:00.000Z",
    );
    await save(
      client,
      "both-row",
      "partner",
      { dateHappened: false, wouldSeeAgain: false, feedback: "partner note" },
      "2026-10-06T00:00:00.000Z",
    );

    const both = await followUp(client, "both-row");
    expect(both?.debriefs?.applicant).toEqual({
      dateHappened: true,
      wouldSeeAgain: true,
      submittedAt: "2026-10-05T00:00:00.000Z",
    });
    expect(both?.debriefs?.partner).toEqual({
      dateHappened: false,
      wouldSeeAgain: false,
      feedback: "partner note",
      submittedAt: "2026-10-06T00:00:00.000Z",
    });

    await save(
      client,
      "both-row",
      "applicant",
      { wouldSeeAgain: false },
      "2026-10-07T00:00:00.000Z",
    );

    const afterPartial = await followUp(client, "both-row");
    expect(afterPartial?.debriefs?.applicant).toEqual({
      dateHappened: true,
      wouldSeeAgain: false,
      submittedAt: "2026-10-07T00:00:00.000Z",
    });
    expect(afterPartial?.debriefs?.partner).toEqual({
      dateHappened: false,
      wouldSeeAgain: false,
      feedback: "partner note",
      submittedAt: "2026-10-06T00:00:00.000Z",
    });
  });
});
