import { performance } from "node:perf_hooks";
import { Effect, Layer } from "effect";
import {
  createSession,
  emptyFunctions,
  evaluate,
  memory,
  number,
  parseSync,
} from "../dist/index.js";

const jsonOutput = process.argv.includes("--json");

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
}

async function bench(name, fn, { warmup = 3, iterations = 25 } = {}) {
  for (let i = 0; i < warmup; i++) {
    await fn(i);
  }
  const samples = [];
  for (let i = 0; i < iterations; i++) {
    const start = performance.now();
    await fn(warmup + i);
    samples.push(performance.now() - start);
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const totalMs = samples.reduce((acc, v) => acc + v, 0);
  const medianMs = percentile(sorted, 50);
  const p95Ms = percentile(sorted, 95);
  const opsPerSec = totalMs > 0 ? (iterations / totalMs) * 1000 : Number.POSITIVE_INFINITY;
  return { name, iterations, opsPerSec, medianMs, p95Ms };
}

function makeRangeLayer(rows) {
  const values = new Map();
  for (let r = 1; r <= rows; r++) {
    values.set(`cell:A${r}`, number(r));
    values.set(`cell:B${r}`, number(r % 2 === 0 ? r * 2 : r));
  }
  return Layer.merge(memory(values), emptyFunctions);
}

async function main() {
  const results = [];

  // 1. Large range evaluation (1,000 and 10,000 cells): SUM, AVERAGE, SUMIF
  for (const size of [1000, 10000]) {
    const layer = makeRangeLayer(size);
    const iterations = size === 1000 ? 40 : 12;
    const warmup = size === 1000 ? 5 : 2;

    const sumAst = parseSync(`=SUM(A1:A${size})`);
    results.push(
      await bench(
        `Range SUM (${size.toLocaleString()} cells)`,
        () => Effect.runPromise(evaluate(sumAst).pipe(Effect.provide(layer))),
        { warmup, iterations },
      ),
    );

    const avgAst = parseSync(`=AVERAGE(A1:A${size})`);
    results.push(
      await bench(
        `Range AVERAGE (${size.toLocaleString()} cells)`,
        () => Effect.runPromise(evaluate(avgAst).pipe(Effect.provide(layer))),
        { warmup, iterations },
      ),
    );

    const sumifAst = parseSync(`=SUMIF(A1:A${size};">${Math.floor(size / 2)}";B1:B${size})`);
    results.push(
      await bench(
        `Range SUMIF (${size.toLocaleString()} cells)`,
        () => Effect.runPromise(evaluate(sumifAst).pipe(Effect.provide(layer))),
        { warmup, iterations },
      ),
    );
  }

  // 2. Dependency fan-out: 1 input -> 500 dependent formulas
  {
    const fanoutCount = 500;
    const session = await Effect.runPromise(
      createSession().pipe(Effect.provide(Layer.merge(memory(new Map()), emptyFunctions))),
    );
    const setup = [{ _tag: "Input", key: "cell:A1", value: number(1) }];
    for (let i = 1; i <= fanoutCount; i++) {
      setup.push({
        _tag: "Formula",
        key: `cell:B${i}`,
        formula: `=A1*${i}+1`,
      });
    }
    await Effect.runPromise(session.update(setup));

    results.push(
      await bench(
        `Dependency fan-out (1 -> ${fanoutCount} formulas)`,
        (i) =>
          Effect.runPromise(
            session.update([{ _tag: "Input", key: "cell:A1", value: number(i + 2) }]),
          ),
        { warmup: 5, iterations: 40 },
      ),
    );
  }

  // 3. Incremental update latency: single-cell mutation in a 500-formula sheet (10 affected, 490 unaffected)
  {
    const totalFormulas = 500;
    const chainLength = 10;
    const session = await Effect.runPromise(
      createSession().pipe(Effect.provide(Layer.merge(memory(new Map()), emptyFunctions))),
    );
    const setup = [
      { _tag: "Input", key: "cell:A1", value: number(1) },
      { _tag: "Input", key: "cell:Z1", value: number(100) },
    ];
    // 10-formula chain depending on A1
    setup.push({ _tag: "Formula", key: "cell:B1", formula: "=A1+1" });
    for (let i = 2; i <= chainLength; i++) {
      setup.push({ _tag: "Formula", key: `cell:B${i}`, formula: `=B${i - 1}+1` });
    }
    // 490 independent formulas depending on Z1
    for (let i = 1; i <= totalFormulas - chainLength; i++) {
      setup.push({ _tag: "Formula", key: `cell:C${i}`, formula: `=Z1+${i}` });
    }
    await Effect.runPromise(session.update(setup));

    results.push(
      await bench(
        `Incremental update (${chainLength}/${totalFormulas} dirty)`,
        (i) =>
          Effect.runPromise(
            session.update([{ _tag: "Input", key: "cell:A1", value: number(i + 2) }]),
          ),
        { warmup: 5, iterations: 60 },
      ),
    );
  }

  if (jsonOutput) {
    console.log(JSON.stringify({ node: process.version, results }, null, 2));
    return;
  }

  const nameWidth = Math.max(24, ...results.map((r) => r.name.length));
  const header = [
    "Benchmark".padEnd(nameWidth),
    "Iters".padStart(7),
    "ops/sec".padStart(12),
    "median ms".padStart(12),
    "p95 ms".padStart(12),
  ].join("  ");
  console.log(`effect-formula benchmarks (Node ${process.version})`);
  console.log("-".repeat(header.length));
  console.log(header);
  console.log("-".repeat(header.length));
  for (const r of results) {
    console.log(
      [
        r.name.padEnd(nameWidth),
        String(r.iterations).padStart(7),
        r.opsPerSec.toFixed(1).padStart(12),
        r.medianMs.toFixed(2).padStart(12),
        r.p95Ms.toFixed(2).padStart(12),
      ].join("  "),
    );
  }
  console.log("-".repeat(header.length));
}

await main();
