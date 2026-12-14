import { describe, expect, it } from "vitest";
import Stripe from "stripe";
import { createStripeClient } from "./stripe";

describe("createStripeClient", () => {
  it("pins requests to the API version shipped with the installed SDK", () => {
    const stripe = createStripeClient("sk_test_regression");

    expect(stripe.getApiField("version")).toBe(Stripe.API_VERSION);
    expect(Stripe.API_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}\.[a-z]+$/);
  });
});
