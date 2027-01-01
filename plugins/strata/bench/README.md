# Strata: opt-in local measurements

These use deterministic synthetic inputs and disposable test pages only. No live data, connection configuration or
running Pi is needed. Timing is **not** a CI gate. Results below are local observations, not throughput guarantees.

## What to check first

The six workloads exercise different boundaries. The million-sample and 50,000-span stress cases feed components
directly; those inputs cannot be published to a board. The 16-panel load case below uses the real compact format.

| Question                   | Local result                                     | Limit of the evidence                                                            |
| -------------------------- | ------------------------------------------------ | -------------------------------------------------------------------------------- |
| One million cached samples | 152 ms warm; zoom p95 65 ms on the final run     | Zoom varied across runs. Cursor presentation within one frame is unproven.       |
| Sixty visible plots        | 117 ms to first and last updated paths           | Shared read. Separate fan-out test refused 52 of 60 unpaced distinct inputs.     |
| Ten times as many series   | Under 0.1% change in returned bytes              | Only eight ranked lines returned. Fixture scan cost grew roughly tenfold.        |
| Log tail                   | Scheduled-to-DOM p95 up to 64 ms                 | Serial producer, not a network stream.                                           |
| Fifty thousand spans       | 50 rows mounted; 37–52 ms keyboard jump          | Wide and deep synthetic trees, one final jump per shape.                         |
| Phone                      | 21.2 s cold; 0.68 s warm reconnect               | Emulation and accessibility-tree checks, not a physical device or screen reader. |
| Six-hour board             | 182 ms median uncached, +251 KiB; 67 B unchanged | Rapid changes still peaked at +66 MiB against a 64 MiB browser goal.             |

## Reproduce

From the repository root with the normal test dependencies, browser and checked-in Wasm asset. The reference run used
Linux arm64, Node 26.15.1, four logical CPUs via affinity, and a headless browser with a measured 16.7 ms frame interval.
The original CPU set was 0–3. Post-profiling retests used 4–7, resident memory and ranked and log UI 8–11,
and the optional heap-sampling run of the million-sample case 12–15.
This is not a physical four-core laptop or phone. Affinity is **not** exclusive: other work and, on later runs, the
sustained reader simulation shared the machine. The 30-CPU host reported 1/5/15-minute load averages of
22.16/13.14/6.20 after the trace component run. Per-CPU overcommit was not measured; do not scale the results by an
assumed contention ratio. On another host replace or omit `taskset -c 0-3` and report that change.

```bash
bench=plugins/strata/bench
# Run separately from CI. Each wait has a process deadline as well as the page/test limit.
PI_ROAM_CASE_MS=5000 timeout 60 taskset -c 4-7 node --disable-warning=ExperimentalWarning \
  --import @earendil-works/pi-roam/v1/testing/register --test --test-timeout=5000 --test-force-exit \
  --test-concurrency=1 page-tests/strata-bench/run/{samples,live}.test.tsx "$bench"/{panels,phone,visit,worker}.test.ts
timeout 60 taskset -c 4-7 node --disable-warning=ExperimentalWarning \
  --import @earendil-works/pi-roam/v1/testing/register --test --test-timeout=5000 --test-force-exit \
  --test-concurrency=1 "$bench/handoff.test.ts"
PI_ROAM_CASE_MS=5000 timeout 60 taskset -c 8-11 node --disable-warning=ExperimentalWarning \
  --import @earendil-works/pi-roam/v1/testing/register --test --test-timeout=5000 --test-force-exit \
  --test-concurrency=1 page-tests/strata-bench/run/{history,logs}.test.tsx
# Cold phone visit: starts shaping before navigation. This is outside the CI suite.
timeout 60 taskset -c 4-7 node --import @earendil-works/pi-roam/v1/testing/register --test "$bench/mobile.ts"
# Optional: add --expose-gc after node for separate retained-size observations.
PI_ROAM_CASE_MS=5000 timeout 60 taskset -c 8-11 node --disable-warning=ExperimentalWarning \
  --import @earendil-works/pi-roam/v1/testing/register --test --test-timeout=5000 --test-force-exit \
  --test-concurrency=1 "$bench/resident.test.ts"
timeout 15 taskset -c 0-3 node --import @earendil-works/pi-roam/v1/testing/register "$bench/panels.ts"
for shape in steady bursty wide deep; do
  timeout 15 taskset -c 0-3 node --import @earendil-works/pi-roam/v1/testing/register "$bench/streams.ts" "$shape"
done
for days in 1 7 30; do for count in 1000 10000; do
  timeout 15 taskset -c 0-3 node --import @earendil-works/pi-roam/v1/testing/register "$bench/density.ts" "$days" "$count"
done; done
for args in '4 stagger 100' '1 burst 100' '1 burst 129' '1 disjoint 100'; do
  timeout 55 taskset -c 4-7 node --import @earendil-works/pi-roam/v1/testing/register "$bench/stress.ts" $args
done
# Optional one-hour schedule. Memory samples every six polls; keep stdout for the plateau analysis.
timeout 3700 taskset -c 0-3 node --max-old-space-size=384 --import @earendil-works/pi-roam/v1/testing/register \
  "$bench/stress.ts" 360 stagger 100
```

