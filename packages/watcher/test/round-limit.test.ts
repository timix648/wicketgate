// A rollup whose full check outlives the round's limit (sealed-scouts-1's first load, 28 Nov) must still
// count when it finishes, and two rounds must never run the same rollup's check at once.
import { describe, expect, it, vi } from "vitest";
import { Watcher } from "../src/watcher";

function watcher() {
  return new Watcher({ rollups: ["big"], mode: "observe", feedDir: "/tmp/wg-limit-test", log: () => undefined } as any) as any;
}

describe("bounded rollup checks", () => {
  it("joins a check already running instead of starting a second one", async () => {
    const w = watcher();
    let release!: (v: unknown) => void;
    w.checkRollup = vi.fn(() => new Promise((r) => (release = r)));
    const a = w.checkBounded("big");
    const b = w.checkBounded("big");
    expect(w.checkRollup).toHaveBeenCalledTimes(1);
    release({ updatedAt: "now", batches: [] });
    await Promise.all([a, b]);
  });

  it("counts a check that finishes after the limit: the rollup is then loaded and verified", async () => {
    vi.useFakeTimers();
    const w = watcher();
    let release!: (v: unknown) => void;
    w.checkRollup = vi.fn(() => new Promise((r) => (release = r)));
    const p = w.checkBounded("big").catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(26 * 60_000); // past the 25-minute limit
    expect(await p).toBeInstanceOf(Error);
    expect(w.loaded.has("big")).toBe(false);
    release({ updatedAt: "now", batches: [] });
    await vi.advanceTimersByTimeAsync(1);
    expect(w.loaded.has("big")).toBe(true);
    expect(w.lastOk.has("big")).toBe(true);
    vi.useRealTimers();
  });
});
