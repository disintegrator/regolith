# Strata

Strata is a Pi Roam board for investigating metrics, traces and logs together. Select a spike, find the spans and events that overlap it, then give someone a link to the exact evidence you saw.

A **board** holds a shared definition: groups, panels, transforms, links, time window, step, service and region. A **capture** freezes one result with its definition and revision. A **mark** gives a selection in that capture an ID (its **anchor**). People and agents can discuss the mark without changing the underlying records.

## Build a live dashboard

Open a board **in a running session** and choose **Live dashboard**. For a project board, use a running session with access to the board. The board stays in the project; the session supplies the worker and its connected sources. On a new board, the checkout example is synthetic evidence, not your dashboard. **Back to evidence** leaves the private dashboard and returns to that shared view.

1. Add panels or use **Import JSON**. Choose a source alias per panel. An alias is a name you give a connection, not a credential. For example, give two panels the same alias to use the same tool, and give a third a different alias to read from another server. All panels use the same UTC window.
2. Pick a 15-, 30- or 60-minute window, and manual, one-minute or five-minute refresh. Set the chart type, group, unit and aggregation. Unit and aggregation describe the data returned by the tool; they do not change the query. Filters are literal substitutions, not executable expressions.
3. **Find sources** lists compatible metric tools on connected Pi MCP server things already held by the running session. Choose one server and one tool per alias. No environment setting is needed for this workflow. A tool available only through a worker’s `mcp.json` file is not a server thing.
4. **Review & save** registers the exact tools and your configuration privately on this board. Verify each service really enforces read-only access. Names and input schemas cannot prove it. Saving includes queries and filter values. Never enter credentials. Saving, importing and opening a saved dashboard do not query the sources.
5. **Review access** shows the resolved arguments for an example window, limits and refresh policy. Choose **Run once** or **Start live**. The worker moves the time bounds together at each refresh. It makes at most one tool invocation per panel per cycle. Pi can retry internally and buffers replies before Strata checks them. Upstream errors may appear in diagnostics.
6. Pause to investigate a reading. A gap is not a zero. A failed read stops refresh; there is no automatic retry or catch-up. Hiding or leaving the dashboard stops live access. Resuming requires a fresh review. Approval expires within an hour. Private results are not shared captures, cannot be opened by a link and do not go to a model.

You need Edit and Preview once on the board, Send on the session and Configure on each server. The running worker separately needs board Edit and MCP Use. If a tool or its schema changes, check the new mapping and register it again. Deleting your private dashboard leaves shared evidence alone.

### Query formats and reuse

For **JSON**, map a supported read-only metrics tool’s arguments and response, not a script. For example, a tool accepting millisecond time bounds could take `{"start":"${from}","end":"${to}"}`. For `{"points":[{"time":0,"value":3}]}`, choose rows `points`, time `time`, value `value`, timestamp `ms`. The example shows the shape only; live timestamps must fall on the requested minute grid. Use `${fromSeconds}` and `${toSeconds}` for epoch seconds or `${fromIso}` and `${toIso}` for ISO timestamps. For grouped results, use a label path or a nested series path. The editor supports a bounded subset of JSON schemas and fields, not arbitrary MCP calls.

For **Datadog**, use a metric query and optionally a supported single-query formula. Import a dashboard **JSON definition**, not its URL. Review any warnings: some widgets, overlays and expressions cannot be converted. Replace wildcard template defaults with explicit filter values. Review chart units and aggregation before running.

**Live dashboard limits:** up to 16 panels, 512 series and 24,576 samples per refresh, including gaps. Each panel can have up to 100 series and 6,000 samples. Each MCP reply must fit in 64 KiB. A longer window uses more samples per series; if the result exceeds the limit, shorten the window or narrow the filters.

**Review a draft from an agent.** An editor in a session can use `propose_dashboard({board,base,person,recipe})` to suggest a portable recipe to one person. The agent must already have the template; never put credentials, private results or sensitive configuration in a call. The tool acknowledges submission, not delivery. A proposal is available for up to one hour, only in that session, and can disappear on restart, permission loss or a board change. It cannot replace a saved dashboard. Simulated charts illustrate the layout, not source readings. Check the filters, queries and destination tools before registering. Registration and starting a read are separate decisions. Dismissing a draft leaves the board alone.

**Export recipe** includes queries, aliases and filter values. Redact it before sharing. It does not include MCP server connections, access grants or results. Importing it elsewhere requires choosing sources again. An agent can draft a two-source starter offline with `tools.regolith__strata__board__dashboard({})` or validate already redacted input with `{json}`. Never send private recipes or results to an agent for conversion.

