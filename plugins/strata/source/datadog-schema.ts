// Worker only. A listing-change detector, not a read-only attestation or atomic endpoint pin.
import { createHash } from "node:crypto";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { datadogOptions } from "./datadog-template.ts";

// Sort object keys, never arrays. Budget the entire listing, including optional tools' arguments,
// descriptions and output schema, before attempting any recursive compatibility checks.
function digest(value: unknown) {
	const hash = createHash("sha256");
	let remaining = 65536;
	let nodes = 4096;
	function write(text: string) {
		remaining -= Buffer.byteLength(text);
		if (remaining < 0) throw new Error();
		hash.update(text);
	}
	function visit(item: unknown, depth: number) {
		if (depth > 24 || --nodes < 0) throw new Error();
		if (Array.isArray(item)) {
			if (item.length > nodes) throw new Error();
			write("[");
			for (const child of item) {
				visit(child, depth + 1);
				write(",");
			}
			write("]");
		} else if (Predicate.isObject(item)) {
			const keys = Object.keys(item);
			if (
				keys.length > nodes ||
				(Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null)
			)
				throw new Error();
			write("{");
			for (const key of keys.sort()) {
				if (key.length > remaining) throw new Error();
				write(JSON.stringify(key));
				write(":");
				visit(item[key], depth + 1);
				write(",");
			}
			write("}");
		} else {
			if (!(
				item === null ||
				typeof item === "boolean" ||
				(typeof item === "string" && item.length <= remaining) ||
				Number.isFinite(item)
			))
				throw new Error();
			write(JSON.stringify(item));
		}
	}
	visit(value, 0);
	return hash.digest("hex");
}

// Recognize just the reviewed input subset. Optional fields outside the request can be advertised,
// but cannot become mandatory. Unsupported constraints on supplied fields fail closed.
const keywords = new Set([
	"$schema",
	"$defs",
	"definitions",
	"$id",
	"title",
	"description",
	"default",
	"examples",
	"additionalProperties",
	"type",
	"required",
	"properties",
	"items",
	"anyOf",
	"oneOf",
	"enum",
	"const",
	"maximum",
	"minimum",
	"minItems",
	"maxItems",
	"format",
]);
const names = Schema.is(Schema.Array(Schema.String));
const dynamic = Symbol("dynamic string");
const fixed = { ...datadogOptions, queries: [dynamic], from: dynamic, to: dynamic };
function accepts(schema: unknown, value: unknown): boolean {
	if (!Predicate.isObject(schema) || !Object.keys(schema).every((key) => keywords.has(key))) return false;
	if (schema.const !== undefined && schema.const !== value) return false;
	if (schema.enum !== undefined && (!Array.isArray(schema.enum) || !schema.enum.includes(value))) return false;
	if (schema.format !== undefined && schema.format !== "date-time") return false;
	if (schema.anyOf !== undefined || schema.oneOf !== undefined) {
		if (schema.type !== undefined || (schema.anyOf !== undefined && schema.oneOf !== undefined)) return false;
		const choices = schema.anyOf ?? schema.oneOf;
		if (!Array.isArray(choices)) return false;
		const matches = choices.filter((choice) => accepts(choice, value)).length;
		return schema.oneOf !== undefined ? matches === 1 : matches > 0;
	}
	if (Array.isArray(value))
		return (
			schema.type === "array" &&
			(schema.minItems === undefined || (typeof schema.minItems === "number" && schema.minItems <= 1)) &&
			(schema.maxItems === undefined || (typeof schema.maxItems === "number" && schema.maxItems >= 1)) &&
			accepts(schema.items, value[0])
		);
	if (Predicate.isObject(value)) {
		const { required, properties } = schema;
		const expected = value === fixed ? ["queries", "telemetry"] : ["intent"];
		return (
			schema.type === "object" &&
			names(required) &&
			required.every((name) => Object.hasOwn(value, name)) &&
			expected.every((name) => required.includes(name)) &&
			Predicate.isObject(properties) &&
			Object.keys(value).every((name) => accepts(properties[name], value[name]))
		);
	}
	if (typeof value === "number")
		return (
			(schema.type === "number" || schema.type === "integer") &&
			(schema.minimum === undefined || (typeof schema.minimum === "number" && schema.minimum <= value)) &&
			(schema.maximum === undefined || (typeof schema.maximum === "number" && schema.maximum >= value))
		);
	return schema.type === (value === dynamic ? "string" : typeof value);
}

export function datadogFingerprint(input: unknown, output?: unknown): string {
	try {
		const fingerprint = digest(output === undefined ? [input] : [input, output]);
		if (accepts(input, fixed)) return fingerprint;
	} catch {
		/* Never include a schema, tool description or parser diagnostics in the refusal. */
	}
	throw new Error("Incompatible metric schema.");
}
