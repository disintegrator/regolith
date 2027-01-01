# Preview once

The only adapter is a deterministic local fixture. It has no address, credentials, source discovery, query language or configurable transport. The [fixed limits](limits.ts) describe one read; the [server adapter](aggregate.ts) enforces the transport and result bounds. Normal dashboard polling, replay, discussions and worker tools have no authority to run it. Do not substitute the worker experiment below for this adapter.

## Before a real pilot

This increment grants **no** permission to connect. A separate implementation would need a reviewed, pinned, read-only source revision, server-only credentials, source-specific authorization checked at dispatch and delivery, and a hard off switch. Verify streaming bounds before buffering, cancellation, no retries or redirects, fixed safe errors, and absence of payloads in transport diagnostics. Test revocation and rollback with fixtures first. A board role is not a grant to a source.

In a separate session with the owner, review the exact operation, parameters, absolute window, cost and limits, private destination and expiry. Obtain fresh consent for that single read before dispatch. Stop on a mismatch or uncertain outcome. Never carry a fixture approval forward. Publishing would still require independent confirmation of exact redacted content, destination and audience.

To stop a pilot, disable dispatch first, revoke outstanding approvals and source access, cancel in-flight work and discard private results. Verify no new dispatch is possible. Roll back to the local-only build. Treat already shared evidence separately: disabling a source does not withdraw a capture or recall delivered copies.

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