Numbers are **milliseconds** unless marked otherwise, p50 / p95 / p99 by nearest rank. At small sample counts p99 is
just the maximum. Component timings start before dispatch and include the first animation frame seeing the requested
DOM state plus one following frame. This is a conservative presentation proxy, not GPU or physical display timing.
Full-page cases use a browser condition followed by two animation frames. Data preparation is excluded unless noted.

## 1. Cached redraw — real components, not a publication

`page-tests/strata-bench/run/samples.test.tsx` mounts six linked plots (100 series × 10,000 samples at 1,025 px),
a 2,000-span trace and 10,000 paged log rows. This deliberately exceeds the server limits: it passes panel inputs
directly, with an enlarged log index and no route or writes. It decodes 34,100,128 UTF-8 bytes, expands typed columns,
copies into and out of Wasm, and waits for 100 paths at measured width, six cursors and both record panels.

| Target                        | Observation                                                                                                                      |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Keyboard movement ≤ one frame | **Not demonstrated.** 24 movements: DOM-ready 16.7 / 18.9 / 20.9; next-frame bound 33.2 / 34.2 / 34.6. Idle frame interval 16.7. |
| Zoom and redraw p95 ≤ 100     | **Variable.** Six alternating 10% zoom/reset operations: 35.2 / 120.6 / 120.6; another run 32.6 / 67.3 / 67.3.                   |
| Warm capture ≤ 500            | 349.3 including 98.0 decode. First mount 458.6 including 8.7 Wasm fetch/init and 97.1 decode. No remote transfer.                |

Initial zoom p95 was 432.1. The plot converted unchanged samples on every zoom and rebuilt long path strings. Retesting
with per-board numeric buffers and recent projections improved redraw; a repeat still exceeded the goal. The original
run used unrestricted CPU affinity and checked initial paths before final resize, so not a controlled speedup ratio.
A retest after the ancestry change below gave frame p50 16.6, cursor DOM 15.8 / 17.9 / 21.1, cursor upper
bound 33.5 / 40.9 / 41.0 and zoom 33.0 / 61.1 / 61.1. Cold 273.9; warm 194.5. The one-frame target remains open.

**Cursor diagnosis.** The original loop dispatches an arrow key just after an animation frame, checks linked sliders
at the next frame, then waits another frame. In a follow-up it measured 16.6 / 18.1 / 22.5 to the first check and
33.3 / 34.0 / 34.6 to the second. A separate warm pass of 24 keys took **0.2 / 0.3 / 0.3** to return from dispatch and
**1.9 / 4.1 / 6.3** from dispatch to a mutation observer seeing updated slider values and moved cursor styles on all six
plots. The observer does not force layout. The original two-frame check cannot distinguish a fast same-frame update
from a missed presentation deadline. The measured script and DOM work alone do not justify changing the product;
verify presentation with compositor timing on a target device before attributing the miss. Neither measurement proves
one-frame paint.

After the SVG allocation work below, the same browser fixture measured **214.7 cold / 156.9 warm** (warm decode
55.3), zoom **33.8 / 66.8 / 66.8**. Key dispatch p95 0.1; observed change on six plots 6.6; first frame check 19.7;
next-frame bound 39.7. The harness issues no source requests. These are not end-to-end timings for publishing one
million points or a physical laptop. Neither the zoom variance nor the one-frame gap is resolved by one faster run.

**Large-fixture memory.** A separate run on CPUs 12–15 sampled `performance.memory.usedJSHeapSize` between timed
phases. Absolute browser readings in decimal MB: 48.6 before encoding, 152.0 after, 196.8 after cold draw, 238.6
after warm draw, 241.7 after keyboard, 253.9 after zoom, 258.2 after the instrumented cursor pass. Highest observed
increment 209.6 MB. Cold 221.7, warm 156.5, zoom p95 66.4. The 34.1 MB fixture stays through both decodes, the second
decode overlaps the first mounted capture and figures can include the harness and uncollected objects. Do not add
buffer size again. These browser-specific readings can be coarse, cached or missing; they are not a peak, retained
size, complete backing/DOM/Wasm/GPU footprint, or the memory of a board that can actually be published.

