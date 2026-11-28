import { afterEach, describe, expect, it, vi } from "vitest";
import { mapWithConcurrency } from "./concurrency";

function sleep(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

describe("mapWithConcurrency", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("preserves input order while running several tasks at once within the limit", async () => {
    vi.useFakeTimers();
    const delays = [40, 5, 25, 1];
    let inFlight = 0;
    let peak = 0;

    const pending = mapWithConcurrency(delays, 3, async (ms, index) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await sleep(ms);
      inFlight -= 1;
      return `${index}:${ms}`;
    });

    await vi.runAllTimersAsync();

    await expect(pending).resolves.toEqual(["0:40", "1:5", "2:25", "3:1"]);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(3);
  });

  it("clamps the limit to the item count and returns an empty array for no items", async () => {
    const seen: number[] = [];
    const result = await mapWithConcurrency([1, 2], 8, async (value) => {
      seen.push(value);
      return value * 2;
    });

    expect(result).toEqual([2, 4]);
    expect(seen.sort()).toEqual([1, 2]);
    await expect(mapWithConcurrency([], 4, async () => 0)).resolves.toEqual([]);
  });

  it("rejects with the abort reason once the signal is aborted", async () => {
    const controller = new AbortController();
    controller.abort(new Error("stopped"));

    await expect(
      mapWithConcurrency([1, 2, 3], 2, async () => 1, { signal: controller.signal })
    ).rejects.toThrow("stopped");
  });
});