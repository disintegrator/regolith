# Strata's column engine

`strata.wasm` is built from `lib.blood` and `package.blood`, with Blood's MIT-licensed runtime and standard library
(see `BLOOD-LICENSE.txt`). It has no imports, network access or WASI dependency. Pi needs only the checked-in 12,419-byte
asset, not the compiler. No plugin install or npm build step generates it.

## Rebuild

Use [Blood 0.0.30](https://github.com/anomalyco/blood/releases/tag/v0.0.30) and Clang and `wasm-ld` **21.1.8**.
Verify the Blood archive against the release's `SHA256SUMS.txt`, then extract it into a private directory. Keep `blood`
beside its `std-store`. The reference build used Linux arm64, Ubuntu LLVM `21.1.8-6ubuntu1` and
`blood-0.0.30-linux-arm64.tar.gz` (SHA-256 `db755c912a1de54152ba1cb7bebcc0cf7266356416df4f29e650df3bae96a387`).
With the tools on `PATH` (or `BLOOD_CC` and `BLOOD_WASM_LD` set to the corresponding executables), from the repo root:

```sh
timeout 60 plugins/strata/blood/build.sh
sha256sum plugins/strata/blood/strata.wasm
timeout 60 node --disable-warning=ExperimentalWarning --import @earendil-works/pi-roam/v1/testing/register \
    --test --test-timeout=5000 plugins/strata/test/engine.test.ts plugins/strata/test/engine-resident.test.ts \
    plugins/strata/test/query-engine.test.ts
timeout 60 node plugins/strata/blood/bench.ts
```

The script checks versions, runs Blood's native tests, check and lint, then builds a release `wasm32-unknown-unknown`
cdylib without SIMD. Two builds in separate directories on the reference host produced SHA-256
`225f666591cd84ccc0c2ab445f83808fdc330618d02f47192354ea665e43c691`.

## Execution and limits

- The board starts in JS. Investigations with at least 256 rows in a signal, span list or log list use resident columns.
  Smaller linked investigations use ordinary Blood. Small plots without records, the transcript widget and live dashboard
  stay in JS. When needed, the investigation loads Pi's content-hashed `?url` asset using the same-origin browser cache.
  Pi's service worker can cache it too. Each board owns its instance; there is no singleton, extra persistent store or
  cache of evidence. Load failure leaves JS active. After a Wasm trap the board uses JS without calling that instance again.
- `../engine-core.ts` passes slices as `(byte address, element count)` and copies the results out before reusing memory.
  One scratch block grows from 256 to at most 65,536 rows (24 bytes per row, 1.5 MiB maximum live scratch, plus runtime
  and allocator overhead). A join can allocate up to 1 MiB of additional scratch for the right-hand inputs if they aren't
  resident. Larger individual columns use JS for that call. These ceilings do not change publication limits.
- The ordinary engine copies mutable inputs on every call. `resident()` is opt-in for **immutable** columns. The first call
  allocates one 1 MiB arena per instance. Subsequent uses of the same typed array reuse its address; new columns that
  don't fit use scratch instead. There is only one active dataset per instance. Switching datasets, `reset()` or
  `dispose()` clears active data and identity mappings. After disposal the view uses JS. Use a fresh view on replacement;
  in particular, never refill a typed array in place while its contents are resident.
- Inputs are aligned, ascending `Float64Array` timestamps and values. `bound` finds the first index at or beyond a time;
  `range` calls it twice for `[from, to)`. Nearest ties choose the earlier time. Spans may be unsorted and an instant
  is included if it starts inside the range. Each visible pixel retains its first, lowest, highest and last samples,
  de-duplicated in source order. Non-finite values (including `null` mapped to `NaN`) split runs, represented by `-1`.
  No kernel converts time to a 32-bit epoch or uses a pixel as a source index.
- `summary` scans a visible slice for the first finite value, minimum and maximum. It skips gaps. `combine` folds already
  aligned columns in input order. A missing operand, unsafe magnitude or division by zero leaves a gap. A percentage
  divides before multiplying by 100. Neither kernel matches labels, invents timestamps or interpolates missing rows.
- `reduce` computes count, sum, mean and peak on the original visible rows of one column. An empty slice has count zero
  and no scores. An unsafe operand or partial sum prevents a sum and mean, not a peak. Peak keeps negative values.
  `topk` keeps a heap of at most _k_ indices, ignores non-finite scores and breaks ties by input order. The caller can
  reuse a mutable score buffer because the engine copies it on every call, even for a resident dataset.
- `join` walks two sorted clocks after offsets are applied. Inputs must have unique timestamps and matching lengths
  within each time/value pair. Output follows the left clock, with a gap for each unmatched timestamp. This is not
  interpolation, nearest-neighbour matching or a change to how source permissions or dashboard labels work.

## Query measurements

Run the synthetic comparisons separately, from the repository root. They use local arrays and the checked-in asset,
not production sources. The 1,000- and 10,000-series inputs stress the engine **outside** the panel and board budgets.

```sh
timeout 60 node plugins/strata/blood/bench-query.ts
timeout 60 node --import @earendil-works/pi-roam/v1/testing/register plugins/strata/blood/bench-joins.ts
timeout 60 node plugins/strata/blood/bench-rolling.ts
```

One Node 26.15.1 run on Linux arm64 (`taskset -c 12`), 8 warmups and 24 measured rounds. Milliseconds p50 / p95
for the **same** task in each column: compute finite means for a changing visible interval and find the top five.
Typed inputs are ready before timing. JS uses bounded insertion for small _k_, not a full sort. The 10,000-series
case reuses one arena, resetting every 1,000 rows of series; it cannot keep the entire input resident.

| Series × buckets | JS            | Copy Blood    | Resident Blood |
| ---------------- | ------------- | ------------- | -------------- |
| 64 × 720         | 0.132 / 0.172 | 0.049 / 0.057 | 0.043 / 0.055  |
| 16 × 4,096       | 0.190 / 0.228 | 0.061 / 0.074 | 0.053 / 0.063  |
| 10,000 × 60      | 1.701 / 2.003 | 1.116 / 1.329 | 1.419 / 1.863  |

Selecting fewer lines is a separate optimization. In the same run, one 64 × 720 evidence plot took 1.337 ms median
for all paths and 0.197 ms for top five by mean, including column lookup, ranking when requested, scale and SVG strings.
For a 100 × 60 dashboard panel in JS it took 0.268 and 0.068 ms. These are warm CPU measurements, not React, paint,
transport or source latency. Packing short object rows can outweigh numeric savings. Dashboard queries stay in JS.

The real `Trend` component benchmark is `page-tests/strata-bench/run/ranking.test.tsx` (command at the top).
It compares the same zoom operations with all lines, highest peaks and highest means. It checks paths, legend and
winners and reports DOM and geometry times separately. Ranking reduces visible layers; it does not fetch fewer rows.

**Exact joins.** `bench-joins.ts` measures full transforms, including reading compact blocks, aligning timestamps,
packing inputs when needed and returning ordinary series objects. With 4,096 buckets and 14 stages, compact input
measured 0.495 ms median with the JS merge and 0.497 ms with resident Blood. The board keeps the JS cursor: converting
and holding temporary join columns didn't deliver a consistent improvement. The Wasm join is exercised offline.

**Incremental updates.** `bench/rolling-query.ts` is an experiment, not a live dashboard cache. It requires an
ordered stream of authoritative patches, stable membership and explicit gaps. Current MCP reads replace a full
snapshot and do not carry those guarantees. The benchmark compares every group against a full chronological scan
on every update. With 10,000 synthetic series, 10 per group, a 60-minute window and 100 late integer corrections,
a full Blood scan took 0.619 ms median and the incremental path 0.026 ms. Including a new minute for every series
increased those times to 0.787 and 0.303 ms. Dense fractional updates reversed the result: 0.787 versus 1.021 ms.
The incremental path caches safe integer partial sums in JS, rescans affected fractional groups in order and uses
Blood for ranking in this comparison. It does not assume that subtracting an expired value reverses floating-point
addition. The benchmark excludes seeding, transport and rendering.

## Resident column measurements (`b2dc531`)

These synthetic tests are local comparisons, not release gates. Run from the repository root; the Chromium comparison
needs commit `89ce2ba` in Git history. No external data or credentials are required.

```sh
timeout 60 node plugins/strata/blood/bench-resident.ts
timeout 60 node plugins/strata/blood/bench-transforms.ts
timeout 60 node --import @earendil-works/pi-roam/v1/testing/register plugins/strata/bench/highlights.ts
timeout 60 node plugins/strata/bench/chromium-plot.mjs
```

Node 26.15.1, Linux arm64, `taskset -c 12`, milliseconds p50 / p95 over 60 rotating rounds after 12 warmups.
Copy and resident use the same Wasm asset. Numeric tests use prebuilt typed arrays, varying the visible window where
applicable. The copy chart path uses the original JS summary strategy. Zoom includes columns, scales and path strings,
not browser drawing. Search rows each time **10,000 lookups** on 10,000 timestamps.

| Workload                      | JS            | Copy Blood      | Resident Blood |
| ----------------------------- | ------------- | --------------- | -------------- |
| 16 × 4,096, visible summaries | 0.075 / 0.091 | 0.037 / 0.046   | 0.031 / 0.038  |
| 16 × 4,096, zoom              | 0.909 / 1.004 | 0.905 / 1.004   | 0.838 / 0.910  |
| 263 × 30, zoom                | 0.364 / 0.512 | 0.401 / 0.602   | 0.417 / 1.010  |
| 50,000 spans, intersections   | 0.048 / 0.053 | 0.034 / 0.039   | 0.022 / 0.028  |
| Range lookups                 | 2.467 / 2.907 | 15.470 / 16.893 | 1.364 / 1.656  |
| Nearest lookups               | 1.448 / 1.676 | 14.234 / 15.420 | 0.962 / 1.141  |

The largest linked-selection gain came from building timestamp columns once per capture instead of once per panel.
For 2,000 spans and 2,000 logs, the full inspector and three panels took 1.180 ms median with one-off Blood, 0.244 ms
reusing JS columns with ordinary Blood, and 0.245 ms with resident Blood. This is CPU work, not time to paint.
The 50,000-span workload above is a stress test, not a publication limit.

Chromium 159 compared `89ce2ba` to this implementation with SVG path writes and `getBBox`, excluding React, paint and
network. For 16 × 4,096 samples the Blood column pass fell from 0.070 to 0.045 ms median. Zoom moved from 0.8 to 0.7 ms
(p95 1.8 to 1.6 ms), and cached redraws stayed at 0.1 ms. For 64 × 720 samples zoom stayed at 1.3 ms. At 263 × 30 the
first redraw took 0.65 ms with JS versus 0.77 ms with resident Blood. Don't extrapolate a kernel speedup to the page.

`bench-transforms.ts` compares complete projections including alignment, conversion, copying and output objects. The
arithmetic kernel helps some dense multi-operation cases, but not reliably once those costs are included. It remains
available for measurement, not enabled for production transforms. Live inputs are short; the JS grid itself doubles
as a duplicate check, and only missing minutes need placeholder samples.

## Previous copy-per-call baseline (`89ce2ba`)

These historical results are for the 7,212-byte module, before resident columns and arithmetic kernels.
One local run, Node v26.15.1 on Linux arm64. The first read took 0.301 ms, compilation and initialization 0.282 ms.
The first combined plot, span, range and cursor calculation took 3.274 ms in Blood and 9.376 ms in JS. These are
single first-use observations in a fresh process, **not** page load times or a cold filesystem guarantee.

Warm timings include all JS ↔ Wasm copies and allocations. The benchmark alternates engines, discards five rounds and
reports 31 measured rounds. Small operations are batched (20 span, 1,000 range or cursor calls per round).

| Synthetic input                   |  Blood p50 / p95 |     JS p50 / p95 |
| --------------------------------- | ---------------: | ---------------: |
| 100 × 10,000 samples, 1,000 px    | 1.588 / 2.150 ms | 1.731 / 2.033 ms |
| 50,000 spans, 20% viewport        |   32.0 / 35.2 µs |   44.9 / 63.9 µs |
| 10,000 log timestamps, range      | 0.748 / 0.823 µs | 0.094 / 0.148 µs |
| 10,000 sample timestamps, nearest | 0.680 / 0.735 µs | 0.057 / 0.079 µs |

These stress inputs exceed the board's publication budget. They exercise Wasm on prebuilt typed arrays, not the JS
size fallback. Timings exclude input preparation, browser transfer, drawing, UI updates and source reads. JS wins on small
binary searches because copying a whole timestamp column costs more than the search. Plot timings are close; this is
not a general speedup claim or a performance gate.