The final run on CPUs 4–7 observed 44.8 MB before encoding and 296.7 MB at the last snapshot (+251.9 MB), illustrating
how collection timing affects this test. Cold **219.7**, warm **152.3**, zoom **33.6 / 65.2 / 65.2**. Cursor p95:
0.2 dispatch, 7.5 linked DOM mutation, 17.7 first frame check, 37.9 next-frame bound. Cold and warm are single
observations in each run, not evidence for a population p95.

Isolated kernel timings are separate in `plugins/strata/blood/README.md`. A test-only worker route (`worker.test.ts`)
measured identical 4,096-sample extrema outputs over 64 calls: 0.023 mean inline, 0.067 resident worker round-trip;
first operations 0.9 and 4.5 respectively with Wasm bytes already in the page. A repeat gave 0.023 / 0.063 mean and
0.8 / 4.5 first. This does not measure UI paint.

## 2. Sixty panels and query fan-out

`panels.test.ts` opens a real frozen board in Pi. A deliberately tall 1,200 × 42,000 emulated viewport contained all
60 plots (two lines each, one hour at 10 s). First and last paths entered the DOM in the same mutation callback at
410.3 from navigation. Paint proxy 568.1. After the SVG change, first and last both took 453.8 with a 586.1 paint
proxy. On a separate **live** visit the same 60 panels responded to one region change at a common clock. From Apply to
the first and last new paths: 54.3 each; with two more frames: **91.4**. The harness checked that every plot fit in the
viewport. A second run measured 456.5 / 456.5 from navigation, 587.7 including two frames; a live change took 100.7 / 100.7
and 152.6 respectively. After compact clock sharing the equivalent readings were **470.1 / 470.1** and **598.6**;
**116.7 / 116.7** and **168.8**. All 60 visible, shared binding only, not 60 unrelated sources. No redraw deadline
was set for 60.

`panels.ts` separately measures resolved reads through the real `Previews` cache. Target: one source call per distinct
input. The first/last columns measure complete results returned to the harness, not rendering. Distinct inputs are
separate one-panel plans differing by service; a board itself has one binding. Concurrency is peak outstanding flights,
not simultaneous CPU execution. Requests beyond the admission limit count as misses.

| Plan                             |          Ready | Calls | Peak | First / last ready |
| -------------------------------- | -------------: | ----: | ---: | -----------------: |
| 60 simultaneous shared consumers |             60 |     1 |    1 |        5.65 / 5.69 |
| Distinct in batches of eight     |             60 |    60 |    8 |       5.58 / 29.55 |
| Distinct, unpaced                | 8 (52 refused) |     8 |    8 |        3.72 / 3.72 |

## 3. Fixed-width history

`density.ts` materializes 1,000 then 10,000 distinct series IDs from the synthetic source in pairs, each at 1,000
buckets. The fixture adapter retains the eight highest arithmetic means, breaking ties by input order, and marks the
result **truncated**. It validates the resulting publication and projects 8,000 points with Blood. This models explicit
source-side selection, not an automatic server ranking feature. Input counts newline-delimited serialized series,
output counts serialized publications before transport. No actual network ingress is measured. Output growth at each
resolution stayed below the 10% budget; no partial result counts as a fresh complete stress response.

| Range / step      |       Source B, 1× → 10× |          Output B | Build + rank ms | Peak process RSS MB |
| ----------------- | -----------------------: | ----------------: | --------------: | ------------------: |
| Day / 86.4 s      | 33,136,830 → 331,390,235 | 265,464 → 265,448 |      143 → 1508 |       151.6 → 152.3 |
| Week / 604.8 s    | 33,137,782 → 331,399,208 | 265,453 → 265,505 |      104 → 1045 |       152.9 → 153.5 |
| 30 days / 2,592 s | 33,139,632 → 331,411,109 | 265,466 → 265,466 |      101 → 1003 |       151.8 → 153.5 |

Fresh processes started at 130–132 MB RSS. Projection took 0.96–1.21 ms; the raw scan still grows with cardinality.

`page-tests/strata-bench/run/history.test.tsx` separately released the already-returned capture and review to a real
board in the desktop component browser. It checked the exact eight series in order, all eight nonempty paths at the
measured width and the truncation warning. DOM at the first frame / following frame, 1,000 → 10,000 source series:

