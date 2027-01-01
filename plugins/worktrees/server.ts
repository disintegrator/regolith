import {
	allow,
	constant,
	defineFacet,
	deny,
	eq,
	query,
	sessionOf,
	uuidv7,
	Workspace,
	withTicks,
	type SessionId,
} from "@earendil-works/pi-roam/v1";
import { callerKey, callerOfPrincipal, Things, type ExecutionEnv } from "@earendil-works/pi-roam/v1/server";
import { MachineConnections, reachMachine } from "@earendil-works/pi-roam/v1/server/environments";
import { placeAccess } from "@earendil-works/pi-roam/v1/server/files";
import { SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import { fromRoam, denial, refusal, runRoam } from "../../shared/roam.ts";
import { Worktrees, type Scripts, type Settings } from "./contract.ts";
import { Shell, create, verify, script, cleanup, type Checkout } from "./checkout.ts";
import { Projects, Sessions, Store } from "./store.ts";

export default defineFacet((host, facet) => {
	facet.contribute(SessionRemoved, async (session, ctx) => {
		await (await ctx.get(Store, {})).clean({ session, retry: null }, ctx);
	});
	host.serve(Store, (_params, self) => {
		const projects = self.table(Projects);
		const sessions = self.table(Sessions);
		const things = self.get(Things, {});
		const keep = self.registry(MachineConnections);
		const busy = new Set<SessionId>();
		const clean = Effect.fnUntraced(function* (
			session: SessionId,
			retry: { workspace: string; machine: string } | null,
		) {
			const row = yield* fromRoam((ctx) => sessions.get({ session }, ctx));
			if (!row) return null;
			if (retry && (!row.failed || row.workspace !== retry.workspace || row.machine !== retry.machine))
				return yield* denial("No failed cleanup here");
			if (!retry && row.failed) return null;
			const { workspace, machine } = row;
			const attempt = Effect.gen(function* () {
				// The session is gone. Reach the original machine through its project, with the creator's current access.
				const access = yield* fromRoam((ctx) =>
					things.answerOf({ workspace, thing: machine, callerKey: row.caller }, ctx),
				);
				if (!access?.ticks.includes("use")) return yield* denial("Creator no longer has Use on this machine");
				const at = yield* fromRoam((ctx) => reachMachine(things, keep.value, workspace, machine, ctx));
				if (!at) return yield* refusal("Machine unavailable");
				const checkpoint = fromRoam((ctx) =>
					self.tx(async (tx) => {
						tx.put(sessions, { ...row, tornDown: true });
						return null;
					}, ctx),
				);
				yield* Effect.provideService(cleanup(row, checkpoint), Shell, shell(at.env));
				return yield* fromRoam((ctx) =>
					self.tx(async (tx) => {
						tx.delete(sessions, { session });
						return null;
					}, ctx),
				);
			});
			return yield* attempt.pipe(
				Effect.catch((error) =>
					Effect.gen(function* () {
						// A failed checkout must not keep Pi's agent deletion pending. A manual retry resumes after teardown.
						yield* fromRoam((ctx) =>
							self.tx(async (tx) => {
								const current = await tx.get(sessions, { session });
								// Keep only what is still needed for a retry, not the setup or completed teardown.
								if (current)
									tx.put(sessions, {
										...current,
										setup: "",
										teardown: current.tornDown ? "" : current.teardown,
										failed: true,
									});
								return null;
							}, ctx),
						);
						if (retry) return yield* error;
						return null;
					}),
				),
			);
		});
		return {
			read: ({ workspace, machine }, ctx) =>
				self.tx(async (tx) => {
					const settings = await tx.get(projects, { workspace, machine });
					const failed: Array<Settings["failed"][number]> = [];
					for await (const row of tx.rows(
						sessions,
						query(Sessions).where((row) => eq(row.workspace, workspace)),
					)) {
						if (row.machine === machine && row.failed)
							failed.push({
								session: row.session,
								folder: row.folder,
								branch: row.branch,
								tornDown: row.tornDown,
							});
					}
					return { scripts: settings ? { setup: settings.setup, teardown: settings.teardown } : null, failed };
				}, ctx),
			save: ({ scripts, ...key }, ctx) =>
				self.tx(async (tx) => {
					tx.put(projects, { ...key, ...scripts });
					return null;
				}, ctx),
			track: ({ scripts, ...row }, ctx) =>
				self.tx(async (tx) => {
					if (!(await tx.get(sessions, { session: row.session })))
						tx.put(sessions, { ...row, ...scripts, tornDown: false, failed: false });
					return null;
				}, ctx),
			clean: async ({ session, retry }, ctx) => {
				if (busy.has(session)) return runRoam(Effect.fail(refusal("Cleanup in progress")), ctx);
				busy.add(session);
				try {
					return await runRoam(clean(session, retry), ctx);
				} finally {
					busy.delete(session);
				}
			},
		};
	});
	host.serve(
		Worktrees,
		({ workspace, machine }, principal, _access, self) => {
			const things = self.get(Things, {});
			const keep = self.registry(MachineConnections);
			const store = self.get(Store, {});
			const key = { workspace, machine };
			const connect = fromRoam((ctx) => reachMachine(things, keep.value, workspace, machine, ctx)).pipe(
				Effect.flatMap((at) =>
					at === undefined ? Effect.fail(refusal("Machine unavailable")) : Effect.succeed(shell(at.env)),
				),
			);
			// Only the checkout made by this form can become its session's cleanup target.
			const gate = Semaphore.makeUnsafe(1);
			let tree: Checkout | undefined;
			let snapshot: Scripts | undefined;
			let session: SessionId | undefined;
			let tracked = false;
			const lost = refusal("Worktree draft expired. Check git worktree list.");
			return {
				read: (_, ctx) => store.read(key, ctx),
				save: (scripts, ctx) => store.save({ ...key, scripts }, ctx),
				retryCleanup: ({ session }, ctx) => store.clean({ session, retry: key }, ctx),
				create: ({ folder, branch }, ctx) =>
					runRoam(
						Effect.gen(function* () {
							if (tree) return yield* refusal("Already created");
							tree = yield* Effect.provideServiceEffect(create(folder, branch, uuidv7()), Shell, connect);
							return { folder: tree.folder };
						}).pipe(gate.withPermit),
						ctx,
					),
				setup: (scripts, ctx) =>
					runRoam(
						Effect.gen(function* () {
							const checkout = tree;
							if (!checkout || snapshot) return yield* lost;
							yield* fromRoam((call) => store.save({ ...key, scripts }, call));
							if (!(yield* verify(checkout))) return yield* lost;
							yield* script(checkout, scripts.setup);
							snapshot = scripts;
							return null;
						}).pipe(Effect.provideServiceEffect(Shell, connect), gate.withPermit),
						ctx,
					),
				start: ({ privateSession }, ctx) =>
					runRoam(
						Effect.gen(function* () {
							const checkout = tree;
							const scripts = snapshot;
							if (!checkout || !scripts) return yield* lost;
							if (session && tracked) return session;
							if (!session) {
								if (!(yield* Effect.provideServiceEffect(verify(checkout), Shell, connect))) return yield* lost;
								const held = yield* fromRoam(() => ctx.get(Workspace, { workspace }));
								const make = withTicks(held, "make");
								if (!make) return yield* denial("Session creation not allowed");
								const made = yield* fromRoam((call) =>
									make.makeWorkspace(
										{
											kind: SessionWorkspace.name,
											name: checkout.branch,
											input: {
												location: { kind: "folder", location: { machine, folder: checkout.folder } },
												...(privateSession ? { shared: false } : {}),
											},
										},
										call,
									),
								);
								session = sessionOf(made.workspace);
							}
							const id = session;
							yield* fromRoam((call) =>
								store.track({ ...key, ...checkout, caller: callerKey(principal), session: id, scripts }, call),
							);
							tracked = true;
							return id;
						}).pipe(gate.withPermit),
						ctx,
					),
			};
		},
		{
			admit: (params, principal, self) => {
				const caller = callerOfPrincipal(principal);
				if (caller.kind !== "person") return constant(deny("People only"));
				return self.derive([placeAccess(params, caller, self)], ([access]) =>
					access.kind === "use" ? allow({}) : deny("Use on the project machine required"),
				);
			},
		},
	);
});
function shell(env: ExecutionEnv) {
	return Shell.of({
		run: Effect.fnUntraced(function* (cwd, args) {
			let output = "";
			let stdout = "";
			const result = yield* fromRoam((ctx) =>
				env.exec(
					args,
					{
						cwd,
						timeout: 600,
						env: { GIT_TERMINAL_PROMPT: "0" },
						onOutput: (text, _ctx, info) => {
							output = (output + text).slice(-4096);
							if (info.stream === "stdout") stdout = (stdout + text).slice(-8192);
						},
					},
					ctx,
				),
			);
			if (!result.ok) return yield* refusal(result.error.message);
			if (result.value.exitCode !== 0)
				return yield* refusal(
					output.trim() || `Command exited ${result.value.exitCode}. Check the branch, worktree and scripts.`,
				);
			return stdout;
		}),
	});
}
