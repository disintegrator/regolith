// A bounded listing-change detector, not an attestation. Check the actual resolved arguments before dispatch.
import { createHash } from "node:crypto";
import { checkValue } from "@earendil-works/pi-roam/v1";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { argumentBytes } from "./dashboard-args.ts";
import { boundedJson } from "./dashboard-json.ts";
import { datadogFingerprint } from "./datadog-schema.ts";
import { datadogTool } from "./datadog-template.ts";

const annotations = [
	"$schema",
	"$defs",
	"definitions",
	"$id",
	"title",
	"description",
	"default",
	"examples",
	"deprecated",
];
const names = Schema.is(Schema.Array(Schema.String));
const literal = Schema.is(Schema.Union([Schema.String, Schema.Boolean, Schema.Null, Schema.Finite]));

// Pass Pi's non-evaluating validator only newly constructed schemas. Never compile a supplied
// pattern or reference. Even an open object may receive only explicitly declared fields.
function closed(node: unknown): Record<string, unknown> {
	if (!Predicate.isObject(node)) throw new Error();
	const copy: Record<string, unknown> = {};
	const keys = [...annotations, "enum", "const", "type"];
	if (node.const !== undefined) {
		if (!literal(node.const)) throw new Error();
		copy.const = node.const;
	}
	if (node.enum !== undefined) {
		if (!Array.isArray(node.enum) || !node.enum.length || !node.enum.every(literal)) throw new Error();
		copy.enum = node.enum;
	}
	if (node.type !== undefined) copy.type = node.type;
	const bounds = (...fields: string[]) => {
		keys.push(...fields);
		for (const key of fields) {
			const limit = node[key];
			if (limit === undefined) continue;
			if (typeof limit !== "number" || (!key.endsWith("imum") && (!Number.isSafeInteger(limit) || limit < 0)))
				throw new Error();
			copy[key] = limit;
		}
	};
	switch (node.type) {
		case "object": {
			keys.push("properties", "required", "additionalProperties");
			const { properties, required = [] } = node;
			if (
				!Predicate.isObject(properties) ||
				!names(required) ||
				!required.every((k) => Object.hasOwn(properties, k))
			)
				throw new Error();
			copy.properties = Object.fromEntries(Object.entries(properties).map(([key, item]) => [key, closed(item)]));
			copy.required = required;
			copy.additionalProperties = false;
			break;
		}
		case "array":
			keys.push("items");
			copy.items = closed(node.items);
			bounds("minItems", "maxItems");
			break;
		case "number":
		case "integer":
			bounds("minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum");
			break;
		case "string":
			bounds("minLength", "maxLength");
			if (node.format === "date-time") {
				keys.push("format");
				// Only the builder's UTC ISO timestamps. Pi does not enforce `format` itself.
				copy.pattern = "^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:00[.]000Z$";
			}
			break;
		case "boolean":
		case "null":
			break;
		case undefined: {
			if (node.anyOf !== undefined || node.oneOf !== undefined) {
				const kind = node.anyOf === undefined ? "oneOf" : "anyOf";
				const choices = node[kind];
				if (!Array.isArray(choices) || !choices.length) throw new Error();
				keys.push(kind);
				copy[kind] = choices.map(closed);
			} else if (node.const === undefined && node.enum === undefined) throw new Error();
			break;
		}
		default:
			throw new Error();
	}
	if (Object.keys(node).some((k) => !keys.includes(k))) throw new Error();
	return copy;
}

// The reviewed metrics operation can also take structured queries. We only send a
// string and never use schemas for that alternate branch or unrelated optional fields.
function metricInput(input: unknown, args: Record<string, unknown>) {
	datadogFingerprint(input);
	if (!Predicate.isObject(input) || !Predicate.isObject(input.properties)) throw new Error();
	const properties = input.properties;
	const keys = ["queries", "from", "to", "interval", "raw_data", "response_format", "max_tokens", "telemetry"];
	if (args.formulas !== undefined) keys.push("formulas");
	const used = keys.map((key) => {
		const field = properties[key];
		if (key === "queries" && Predicate.isObject(field) && Predicate.isObject(field.items)) {
			const items = field.items;
			const kind = items.anyOf === undefined ? "oneOf" : "anyOf";
			const alternatives = items[kind];
			if (Array.isArray(alternatives))
				return [
					key,
					{
						...field,
						items: {
							...items,
							[kind]: alternatives.filter((choice) => !Predicate.isObject(choice) || choice.type !== "object"),
						},
					},
				];
		}
		return [key, field];
	});
	return { ...input, properties: Object.fromEntries(used), required: keys };
}

function checkedInput(input: unknown) {
	if (
		!Predicate.isObject(input) ||
		input.type !== "object" ||
		!Predicate.isObject(input.properties) ||
		!Object.keys(input.properties).length
	)
		throw new Error();
	return closed(input) as Parameters<typeof checkValue>[0];
}

export function dashboardFingerprint(input: unknown, output?: unknown, tool?: string): string {
	try {
		const encoded = boundedJson(output === undefined ? [input] : [input, output], 65536, 4096);
		if (tool === datadogTool) return datadogFingerprint(input, output);
		checkedInput(input);
		return createHash("sha256").update(encoded).digest("hex");
	} catch {
		throw new Error("Incompatible dashboard tool.");
	}
}

export function validateDashboardArgs(input: unknown, args: Record<string, unknown>, tool?: string): void {
	try {
		boundedJson(input, 65536, 4096);
		boundedJson(args, argumentBytes, 512);
		const schema = checkedInput(tool === datadogTool ? metricInput(input, args) : input);
		if (checkValue(schema, args) !== undefined) throw new Error();
	} catch {
		throw new Error("Incompatible dashboard arguments.");
	}
}