| Range   | Width (px) |       1× ms |      10× ms |
| ------- | ---------: | ----------: | ----------: |
| Day     |        874 | 26.2 / 27.8 | 16.0 / 30.0 |
| Week    |        874 | 16.8 / 21.9 | 15.9 / 22.7 |
| 30 days |        871 | 18.0 / 19.4 | 16.2 / 23.9 |

One observation per case. JS fallback, not Blood; excludes ranking, publishing, reads, download and decode. The
10% goal applies to bytes, not frame timing. The selected output is intentionally **not** the complete raw history.

## 4. Live log operations

`streams.ts` feeds the real bounded `LogTail` 100 batches, 10,200 deliveries, 10,000 distinct rows. Steady: 100 new
records per batch; bursty: nine batches of 10 followed by 910. Each batch ends with out-of-order events, duplicate
IDs and a correction. Pause holds the search view for 20 batches while collection continues. The test verifies the
frozen position, correction, jump page and exact final 2,000 IDs in chronological order. No ingestion transport or
browser scroll rate is implied. No per-batch latency budget was specified.

| Profile | Append                | Search + 50-row window |
| ------- | --------------------- | ---------------------- |
| Steady  | 0.241 / 0.393 / 0.440 | 0.068 / 0.086 / 0.093  |
| Bursty  | 0.202 / 0.515 / 0.681 | 0.068 / 0.089 / 0.102  |

The paced run schedules one batch every 10 ms against a fixed origin. Lag includes timer lateness, fixture construction
and queueing from that scheduled time to append (100 batches) or to a verified page containing the newest event (80
unpaused batches). During pause the displayed view intentionally fell 2,000 distinct rows behind, catching up on resume.
This is time to a prepared window of rows, not browser display lag.

| Profile | Append lag            | Newest page lag       | RSS before → peak MB | Sampled heap high MB |
| ------- | --------------------- | --------------------- | -------------------: | -------------------: |
| Steady  | 1.737 / 5.322 / 5.646 | 1.859 / 5.374 / 5.735 |        129.1 → 146.1 |                 41.2 |
| Bursty  | 1.971 / 4.739 / 5.609 | 1.784 / 4.809 / 6.107 |        128.6 → 144.4 |                 40.2 |

Both log and trace tables use a fresh process per profile. Peak resident memory is the process high-water mark,
including runtime, fixture and index. Heap is sampled after each batch or jump; transient peaks may be higher.

**Real log component.** `page-tests/strata-bench/run/logs.test.tsx` repeats those two feeds with four local searches.
`delayed` matches the corrected rows and `request` the other rows. Enter selects the newest match and pauses for
20 batches. After 2,000 arrivals, the harness resumes the stream, clears the selection and checks the eviction count.
It verifies the entire newest matching page, search field identity, focus and value, and notices at each followed
update. A maximum of 20 corrected or 50 other rows were mounted. The board's own resume button is tested separately
in `page-tests/strata/tail.test.tsx`.

| Profile and search | UI to DOM         | Scheduled to DOM   | Resume UI |
| ------------------ | ----------------- | ------------------ | --------: |
| Steady, delayed    | 3.7 / 8.7 / 12.7  | 5.8 / 11.8 / 17.0  |       9.1 |
| Steady, request    | 8.5 / 17.7 / 29.3 | 26.2 / 64.2 / 73.0 |       7.5 |
| Bursty, delayed    | 3.0 / 6.2 / 17.2  | 5.8 / 8.4 / 17.3   |       5.6 |
| Bursty, request    | 4.7 / 16.8 / 21.6 | 11.3 / 52.7 / 57.5 |      10.0 |

UI time starts after append, before preparing an immutable window and its indices. A mutation observer verifies
the newest matching DOM ID. Scheduled time includes timer jitter, generation, append and waiting for earlier UI
commits. This serializes the producer, so it is not unlimited ingestion throughput. Eighty updates per case; p99
is the maximum. No publication, network, polling or paint measured here.

## 5. Wide and deep traces

`streams.ts` constructs 50,000 spans in a single fan-out or a single chain, searches 100 unique leaf/step names,
and checks original object identity, direct parent and depth for every jump. The index iterates over chronological
indices; the target page materializes 50 row descriptions. Search is a scan of pre-normalized text, not a remote query.

| Shape | Build | Search                | Jump + exact ancestry |
| ----- | ----: | --------------------- | --------------------- |
| Wide  | 18.93 | 0.538 / 0.638 / 1.076 | 0.142 / 0.179 / 0.187 |
| Deep  | 17.65 | 0.584 / 0.711 / 1.217 | 0.202 / 0.718 / 1.275 |

