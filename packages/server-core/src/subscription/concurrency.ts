export type MapWithConcurrencyOptions = { signal?: AbortSignal };

/**
 * 以有限并发执行异步映射，返回结果按输入下标顺序排列。
 *
 * 用于上游订阅抓取这类 IO 密集、但要求「节点输出顺序与来源顺序一致」的场景：
 * 并发只发生在抓取阶段，调用方拿到保序结果后仍可按原顺序合并。
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
  options: MapWithConcurrencyOptions = {}
): Promise<R[]> {
  const size = items.length;
  const results = new Array<R>(size);
  if (size === 0) return results;

  const concurrency = Math.max(1, Math.min(Math.floor(limit) || 1, size));
  let cursor = 0;

  const worker = async (): Promise<void> => {
    for (;;) {
      if (options.signal?.aborted) {
        throw options.signal.reason ?? new Error("Aborted");
      }
      const index = cursor++;
      if (index >= size) return;
      results[index] = await fn(items[index], index);
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return results;
}
