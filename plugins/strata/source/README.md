# Private reads

**Preview once** reads a deterministic local fixture. It has no address or credentials. It can save a separately confirmed projection. **Private pilot** uses a different one-use ticket and one fixed HTTPS operation. It is off by default. Its result cannot be shared, frozen, cited, passed to an agent or replayed through Strata. Board Edit alone does not authorize the source. Neither path uses the worker experiment below.

## Datadog through Pi-managed MCP

**Off by default.** An operator must explicitly trust one Pi-managed Datadog MCP server. Check its endpoint, sign-in, least-privilege source permissions, diagnostics and potential cost first. Set `STRATA_DATADOG_MCP_ID` at Pi server startup to that server thing’s exact UUID, not an alias, URL, session ID or credential. Remove the setting and restart to disable it. Do not point the trusted thing at another endpoint; disable access first and review any replacement. This is independent of `STRATA_PILOT_DIR` and the HTTPS broker.

Use a board in a session whose worker is already running and already holds the connected server. The person needs board Edit and Preview once, session Send and Configure on the MCP thing. The worker needs board Edit and MCP Use in its own right. Neither the permission to ask nor the source ID grants the worker new access. No other server, workspace or HTTPS endpoint is tried on failure.

This path uses an existing MCP server thing, not an HTTPS pilot permit. Its only template is **Cloud SQL → New connections**. It sends `get_datadog_metric` one raw timeseries query, `sum:gcp.cloudsql.database.postgresql.new_connection_count{database_id:PROJECT:INSTANCE}.as_count()`, for one exact database. No wildcard, grouped query, dashboard URL, source credential or free-form query is accepted. Only the count series is requested, not the separate rate formula. The Pub/Sub widgets group by project, topic or subscription; they are not interchangeable with this single series.

A person reviews the exact database, worker session, MCP source and UTC bounds. The 15-minute window ends on a completed minute and does not slide while the review is open. Strata asks for a 60,000 ms interval and raw data, with `max_tokens: 2000`. The review and result expire five minutes after preparation. The invocation has a ten-second deadline. Strata accepts at most 65,536 bytes after buffering. Expect a tagged JSON array containing one series: `expression` must match the exact filtered query, `start_time` must match the approved start, and `interval_ms` must be one minute. `scope: "*"` describes this ungrouped series, not the database selection. The number of comma-separated entries in `values` must match `point_count` (1–15). If the series starts at the approved time but ends early, the remaining minutes appear as gaps. Never shift the window, fill gaps with zero, follow the metadata link or fetch the missing minutes automatically. This path neither starts a model turn nor sends the preview to a conversation. It cannot save or replay the result.

**Limits differ from direct HTTPS.** One approval allows one Strata tool invocation. Pi or the remote service can reconnect or retry internally, including after an authentication challenge. Pi can also send a health check after failure. A cancellation notification does not guarantee that the HTTP connection closes. Pi receives and buffers the reply before Strata validates its size and contents. A schema fingerprint detects visible changes but cannot lock the transport or attest read-only behavior. Upstream diagnostics may include errors. Use only a reviewed server and a least-privilege account; do not use MCP where a strict pre-buffer byte cap, atomic operation pin or guaranteed single network request is required. Cancellation can discard a late reply, not recall work the source has already received.

## Operator runbook: private pilot

A real read requires a separate session with the owner and fresh, explicit approval of that exact request. Installation, a test run and a prior local approval are not consent. Never ask a person to put a credential in a conversation, board, environment variable, command argument or file. Do not use a shared terminal or agent shell for the operator step.

### Before arming

- Use a trusted Linux host, foreground operator terminal, Python 3.9+ with process file descriptors, and a local filesystem. The helper and server run under the same private OS account. Keep untrusted code, workers with arbitrary same-account shell access, debuggers, request instrumentation and terminal recorders outside this trust boundary. File permissions and peer PID checks do not isolate a compromised account. If this separation is unavailable, **leave the pilot off**.
- The operator must verify the source, its read-only implementation, expected cost and revision out of band. Use a narrowly scoped, short-lived bearer restricted at the source to this operation. Require normal certificate and hostname verification and restrict outbound access to the reviewed destination. A revision echo is not proof that an untrusted endpoint is safe.
- The [transport](transport.ts) accepts one canonical HTTPS origin without a path, trailing slash, query, user information or fragment. It sends `GET /v1/event-count?service=sample&region=all&from=FROM&to=TO` with `Authorization: Bearer …` and `X-Source-Revision`. No board or person IDs go to the source. It requires status 200, the exact revision echoed, `application/json` (optionally UTF-8), no compression or trailers, and an explicit body length or chunked encoding. Response headers are bounded to 4,096 bytes, body to 1,024 bytes before copying, with a two-second transport deadline. The body must be an array of 15 integer counts from 0 to 1,000,000 in chronological order. No retry, redirect, raw rows or alternate query is supported. An arbitrary metrics API will not work without a separately reviewed implementation of this protocol.

### Authorize one attempt

1. Start the server with `STRATA_PILOT_DIR` pointing to a **fresh**, private, absolute directory (mode `0700`, owned by the server user, no symlinks or untrusted writable ancestors). Keep the full `credential.sock` path within 107 bytes. Leave `armed` absent. The variable names a directory only; it contains no credentials. Without this explicit opt-in, the normal board remains local-only.
2. In the operator terminal, create `grant.json` in that directory as an owner-only regular file (`0600`, single link, at most 4,096 bytes). Use compact JSON in exactly the [Permit](grant.ts) field order, optionally followed by one newline. The following **expired synthetic example is not an authorization**:

