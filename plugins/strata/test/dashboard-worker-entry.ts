// The disposable app gets only a clock, never a configured MCP thing or pilot directory.
import { readFileSync } from "node:fs";
import * as Effect from "effect/Effect";
import { server } from "../server-factory.ts";

export function dashboardServer(clock: string) {
	return server(Effect.sync(() => Number(readFileSync(clock, "utf8"))));
}
