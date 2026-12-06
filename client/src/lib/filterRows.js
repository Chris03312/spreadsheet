// A filtered (or sorted) tab shows only some rows, maybe in another order. The
// grid works in "view rows" (0, 1, 2… on screen); `shown` is the list of real
// row numbers they stand for, or null when nothing is filtered (view row = real row).

/** First index in sorted `list` whose value is >= n. */
export function lowerBound(list, n) {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid] < n) lo = mid + 1; else hi = mid;
  }
  return lo;
}

// real row -> view row, built once per list.
const indexes = new WeakMap();
function indexOf(shown) {
  let index = indexes.get(shown);
  if (!index) {
    index = new Map();
    shown.forEach((real, view) => index.set(real, view));
    indexes.set(shown, index);
  }
  return index;
}

/** Real row of a view row (-1 past the end). */
export const toReal = (shown, view) => (shown ? (view >= 0 && view < shown.length ? shown[view] : -1) : view);

/** View row of a real row (-1 when the filter hides it). */
export function toView(shown, real) {
  if (!shown) return real;
  const view = indexOf(shown).get(real);
  return view === undefined ? -1 : view;
}

/**
 * The real rows [from, to) as shown: the view row of the first one and how many
 * follow it on screen in order. A sort can split them up; then only the run that
 * starts at `from` counts (first -1 when `from` is hidden).
 */
export function shownBetween(shown, from, to) {
  if (!shown) return { first: from, count: Math.max(0, to - from) };
  const first = toView(shown, from);
  if (first < 0) return { first: -1, count: 0 };
  let count = 1;
  while (from + count < to && shown[first + count] === from + count) count += 1;
  return { first, count };
}