| Shape | Search start to jump completion | RSS before → peak MB | Sampled heap high MB |
| ----- | ------------------------------- | -------------------: | -------------------: |
| Wide  | 0.686 / 0.802 / 1.673           |        128.7 → 177.3 |                 40.3 |
| Deep  | 0.799 / 1.373 / 2.266           |        128.7 → 187.2 |                 67.4 |

The separate component case checks the last selected leaf is present and only 50 span buttons are mounted, not
50,000. A first run (automatic reveal) took 75.7 wide / 91.3 deep. When the UI began honoring explicit folds, the
old harness failed to open the deep selection. The updated case now computes the focus expansion as the board does;
the view checks ancestors against a set rather than repeatedly scanning the expansion list. Retested: **58.7 wide /
71.0 deep**, including expansion and mount, 50 buttons each. This is a local stress shape above publication limits,
not a server or saved-focus capacity claim.

A separate unselected tree of each shape exercised a no-match query, clearing to empty, typing `49999`, tabbing to
the unique match and pressing Enter. From Enter to the selected last span plus the following frame took **51.7 wide /
48.1 deep** (one observation each; typing excluded). Both checked the original exact span ID and 50 mounted rows.
A retest after the rendering change took 54.1 / 45.2 for the wide / deep initial jump and 34.2 / 50.6 from Enter.
A final repeat observed **54.1 / 46.0** on the initial jump and **36.5 / 51.8** from Enter.
The goal is correct bounded navigation, not a specified duration. A separate 2,000-span test verifies that a deep
selection survives the persisted expansion limit by deriving the selected path from its ancestors.

## 6. Phone: cold visit, reconnect and touch

**Cold connection.** `mobile.ts` opens a new 390 × 844 touch context against a disposable Pi. It applies the
1 Mbit/s each-way and 200 ms latency profile on the blank page, before the first request, bypassing both caches.
First visible two-line plot and all three panels mounted in the same callback at **21,191.6 / 21,191.7 ms** from navigation
(21,196.3 with two frames). The page was usable before Blood arrived at 21,352.9 (21,363.5 with two frames).
The first panel did not visibly precede the rest. Spans and logs may be below the fold. No numeric phone goal was
specified. Most bytes were the common page and its plugins, not Wasm.

- Encoded document 16,233 B; non-Wasm subresources 2,416,965 B (the combined plugins bundle was 1,018,904 B);
  Wasm 2,841 B. Resource Timing estimated a transfer of 2,450,439 B.
- The test server counted 2,593,062 B down and 34,405 B up across eleven new sockets through readiness. This includes
  framing and application traffic, possibly background or in-flight responses, and excludes packet headers.
- Browser JS used / backing storage / embedder heap: 31.61 / 9.05 / 4.89 MB. One sample, not a peak or increment.
  The browser's network emulation does not throttle the physical machine, CPU or all transport paths.

**Warm connection.**
`phone.test.ts` uses `openPage` with Pi's PHONE viewport (390 × 844), real signed-in navigation and service worker.
A first local open took 432.8. After emulated offline → online with 1 Mbit/s each way and 200 ms network latency,
a fresh document of the same capture became usable in 651.4 (649.8 from navigation). The ready condition requires
Blood, the plot, spans and logs. Resource Timing showed zero transferred subresource bytes on reopen; this excludes
application messages and does **not** prove zero network traffic. The test is not a cold, slow-network installation.

A dispatched touch selected sample 12 in 59.7 and a second touch zoomed to that bucket in 54.0. The accessibility
tree exposed a named slider with numeric value 12 and the current and preceding series times/values in the description.
The tree's `valuetext` property was empty despite DOM `aria-valuetext`. No manual screen-reader or physical-device test.

A subsequent emulated touch run marked the zoomed sample and opened its inline editor in 110.0 ms. A local draft was
entered without posting. Tapping another evidence item in the phone sheet opened a span and two exact linked rows in
78.1 ms with a blank editor. Tapping the new mark again restored the draft and sample 12 in 62.8 ms. Sheet navigation
is excluded from those item-to-view timings. Browser heap samples (JS used / backing storage, decimal MB) were
23.95 / 8.82 after local open, 64.65 / 9.68 after reconnect and 72.33 / 9.69 after restoring the draft. These include
the shell and uncollected allocations, not a peak, leak diagnosis, or isolated board increment.

