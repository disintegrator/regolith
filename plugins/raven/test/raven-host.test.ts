// The program `raven host` as the worker runs it, on a made-up program: when it starts, when it stops, and what its calls
// answer when it ends under them.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { MachineProcess, MachineProcessOptions } from "@earendil-works/pi-roam/v1/worker/environments";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import { refusal, type RoamError } from "../../../shared/roam.ts";
import { answerReader, REQUEST_MAX } from "../host-wire.ts";
import { HostPlace, ravenHost } from "../raven-host.ts";

type Asked = { readonly id: number; readonly method: string; readonly input: unknown };

/** A made-up `raven host`: answers `hello` by itself, everything else as the test says. */
class Program implements MachineProcess {
	readonly asked: Asked[] = [];
	readonly options: MachineProcessOptions;
	readonly exited: Promise<number>;
	readonly #end = Promise.withResolvers<number>();
	/** Whether its input was closed, and whether it was killed. */
	closed = false;
	killed = false;
	/** Whether it ends once its input is closed. */
	readonly obedient: boolean;

	/** What it answers to `hello`; nothing when empty. */
	readonly hello: string;

	constructor(options: MachineProcessOptions, { obedient = true, hello = '{"version":1}' } = {}) {
		this.options = options;
		this.obedient = obedient;
		this.exited = this.#end.promise;
		this.hello = hello;
	}

	write(data: Uint8Array | string) {
		const asked = JSON.parse(String(data)) as Asked;
		if (asked.method === "hello") {
			if (this.hello !== "") this.say(`{"id":${asked.id},"result":${this.hello}}\n`);
			return;
		}
		this.asked.push(asked);
	}
	say(text: string) {
		this.options.onStdout(Buffer.from(text));
	}
	complain(text: string) {
		this.options.onStderr?.(Buffer.from(text));
	}
	exit(code = 0) {
		this.#end.resolve(code);
	}
	closeStdin() {
		this.closed = true;
		if (this.obedient) this.exit();
	}
	close() {
		this.killed = true;
		this.exit(137);
	}
}

/** A place with the programs started there; `leave` makes the agents leave it. */
function place(make: (options: MachineProcessOptions) => Promise<Program> = async (options) => new Program(options)) {
	const programs: Program[] = [];
	const left = Deferred.makeUnsafe<void>();
	return {
		programs,
		leave: () => Deferred.doneUnsafe(left, Exit.void),
		service: HostPlace.of({
			starter: Effect.succeed(async (options) => {
				const program = await make(options);
				programs.push(program);
				return program;
			}),
			left: Deferred.await(left),
		}),
	};
}

/** Runs `test` with the program's calls, and ends the scope they live in. */
function at<A>(
	{ service }: { readonly service: HostPlace["Service"] },
	test: (host: {
		call(method: string, input?: unknown): Effect.Effect<unknown, RoamError>;
	}) => Effect.Effect<A, RoamError>,
): Promise<A> {
	return Effect.runPromise(
		ravenHost.pipe(
			Effect.flatMap((host) => test({ call: (method, input = {}) => host.call(method, input) })),
			Effect.scoped,
			Effect.provideService(HostPlace, service),
		),
	);
}

/** The words of the refusal `effect` ends with. */
const refusalOf = (effect: Effect.Effect<unknown, RoamError>): Effect.Effect<string> =>
	Effect.exit(effect).pipe(
		Effect.map((exit) => {
			assert.ok(Exit.isFailure(exit), "it was refused");
			const error = Cause.findErrorOption(exit.cause);
			assert.ok(Option.isSome(error), "with a refusal");
			return String((error.value.cause as Error).message);
		}),
	);

/** Starts a call and waits until the latest program got it. */
const underWay = Effect.fnUntraced(function* <A>(call: Effect.Effect<A, RoamError>, heard: () => Promise<void>) {
	const fiber = yield* Effect.forkChild(call, { startImmediately: true });
	yield* Effect.promise(heard);
	return fiber;
});

const until = async (done: () => boolean, what: string) => {
	for (let turn = 0; turn < 1_000; turn++) {
		if (done()) return;
		await new Promise((resolve) => setImmediate(resolve));
	}
	assert.fail(`it never came to: ${what}`);
};

