/** First value strictly above x, skipping repeated edges (hidden rows). */
export function upperBound(values: readonly number[], x: number) {
  let lo = 0, hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (values[mid] <= x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// The final edge marks the end of the last item.
export function itemAt(edges: readonly number[], position: number) {
  return Math.max(0, Math.min(edges.length - 2, upperBound(edges, position) - 1));
}
