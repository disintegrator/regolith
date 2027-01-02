import { epochPlus } from "@earendil-works/pi-roam/v1";
import type { Definition, Series, Transform } from "./model.ts";

function combine(operation: Transform["operation"], left: number | null, right: number | null) {
	if (left === null || right === null || (operation === "ratio" && right === 0)) return null;
	const result = operation === "ratio" ? left / right : operation === "sum" ? left + right : left - right;
	return Number.isFinite(result) && Math.abs(result) <= Number.MAX_SAFE_INTEGER ? result : null;
}

function joined(left: Series, right: Series, operation: Transform["operation"]) {
	let index = 0;
	// Reserve one output per left timestamp without mutating the input.
	const samples = left.samples.slice();
	for (let i = 0; i < samples.length; i++) {
		const sample = samples[i]!;
		const at = epochPlus(sample.at, left.offsetMs);
		let value: number | null = null;
		while (index < right.samples.length) {
			const other = right.samples[index]!;
			const time = other.at + right.offsetMs;
			if (time > at) break;
			// Timestamps are distinct: consume a matching right row exactly once.
			index++;
			if (time === at) {
				value = combine(operation, sample.value, other.value);
				break;
			}
		}
		samples[i] = { at, value };
	}
	return samples;
}

/** Validated, dependency-first expressions over sorted buckets. Only exact aligned matches contribute,
 * never an adjacent bucket or a previously observed value. */
export function transformed(series: Series[], transforms: Definition["transforms"]): Series[] {
	if (!transforms?.length) return series;
	const result = [...series];
	const byId = new Map(series.map((line) => [line.id, line]));
	for (const expression of transforms) {
		const left = byId.get(expression.left);
		const right = byId.get(expression.right);
		if (!left || !right) throw new RangeError("Missing transform operand");
		const { id, label, operation } = expression;
		const derived: Series = {
			id,
			label,
			aggregation: operation,
			unit: operation === "ratio" ? "scalar" : left.unit,
			stepMs: left.stepMs,
			offsetMs: 0,
			samples: joined(left, right, operation),
		};
		result.push(derived);
		byId.set(id, derived);
	}
	return result;
}