describe("the program", () => {
	it("starts at the first call, once for calls at the same time, and stops with the scope", async () => {
		const here = place();
		await at(here, ({ call }) =>
			Effect.gen(function* () {
				assert.equal(here.programs.length, 0);
				const both = yield* Effect.forkChild(Effect.all([call("a"), call("b")], { concurrency: 2 }), {
					startImmediately: true,
				});
				yield* Effect.promise(() => until(() => here.programs[0]?.asked.length === 2, "both calls"));
				const [program] = here.programs;
				const [a, b] = program!.asked;
				// The other way round, in pieces, and with letters of several bytes cut in two.
				const lines = Buffer.from(`{"id":${b!.id},"result":"zwölf"}\n{"id":${a!.id},"result":{"n":1}}\n`);
				for (const byte of lines) program!.options.onStdout(Uint8Array.of(byte));
				assert.deepEqual(yield* Fiber.join(both), [{ n: 1 }, "zwölf"]);
				assert.deepEqual(program!.options.argv, ["raven", "host"]);
			}),
		);
		assert.equal(here.programs.length, 1);
		assert.equal(here.programs[0]!.closed, true);
		assert.equal(here.programs[0]!.killed, true);
	});

	it("is killed when it doesn't end once its input is closed", async (t) => {
		const here = place(async (options) => new Program(options, { obedient: false }));
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const scope = Scope.makeUnsafe();
		const host = await Effect.runPromise(
			ravenHost.pipe(Effect.provideService(Scope.Scope, scope), Effect.provideService(HostPlace, here.service)),
		);
		const call = Effect.runPromiseExit(host.call("a", {}));
		await until(() => here.programs[0]?.asked.length === 1, "the call");
		const closing = Effect.runPromise(Scope.close(scope, Exit.void));
		await until(() => here.programs[0]!.closed, "its input closed");
		assert.equal(here.programs[0]!.killed, false);
		t.mock.timers.tick(3_000);
		await closing;
		assert.equal(here.programs[0]!.killed, true);
		assert.ok(Exit.isFailure(await call));
	});

	it("that is still starting when the scope ends is stopped once it runs", async (t) => {
		const slow = Promise.withResolvers<void>();
		const here = place(async (options) => {
			await slow.promise;
			return new Program(options);
		});
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const scope = Scope.makeUnsafe();
		const host = await Effect.runPromise(
			ravenHost.pipe(Effect.provideService(Scope.Scope, scope), Effect.provideService(HostPlace, here.service)),
		);
		const call = Effect.runPromiseExit(host.call("a", {}));
		await new Promise((resolve) => setImmediate(resolve));
		let ended = false;
		const closing = Effect.runPromise(Scope.close(scope, Exit.void)).then(() => (ended = true));
		for (let turn = 0; turn < 20 && !ended; turn++) {
			await new Promise((resolve) => setImmediate(resolve));
			t.mock.timers.tick(3_000);
		}
		await closing;
		assert.ok(Exit.isFailure(await call));
		slow.resolve();
		await until(() => here.programs[0]?.killed === true, "the late program killed");
	});

	it("that ends refuses the calls under way, and the next call starts another", async () => {
		const here = place();
		await at(here, ({ call }) =>
			Effect.gen(function* () {
				const lost = yield* underWay(refusalOf(call("inquiry")), () =>
					until(() => here.programs[0]?.asked.length === 1, "the call"),
				);
				here.programs[0]!.complain("out of memory");
				here.programs[0]!.exit(1);
				assert.match(yield* Fiber.join(lost), /ended: out of memory.*may or may not/);
				// What it started may still be in its group.
				yield* Effect.promise(() => until(() => here.programs[0]!.killed, "its group closed"));

				const next = yield* underWay(call("describe"), () =>
					until(() => here.programs[1]?.asked.length === 1, "the next call"),
				);
				// The lost change is not asked for again.
				assert.deepEqual(
					here.programs[1]!.asked.map(({ method }) => method),
					["describe"],
				);
				here.programs[1]!.say(`{"id":${here.programs[1]!.asked[0]!.id},"result":2}\n`);
				assert.equal(yield* Fiber.join(next), 2);
			}),
		);
		assert.equal(here.programs.length, 2);
	});

	it("stops when the agents leave its place", async () => {
		const here = place();
		await at(here, ({ call }) =>
			Effect.gen(function* () {
				const lost = yield* underWay(refusalOf(call("a")), () =>
					until(() => here.programs[0]?.asked.length === 1, "the call"),
				);
				here.leave();
				assert.match(yield* Fiber.join(lost), /doesn't work here now/);
				yield* Effect.promise(() => until(() => here.programs[0]!.killed, "the program stopped"));
			}),
		);
	});

	it("stops when it writes what is no answer", async () => {
		const here = place();
		await at(here, ({ call }) =>
			Effect.gen(function* () {
				const lost = yield* underWay(refusalOf(call("a")), () =>
					until(() => here.programs[0]?.asked.length === 1, "the call"),
				);
				here.programs[0]!.say("listening on 4000\n");
				assert.match(yield* Fiber.join(lost), /no answer/);
			}),
		);
	});

	it("goes on when a call is stopped, and its late answer reaches nobody", async () => {
		const here = place();
		await at(here, ({ call }) =>
			Effect.gen(function* () {
				const first = yield* underWay(call("a"), () => until(() => here.programs[0]?.asked.length === 1, "a"));
				yield* Fiber.interrupt(first);
				const second = yield* underWay(call("b"), () => until(() => here.programs[0]?.asked.length === 2, "b"));
				const [a, b] = here.programs[0]!.asked;
				here.programs[0]!.say(`{"id":${a!.id},"result":1}\n{"id":${b!.id},"result":2}\n`);
				assert.equal(yield* Fiber.join(second), 2);
			}),
		);
		assert.equal(here.programs.length, 1);
	});
});

describe("a call is refused", () => {
	it("in Raven's words", async () => {
		const here = place();
		await at(here, ({ call }) =>
			Effect.gen(function* () {
				const lost = yield* underWay(refusalOf(call("a")), () =>
					until(() => here.programs[0]?.asked.length === 1, "the call"),
				);
				here.programs[0]!.say(`{"id":${here.programs[0]!.asked[0]!.id},"error":"No such file."}\n`);
				assert.equal(yield* Fiber.join(lost), "raven: No such file.");
			}),
		);
	});

	it("when it is too long, and nothing is sent", async () => {
		const here = place();
		await at(here, ({ call }) =>
			Effect.gen(function* () {
				assert.match(yield* refusalOf(call("a", { body: "x".repeat(REQUEST_MAX) })), /at most/);
			}),
		);
		assert.deepEqual(here.programs[0]!.asked, []);
	});

	it("when there is no Raven", async () => {
		const here = place(() => Promise.reject(new Error("spawn raven ENOENT")));
		await at(here, ({ call }) =>
			Effect.gen(function* () {
				assert.match(yield* refusalOf(call("a")), /could not be started: spawn raven ENOENT/);
			}),
		);
	});

	it("when Raven has no `host`", async () => {
		const here = place(async (options) => {
			const old = new Program(options, { hello: "" });
			setImmediate(() => {
				old.complain("unknown command: host");
				old.exit(1);
			});
			return old;
		});
		await at(here, ({ call }) =>
			Effect.gen(function* () {
				assert.match(yield* refusalOf(call("a")), /update it \(unknown command: host\)/);
			}),
		);
		assert.equal(here.programs[0]!.killed, true);
	});

	it("when Raven speaks another version", async () => {
		const here = place(async (options) => new Program(options, { hello: '{"version":2}' }));
		await at(here, ({ call }) =>
			Effect.gen(function* () {
				assert.match(yield* refusalOf(call("a")), /another version/);
			}),
		);
	});

	it("where the agents may not work", async () => {
		const here = place();
		const service = { ...here.service, starter: Effect.fail(refusal("not here")) };
		await at({ service }, ({ call }) =>
			Effect.gen(function* () {
				assert.equal(yield* refusalOf(call("a")), "not here");
			}),
		);
		assert.equal(here.programs.length, 0);
	});
});

it("an answer longer than the limit is no answer, however it comes", () => {
	const seen: string[] = [];
	const read = answerReader({ answer: () => seen.push("answer"), broken: () => seen.push("broken") }, 20);
	read(Buffer.from('{"id":1}\n'));
	read(Buffer.from('{"id":2,"result":'));
	read(Buffer.from('"far too long"}\n{"id":3}\n'));
	read(Buffer.from('{"id":4}\n'));
	assert.deepEqual(seen, ["answer", "broken"]);
});