A repeat after the drawing change took 485.5 local and 699.0 from reconnect. Tapping the plot and zoom took 58.2 / 64.8;
mark, inspect another and restore took 134.5 / 73.9 / 80.4. The accessibility tree still exposed both exact times and
values in the slider description, not its `valuetext` property.

A final warm visit with server socket counters saw the full result **682.0** from reconnect (680.4 from navigation).
Actual payload over those sockets was 39,853 B down, 2,965 B up, **despite** zero subresource transfer. JS / backing
storage then measured 65.86 / 9.72 MB. These are absolute values including the signed-in shell.

**Touch handoff.** `handoff.test.ts` uses two local scripted sessions and the same emulated phone. In an initial run
without throttling:
Opening the payment mark with its two selected logs took 86.9, Ask to chooser 78.7, choosing the recipient to preview
101.8, consent to enabled Send 54.4, Send to submission receipt 804.1. One observation each; pre-scroll and assertions
excluded. The browser accessibility tree exposed the mark, editor, question, recipient, audience and warnings,
evidence IDs, consent and button states, and submission status. No worker, shared post or question before Send, even
after checking consent. Only the chosen session received one native turn linked to the original question. This checks
delivery, not model latency or speech output.

In the checked-in run, emulation of 1 Mbit/s and 200 ms latency starts after opening the board and before touching
the mark. The five actions above took **74.2 / 81.1 / 98.3 / 60.9 / 675.1** respectively, with 47,319 B down and
4,674 B up on the local server from first touch through verification. The existing connection may not be shaped;
these samples do **not** prove a fully throttled send. No physical device or manual screen-reader run.

## Six-hour moving board and sustained load

`visit.test.ts` opens a dense frozen board in a running signed-in Pi. It bypasses the service worker, disables the
HTTP cache and checks all 16 sliders and 64 paths. Three uncached visits: **182.1 / 229.0 / 229.0** (median target
≤1,500). Resource Timing encoded bodies: shell without plugin 2,204,184 B; board 2,288,250 B, **+84,066 B** including
2,841 B encoded Wasm. The combined plugins bundle grew by 42,549 B. This excludes application messages and headers.

`traffic.ts` also measures payload on the disposable server's sockets through readiness, including the document,
framing and application traffic. Baseline down 2,302,600 B vs 2,559,737–2,559,745 B: **+257,137–257,145 B (251.1 KiB)**,
within the 350 KiB incremental transfer target. Uploads were 29,630 vs 31,392–31,406 B. This is a difference between
two navigations, not exact attribution to the plugin. It includes concurrent background responses if present, not
packet overhead. Opening the root and the board can load different resources. A prior three-visit run of the same
implementation measured 190.8 / 240.8 / 240.8, with 260.3–269.2 KiB incremental payload.

A **real live** catch-up after a viewport crossing transferred 69 B up and **67 B down** (target ≤2 KiB). A new
successful check time appeared while the preview ID and all 64 SVG path nodes stayed the same, with zero geometry
writes. A changed window does not qualify. This one observation includes the response on the local wire, not just JSON.

**Live memory.** `resident.test.ts` uses four logical CPUs (8–11). It starts with the server, session worker and
dense board already created, measures the signed-in shell then opens `/live` and drives ten distinct region changes
through the UI. Each change requires a new version, 16 plots, 64 paths and two animation frames. Initial observations
without forced collection (MiB, binary):

| Phase             | Process RSS | Browser JS used | Backing storage | JS + backing vs idle |
| ----------------- | ----------: | --------------: | --------------: | -------------------: |
| Idle shell        |      423.97 |           23.08 |            8.45 |                    — |
| Live board        |      424.44 |           60.66 |           10.41 |               +39.54 |
| After ten changes |      429.57 |          102.32 |           15.98 |               +86.77 |

This **missed** the 64 MiB incremental browser goal during rapid changes. Sampled filter maxima were 429.57 / 102.71 /
15.98 MiB respectively, not necessarily simultaneous. Process user + system CPU / wall time in ms: idle 8.84 / 338.23,
opening 40.27 / 245.68, active 8.28 / 330.76, ten changes 136.35 / 1,334.16. Idle and active cover ten two-frame
observations each. This is a short, high-turnover case, not a normal 30 s refresh cycle.

In a separate diagnostic run, forcing collection in the browser and test process **between phases**, idle was
448.38 / 22.90 / 8.44 MiB. Increments were +0.23 / +12.00 / +0.71 on opening and −1.90 / +12.82 / +0.71 after ten
changes. Negative RSS reflects allocator variability, not savings. The browser counters are proxies, not isolated
Wasm memory or renderer RSS. The process includes Pi, its in-process test worker and the driver, not the browser.
The small retained footprint does not erase the transient miss or prove an hour-long browser plateau.

