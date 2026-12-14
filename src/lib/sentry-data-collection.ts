import type { DataCollection } from "@sentry/core";

/**
 * Sentry SDK 11 collects request bodies, cookies, user info, and model
 * payloads unless told otherwise. This is the SDK's documented stand-in for
 * the old `sendDefaultPii: false` default.
 */
export const restrictiveDataCollection: DataCollection = {
  userInfo: false,
  cookies: false,
  httpHeaders: {
    request: { deny: ["forwarded", "-ip", "remote-", "via", "-user"] },
    response: { deny: ["forwarded", "-ip", "remote-", "via", "-user"] },
  },
  httpBodies: [],
  urlQueryParams: { deny: ["forwarded", "-ip", "remote-", "via", "-user"] },
  genAI: { inputs: false, outputs: false },
  databaseQueryData: false,
  graphQL: { document: false, variables: false },
};
