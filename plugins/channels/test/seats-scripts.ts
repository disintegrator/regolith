// What the models of a team's seats are scripted to do.
import { callAnswer } from "@earendil-works/pi-roam/v1/testing";

const plain = (code: string) => callAnswer("codemode", { code });

export const NS = "regolith__channels__seat";
/** A script's answer that runs `code`; a refusal comes back as its words. */
export const script = (code: string) => plain(`try { ${code} } catch (error) { return "REFUSED " + error.message }`);
export const tool = (name: string, args = "{}") => `await tools.${NS}__${name}(${args})`;
export const LIST = script(`return await api("${NS}")`);
export const CLAIM = script(`return ${tool("claim")}`);
export const submits = (result: string) =>
	tool("submit", `{ work: w.work, attempt: w.attempt, result: ${JSON.stringify(result)} }`);
/** Claims, and hands in `result`. */
export const work = (result: string) => script(`const w = ${tool("claim")}; return [w, ${submits(result)}]`);
/** Claims, and finishes: what it says next is the answer. */
export const FINISH = script(`const w = ${tool("claim")}; return [w, ${tool("finish", `{ outcome: "complete" }`)}]`);
export const names = (text: string | undefined) =>
	[...(text ?? "").matchAll(new RegExp(`tools\\.${NS}__(\\w+)\\(`, "g"))].map(([, name]) => name).toSorted();
export const step = (member: string, more: object = {}) => ({
	member,
	purpose: `For ${member}`,
	brief: `Secret of ${member}`,
	check: "",
	required: false,
	writes: false,
	...more,
});