**Diagnosis and retest.** Browser allocation sampling over ten changes attributed roughly 130 MB of cumulative
allocations to building SVG path strings. A board-local byte buffer and projecting only after width measurement
reduced the function's sampled direct allocations to about 3.6 MB. Some storage moved to externally backed strings.
These profile values are cumulative allocation estimates, **not** the simultaneous footprint. Rerunning the original
unforced case showed **+48.50 MiB** JS and backing on opening, then **+75.11 MiB** at the last and highest combined
sample (+55.91 JS / +19.19 backing; another run +75.04 combined). That still **misses by 11.11 MiB**. Collection timing
varies; the data do not demonstrate a lower opening peak. No CI thresholds or fixture limits changed.

**Reading regular columns directly.** The remaining sample-object allocation led to a second change. Plots without
transforms now use compact blocks directly, share identical aligned timestamp buffers within a frame and create
individual readings only when needed. Inspection, hover and tables still use original source times and nulls. With
direct reads alone the simultaneous samples topped out at +69.34 and +69.36 MiB. With shared clocks, two runs
opened at +46.41 / +46.53 MiB, peaked at **+65.93 / +66.03 MiB** at change 9, and finished at +49.15 / +50.68.
The sampled peak still **misses the 64 MiB goal by about 2 MiB**, even though the end fits.

A further unforced run of the final fixture, measuring the highest _simultaneous_ sample directly:

| Phase     | Process RSS MiB | JS used MiB | Backing MiB | JS + backing vs idle MiB |
| --------- | --------------: | ----------: | ----------: | -----------------------: |
| Idle      |          430.21 |       23.08 |        8.45 |                        — |
| Live      |          426.54 |       67.31 |       10.77 |                   +46.56 |
| Change 9  |          426.54 |       74.35 |       23.05 |                   +65.88 |
| Change 10 |          427.24 |       56.98 |       23.65 |                   +49.10 |

Process CPU / wall: idle 10.44 / 336.44, opening 103.88 / 259.63, active 8.46 / 339.26, ten edits 126.34 / 1,292.11.
Sampled process RSS increments stayed within 64 MiB. This is not a separate worker attribution or continuous peak.

**Live first draw.** `page-tests/strata-bench/run/live.test.tsx` instead starts from an empty, live dense board in a warm component
harness. The real local `poll` answer was held for **250 ms** extra (emulated 200 ms source + 50 ms round trip).
Showing the view to a visible, keyboard-focusable first slider at measured width, all 64 paths and two animation
frames took **464.8 ms** (one run, target ≤1,000; 55.4 ms before the injected delay). This case used the JS fallback
because the component bundle has a separate origin; it is not a full Pi navigation or an external source measurement.

Moving the feed outside the viewport and back triggered one catch-up with the known ID. The unchanged reply took
88.7 ms through the same frame check, with no extra injected delay. It contained **61 B** of JSON and a null snapshot;
all 64 SVG path nodes were retained and no path geometry attributes changed. This checks DOM rebuilds, not internal
React or CPU work. A local filter change cleared the known ID and drew a distinct full snapshot (196,661 B vs 196,658 B
initial). A post-change repeat took **434.6** to first usable including the same 250 ms delay and 90.4 to an unchanged
reply, again 61 B of JSON with no geometry writes. The final run after clock sharing took **469.1** with the delay,
**78.6** unchanged. This is a viewport crossing, not sustained background-tab polling.

`stress.ts` schedules 100 synthetic reader identities at the **post-authorization cache boundary**, one every 100 ms,
each every 10 s. Six hours, 30 s step, 64 series × 720 buckets, four per panel. Each completed step advances the
shared window. A shared 200 ms source gate and 25 ms each-way travel delays are simulated. Replies are really
serialized, decoded, expanded, and checked for full coverage, correct filter, version, all series IDs, lengths,
non-null values and every aligned timestamp. An unchanged ID is accepted only for a previously validated window.
Stale, partial, refused, skipped and over-1-second answers count as misses, never as successes. The expanded JSON
publication still fails the 512 KiB ceiling (1,531,410 B); compact regular columns admit the full workload.

Short runs on the final implementation (CPUs 4–7):

