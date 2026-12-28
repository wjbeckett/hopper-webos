import { afterEach, describe, expect, it, vi } from "vitest";
import { stableSort } from "./legacyPolyfills";

type Saved = { target: object; name: string; descriptor: PropertyDescriptor | undefined };

const saved: Saved[] = [];

/** Takes a built-in away, as on Chrome 68, until the end of the test. */
function remove(target: object, name: string) {
  saved.push({ target, name, descriptor: Object.getOwnPropertyDescriptor(target, name) });
  delete (target as Record<string, unknown>)[name];
}

afterEach(() => {
  for (const { target, name, descriptor } of saved.splice(0).reverse()) {
    if (descriptor) Object.defineProperty(target, name, descriptor);
    else delete (target as Record<string, unknown>)[name];
  }
});

/** Runs the module again, with whatever is missing at the time. */
async function install() {
  vi.resetModules();
  await import("./legacyPolyfills");
}

describe("legacy stand-ins for webOS 5 (#710)", () => {
  it("keeps the browser's own built-ins where they exist", async () => {
    const native = { flat: Array.prototype.flat, flatMap: Array.prototype.flatMap, fromEntries: Object.fromEntries, allSettled: Promise.allSettled, queueMicrotask: globalThis.queueMicrotask, sort: Array.prototype.sort };
    await install();
    expect(Array.prototype.flat).toBe(native.flat);
    expect(Array.prototype.flatMap).toBe(native.flatMap);
    expect(Object.fromEntries).toBe(native.fromEntries);
    expect(Promise.allSettled).toBe(native.allSettled);
    expect(globalThis.queueMicrotask).toBe(native.queueMicrotask);
    expect(Array.prototype.sort).toBe(native.sort);
  });

  it("adds flat and flatMap where they are missing", async () => {
    remove(Array.prototype, "flat");
    remove(Array.prototype, "flatMap");
    await install();
    expect([1, [2, [3, [4]]], 5].flat()).toEqual([1, 2, [3, [4]], 5]);
    expect([1, [2, [3, [4]]]].flat(Infinity)).toEqual([1, 2, 3, 4]);
    // eslint-disable-next-line no-sparse-arrays
    expect([1, , [2, , 3]].flat()).toEqual([1, 2, 3]);
    expect([1, 2].flatMap(value => [value, [value * 10]])).toEqual([1, [10], 2, [20]]);
    expect([1, 2].flatMap(value => value * 2)).toEqual([2, 4]);
  });

  it("adds Object.fromEntries where it is missing", async () => {
    remove(Object, "fromEntries");
    await install();
    expect(Object.fromEntries([["a", 1], ["b", 2]])).toEqual({ a: 1, b: 2 });
    expect(Object.fromEntries(new Map([["c", 3]]))).toEqual({ c: 3 });
  });

  it("adds Promise.allSettled where it is missing", async () => {
    remove(Promise, "allSettled");
    await install();
    const results = await Promise.allSettled([Promise.resolve(1), Promise.reject(new Error("no")), 3]);
    expect(results.map(result => result.status)).toEqual(["fulfilled", "rejected", "fulfilled"]);
    expect((results[0] as PromiseFulfilledResult<number>).value).toBe(1);
    expect(((results[1] as PromiseRejectedResult).reason as Error).message).toBe("no");
  });

  it("adds queueMicrotask where it is missing, running before timers", async () => {
    remove(globalThis, "queueMicrotask");
    await install();
    const order: string[] = [];
    setTimeout(() => order.push("timer"), 0);
    queueMicrotask(() => order.push("microtask"));
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(order).toEqual(["microtask", "timer"]);
  });
});

describe("stableSort", () => {
  const sort = <T,>(items: T[], compare?: (left: T, right: T) => number) => stableSort.call(items as unknown[], compare as never) as T[];

  it("keeps items that compare equal in their order", () => {
    const items = Array.from({ length: 200 }, (_, order) => ({ key: order % 7, order }));
    const sorted = sort(items, (left, right) => left.key - right.key);
    for (let index = 1; index < sorted.length; index += 1) {
      const [previous, current] = [sorted[index - 1], sorted[index]];
      expect(previous.key < current.key || (previous.key === current.key && previous.order < current.order)).toBe(true);
    }
  });

  it("leaves the order alone when every pair ties", () => {
    const items = Array.from({ length: 50 }, (_, order) => order);
    expect(sort([...items], () => 0)).toEqual(items);
  });

  it("sorts as strings without a comparison, with undefined last and holes after it", () => {
    expect(sort([10, 9, 1, 100])).toEqual([1, 10, 100, 9]);
    // eslint-disable-next-line no-sparse-arrays
    const sparse = [3, undefined, , 1];
    const sorted = sort(sparse);
    expect(sorted).toBe(sparse);
    expect(sorted.slice(0, 3)).toEqual([1, 3, undefined]);
    expect(3 in sorted).toBe(false);
    expect(sorted.length).toBe(4);
  });

  it("refuses a comparison that is not a function", () => {
    expect(() => sort([2, 1], "x" as never)).toThrow(TypeError);
  });
});
