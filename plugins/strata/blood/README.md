# Strata's time kernels

`strata.wasm` is built from `lib.blood` and `package.blood`, with Blood's MIT-licensed runtime and standard library
(see `BLOOD-LICENSE.txt`). It has no imports, network access or WASI dependency. Pi needs only the checked-in 7,212-byte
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
    --test --test-timeout=5000 plugins/strata/test/engine.test.ts
timeout 60 node plugins/strata/blood/bench.ts
```

The script checks versions, runs Blood's native tests, check and lint, then builds a release `wasm32-unknown-unknown`
cdylib without SIMD. Two builds in separate directories on the reference host produced SHA-256
`464e1ca3db2e13715b7e76c11e8024e19364753609c2c65281c0d104a3d420aa`.

## Execution and limits

- The board starts in JS. On mount it requests Pi's content-hashed `?url` asset using the same-origin browser cache.
  Pi's service worker can cache it too. Each board owns its instance; there is no singleton, extra persistent store or
  cache of evidence. Load failure leaves JS active. After a Wasm trap the board uses JS without calling that instance again.
- `../engine-core.ts` passes slices as `(byte address, element count)` and copies the results out before reusing memory.
  One scratch block grows from 256 to at most 65,536 rows (20 bytes per row, 1.25 MiB maximum live scratch, plus runtime
  and allocator overhead). Larger individual columns use JS for that call. These ceilings do not change publication limits.
- Inputs are aligned, ascending `Float64Array` timestamps and values. `bound` finds the first index at or beyond a time;
  `range` calls it twice for `[from, to)`. Nearest ties choose the earlier time. Spans may be unsorted and an instant
  is included if it starts inside the range. Each visible pixel retains its first, lowest, highest and last samples,
  de-duplicated in source order. Non-finite values (including `null` mapped to `NaN`) split runs, represented by `-1`.
  No kernel converts time to a 32-bit epoch or uses a pixel as a source index.

## Measurements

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