| Run                  | Success / scheduled | Source calls | p50 / p95 / p99 of successes |     JSON B | CPU ms / success | Peak RSS MB |
| -------------------- | ------------------: | -----------: | ---------------------------- | ---------: | ---------------: | ----------: |
| 4 staggered polls    |           400 / 400 |            2 | 68.12 / 82.46 / 117.18       | 39,343,400 |             5.58 |       275.2 |
| 100 simultaneous     |           100 / 100 |            1 | 476.20 / 531.19 / 534.20     | 19,665,600 |             3.54 |       419.6 |
| 129 simultaneous     |           128 / 129 |            1 | 488.45 / 555.08 / 558.76     | 25,171,968 |             3.00 |       464.4 |
| 100 disjoint filters |            64 / 100 |           64 | 697.24 / 732.51 / 736.09     | 12,587,608 |             9.02 |       403.6 |

Short staggered run: 2,231.8 ms process CPU; 156.0 MB initial RSS. The process includes **all simulated clients**.
Changed responses p95 85.84; unchanged responses 61 B (target ≤2 KiB). No chart rendering is involved in this harness.
The first refusal occurred at 129 simultaneous readers. Disjoint filters hit the 64-per-board starts cap.
The ≥99% within 1 s objective was met in the short shared runs, not established for an hour of actual pages.
A longer run logs memory once per minute. No external source or MCP bytes, separate worker CPU, real permission mix,
hidden-tab polling, unchanged-chart rebuild count or warm live-tool-to-paint latency is measured by this simulation.

### One hour of staggered reads

The hour began **before** the changes to preflight reply reservation, transform validation and supplied retry
generation. It used the same dense synthetic data and preview cache as the short runs above, on CPUs 0–3 with a
384 MiB old-space limit. It is not an hour-long test of the final build.

Over **3,599.990 s**, **36,000 / 36,000** scheduled reads (100 simulated readers × 360 polls) returned valid results
within 1 s. No refusals, skips, late or incomplete replies. Overall p50 / p95 / p99: **61.927 / 76.386 / 85.471 ms**.
The 12,000 changed replies took 66.418 / 81.281 / 214.538 ms; the 24,000 unchanged replies were 61 B each.
There were **120 synthetic source scans** (one per completed step), 35,677 cache hits and 203 joined reads.
Total JSON: 2,361,352,800 B. Process CPU: 74.391 s, or 2.066 ms per success.

**Memory.** Process RSS started at 159.76 MB, peaked at **203.52 MB** and ended at 164.22 MB. After the first poll,
RSS / used JS heap was 197.13 / 54.25 MB. Below are all minute-end samples in order, **RSS / heap in decimal MB**,
rounded to one decimal. Heap is part of RSS; do not add the columns. The cache reached ten entries at minute 5 and
held there, ending at 1,966,010 serialized bytes.

```text
01–05  201.4/46.5  150.4/39.2  157.1/43.5  145.9/38.0  160.2/42.0
06–10  161.0/45.6  154.9/42.1  147.6/39.6  155.2/42.1  161.0/36.6
11–15  161.3/45.3  162.2/36.7  165.6/48.7  161.9/45.3  162.1/45.4
16–20  157.1/41.8  160.6/45.6  163.8/48.8  161.5/45.5  161.6/45.4
21–25  161.1/45.4  161.8/45.4  162.7/41.9  161.5/45.4  155.4/39.3
26–30  148.9/39.8  153.0/42.8  150.3/39.5  154.5/42.8  163.8/42.4
31–35  166.7/49.3  163.7/45.6  163.8/45.6  163.6/45.6  167.2/49.0
36–40  164.2/45.6  163.4/45.5  163.7/37.4  164.3/45.7  151.1/39.6
41–45  155.4/43.0  152.3/39.6  152.2/39.6  152.4/39.6  163.7/45.7
46–50  164.0/45.7  167.2/49.1  163.5/45.7  163.6/45.7  163.5/45.7
51–55  163.9/43.1  163.8/42.1  167.5/49.1  164.8/42.1  164.1/45.8
56–60  163.9/45.8  167.3/49.4  164.7/46.1  167.7/49.3  164.2/46.0
```

After the first five minutes, sampled RSS ranged from 147.62 to 167.70 MB and heap from 36.64 to 49.37 MB.
Median RSS / heap moved from 161.15 / 43.71 MB (minutes 6–15) to 164.45 / 45.91 MB (minutes 51–60). That is
consistent with a rough plateau with modest upward drift, not proof of flat retained memory. The harness also
retains timing samples throughout. These measurements combine the cache and all simulated clients in one process;
they do not establish a live Pi, worker or browser plateau, or measure real authorization or transport.