<!-- prettier-ignore -->
```json
{"nonce":"00000000000000000000000000000001","person":"example-person","board":"example-board","home":"example-home","hold":"example-home","base":1,"window":{"from":0,"to":900000},"source":"https.v1","origin":"https://example.invalid","revision":"example.1","operation":"event-count.v1","service":"sample","region":"all","issuedAt":900000,"expiresAt":1200000,"handle":"00000000000000000000000000000002"}
```

Use fresh independent 32-character lowercase hexadecimal values for `nonce` and `handle`. Use the authenticated person ID, board ID, owning workspace (`home`), workspace through which the person opens it (`hold`), and current board revision (`base`), not display names. `window` is `[from,to)` in UTC epoch milliseconds, minute-aligned and exactly 900,000 ms long. `issuedAt` and `expiresAt` are epoch milliseconds; allow at most five minutes for the whole permit, including the review and private result. Do not change the fixed operation, service or region.

3. In that trusted terminal, run `python3 -I -S scripts/strata-pilot.py --pid SERVER_PID --dir DIRECTORY` with the independently verified server process ID and exact directory. Check the displayed grant. Confirm only if every field matches. Enter the credential at the hidden prompt. The [one-use helper](../../../scripts/strata-pilot.py) checks the peer user and live process ID and compares the whole permit before releasing a single credential lease through its private socket.
4. Only after **Ready.**, create the separate `armed` file (`0600`, single link) containing the exact nonce with at most one trailing newline. Open the board as the named person. Verify the destination, window, operation, revision and limits in **Private pilot**. Only the person's explicit approval may start the read. The server durably creates `spent` before requesting the lease. Failure, timeout and uncertain delivery still consume the attempt. Never delete the marker to retry. A new attempt requires a fresh directory, permit, lease and decision.

### Stop and roll back

Remove `armed` first. Stop the foreground helper if still running and revoke the bearer at the source. Remove `STRATA_PILOT_DIR` from the server launch environment and restart without it before any future pilot. Confirm that Private pilot is unavailable and local Preview once still works. Retire the directory; never reuse its grant. No board data migration or evidence cleanup is needed for pilot results.

The server rechecks board access and authorization at dispatch and before delivery. The arm file and credential lease can interrupt work in flight. Closing the sheet cancels the request and clears the view. These controls cannot recall a request already sent, reverse its cost, or erase copies already delivered to a browser. Board access checks and file checks are not a single atomic transaction with the source.

## Verify without a real source

The test suite uses temporary directories, synthetic credentials and loopback peers. The HTTPS fixture needs an `openssl` CLI supporting `req -noenc`; the broker integration runs on Linux with Python 3.9+ and process file descriptors. From the repository root:

```sh
npm test
npm run test:page
timeout 60 python3 -I -S -B scripts/test_strata_pilot.py
```

The [integrated test](../test/pilot-path.test.ts) drives the board through the real server gate, helper socket and TLS adapter. The separate terminal tests exercise confirmation, prompt privacy, wrong peers and interruption. No real authorization or request is needed.

## What a worker can read without a model

**Test only.** A running Pi session worker can call an MCP server thing as that session's agents without a model turn. This does **not** give a board, page or server that authority. No Strata facet imports `proof.ts`, registers an MCP tool or runs this read on open, refresh, replay or a timer.

## The experiment

From the repository root:

```sh
timeout 60 node --disable-warning=ExperimentalWarning --import @earendil-works/pi-roam/v1/testing/register --test --test-timeout=5000 plugins/strata/test/source.test.ts
```

`plugins/strata/test/source.test.ts` starts a disposable Pi `testServer` with recording off and a `testHarness` with no working location. The harness requires a faux provider; the test never submits a conversation. The test creates a Strata board and an MCP server thing in the disposable session. The only endpoint is `plugins/strata/test/source-fixture.ts`, a temporary HTTP listener on IPv4 loopback. It computes even numbers. Nothing connects to a configured source.

The test supplies a one-attempt approval in memory, **not** a field in a board or a worker argument. It binds the worker session, board and revision, MCP thing ID, read-only decision, exact window, expiry and revocation signal. The test stands in for the approver; it does not prove an approval UI or durable consent.

- The worker's own call context supplies the principal. A person or another session cannot use the approval. `getThingWith` opens the board with Edit and the server by ID with Use, never by alias. Both references must be live and still granted before dispatch and when a result arrives.
- The only operation is `read_counts_v1`. Both advertised schemas must match. The only argument is `seconds`, an integer from 1 to 60; no query text or board content is sent. Three seconds yields `[0, 2, 4]`.
- One attempt has a two-second deadline. Cancellation interrupts the call. A revoked, expired or changed grant cannot deliver a result. The test changes actual Pi roles during calls and verifies the next attempt cannot dispatch either.
- Only a successful structured result with empty content and exactly one integer from 0 to 1,000,000 per second is accepted. The re-encoded result must fit in 384 UTF-8 bytes. Unexpected fields and error content are refused. No result is published, persisted or sent to a model.

## Why this is not a general connector

Read-only behavior here is known by reviewing the fixture. Pi's `McpServerKind` exposes names, descriptions and schemas to Use holders, not the tool's read-only annotation. An annotation would still be a hint, not enforcement. The thing's transport can change; `call` cannot atomically require a reviewed endpoint and schema revision. Checking live grants before and after cannot undo a request already sent. Pi also buffers the MCP reply before the worker can check its size. The byte limit bounds accepted data, not transport memory.

A general connector would need a trusted read-only operation, a pinned source revision, transport limits and a separate, revocable approval flow. The experiment does not wake or borrow a worker for a page. **Ask agent** starts a separate turn only on confirmed Send. It asks about frozen evidence or already supplied data, not for an external read. A shared board's readers can see published evidence without access to its original source. Any source access needs separate consent, and any publication needs separate approval of the exact data, destination and audience.
