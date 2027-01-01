/**
 * Stand-ins for the JavaScript built-ins Hopper uses that webOS 5 (Chrome 68, LG's 2020 TVs)
 * lacks (#710). The build target (vite.config.ts) lowers syntax only; it adds no library
 * functions, and the first missing one reached throws and stops the screen that called it.
 *
 * Each stand-in is installed only where the browser has none of its own, so webOS 6 and later
 * (Chrome 79+) keep their native versions and this module only runs its checks there. It must stay
 * the first import in main.tsx, so it runs before any app code. (The JSX runtime and esbuild's
 * helpers run before it, and use none of these.)
 *
 *   Array.prototype.flat, flatMap   Chrome 69
 *   stable Array.prototype.sort     Chrome 70
 *   globalThis, queueMicrotask      Chrome 71
 *   Object.fromEntries              Chrome 73
 *   Promise.allSettled              Chrome 76
 *
 * The list comes from the built bundle, not a guess: anything newer that new code uses needs an
 * entry here. See docs/architecture/platform-and-pairing.md#webos-runtime-gotchas.
 */

type AnyRecord = Record<string, unknown>;

const root = (typeof self !== "undefined" ? self : window) as unknown as AnyRecord;

function define(target: object, name: string, value: unknown) {
  if (name in target) return;
  Object.defineProperty(target, name, { value, writable: true, configurable: true, enumerable: false });
}

define(root, "globalThis", root);

if (typeof root.queueMicrotask !== "function") {
  const resolved = Promise.resolve();
  define(root, "queueMicrotask", (callback: () => void) => {
    // A throw in the callback is reported as an uncaught error, as with the native one.
    void resolved.then(callback).catch(error => setTimeout(() => { throw error; }, 0));
  });
}

define(Array.prototype, "flat", function flat(this: unknown[], depth?: number): unknown[] {
  const levels = depth === undefined ? 1 : Math.floor(Number(depth)) || 0;
  const out: unknown[] = [];
  const walk = (list: unknown[], left: number) => {
    for (let index = 0; index < list.length; index += 1) {
      if (!(index in list)) continue; // holes are skipped, as natively
      const item = list[index];
      if (left > 0 && Array.isArray(item)) walk(item, left - 1);
      else out.push(item);
    }
  };
  walk(this, levels);
  return out;
});

define(Array.prototype, "flatMap", function flatMap(this: unknown[], callback: (value: unknown, index: number, array: unknown[]) => unknown, thisArg?: unknown): unknown[] {
  const out: unknown[] = [];
  for (let index = 0; index < this.length; index += 1) {
    if (!(index in this)) continue;
    const mapped = callback.call(thisArg, this[index], index, this);
    if (!Array.isArray(mapped)) { out.push(mapped); continue; }
    for (let inner = 0; inner < mapped.length; inner += 1) if (inner in mapped) out.push(mapped[inner]);
  }
  return out;
});

define(Object, "fromEntries", function fromEntries(entries: Iterable<readonly [PropertyKey, unknown]>) {
  const out: Record<PropertyKey, unknown> = {};
  for (const entry of entries) out[entry[0]] = entry[1];
  return out;
});

define(Promise, "allSettled", function allSettled(values: Iterable<unknown>) {
  return Promise.all(Array.from(values, value => Promise.resolve(value).then(
    result => ({ status: "fulfilled" as const, value: result }),
    reason => ({ status: "rejected" as const, reason })
  )));
});

type Compare = (left: unknown, right: unknown) => number;

/** sort()'s order without a comparison: as strings, by UTF-16 code units. */
function compareAsStrings(left: unknown, right: unknown) {
  const a = String(left);
  const b = String(right);
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Merge sort: items that compare equal keep their order. */
function mergeSort(items: unknown[], compare: Compare): unknown[] {
  if (items.length < 2) return items;
  const middle = items.length >> 1;
  const left = mergeSort(items.slice(0, middle), compare);
  const right = mergeSort(items.slice(middle), compare);
  const out: unknown[] = [];
  let l = 0;
  let r = 0;
  while (l < left.length && r < right.length) out.push(compare(right[r], left[l]) < 0 ? right[r++] : left[l++]);
  while (l < left.length) out.push(left[l++]);
  while (r < right.length) out.push(right[r++]);
  return out;
}

/**
 * A sort that keeps items that compare equal in their order, as the language has required since
 * 2019. Chrome 68 sorts more than 10 items with an unstable quicksort, so ties came out in another
 * order there than on every later TV: a library's "collection" order, where every pair ties, and
 * equal scores in navigation/spatial.ts, where another card would get focus. Undefined items go
 * last and holes after them, as with the native sort.
 */
export function stableSort(this: unknown[], compare?: Compare): unknown[] {
  if (compare !== undefined && typeof compare !== "function") throw new TypeError("The comparison function must be either a function or undefined");
  const length = this.length >>> 0;
  const values: unknown[] = [];
  let undefinedCount = 0;
  for (let index = 0; index < length; index += 1) {
    if (!(index in this)) continue;
    const value = this[index];
    if (value === undefined) undefinedCount += 1;
    else values.push(value);
  }
  const sorted = mergeSort(values, compare ?? compareAsStrings);
  let index = 0;
  for (; index < sorted.length; index += 1) this[index] = sorted[index];
  for (let count = 0; count < undefinedCount; count += 1, index += 1) this[index] = undefined;
  for (; index < length; index += 1) delete this[index];
  return this;
}

/** Whether this browser's sort keeps ties in order, on more items than its insertion sort handles. */
export function nativeSortIsStable() {
  const items: Array<{ key: number; order: number }> = [];
  for (let order = 0; order < 100; order += 1) items.push({ key: order % 3, order });
  items.sort((left, right) => left.key - right.key);
  return items.every((item, index) => index === 0 || item.key !== items[index - 1].key || item.order > items[index - 1].order);
}

if (!nativeSortIsStable()) {
  Object.defineProperty(Array.prototype, "sort", { value: stableSort, writable: true, configurable: true, enumerable: false });
}
