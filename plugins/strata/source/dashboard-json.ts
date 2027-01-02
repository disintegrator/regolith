// MCP has already buffered the response. Limit work and the size of any JSON we inspect or fingerprint.
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

const leaf = Schema.is(Schema.Union([Schema.Null, Schema.Finite, Schema.Boolean, Schema.String]));
const utf8 = new TextEncoder();

/** Deterministic JSON: sort object keys, preserve array order. No getters, prototypes, cycles or toJSON calls. */
export function boundedJson(input: unknown, bytes: number, nodes = 32768) {
	const chunks: string[] = [];
	function append(text: string) {
		if (text.length > bytes || (bytes -= utf8.encode(text).byteLength) < 0) throw new Error();
		chunks.push(text);
	}
	function visit(value: unknown, depth: number) {
		if (depth > 24 || --nodes < 0) throw new Error();
		if (Array.isArray(value) || Predicate.isObject(value)) {
			const array = Array.isArray(value);
			const proto = Object.getPrototypeOf(value);
			if (array ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) throw new Error();
			const keys = Object.keys(value);
			if (keys.length > nodes || (array && value.length !== keys.length)) throw new Error();
			if (!array) keys.sort();
			append(array ? "[" : "{");
			for (const [index, key] of keys.entries()) {
				const property = Object.getOwnPropertyDescriptor(value, key);
				if (!property || !("value" in property) || key.length > bytes) throw new Error();
				if (index) append(",");
				if (array) {
					if (String(index) !== key) throw new Error();
				} else {
					if (Object.hasOwn(Object.prototype, key) || key === "prototype") throw new Error();
					append(JSON.stringify(key));
					append(":");
				}
				visit(property.value, depth + 1);
			}
			append(array ? "]" : "}");
		} else {
			if (!leaf(value) || (typeof value === "string" && value.length > bytes)) throw new Error();
			append(JSON.stringify(value));
		}
	}
	visit(input, 0);
	return chunks.join("");
}
