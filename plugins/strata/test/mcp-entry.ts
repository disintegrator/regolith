// Loaded only by the disposable repository. Pi allocates the source id after creating its session.
import { readFileSync } from "node:fs";
import * as Effect from "effect/Effect";
import { server } from "../server-factory.ts";

export function fixtureServer(clock: string, allowed: string) {
	return server(
		Effect.sync(() => Number(readFileSync(clock, "utf8"))),
		undefined,
		undefined,
		undefined,
		() => readFileSync(allowed, "utf8") || undefined,
	);
}
