# Strata

Strata is a Pi Roam board for investigating metrics, traces and logs together. Select a spike, find the spans and events that overlap it, then give someone a link to the exact evidence you saw.

A **board** holds a shared definition: groups, panels, transforms, links, time window, step, service and region. A **capture** freezes one result with its definition and revision. A **mark** gives a selection in that capture an ID (its **anchor**). People and agents can discuss the mark without changing the underlying records.

## Explain a spike in a conversation

Ask the agent to show an interactive investigation. Try this Code Mode call to see the synthetic checkout p99 chart and its annotations in a transcript widget. It creates no board and reads no source.

```js
return await tools.regolith__strata__board__investigation({ example: true });
```

For your own evidence, supply only data safe for the transcript. Here’s a synthetic queue spike and a related warning. The default **dry run** validates the snapshot offline and returns panel, note and byte counts, not a published chart.

```js
const from = Date.UTC(2026, 0, 1, 12);
const snapshot = {
	name: "Queue spike (synthetic)",
	from,
	to: from + 60_000,
	stepMs: 15_000,
	series: [{ id: "depth", label: "Queue depth", unit: "count", values: [4, 86, null, 7] }],
	logs: [{ id: "retry", at: from + 17_000, service: "sample", severity: "warn", message: "Batch retried" }],
	notes: [
		{ at: from + 15_000, series: "depth", text: "Peak before a gap" },
		{ row: "retry", text: "Same interval; cause not established" },
	],
};
return await tools.regolith__strata__board__investigation(snapshot);
```

Review the exact snapshot, notes, current session and audience with the person. **Only after explicit approval**, repeat the call with `{ ...snapshot, approved: true }`. This shares a frozen capture on a new board with all readers of that session board. Notes become evidence marks. Keep the returned board and capture IDs; inspect rather than retry if the receipt is uncertain. The board can’t re-query a source.

