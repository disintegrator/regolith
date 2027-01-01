import { epochOf } from "@earendil-works/pi-roam/v1";
import type { Definition, Series, Transform } from "./model.ts";

function combine(operation: Transform["operation"], left: number | null, right: number | null) {
	if (left === null || right === null || (operation === "ratio" && right === 0)) return null;
	const result = operation === "ratio" ? left / right : operation === "sum" ? left + right : left - right;
	return Number.isFinite(result) && Math.abs(result) <= Number.MAX_SAFE_INTEGER ? result : null;
}

/** Validated, dependency-first expressions over sorted buckets. Walk both clocks once per expression;
 * only exact aligned matches contribute, never an adjacent bucket or a previously observed value. */
export function transformed(series: Series[], transforms: Definition["transforms"]): Series[] {
	if (!transforms?.length) return series;
	const result = [...series];
	const byId = new Map(series.map((line) => [line.id, line]));
	for (const expression of transforms) {
		const left = byId.get(expression.left);
		const right = byId.get(expression.right);
		if (!left || !right) throw new RangeError("Missing transform operand");
		const { id, label, operation } = expression;
		let index = 0;
		const derived: Series = {
			id,
			label,
			aggregation: operation,
			unit: operation === "ratio" ? "scalar" : left.unit,
			stepMs: left.stepMs,
			offsetMs: 0,
			samples: left.samples.map((sample) => {
				const at = epochOf(sample.at + left.offsetMs);
				while (index < right.samples.length && right.samples[index].at + right.offsetMs < at) index++;
				const other = right.samples[index];
				const value =
					other && other.at + right.offsetMs === at ? combine(operation, sample.value, other.value) : null;
				return { at, value };
			}),
		};
		result.push(derived);
		byId.set(id, derived);
	}
	return result;
}