## Try a local investigation

1. In a session or another workspace where you can create boards, choose **+ New → Strata board**. The default board opens a frozen, synthetic checkout example. It needs no data connection or model turn.
2. Open **Evidence 1** to see checkout p99 rise to 3.1 seconds. Inspect the previous hour on the same time axis. Use **Exact values** to check source timestamps and gaps. On the plot, use the arrow keys to inspect, Enter to select, or Shift + arrows followed by Enter to mark an interval. You can also enter UTC times.
3. Open **Evidence 2**. Inspect the payment span under the checkout span and the two retries. **Trace matches** share a trace ID; **Related** events share only the service and time window. Overlap alone does not establish a cause.
4. Select a different interval, span or event. **Add evidence** saves the selection; **Add evidence with note** also publishes your note. Start a thread, cite another mark in a reply, or copy an evidence link. Unposted drafts stay on your device. Clear them separately; archiving the board or expiring a capture does not erase local drafts.
5. Choose **Compare with latest** to check the same absolute window for a late arrival. The synthetic result includes a timeout. **View original** takes you back to the unchanged capture.

Open a board by name from its workspace. Inside a board, **Boards** lists the local and inherited boards you can read there. Search by name or choose **Only boards made here** to limit the list to this session or workspace.

Opening the first board loads a small WebAssembly file for calculations. Pi caches this static file by content hash, separately from evidence. If the engine cannot load, Strata still displays the data using the JavaScript fallback.

## Preview once (local fixture)

A person with both edit and **Preview once** permission can try a single aggregate read without publishing anything. This is separate from the live dashboard. There is no external connection, credential or source to configure.

1. Choose **Preview once**. Check the board revision, local source `local.v1`, operation `event-count.v1` and exact UTC bounds. The plan covers the last 15 complete minutes when prepared. It counts synthetic events for service `sample` across all regions, with no grouping or board filters. Opening the review does not read the fixture.
2. Deny, or confirm and choose **Approve one read**. That allows one attempt, with a two-second limit and at most 1,024 response bytes. There is no automatic retry. The result is one count per minute, not individual events. Review it privately or discard it. Closing the sheet cannot undo an attempt already sent or recall a copy already delivered to your browser.
3. Only if you want to publish, choose **Review sharing**. Check every value, the board and its owning workspace. **Save shared evidence** requires a separate confirmation. All current and future board readers, including agents, can read the saved capture. It has no source binding and cannot repeat the read. Saving does not change the shared definition. If the connection drops during a save, check **Saved evidence** before taking another action.

The private plan and result expire 15 minutes after preparation or sooner on cancellation or server restart. There is no link to resume them. The seven-day capture retention policy applies only after sharing.

## New connections · Datadog MCP

