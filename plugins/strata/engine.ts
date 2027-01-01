// Pi ships a content-hashed URL with the page script. Each mounted board owns its
// instance; the browser and Pi's service worker, not a module singleton, cache the bytes.
import wasm from "./blood/strata.wasm?url";
import { type Engine, fetchEngine } from "./engine-core.ts";

export { type Engine, jsEngine } from "./engine-core.ts";

export function loadEngine(signal?: AbortSignal): Promise<Engine> {
	return fetchEngine(wasm, signal);
}
