import { isDeepStrictEqual } from "node:util";
import { posix } from "node:path";
import {
	callerKeyOf,
	sessionOf,
	ThingPlace,
	until,
	contribute,
	defineFacet,
	type PiRoamPrincipal,
	type Ctx,
	type ThingId,
	type PersonId,
	type SessionId,
} from "@earendil-works/pi-roam/v1";
import {
	callerOf,
	callerKey,
	Http,
	People,
	SessionAccess,
	ServerRuntime,
	Things,
	thingServer,
} from "@earendil-works/pi-roam/v1/server";
import { McpServerKind } from "@earendil-works/pi-roam/v1/mcp";
import { holdDashboardWorker } from "./source/dashboard-lease.ts";
import { ProposalAccess } from "./source/dashboard-proposals.ts";
import { serveDashboard, DashboardAccess } from "./source/dashboard-server.ts";
import { DashboardStore, serveDashboardStore } from "./source/dashboard-store.ts";
import { serveMcp, McpSession, mcpUnavailable, validMcpId } from "./source/mcp-server.ts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { denial, fromRoam, runRoam, type RoamError } from "../../shared/roam.ts";
import { createOnce, OnceAccess, unavailable } from "./once.ts";
import { createPilot } from "./source/pilot.ts";
import { withCredential } from "./source/credential.ts";
import { operator, type PilotProvider } from "./source/grant.ts";
import { readAggregate } from "./source/aggregate.ts";
import { messages } from "./messages.ts";
import { BoardKind } from "./contract.ts";
import type { Author } from "./model.ts";
import { strataPlugin } from "./plugin.ts";
import { serveStore, Store } from "./store.ts";

