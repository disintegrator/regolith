// The stand-in `raven` on the PATH, and what its programs tell: that they started, what they are asked, that they ended.
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import { after } from "node:test";
import { setTimeout as pause } from "node:timers/promises";

export type Told = Readonly<Record<string, unknown>>;

/** A wait for what a program tells or for its end: past it, something is wrong, however busy the machine is. */
const LIMIT_MS = 8_000;

function within<T>(what: string, come: Promise<T>): Promise<T> {
	const late = Promise.withResolvers<never>();
	const timer = setTimeout(() => late.reject(new Error(`the stand-in: ${what} didn't come`)), LIMIT_MS);
	return Promise.race([come, late.promise]).finally(() => clearTimeout(timer));
}

/** The end of process `pid`, which holds no connection to the test: asked again until the system has it no more. */
export async function ended(pid: number): Promise<void> {
	const until = performance.now() + LIMIT_MS;
	for (;;) {
		try {
			process.kill(pid, 0);
		} catch {
			return;
		}
		if (performance.now() > until) throw new Error(`process ${pid} still runs`);
		await pause(20);
	}
}

/** One running program of the stand-in: `host`, or the language `server` it started. */
export class Program {
	readonly told: Told[] = [];
	readonly #socket: Socket;
	readonly #ended = Promise.withResolvers<void>();
	#waiting: (() => void)[] = [];
	alive = true;

	constructor(socket: Socket) {
		this.#socket = socket;
		// A killed program resets its connection; `close` follows and is what counts.
		socket.on("error", () => {});
		socket.once("close", () => {
			this.alive = false;
			this.#ended.resolve();
		});
		createInterface({ input: socket }).on("line", (line) => {
			this.told.push(JSON.parse(line) as Told);
			for (const look of this.#waiting.splice(0)) look();
		});
	}

	/** The first thing it told, or tells, that is `right`. */
	tells(what: string, right: (told: Told) => boolean): Promise<Told> {
		const found = Promise.withResolvers<Told>();
		const look = () => {
			const told = this.told.find(right);
			if (told === undefined) this.#waiting.push(look);
			else found.resolve(told);
		};
		look();
		return within(what, found.promise);
	}

	/** Its end, however it comes: the system closes its connection. */
	gone(what: string): Promise<void> {
		return within(`the end of ${what}`, this.#ended.promise);
	}

	/** From now on only a kill ends it. */
	async hang(): Promise<void> {
		this.#socket.write("hang\n");
		await this.tells("its hanging", ({ hangs }) => hangs === true);
	}
}

/** Puts the stand-in first on this process's PATH, for the servers and workers started from now on. */
export async function standInRaven() {
	const folder = await mkdtemp(join(tmpdir(), "raven-stand-in-"));
	const programs: Program[] = [];
	const looking = new Set<() => void>();
	const socket = join(folder, "socket");
	const server = createServer((each) => {
		programs.push(new Program(each));
		for (const look of looking) look();
	});
	await new Promise<void>((resolve) => server.listen(socket, resolve));
	const script = join(import.meta.dirname, "raven.ts");
	const program = join(folder, "raven");
	const standIn = `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`;
	await writeFile(program, standIn);
	await chmod(program, 0o755);
	/** Puts the Raven at `bin` in the stand-in's place, with settings of its own and the stand-in's language server; answers what undoes it. */
	const real = async (bin: string) => {
		const home = join(folder, "home");
		await mkdir(join(home, "raven"), { recursive: true });
		const command = JSON.stringify([process.execPath, script, "server"]);
		await writeFile(
			join(home, "raven/config.toml"),
			`[lsp]\nenabled = true\nenvironment = "none"\n[lsp.servers.go]\ncommand = ${command}\nenv = { RAVEN_STAND_IN = ${JSON.stringify(socket)} }\n`,
		);
		const own = ["CONFIG", "STATE", "CACHE", "DATA"].map((name) => `XDG_${name}_HOME="${home}"`).join(" ");
		await writeFile(program, `#!/bin/sh\n${own} XDG_RUNTIME_DIR="${home}" exec "${bin}" "$@"\n`);
		return () => writeFile(program, standIn);
	};
	process.env["PATH"] = `${folder}${delimiter}${process.env["PATH"]}`;
	process.env["RAVEN_STAND_IN"] = socket;
	after(async () => {
		server.close();
		await rm(folder, { recursive: true, force: true });
	});
	/** The program of `role` that lives now, or starts next. */
	const running = async (role: "host" | "server"): Promise<Program> => {
		const found = Promise.withResolvers<Program>();
		const look = () => {
			const alive = programs.filter((each) => each.alive);
			for (const each of alive)
				void each
					.tells("its start", (told) => "role" in told)
					.then(
						(told) => told["role"] === role && found.resolve(each),
						() => {},
					);
		};
		looking.add(look);
		look();
		return within(`a running ${role}`, found.promise).finally(() => looking.delete(look));
	};
	/** Puts a Raven that knows no `host` in its place; answers what undoes it. */
	const old = async () => {
		await writeFile(program, "#!/bin/sh\necho 'unknown command: host' >&2\nexit 1\n");
		return () => writeFile(program, standIn);
	};
	/** The end of every program there is. */
	const none = async () => {
		await Promise.all(programs.filter((each) => each.alive).map((each) => each.gone("a program left over")));
	};
	return { running, real, old, none, alive: () => programs.filter((each) => each.alive).length };
}
