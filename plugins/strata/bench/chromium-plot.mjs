// From the repo root: timeout 60 node plugins/strata/bench/chromium-plot.mjs
// Replays the pinned JS and Blood pipeline alongside this checkout, in one blank Chromium page.
// Synchronous SVG attribute changes + getBBox force geometry, not React, style, paint or network.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Browser } from "@earendil-works/pi-roam/v1/testing";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const revision = "89ce2baa5cf29394eca436ac76b45937100d9468";
const previous = (file) => execFileSync("git", ["show", `${revision}:plugins/strata/${file}`]);
const asset = "blood/strata.wasm";

// Bundled into the page below. No imports or requests at measurement time.
async function benchmark(before, after) {
	const quantiles = (times) => {
		times.sort((a, b) => a - b);
		return [0.5, 0.95].map((q) => times[Math.ceil(q * times.length) - 1].toFixed(4)).join("/");
	};
	const log = [navigator.userAgent, "asset bytes first-init-ms warm-init-p50/p95-ms"];
	const modes = [];
	for (const [label, { core, plot, asset }] of [
		["pinned", before],
		["current", after],
	]) {
		const bytes = Uint8Array.from(atob(asset), (c) => c.charCodeAt(0)).buffer;
		const init = [];
		let base;
		for (let j = 0; j < 21; j++) {
			const start = performance.now();
			const engine = await core.bloodEngine(bytes);
			init.push(performance.now() - start);
			base ??= engine;
		}
		const bad = URL.createObjectURL(new Blob([new Uint8Array([1, 2, 3])]));
		try {
			if ((await core.fetchEngine(bad)).kind !== "js") throw Error("invalid asset did not fall back");
		} finally {
			URL.revokeObjectURL(bad);
		}
		const engine = label === "pinned" ? base : base.resident();
		const oversized = Float64Array.from({ length: 65537 }, (_, i) => i);
		if (engine.extrema(oversized, oversized, 0, 65537, 25).at(-1) !== 65536 || engine.kind !== "blood")
			throw Error("oversize fallback");
		log.push([label, bytes.byteLength, init.shift().toFixed(4), quantiles(init)].join(" "));
		modes.push({ name: label + " JS", plot, engine: core.jsEngine }, { name: label + " Blood", plot, engine });
	}
	log.push(`buckets x lines, stage, p50/p95 ms: ${modes.map((o) => o.name).join(", ")} (current Blood = resident)`);
	log.push(
		"10 warmups + 50 measured batches. columns = warm scale, cold = fresh cursor + SVG, zoom/cache = SVG miss/hit.",
	);
	const el = (tag) => document.createElementNS("http://www.w3.org/2000/svg", tag);
	for (const [length, count] of [
		[60, 16],
		[30, 263],
		[60, 400],
		[256, 16],
		[512, 16],
		[1024, 16],
		[4096, 16],
		[720, 64],
	]) {
		const blocks = count <= 64;
		const start = Date.UTC(2026, 0, 1);
		const stepMs = blocks ? 30000 : 60000;
		const rows = Array.from({ length: count }, (_, k) => {
			const values = Array.from({ length }, (_, i) =>
				i % 127 === 17 ? null : 15 * Math.sin(i * 0.09 + k) + Math.cos(i * 0.61 - k),
			);
			const meta = { id: "s" + k, offsetMs: 0, stepMs };
			return blocks
				? { ...meta, start, values }
				: { ...meta, samples: values.map((value, i) => ({ at: start + i * stepMs, value })) };
		});
		document.body.replaceChildren();
		for (const mode of modes) {
			const svg = el("svg");
			svg.setAttribute("width", "640");
			svg.setAttribute("height", "100");
			document.body.appendChild(svg);
			mode.svg = svg;
			mode.paths = rows.map(() => svg.appendChild(el("path")));
		}
		function draw(mode, j, stage) {
			const { engine, plot, cursor, paths } = mode;
			const at =
				stage === "cache" ? (j % 2) * 3 : stage === "cold" ? j % 3 : 1 + (j % Math.min(23, Math.floor(length / 3)));
			const window = { from: start + stepMs * at + 1, to: start + stepMs * (length - at) };
			let total = 0;
			for (let k = 0; k < count; k += 4) {
				const lines = rows
					.slice(k, k + 4)
					.map((row) => plot.columns(row, engine, window, cursor.buffers, blocks ? rows : undefined));
				const domain = plot.scale(lines);
				total += domain.span;
				if (stage === "columns") continue;
				lines.forEach((line, i) => {
					const d = plot.path(engine, line, 640, window, domain, false, cursor.writer);
					if (mode.ds[k + i] !== d) paths[k + i].setAttribute("d", d);
					mode.ds[k + i] = d;
				});
			}
			return stage === "columns" ? total : mode.svg.getBBox().width;
		}
		for (const stage of ["columns", "cold", "zoom", "cache"]) {
			for (const mode of modes) {
				mode.cursor = mode.plot.plotCursor();
				mode.ds = [];
				mode.costs = [];
				mode.engine.reset?.();
			}
			// Batch small frames to reduce Chromium timer quantization. Alternate the starting engine every round.
			const repeat = stage === "columns" ? 20 : length * count <= 8192 ? 10 : length * count <= 16384 ? 4 : 1;
			for (let j = 0; j < 60; j++) {
				for (let i = 0; i < modes.length; i++) {
					const mode = modes[(i + j) % modes.length];
					const t = performance.now();
					for (let z = 0; z < repeat; z++) {
						if (stage === "cold") {
							mode.cursor = mode.plot.plotCursor();
							mode.ds = [];
							mode.engine.reset?.();
						}
						mode.value = draw(mode, j * repeat + z, stage);
					}
					const elapsed = (performance.now() - t) / repeat;
					if (!mode.value || (mode.name.endsWith("Blood") && mode.engine.kind !== "blood"))
						throw Error(mode.name + " fallback");
					if (j >= 10) mode.costs.push(elapsed);
				}
				if (modes.some((mode) => mode.value !== modes[0].value || mode.ds.some((d, k) => d !== modes[0].ds[k])))
					throw Error(`geometry mismatch: ${stage} ${length}x${count}`);
			}
			log.push([`${length}x${count}`, stage, ...modes.map((mode) => quantiles(mode.costs))].join(" "));
		}
	}
	return log.join("\n");
}

const bundled = await build({
	bundle: true,
	format: "iife",
	write: false,
	platform: "browser",
	stdin: {
		loader: "js",
		resolveDir: root,
		contents: `
import * as oldCore from 'old:engine-core.ts';import * as oldPlot from 'old:plot.ts';
import * as core from './engine-core.ts';import * as plot from './plot.ts';
globalThis.bench=(${benchmark.toString()})(
 {core:oldCore,plot:oldPlot,asset:'${previous(asset).toString("base64")}'},
 {core,plot,asset:'${readFileSync(root + asset).toString("base64")}'},
);`,
	},
	plugins: [
		{
			name: "old",
			setup(build) {
				build.onResolve({ filter: /^old:/ }, (arg) => ({ namespace: "old", path: arg.path.slice(4) }));
				build.onLoad({ filter: /.*/, namespace: "old" }, (arg) => ({
					contents: previous(arg.path),
					loader: "ts",
					resolveDir: root,
				}));
			},
		},
	],
});
const page = await Browser.start();
try {
	console.log("Pinned revision", revision);
	console.log(await page.evaluate(`${bundled.outputFiles[0].text};globalThis.bench`));
} finally {
	await page.close();
}