const WASM_CSP: Readonly<Record<string, readonly string[]>> = { "script-src": ["'wasm-unsafe-eval'"] };
function authorOf(principal: PiRoamPrincipal | undefined): Author | null {
	switch (principal?.kind) {
		case "person":
			return { kind: "person", person: principal.person, name: principal.name };
		case "worker":
			return { kind: "agent", session: principal.session };
		default:
			return null;
	}
}
export function server(
	clock: Effect.Effect<number>,
	read = readAggregate,
	beforeAppend?: (home: () => string | undefined) => Promise<void>,
	provider?: PilotProvider,
	trustedMcp?: () => string | undefined,
) {
	return defineFacet((host) => {
		contribute(host, strataPlugin.id("page-wasm"), (self) => self.contribute(Http, { csp: WASM_CSP }));
		const once = createOnce(clock, read);
		const pilot = createPilot(clock, provider);
		const mcp = serveMcp(host, clock, trustedMcp);
		serveDashboardStore(host, clock);
		const dashboard = serveDashboard(host, clock);
		serveStore(host, clock, once, pilot);
		thingServer(host, BoardKind, {
			accepts: { 1: {}, 2: {}, 3: {}, 4: {}, 5: {}, 6: {}, 7: {}, 8: {} },
			making: async ({ thing: board, input, by }, ctx) => {
				// The make hook's principal is the server. Only `by` says who supplied the publication.
				const maker = callerOf(by);
				let author: Author | null = null;
				if (input.publication?.marks?.length) {
					if (maker.kind === "agent") author = maker;
					if (maker.kind === "person") {
						const named = await (await ctx.get(People, {})).named({ person: maker.person }, ctx);
						if (named) author = { kind: "person", ...named };
					}
				}
				await (await ctx.get(Store, {})).make({ board, input, author }, ctx);
			},
			deleted: async (board, ctx) => {
				mcp.clear(board);
				dashboard.clear(board);
				await (await ctx.get(DashboardStore, {})).clear({ board }, ctx);
				await (await ctx.get(Store, {})).clear({ board }, ctx);
			},
			implement: ({ thing: board, workspace, caller, self }) => {
				const store = self.get(Store, {});
				const things = self.get(Things, {});
				const registrations = self.get(DashboardStore, {});
				const runtime = self.registry(ServerRuntime);
				function proposalScope(session: SessionId, person: PersonId, ctx: Ctx<PiRoamPrincipal>) {
					const { principal } = ctx;
					const sender = fromRoam(async (call) => {
						if (principal?.kind === "worker") {
							const current = runtime.value.currentWorker(session);
							if (current !== undefined && current !== ctx.incarnation) throw unavailable().cause;
						}
						const agent = await things.answerOf(
							{ workspace: session, thing: board, callerKey: callerKeyOf({ kind: "agent", session }) },
							call,
						);
						if (!agent?.ticks.includes("edit")) return null;
						const home = await runtime.value.host.root(async (root) => {
							const place = await root.get(ThingPlace, { thing: board });
							if (place.state.value.kind !== "live" || !place.workspace.value) throw unavailable().cause;
							return place.workspace.value;
						}, call);
						return { home, revision: await store.revision({ board }, call) };
					}).pipe(Effect.timeout(2000), Effect.mapError(unavailable));
					const recipientAllowed = fromRoam(async (call) => {
						const recipient = callerKeyOf({ kind: "person", person });
						const permissions = await things.answerOf(
							{ workspace: session, thing: board, callerKey: recipient },
							call,
						);
						if (!permissions?.ticks.includes("edit") || !permissions.ticks.includes("previewOnce")) return false;
						const send = await runtime.value.host.root(async (root) => {
							const { answer } = await root.get(SessionAccess, { session, callerKey: recipient });
							return (await until(answer, (x) => x !== undefined, call))?.ticks.includes("send");
						}, call);
						return !!send;
					}).pipe(Effect.timeout(2000), Effect.mapError(unavailable));
					const eligible = recipientAllowed.pipe(
						Effect.flatMap((ok) =>
							ok
								? fromRoam(async (call) => (await registrations.load({ board, person }, call)) === null)
								: Effect.succeed(false),
						),
					);
					return { session, board, person, sender, eligible, recipientAllowed, store: registrations };
				}
				function proposalCall<A>(
					action: Effect.Effect<A, RoamError, ProposalAccess>,
					ctx: Ctx<PiRoamPrincipal>,
					target?: PersonId,
				) {
					const session = sessionOf(workspace);
					const { principal } = ctx;
					if (
						target !== undefined
							? principal?.kind !== "worker" ||
								principal.session !== session ||
								workspace !== session ||
								caller.kind !== "agent" ||
								caller.session !== session
							: principal?.kind !== "person" || caller.kind !== "person" || caller.person !== principal.person
					)
						return Promise.reject(unavailable().cause);
					const person = principal?.kind === "person" ? principal.person : target;
					if (person === undefined) return Promise.reject(unavailable().cause);
					return runRoam(Effect.provideService(action, ProposalAccess, proposalScope(session, person, ctx)), ctx);
				}
				function route(ctx: Ctx<PiRoamPrincipal>, savedFirst: boolean) {
					if (
						ctx.principal?.kind !== "person" ||
						caller.kind !== "person" ||
						ctx.principal.person !== caller.person
					)
						return Promise.resolve(null);
					const { person } = caller;
					const actor = callerKeyOf(caller);
					// A route is not a grant. Only name the registered or addressed session after
					// checking this hold, the board home and that session. Never enumerate sessions.
					return runRoam(
						Effect.gen(function* () {
							const saved = savedFirst
								? yield* fromRoam((call) => registrations.load({ board, person }, call))
								: null;
							const session =
								saved?.session ??
								(yield* dashboard.proposals.candidate(registrations, board, person, workspace));
							if (!session) return null;
							const scope = proposalScope(session, person, ctx);
							const proposal = saved
								? null
								: yield* dashboard.proposals.read.pipe(Effect.provideService(ProposalAccess, scope));
							if (!saved && !proposal) return null;
							const origin = yield* scope.sender;
							if (!origin || (workspace !== origin.home && (!savedFirst || workspace !== session))) return null;
							const home = yield* fromRoam((call) =>
								things.answerOf({ workspace: origin.home, thing: board, callerKey: actor }, call),
							);
							if (!home?.ticks.includes("previewOnce") || !home.ticks.includes("edit")) return null;
							if (!saved) return proposal?.home === origin.home ? session : null;
							if (!(yield* scope.recipientAllowed)) return null;
							for (const source of new Set(saved.bindings.map((b) => b.source))) {
								const item = yield* fromRoam((call) =>
									things.answerOf({ workspace: session, thing: source as ThingId, callerKey: actor }, call),
								);
								if (item?.kind !== McpServerKind.name || !item.ticks.includes("configure")) return null;
							}
							const current = yield* fromRoam((call) => registrations.load({ board, person }, call));
							return isDeepStrictEqual(saved, current) ? session : null;
						}).pipe(
							Effect.timeout(5000),
							Effect.orElseSucceed(() => null),
						),
						ctx,
					);
				}
				function privateCall<A>(
					action: Effect.Effect<A, RoamError, OnceAccess | McpSession | DashboardAccess>,
					ctx: Ctx<PiRoamPrincipal>,
				) {
					if (
						caller.kind !== "person" ||
						ctx.principal?.kind !== "person" ||
						ctx.principal.person !== caller.person
					)
						return Promise.reject(unavailable().cause);
					const actor = callerKeyOf(caller);
					const session = sessionOf(workspace);
					const send = fromRoam(async (call) => {
						const send = await runtime.value.host.root(async (root) => {
							const { answer } = await root.get(SessionAccess, { session, callerKey: actor });
							return (await until(answer, (x) => x !== undefined, call))?.ticks.includes("send");
						}, call);
						if (!send) throw mcpUnavailable().cause;
					}).pipe(Effect.timeout(2000), Effect.mapError(mcpUnavailable));
					const key = { person: caller.person, board };
					const access = DashboardAccess.of({
						person: caller.person,
						tab: ctx.incarnation,
						scope: proposalScope(session, caller.person, ctx),
						hold: (authorized) => holdDashboardWorker(runtime.value.host, session, authorized),
						send,
						configure: (source) =>
							fromRoam(async (call) => {
								const person = await things.answerOf({ workspace, thing: source, callerKey: actor }, call);
								if (person?.kind !== McpServerKind.name || !person.ticks.includes("configure"))
									throw mcpUnavailable().cause;
							}).pipe(Effect.timeout(2000), Effect.mapError(mcpUnavailable)),
						load: fromRoam((call) => registrations.load(key, call)),
						save: (binding, presentation) =>
							fromRoam((call) =>
								registrations.save(
									{ ...key, binding, ...(presentation === undefined ? {} : { presentation }) },
									call,
								),
							),
						remove: fromRoam((call) => registrations.remove(key, call)),
					});
					const authorize = McpSession.of({
						session,
						authorize: (source) =>
							send.pipe(
								Effect.andThen(
									fromRoam(async (call) => {
										const agent = callerKeyOf({ kind: "agent", session });
										const [person, worker, editor] = await Promise.all([
											things.answerOf({ workspace, thing: source, callerKey: actor }, call),
											things.answerOf({ workspace, thing: source, callerKey: agent }, call),
											things.answerOf({ workspace, thing: board, callerKey: agent }, call),
										]);
										if (
											person?.kind !== McpServerKind.name ||
											!person.ticks.includes("configure") ||
											!worker?.ticks.includes("use") ||
											!editor?.ticks.includes("edit")
										)
											throw mcpUnavailable().cause;
										return person.name;
									}),
								),
								Effect.timeout(2000),
								Effect.mapError(mcpUnavailable),
							),
					});
					const check = fromRoam(async (call) => {
						const answer = await things.answerOf({ workspace, thing: board, callerKey: actor }, call);
						if (!answer?.ticks.includes("previewOnce") || !answer.ticks.includes("edit"))
							throw unavailable().cause;
						const home = await runtime.value.host.root(async (root) => {
							const place = await root.get(ThingPlace, { thing: board });
							if (place.state.value.kind !== "live" || !place.workspace.value) throw unavailable().cause;
							return place.workspace.value;
						}, call);
						const revision = await store.revision({ board }, call);
						return { home, revision };
					}).pipe(Effect.timeout(2000), Effect.mapError(unavailable));
					return runRoam(
						Effect.provideService(
							Effect.provideService(
								Effect.provideService(action, DashboardAccess, access),
								McpSession,
								authorize,
							),
							OnceAccess,
							{
								board,
								actor,
								hold: workspace,
								person: caller.person,
								check,
								// Keep a live view of the destination through commit. This is a last
								// home check, not a transaction over the things layer's permissions.
								publish: (id, bindHome) =>
									fromRoam((call) =>
										runtime.value.host.root(async (root) => {
											const place = await root.get(ThingPlace, { thing: board });
											const currentHome = () =>
												place.state.value.kind === "live" ? place.workspace.value : undefined;
											bindHome(currentHome);
											if (beforeAppend) await beforeAppend(currentHome);
											return store.appendOnce({ board, id }, call);
										}, call),
									),
							},
						),
						ctx,
					);
				}
				return {
					proposeDashboardWithViews: (input, ctx) =>
						proposalCall(dashboard.proposals.propose(input), ctx, input.person),
					saveDashboardWithViews: (input, ctx) => privateCall(dashboard.save(input), ctx),
					registerDashboardProposalWithViews: (input, ctx) => privateCall(dashboard.save(input, input.id), ctx),
					dashboardPresentation: (input, ctx) => privateCall(dashboard.presentation(input), ctx),
					readDashboardRange: (input, ctx) => privateCall(dashboard.range(input), ctx),
					proposeDashboard: (input, ctx) => proposalCall(dashboard.proposals.propose(input), ctx, input.person),
					dashboardProposalSession: (_, ctx) => route(ctx, false),
					dashboardSession: (_, ctx) => route(ctx, true),
					dashboardAuto: ({ base }, ctx) => privateCall(dashboard.auto(base), ctx),
					setDashboardAuto: (input, ctx) => privateCall(dashboard.setAuto(input), ctx),
					approveDashboardAuto: ({ plan }, ctx) => privateCall(dashboard.approveAuto(plan), ctx),
					approveDashboardVisit: ({ plan }, ctx) => privateCall(dashboard.approveVisit(plan), ctx),
					followDashboard: ({ id }, ctx) => privateCall(dashboard.follow(id), ctx),
					holdDashboard: (input, ctx) => privateCall(dashboard.hold(input), ctx),
					dashboardProposal: (_, ctx) => proposalCall(dashboard.proposals.read, ctx),
					dismissDashboardProposal: ({ id }, ctx) => proposalCall(dashboard.proposals.dismiss(id), ctx),
					registerDashboardProposal: (input, ctx) => privateCall(dashboard.save(input, input.id), ctx),
					dashboardSources: (_, ctx) => privateCall(dashboard.sources, ctx),
					dashboardTools: ({ source }, ctx) => privateCall(dashboard.tools(source), ctx),
					loadDashboard: (_, ctx) => privateCall(dashboard.load, ctx),
					saveDashboard: (input, ctx) => privateCall(dashboard.save(input), ctx),
					removeDashboard: (_, ctx) => privateCall(dashboard.remove, ctx),
					prepareDashboard: (input, ctx) => privateCall(dashboard.prepare(input), ctx),
					approveDashboard: ({ plan }, ctx) => privateCall(dashboard.approve(plan), ctx),
					refreshDashboard: ({ id }, ctx) => privateCall(dashboard.refresh(id), ctx),
					dashboardCurrent: ({ id }, ctx) => privateCall(dashboard.current(id), ctx),
					pauseDashboard: ({ id }, ctx) => privateCall(dashboard.pause(id), ctx),
					revokeDashboard: ({ id }, ctx) => privateCall(dashboard.revoke(id), ctx),
					mcpEnabled: (_, ctx) => privateCall(Effect.succeed(trustedMcp !== undefined), ctx),
					mcpSources: (_, ctx) => privateCall(mcp.sources, ctx),
					mcpCurrent: ({ id }, ctx) => privateCall(mcp.current(id), ctx),
					prepareMcp: (input, ctx) => privateCall(mcp.prepare(input), ctx),
					approveMcp: ({ plan }, ctx) => privateCall(mcp.approve(plan), ctx),
					revokeMcp: ({ id }, ctx) => privateCall(mcp.revoke(id), ctx),
					pilotAvailable: (_, ctx) => privateCall(pilot.available, ctx),
					pilotCurrent: ({ id }, ctx) => privateCall(pilot.current(id), ctx),
					preparePilot: ({ base }, ctx) => privateCall(pilot.prepare(base), ctx),
					approvePilot: ({ plan }, ctx) => privateCall(pilot.approve(plan), ctx),
					revokePilot: ({ id }, ctx) => privateCall(pilot.revoke(id), ctx),
					prepareOnce: ({ base }, ctx) => privateCall(once.prepare(base), ctx),
					approveOnce: ({ plan }, ctx) => privateCall(once.approve(plan), ctx),
					shareOnce: ({ id, confirmation }, ctx) => privateCall(once.share(id, confirmation), ctx),
					revokeOnce: ({ id }, ctx) => privateCall(once.revoke(id), ctx),
					manifest: () =>
						self.derive([self.liveQuery(store.manifests.one, { board }, { first: 1 })], ([{ rows }]) => rows[0]!),
					poll: (input, ctx) =>
						store.poll({ board, input, actor: callerKey(ctx.principal ?? { kind: "server" }) }, ctx),
					freeze: (input, ctx) => store.freeze({ board, input, author: authorOf(ctx.principal) }, ctx),
					capture: (input, ctx) => store.capture({ board, input }, ctx),
					review: (input, ctx) => store.review({ board, input }, ctx),
					mayAnswer: (input, ctx) =>
						ctx.principal?.kind === "worker"
							? store.mayAnswer({ board, input, session: ctx.principal.session }, ctx)
							: Promise.resolve(false),
					// This method records the question only. The person's native submission checks their
					// Send permission again; neither a comment nor an answer can send anything.
					ask: (input, ctx) =>
						runRoam(
							Effect.gen(function* () {
								const author = authorOf(ctx.principal);
								const denied = denial("strata: cannot ask this session", {
									message: messages.message("cannotAsk"),
								});
								if (author?.kind !== "person") return yield* denied;
								const { session } = input;
								const allowed = yield* fromRoam(async (call) => {
									const { answer } = await ctx.get(SessionAccess, { session, callerKey: callerKeyOf(author) });
									const destination = await until(answer, (value) => value !== undefined, call);
									if (!destination?.ticks.includes("send")) return false;
									// Match getThingWith: a session's grant is authoritative even when it only
									// allows reading. Only a missing hold permits a second lookup, at the board's
									// actual home (not whichever workspace the sender opened it through).
									const target = { thing: board, callerKey: callerKeyOf({ kind: "agent", session }) };
									const through = await things.answerOf({ ...target, workspace: session }, call);
									if (through !== null) return through.ticks.includes("discuss");
									const home = await runtime.value.host.root(
										async (root) => (await root.get(ThingPlace, { thing: board })).workspace.value,
										call,
									);
									if (home === session) return false;
									const atHome = await things.answerOf({ ...target, workspace: home }, call);
									return atHome?.ticks.includes("discuss") === true;
								}).pipe(
									Effect.timeout(2000),
									Effect.orElseSucceed(() => false),
								);
								if (!allowed) return yield* denied;
								return yield* fromRoam((call) => store.post({ board, input, author }, call));
							}),
							ctx,
						),
					mark: (input, ctx) => store.post({ board, input, author: authorOf(ctx.principal) }, ctx),
					comment: (input, ctx) => store.post({ board, input, author: authorOf(ctx.principal) }, ctx),
					reply: (input, ctx) => store.post({ board, input, author: authorOf(ctx.principal) }, ctx),
					resolve: (input, ctx) => store.resolve({ board, input }, ctx),
					pin: (input, ctx) => store.pin({ board, input }, ctx),
					revise: (input, ctx) => store.revise({ board, input }, ctx),
					supply: (input, ctx) => store.supply({ board, input, author: authorOf(ctx.principal) }, ctx),
					rerun: ({ base }, ctx) => store.rerun({ board, base }, ctx),
				};
			},
		});
	});
}

interface ServerConfig {
	readonly pilotDirectory?: string;
	readonly datadogMcpId?: string;
}

// Pure startup validation. The gate checks actual ownership, modes and symlinks on every use.
export function serverConfig(platform: NodeJS.Platform, directory: string | undefined, source?: string): ServerConfig {
	const mcp = validMcpId(source) ? { datadogMcpId: source } : {};
	if (
		platform !== "linux" ||
		!directory ||
		directory === "/" ||
		!posix.isAbsolute(directory) ||
		posix.resolve(directory) !== directory ||
		directory.includes("\0") ||
		!directory.isWellFormed() ||
		Buffer.byteLength(`${directory}/credential.sock`) > 107
	)
		return mcp;
	return { ...mcp, pilotDirectory: directory };
}

export function configuredServer(
	{ pilotDirectory, datadogMcpId }: ServerConfig,
	transport?: Parameters<typeof operator>[2],
) {
	const provider = pilotDirectory ? operator(withCredential, pilotDirectory, transport) : undefined;
	return server(
		Clock.currentTimeMillis,
		readAggregate,
		undefined,
		provider,
		datadogMcpId ? () => datadogMcpId : undefined,
	);
}