Use UTC milliseconds and `[from, to)`. Supply up to 16 regular series with `stepMs` and one value per step (`null` for a gap), ordered logs, spans with parents first, or a combination. Set `truncated: true` for partial evidence. Up to 32 notes can target a log `row`, a `span`, or a time `at` (one step unless `to` is supplied). The [snapshot limits](#data-limits) apply, including 512 KiB per publication.

## Monitor delivery across two sources

To compare sent and received counts over time, ask for a **private dashboard**, not a published snapshot. This Code Mode starter builds portable JSON offline. It doesn’t connect to either source.

```js
const draft = await tools.regolith__strata__board__dashboard({ example: "multi-source" });
return draft.valid ? draft.json : draft.reason;
```

Open **Advanced dashboard setup → Import JSON** and paste the JSON. The example uses a Datadog count and a second tool returning timestamped JSON points. Replace the invented names, queries and mappings privately. Verify both sources count the same events in the same one-minute buckets. The starter uses manual refresh and a 15-minute window. [Choose the tools and run once](#manual-and-advanced-setup). The overlay shows whether the counts diverge; the ratio divides **received by sent**. Both charts reuse the same two reads. A missing reading, zero denominator or overflow leaves a gap.

Strata uses compatible, bounded metric operations on Pi MCP servers. It doesn’t connect directly to PostHog or ClickHouse or run arbitrary SQL. A tool for either service must expose a supported read-only operation with compatible time bounds and response fields.

### How the charts are built

- `panels` define input queries. Optional `presentation.views` defines charts instead of displaying one per input. Each view names unique, ordered panel IDs of the same unit. Use every panel at least once; a view can’t read another view.
- `overlay` shows one or more inputs. `sum` adds two or more. `difference`, `ratio` and `percent` take exactly two, in order: A − B, A / B and 100 × A / B. Use `scalar` for ratios, `%` for percentages and the input unit otherwise. These calculations happen in the browser, not at the source.
- Arithmetic matches UTC minutes. Grouped queries match exact series labels even if only one group returns; unmatched labels have gaps. Automatic time-only matching requires all inputs to be ungrouped (JSON without `label` or `series`, Datadog without `by {...}`). Use `align: "label"` to require matching labels or `align: "singleton"` to deliberately combine single series by time even when labels differ. Singleton alignment rejects multiple series per input.
- `presentation.sourceHints` can suggest one exact server name and tool per alias. Hints aren’t server IDs, credentials or permission. Check the actual destinations before enabling reads.

## Open a live dashboard

1. To receive a draft instead of importing JSON, ask an agent to prepare a dashboard for you on a board. Describe the charts, filters and refresh interval using information safe for the conversation. An agent can propose a layout, but cannot enable access or read your private results.
2. Open the board by name in its project or session. You don’t need to find the conversation or start a worker. Strata opens your saved dashboard first. If you have none, it offers a pending draft addressed to you. Without a dashboard or draft, you’ll see the usual board. **Back to evidence** returns to the shared view. Capture, mark and discussion links still open the evidence they identify.
3. If the session hasn’t reported its tools yet, choose **Connect to sources** (or **Connect to Datadog**) to identify them. If exactly one configured Datadog tool matches, Strata selects it for review. If several match, choose the intended tool in the dashboard header. Expand **Queries and access** to check the server, tool, queries, filters, window and refresh policy. Verify that the service enforces read-only access; a tool name or schema cannot prove it. Choose **Enable live dashboard** only if you want Strata to save this setup privately and read these charts whenever you view the dashboard. Matching alone never authorizes a metric read.

### What happens on return

Your approval applies only to your exact setup on this board. An enabled dashboard with a one- or five-minute refresh interval opens on the charts and refreshes while visible. Strata can start the session’s metrics worker without sending a prompt or taking a model turn. It checks access and issues a temporary grant for the approved reads, valid for at most one hour. The grant is not the saved preference. A change to the tools or their schemas can require a new review.

Each visible screen checks access, requests its first reading immediately and runs its own refresh timer. It doesn’t wait for another device’s next update or replay a saved reading. Opening more screens can increase source requests. Manual reads and historical ranges are separate.

**Pause** stops live updates on this screen so you can inspect a reading. Choose **Resume** to continue. Hiding or leaving the dashboard stops automatic reads on this screen without affecting other screens. Returning resumes an enabled dashboard unless you paused it yourself. **Disable live dashboard** in the status bar turns off automatic reads across your devices. Stopping cannot recall a request already sent. Results stay private: they don’t become shared captures, appear in evidence links or go to a model.

Each cycle uses one rolling UTC window and at most one tool invocation per panel. Pi may retry internally and buffers replies before Strata checks them. Upstream errors may appear in diagnostics. A gap is not a zero. If a read fails, check the last successful update before relying on the chart.

### Inspect a past interval

On a saved dashboard choose **15 min**, **30 min** or **60 min**. **Latest** ends at the last complete minute. For **At time**, enter **End (UTC)** on a whole minute up to 30 days back, inclusive. **Show range** pauses live refresh for one read without changing the saved window. Choose **Return to live** if enabled, or **Discard range** if not. This private snapshot is not shared evidence.

To inspect data already loaded, use the plot’s arrow keys and **Shift + arrows**, then **Enter** to select an interval. Zooming does not fetch history. Each vertical axis uses a single scale: for example, 41,250,032,894 bytes displays as **41.3 GB**. Counts, rates and short durations are abbreviated too. Open **Exact values** for the original numbers and timestamps.

### Find the busiest series

All series start visible. Click a legend label to isolate its line, then click it again to restore all. Shift-click to toggle individual lines, or turn on **Toggle multiple series** for touch.

On a chart with more than eight series, open **Filter series**. Filter by part of a label, then choose **Top 5 by peak** for spikes or **Top 5 by mean** for sustained activity. **Reset series** restores them without another read.

The ranking uses the original buckets overlapping the visible interval, including a partly visible first bucket. Zoom to rank again. A gap is not a zero: missing values don’t contribute to the mean, and a series with no readings can’t rank. Ties keep the original order. Colors stay with the same series. This is a local view of one result, not a query filter: it doesn’t change the source request, increase data limits or alter saved evidence.

### Manual and advanced setup

Use **Advanced dashboard setup** to build your own dashboard, choose manual refresh or configure a custom source mapping.

1. Add panels or use **Import JSON**. Give panels using the same tool the same source alias. An alias is a local name, not a credential. Pick a 15-, 30- or 60-minute window and manual, one-minute or five-minute refresh. Unit and aggregation describe the returned values; they do not change the query. Filters are literal substitutions, not executable expressions.
2. Use **Find sources** to choose a compatible Pi MCP server and tool per alias. A tool available only through a worker’s `mcp.json` file is not a server thing. **Review & save** registers your tools, queries and filter values privately. Never enter credentials.
3. For a manual read, use **Review access** and check the resolved arguments, limits and policy before choosing **Run once**. Manual recipes do not refresh automatically.

You need Edit and Preview once on the board, Send on the session and Configure on each server. The worker separately needs board Edit and MCP Use. Deleting your private dashboard leaves shared evidence alone.

### Query formats and reuse

For **JSON**, map a supported read-only metrics tool’s arguments and response, not a script. For example, a tool accepting millisecond time bounds could take `{"start":"${from}","end":"${to}"}`. For `{"points":[{"time":0,"value":3}]}`, choose rows `points`, time `time`, value `value`, timestamp `ms`. The example shows the shape only; live timestamps must fall on the requested minute grid. Use `${fromSeconds}` and `${toSeconds}` for epoch seconds or `${fromIso}` and `${toIso}` for ISO timestamps. For grouped results, use a label path or a nested series path. The editor supports a bounded subset of JSON schemas and fields, not arbitrary MCP calls.

For **Datadog**, use a metric query and optionally a supported single-query formula. Import a dashboard **JSON definition**, not its URL. Review any warnings: some widgets, overlays and expressions cannot be converted. Replace wildcard template defaults with explicit filter values. Review chart units and aggregation before running.

**Dashboard limits:** up to 16 input panels and 16 views. Each input or chart can contain 100 series and 6,000 samples at most. Inputs and rendered views each have a total budget of 512 series and 24,576 samples per cycle, including gaps. Reusing inputs costs no extra reads but counts toward the display budget. Each invocation allows 16 KiB of expanded arguments and a 64 KiB MCP reply. The read cycle has a 30-second timeout. Shorten the window or narrow filters if needed.

**Sending an agent draft.** After you confirm the draft and recipient, a session agent with board Edit can use `propose_dashboard({board,base,person,recipe,presentation})`. Split portable JSON with `const { presentation, ...recipe } = JSON.parse(draft.json)` and omit `presentation` if absent. The proposal is stored for up to seven days for that recipient. It can replace a pending draft, never a saved dashboard. It grants no access, runs no query and contains no results. Submission does not confirm delivery or acceptance. Dismissing a proposal leaves shared evidence alone. Tool calls may appear in the session transcript: use only redacted templates and non-secret filters. Never put sensitive configuration, bindings or private results in a prompt, board description or comment.

**Export recipe** includes queries, aliases, filter values and any views and source hints. Redact it before sharing. It does not include MCP server connections, access grants or results. Review the destination sources again after import. An agent can draft a two-source starter offline with `tools.regolith__strata__board__dashboard({})` or validate already redacted input with `{json}`. Never send private recipes or results to an agent for conversion.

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

A board name is not a citation. It may open your private dashboard or a pending draft. In the shared view, the default is the latest capture, or the synthetic live view for a bound board without captures. **Saved evidence** lists surviving captures. Expand **Marks and discussions** for a capture to see open and resolved threads, then **View original** to return to the exact mark. A missing or expired capture link does not open different evidence. Reading a frozen capture never polls a source. Supplied snapshots have no binding to re-run.

**Open synthetic dashboard** follows a synthetic source while the view is visible. The window ends at the last complete step. An unchanged result sends just its version; a changed result sends a new bounded snapshot, not incremental rows. **Window & filters** changes this view only; absolute times give a fixed preview. Search events locally while following; each section starts at its newest page. Search terms stay local, including across a pause. Page back, select data or choose **Pause** to stop following. If a refresh fails, check the last success time before using the result.

A synthetic preview isn't saved evidence. **Freeze evidence** shows the destination and asks before saving the **whole result** for all board readers, optionally marking your selection. It saves the version shown, not a fresh read. A preview lasts at most five minutes and may become unavailable sooner, including on restart or after an edit. If unavailable, refresh and check again. **Re-run this window** is different: it creates another capture from the current saved binding and fixed window.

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

See [data shapes](model.ts), [validation](planner.ts), [agent tools](worker.ts), [Blood column engine and measurements](blood/README.md) and [synthetic benchmarks](bench/README.md).
