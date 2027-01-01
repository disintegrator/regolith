import assert from "node:assert/strict";
import { once } from "node:events";
import { chmod, link, mkdtemp, rename, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { operator, type Permit, type WithCredential } from "../source/grant.ts";

const subject = { person: "person", board: "board", home: "home", hold: "hold", base: 2 };
const live = new AbortController().signal;
const refusal = { message: "Pilot unavailable." };
const ready = async () => {};
const synthetic: WithCredential = async (_, __, dispatch) => dispatch("synthetic", live);
const offline = () => async () => [1];
async function files(t: TestContext) {
	const path = await mkdtemp(join(tmpdir(), "strata-permit-"));
	t.after(() => rm(path, { recursive: true, force: true }));
	const now = Date.now();
	const permit: Permit = {
		nonce: "a".repeat(32),
		...subject,
		window: { from: 0, to: 900000 },
		source: "https.v1",
		origin: "https://source.invalid",
		revision: "r1",
		operation: "event-count.v1",
		service: "sample",
		region: "all",
		issuedAt: now - 1000,
		expiresAt: now + 60000,
		handle: "b".repeat(32),
	};
	const file = join(path, "grant.json");
	const arm = join(path, "armed");
	const write = (text: string) => writeFile(file, text, { mode: 0o600 });
	await write(JSON.stringify(permit));
	await writeFile(arm, permit.nonce + "\n", { mode: 0o600 });
	const provider = operator(synthetic, path, offline);
	const grant = await provider.offer(subject, live);
	assert.ok(grant);
	return { path, file, arm, permit, write, provider, grant };
}

it("fails closed without explicit server path, exact subject, fixed scope, strict permit, fresh expiry and arm", async (t) => {
	const { path, permit, provider, arm, write } = await files(t);
	for (const dir of ["", ".", `${path}/../no`, `${path}/`])
		assert.equal(await operator(synthetic, dir, offline).offer(subject, live), null);
	for (const field of Object.keys(subject))
		assert.equal(await provider.offer({ ...subject, [field]: "other" }, live), null);
	assert.equal(await provider.offer(subject, AbortSignal.abort()), null);
	for (const patch of [
		{ origin: "http://source.invalid" },
		{ origin: "https://user@source.invalid" },
		{ revision: "x\ny" },
		{ operation: "logs" },
		{ service: "all" },
		{ region: "local" },
		{ source: "local.v1" },
		{ window: { from: 1, to: 900001 } },
		{ window: { from: 0, to: 60000 } },
		{ handle: "bad" },
		{ token: "unexpected" },
		{ expiresAt: permit.issuedAt },
		{ issuedAt: permit.expiresAt },
		{ expiresAt: permit.issuedAt + 300001 },
	]) {
		await write(JSON.stringify({ ...permit, ...patch }));
		assert.equal(await provider.offer(subject, live), null);
	}
	for (const text of ["{", " ".repeat(4097), `{"person":"other",${JSON.stringify(permit).slice(1)}`]) {
		await write(text);
		assert.equal(await provider.offer(subject, live), null);
	}
	await write(JSON.stringify(permit));
	await writeFile(arm, "wrong");
	assert.equal(await provider.offer(subject, live), null);
	await unlink(arm);
	assert.equal(await provider.offer(subject, live), null);
});

it("refuses open permissions and linked files or directories", async (t) => {
	const { provider, file, path } = await files(t);
	await chmod(path, 0o750);
	assert.equal(await provider.offer(subject, live), null);
	await chmod(path, 0o700);
	await chmod(file, 0o644);
	assert.equal(await provider.offer(subject, live), null);
	await chmod(file, 0o600);
	await symlink(path, join(path, "alias"));
	assert.equal(await operator(synthetic, join(path, "alias"), offline).offer(subject, live), null);
	const copy = join(path, "alias.json");
	await link(file, copy);
	assert.equal(await provider.offer(subject, live), null);
	await unlink(file);
	await symlink(copy, file);
	assert.equal(await provider.offer(subject, live), null);
});

it("rejects a stale approval on file replacement, even identical bytes", async (t) => {
	const { provider, file, grant, write, permit } = await files(t);
	await rename(file, `${file}.old`);
	await write(JSON.stringify(permit));
	await assert.rejects(provider.claim(subject, grant, live), refusal);
	assert.ok(await provider.offer(subject, live));
});

it("atomically spends once across concurrent providers and reload; credential used only at dispatch", async (t) => {
	const { path, grant, permit } = await files(t);
	const events: string[] = [];
	const gate = () =>
		operator(
			async (binding, signal, dispatch, dir) => {
				assert.deepEqual(binding, permit);
				assert.equal(dir, path);
				events.push("borrow");
				const result = await dispatch("synthetic", signal);
				events.push("release");
				return result;
			},
			path,
			({ origin, revision, token }) =>
				async (window) => {
					assert.deepEqual(
						{ origin, revision, token, window },
						{ origin: permit.origin, revision: permit.revision, token: "synthetic", window: permit.window },
					);
					events.push("dispatch");
					return [7];
				},
		);
	const attempts = await Promise.allSettled(Array.from({ length: 8 }, () => gate().claim(subject, grant, live)));
	const winners = attempts.filter((a) => a.status === "fulfilled");
	assert.equal(winners.length, 1);
	const lease = winners[0]!.value;
	t.after(lease.close);
	assert.equal(events.length, 0);
	assert.deepEqual(
		await lease.read(grant.window, live, async () => {
			events.push("access");
		}),
		[7],
	);
	await assert.rejects(lease.read(grant.window, live, ready), refusal);
	assert.deepEqual(events, ["borrow", "access", "dispatch", "release"]);
	assert.equal(await gate().offer(subject, live), null);
	assert.equal(await gate().current(subject, grant, live), true);
	await assert.rejects(gate().claim(subject, grant, live), refusal);
});

for (const action of ["deny", "abort", "disarm", "replace", "revoke", "error", "delivery"]) {
	it(`stops on ${action}, suppresses transport details and never refunds the attempt`, async (t) => {
		const { grant, path, arm, file, provider } = await files(t);
		const credential = new AbortController();
		let dispatched = false;
		let interrupted = false;
		const gate = operator(
			async (_, __, dispatch) => {
				const result = await dispatch("synthetic", credential.signal);
				if (action === "delivery") await unlink(arm);
				return result;
			},
			path,
			() => async (_, signal) => {
				dispatched = true;
				if (action === "error") throw new Error("sensitive details");
				if (action === "revoke") credential.abort();
				if (action === "disarm" || action === "replace") {
					const stopped = once(signal, "abort", { signal: AbortSignal.timeout(1500) });
					await unlink(action === "disarm" ? arm : file);
					await stopped;
					interrupted = signal.aborted;
				}
				return [42];
			},
		);
		const lease = await gate.claim(subject, grant, live);
		t.after(lease.close);
		await assert.rejects(
			lease.read(grant.window, action === "abort" ? AbortSignal.abort() : live, async () => {
				if (action === "deny") throw new Error("denied");
			}),
			refusal,
		);
		assert.equal(lease.signal.aborted, true);
		assert.equal(dispatched, action !== "deny" && action !== "abort");
		assert.equal(interrupted, action === "disarm" || action === "replace");
		assert.equal(await provider.offer(subject, live), null);
	});
}

it("never borrows a credential for a changed window", async (t) => {
	const { grant, path } = await files(t);
	let borrowed = false;
	const provider = operator(
		async () => {
			borrowed = true;
			throw new Error("unexpected");
		},
		path,
		offline,
	);
	const lease = await provider.claim(subject, grant, live);
	t.after(lease.close);
	await assert.rejects(lease.read({ ...grant.window, from: grant.window.to }, live, ready), refusal);
	assert.equal(borrowed, false);
	assert.equal(await provider.offer(subject, live), null);
});

for (const revocation of ["operator", "broker"]) {
	it(`blocks dispatch if the ${revocation} revokes during the final board check`, async (t) => {
		const { path, grant, arm } = await files(t);
		const credential = new AbortController();
		const checking = new AbortController();
		const resume = Promise.withResolvers<void>();
		let dispatched = false;
		const gate = operator(
			async (_, __, dispatch) => dispatch("synthetic", credential.signal),
			path,
			() => async () => {
				dispatched = true;
				return [1];
			},
		);
		const lease = await gate.claim(subject, grant, live);
		t.after(lease.close);
		const entered = once(checking.signal, "abort", { signal: AbortSignal.timeout(1500) });
		const refused = assert.rejects(
			lease.read(grant.window, live, () => {
				checking.abort();
				return resume.promise;
			}),
			refusal,
		);
		try {
			await entered;
			if (revocation === "operator") {
				const stopped = once(lease.signal, "abort", { signal: AbortSignal.timeout(1500) });
				await unlink(arm);
				await stopped;
			} else credential.abort();
		} finally {
			resume.resolve();
			await refused;
		}
		assert.equal(dispatched, false);
	});
}
