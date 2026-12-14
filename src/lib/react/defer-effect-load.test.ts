import { describe, expect, it, vi } from "vitest";
import { deferEffectLoad } from "./defer-effect-load";

describe("deferEffectLoad", () => {
  it("runs the load on a microtask, not on the effect's synchronous turn", async () => {
    const load = vi.fn();
    deferEffectLoad(load);

    expect(load).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(load).toHaveBeenCalledOnce();
  });

  it("skips the load when the effect cleans up before the microtask", async () => {
    const load = vi.fn();
    const cancel = deferEffectLoad(load);
    cancel();

    await Promise.resolve();
    expect(load).not.toHaveBeenCalled();
  });
});