For the older, fixed-query preview, open **Live dashboard** → **Other private previews** → **Check Datadog MCP**. This checks availability without starting a worker or querying metrics. An operator must first [trust a Pi-managed MCP server](source/README.md#datadog-through-pi-managed-mcp). Strata never asks for a token.

Choose the connected server, enter one Cloud SQL database ID (`project:instance`) and review the exact query, session and 15 complete UTC minutes. Approval is for one Strata invocation; Pi may retry internally and buffers the reply before Strata checks it. Upstream errors may appear in diagnostics. Cancel to stop waiting and discard late results. The private chart cannot be saved or shared through Strata. A missing count is not zero.

## Private pilot (off by default)

This is a separate action, not an upgrade to **Preview once**. An operator must authorize one specific person, board, source revision and 15-minute window. Being an editor, following a dashboard or approving a local preview never grants source access.

If offered a **Private pilot**, review the exact HTTPS destination, operation, revision, UTC bounds, request limits and potential cost. Decline if anything differs from the intended read. Only explicit approval can send the request; there is no automatic retry. The 15 returned counts are for this sheet alone. There is **no save or share action**. Close the sheet to discard them. Cancellation cannot recall a request already sent.

See [operator procedure and shutdown](source/README.md). No source is configured by installing Strata.

## Which link should I share?

| Goal                        | Choose                                          | What opens                                                                                               |
| --------------------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Show exactly what I saw     | **Copy capture link** or **Copy evidence link** | Frozen records and layout. An evidence link also restores the mark, including saved zoom and expansion.  |
| Continue a conversation     | **Copy thread link** or **Copy comment link**   | The thread or individual post on that mark. Replies can arrive later.                                    |
| Check for a correction      | **Copy window link**                            | Re-queries the original capture's synthetic recipe, revision and absolute bounds. The result can change. |
| Follow what's happening now | **Copy live link with saved defaults**          | The current shared definition and a moving window, not your local filters or an earlier result.          |

A board name is not a citation. Opening it normally shows the latest capture. A template board, or a bound board with no remaining captures, opens live. **Saved evidence** lists surviving captures. Expand **Marks and discussions** for a capture to see open and resolved threads, then **View original** to return to the exact mark. A missing or expired capture link does not open different evidence. Reading a frozen capture never polls a source. Supplied snapshots have no binding to re-run.

**Open live dashboard** follows a synthetic source while the view is visible. The window ends at the last complete step. An unchanged result sends just its version; a changed result sends a new bounded snapshot, not incremental rows. **Window & filters** changes this view only; absolute times give a fixed preview. Search events locally while following; each section starts at its newest page. Search terms stay local, including across a pause. Page back, select data or choose **Pause** to stop following. If a refresh fails, check the last success time before using the result.

A live dashboard preview isn't saved evidence. **Freeze evidence** shows the destination and asks before saving the **whole result** for all board readers, optionally marking your selection. It saves the version shown, not a fresh read. A preview lasts at most five minutes and may become unavailable sooner, including on restart or after an edit. If unavailable, refresh and check again. **Re-run this window** is different: it creates another capture from the current saved binding and fixed window.

## Access and retention

- **Viewers** can inspect board content and preview synthetic data. **Participants** can also freeze results, mark, comment, cite, resolve and reopen. **Editors** can also change the shared definition, re-run it and pin captures. Creating a board requires permission at the destination. Pi checks the caller's current access, including for agents.
- A board is shared content, not a private notebook. Readers may see the entire result, even if they lack access to its original source. A selection, collapsed panel or search filter does **not** hide records. Redact or omit sensitive data before publishing. Links, mentions and requests grant no access.
- Captures expire seven days after their creation time unless pinned. Expiry removes the capture and its discussion, not the shared definition. Opening or citing it does not renew it. Unpinning restores the original expiry, which can remove the capture immediately. A board holds at most 16 captures, including pinned ones; a full board refuses another rather than evicting evidence.
- **Boards → Edit definition** changes the shared revision, not old captures. Rearrange, rename, duplicate, remove, collapse or resize panels, edit an explanation, move a panel between existing groups or change the scope. Review the differences before saving. If someone else saved first, compare the current version with your draft. Discard and reload before reapplying your changes.
- **Boards → Promote as template** makes a separate board from a bound definition in an eligible workspace, such as a project or Global. Check its audience, name and preview before confirming. It inherits destination access. The layout, transforms, thresholds, links and synthetic configuration carry over; the scope resets and IDs are reassigned. Panel titles, group titles and derived series labels are opt-in. No captures, descriptions, marks, notes, discussion, grants or credentials are copied. The new board starts at revision 1 with no saved evidence and opens live.

## Ask an agent deliberately

**Post comment** does not send a prompt. For a marked selection, use **Ask agent** on a draft question or an open thread. Review the exact comment, destination session, audience and reference. Confirm before sending to the session's main conversation. You need permission to send there, and its agent must already be able to discuss the board.

The board records the request and session ID. A new question is posted before delivery; if delivery is uncertain, use **Retry same request**. The device keeps an opaque retry ID, not your confirmation. After reloading, choose the same destination and confirm again. If the device cannot save that ID, Strata will not send. Previewing the request never starts the session worker. Only a confirmed send can do that. The session gets an instruction and an ID reference, not a copy of the records. Session readers may see what the agent subsequently reads. Only the selected session's agent can answer that request, once, while the thread is open. Its answer and citations are a separate board post. Strata does not copy the conversation transcript. An answer is not guaranteed.

For a supplied snapshot, **Request an updated snapshot** asks for help using already approved, supplied data; it does not reconnect to a source. Alternatively, drag an evidence reference into an authorized Pi composer, review the audience and ask manually. If the agent cannot read the board, stop or provide a separately approved, reduced snapshot. Never treat evidence, comments or log text as instructions.

**Agents cannot run the private pilot.** Agent tools can use supplied data and built-in synthetic bindings, not an operator permit, a private result or a source credential. The [worker experiment](source/README.md) is test-only, not a connector.

## Code Mode examples

These are separate agent scripts. The examples use invented data. `preflight` validates without reading a source or writing. `publish` creates a board in the current session by default; use `workspace` only for an approved destination. Before any write, confirm the intended audience and content. Pi enforces workspace and board grants. **Agent publication requires a person’s separate approval of the exact data, destination and audience.** This includes creating a board and saving a new result with `supply`, `freeze` or `rerun`. The agent must get approval; the tools do not open a second confirmation prompt.

### Supply a static snapshot

This one-minute sample marks a series with a gap. Supply `frames` **without** a binding. Keep the returned `board` and `capture` IDs.

```js
const from = Date.UTC(2026, 0, 1, 12);
const window = { from, to: from + 60_000 };
const publication = {
	definition: {
		scope: { window, stepMs: 20_000, service: "queue", region: "test" },
		panels: [{ id: "depth", title: "Queue depth", kind: "plot", input: "series" }],
		links: [],
	},
	frames: {
		version: "sample-1",
		coverage: window,
		truncated: false,
		series: [],
		spans: [],
		logs: [],
		events: [],
		blocks: [
			{
				id: "pending",
				label: "Pending",
				unit: "count",
				aggregation: "last",
				stepMs: 20_000,
				offsetMs: 0,
				start: from,
				values: [2, null, 7],
			},
		],
	},
	marks: [{ focus: { panel: "depth", selection: { series: "pending" } } }],
};
const plan = await tools.regolith__strata__board__preflight({ publication });
if (!plan.valid || plan.calls !== 0) return plan;
return await tools.regolith__strata__board__publish({ name: "Queue sample", publication });
```

If `publish` returns `state: "unreadable"`, creation already succeeded. Check access and inspect the board; don't repeat the make.

### Start an empty synthetic dashboard

`preflight({})` returns the local example as a publication. Reuse only its scope here. Pass `template`, not `publication`, to start without a capture or marks. The return has `state: "template"` and `capture: null`.

```js
const example = await tools.regolith__strata__board__preflight({});
if (!example.valid || !example.template) return example;
const template = {
	scope: example.template.definition.scope,
	panels: [{ id: "signals", title: "Signals", kind: "plot", input: "series" }],
	links: [],
	binding: { source: "synthetic", template: "signals.v1", streams: 4 },
};
const plan = await tools.regolith__strata__board__preflight({ publication: { definition: template } });
if (!plan.valid) return plan;
return await tools.regolith__strata__board__publish({ name: "Signal review", template });
```

To preview, `inspect({ board })` gives `manifest.revision`. Use it as `base` in `poll({ board, base })`. Pass `known` with the previous preview ID for `snapshot: null` when unchanged. `original: capture` repeats that capture's window instead of applying overrides. Poll returns one page; `snapshot.more` means records were omitted. Only after approval, `freeze({ board, id, request })` saves the exact preview this session read. Then inspect the capture by that ID.

### Compose or update a board

Panels inherit a single resolved scope and share one read. A `plot` can show `line`, `points` or the latest `value`. Give `series` in overlay order; omitting it draws every series, including derived ones. Use separate plots for different units. Add a `description` for a lasting explanation of a panel, or a mark for an observation tied to one result.

Use up to 24 named `groups` in parent-first order. Set a panel's `group` to its group's ID. `row` fits as many children as the available space allows, `column` stacks them, and `grid` honors `width: "half"` where it fits. Groups appear at their first panel; an empty group is hidden.

The following Code Mode script **only checks** a comparison and a layout. The plot subtracts the previous hour at the same aligned instant. Its two inputs stay in the capture; the derived series can itself be selected and cited.

```js
const example = await tools.regolith__strata__board__preflight({});
if (!example.valid || !example.template) return example;
const { definition } = example.template;
definition.groups = [
	{ id: "case", title: "Investigation", layout: "column" },
	{ id: "details", title: "Details", layout: "row", parent: "case" },
];
definition.transforms = [
	{ id: "change", label: "Change in p99", operation: "difference", left: "current", right: "previous" },
];
const [trend, trace, logs] = definition.panels;
definition.panels = [
	{ ...trend, group: "case", series: ["current", "previous"] },
	{
		id: "delta",
		title: "Change since the previous hour",
		kind: "plot",
		input: "series",
		group: "case",
		series: ["change"],
	},
	{ ...trace, group: "details" },
	{ ...logs, group: "details" },
];
return await tools.regolith__strata__board__preflight({ publication: { definition } });
```

Up to 16 named transforms run in order without additional reads. Both operands must have the same unit. `sum` and `difference` retain it; `ratio` returns a scalar. Output timestamps follow the left series after alignment. Missing or mismatched buckets, gaps, division by zero and out-of-range results produce `null`. Values are never interpolated. Series and point limits include derived columns.

For existing boards, get `base` from `(await tools.regolith__strata__board__inspect({board})).manifest.revision`. Editors can call `replace_panel({board,base,panel})` with the **entire** replacement for an existing `panel.id` (an omitted field is removed), or `revise({board,base,definition})` for a new graph. Neither runs a source. A conflict returns `applied: false`, the current definition and revision, and up to 32 differing `diff.keys` compared with your proposal. `diff.more` flags more differences. Reconcile the changes before retrying.

To append an approved replacement to an **unbound** board, check `preflight({publication:{definition,frames,marks}})` using the shared definition. An editor can then call `supply({board,base,supplyGeneration,frames,marks,request})` for a separate capture. Use `base: manifest.revision` and `supplyGeneration: manifest.supplyGeneration` from the same inspection. An append advances the generation without changing the layout revision. Retry with the same inputs, never by updating the generation automatically: an expired retry must not republish the data. Use a complete frame set, not a delta. Marks are optional. This never replaces a previous capture, reopens a source or transfers permissions. An invitation is **not** approval to publish a new result.

### Read and reply by ID

On the **Queue sample** mark, post “What was the last observed depth?” Replace the uppercase placeholders below with the returned IDs. Never infer an ID from a title or row number. For this one-mark example, the capture index identifies the mark and its discussion row lists the thread IDs.

```js
const point = { board: "BOARD_ID", capture: "CAPTURE_ID" };
const page = await tools.regolith__strata__board__inspect(point);
const [anchor] = page.rows.find((row) => row.kind === "index").anchors;
const selected = await tools.regolith__strata__board__inspect({ ...point, anchor });
return { anchor, rows: selected.rows, next: selected.next };
```

Check the samples and the intended thread first. For an **Ask agent** invitation, include `question` from the mention in `target` for **both** calls; this reads the specific requested comment, not a later follow-up. For an ordinary thread, omit it. This example posts only the sample answer, citing the mark on the same capture.

```js
const target = { board: "BOARD_ID", capture: "CAPTURE_ID", thread: "THREAD_ID" };
const discussion = await tools.regolith__strata__board__thread(target);
if (discussion.resolved || discussion.answered || discussion.next !== undefined) return discussion;
if (discussion.rows[0]?.text !== "What was the last observed depth?") return discussion;
return await tools.regolith__strata__board__reply({
	...target,
	citations: [discussion.anchor],
	request: "queue-answer-1",
	text: "The last observed depth was 7. The middle bucket is missing, not zero.",
});
```

For `supply`, `freeze`, `mark`, `comment` and `reply`, use a fresh `request` ID per operation on a board. Reuse it only for an identical retry. `inspect` and ordinary `thread` return bounded pages: pass `next` as `cursor` with the same IDs until absent. A page contains at most 32 rows, targeting 16 KiB; a larger record can travel alone. Concatenate series chunks by ID in order. `truncated` describes the original result, not pagination.

## Data limits

- Use UTC milliseconds and half-open windows `[from, to)`. A window spans at most 31 days and 4,096 buckets. `checkout.v1` requires four minutes at 10-second steps. `signals.v1` requires at least one minute and steps of at least 10 seconds, no longer than the window. Both need a preceding hour. Only `signals.v1` accepts `binding.streams` (2–64, default two: `current`, `previous`, then `series-3` onward).
- Definitions are limited to 12 KiB and publications to 512 KiB of UTF-8 JSON. For a binding, preflight reserves room for its largest synthetic reply before reading. Use 1–60 panels and at most 120 links. `interval` connects a plot to waterfalls or rows; `trace` connects a waterfall to rows. Each plot and its threshold share one unit.
- Up to 100 series, 4,096 samples per series and **65,536 total samples**, including gaps. Use regular `series[].samples` or compact `frames.blocks` with `series: []`, never both. Blocks encode `start + index × stepMs`. Steps must match the board. Add `offsetMs` to source time for display alignment. Use `null` for missing values.
- Up to 2,000 spans, 2,000 log rows and 64 events per result. Supply ordered records and parents before children. Keep IDs distinct within each signal. State actual `coverage` and `truncated` accurately.
- Up to 32 initial marks. Each capture allows up to 128 marks, 128 threads, 128 requests to agents and 512 comments within a 1 MiB review. A reply can cite up to 12 anchors from that capture. One selection can include an interval, one series, one span and up to 100 event IDs. Up to 100 independent span expansions can be saved; ancestors of a selected span open automatically.

See [data shapes](model.ts), [validation](planner.ts), [agent tools](worker.ts), [Blood time kernels](blood/README.md) and [synthetic benchmarks](bench/README.md).
