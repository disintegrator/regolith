/** Nearest rank, including all measured successful operations. Empty input has no quantiles. */
export function summary(values: number[]) {
	if (!values.length) return { n: 0 };
	const sorted = values.toSorted((a, b) => a - b);
	const rank = (q: number) => Number(sorted[Math.ceil(q * sorted.length) - 1].toFixed(3));
	return { n: sorted.length, p50: rank(0.5), p95: rank(0.95), p99: rank(0.99) };
}
