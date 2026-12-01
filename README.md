# effect-formula

[![npm version](https://img.shields.io/npm/v/effect-formula.svg)](https://www.npmjs.com/package/effect-formula)
[![CI](https://github.com/bjacobso/effect-formula/actions/workflows/ci.yml/badge.svg)](https://github.com/bjacobso/effect-formula/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

An Effect-native TypeScript formula engine for spreadsheets, workbooks, and form builders. One parser, value model, function registry, static analyzer, and reactive recalculation session powers both cell grids (`=SUM(A1:A5)`) and named form fields (`=IF([quantity]>0;[price]*[quantity];0)`).

- **Effect-first architecture**: host reference resolvers, custom functions, typed operational failures, and structured cancellation compose as standard Effect services and layers. Formula errors (`#DIV/0!`, `#REF!`, `#NAME?`) stay tagged formula values rather than Effect failures.
- **UI-independent hosts**: built-in `workbook()`, `spreadsheet()`, and `form()` adapters over a shared incremental `FormulaSession`.
- **Schema-backed safety**: `typedFormula` builds and strictly checks formulas against `effect/Schema` contracts; `analyzeFormulaTypes` and `analyzeFormulaGraph` infer result categories and detect cycles statically with UTF-16 source spans.
- **Measured OpenFormula compatibility**: **135/141** ODF 1.4 Small Group obligations verified with zero failures, plus growing Medium Group modules.

> Requires **Node 22+**. Default dialect uses semicolons (`;`) between arguments; pass `{ dialect: "excel" }` for comma-separated calls.

---

## Install

```sh
pnpm add effect-formula effect
```

## Quickstart

Evaluate a formula in one shot using `parse` and `evaluate` with Effect service layers (`memory` for references, `emptyFunctions` for the built-in function set):

```ts
import { Effect, Layer } from "effect";
import { emptyFunctions, evaluate, memory, number, parse } from "effect-formula";

const services = Layer.merge(
  memory(
    new Map([
      ["cell:A1", number(10)],
      ["cell:A2", number(20)],
      ["cell:A3", number(12)],
    ]),
  ),
  emptyFunctions,
);

const program = Effect.gen(function* () {
  const ast = yield* parse("=SUM(A1:A3)*2");
  return yield* evaluate(ast);
}).pipe(Effect.provide(services));

const result = await Effect.runPromise(program);
// { _tag: "Number", value: 84 }
```

---

## Host adapters: `workbook()`, `spreadsheet()`, and `form()`

Host adapters wrap `createSession` with ergonomic, atomic batch APIs.

### Multi-sheet `workbook()`

`workbook()` manages ordered sheets, named expressions (`defineName` / `getName`), cross-sheet 3D range spans (`['Q1'.A1:'Q3'.A1]`), and explicit volatile recalculation (`recalculateVolatile()`):

```ts
import { Effect } from "effect";
import { number, workbook } from "effect-formula";

let now = Date.UTC(2026, 0, 1);

const wb = await Effect.runPromise(
  workbook(
    {
      Q1: { A1: number(100) },
      Q2: { A1: number(150) },
      Q3: { A1: number(200) },
      Summary: {
        A1: { formula: "=SUM(['Q1'.A1:'Q3'.A1])" },
        A2: { formula: "=A1*TAX_RATE" },
        A3: { formula: "=TODAY()" },
      },
    },
    { dateEpoch: "1970-01-01", clock: () => new Date(now) },
  ),
);

await Effect.runPromise(wb.defineName("TAX_RATE", number(0.1)));
await Effect.runPromise(wb.get("Summary", "A1")); // { _tag: "Number", value: 450 }
await Effect.runPromise(wb.get("Summary", "A2")); // { _tag: "Number", value: 45 }

// Advance the clock and recalculate volatile formulas (NOW, TODAY, RAND, RANDBETWEEN)
now = Date.UTC(2026, 0, 2);
const tick = await Effect.runPromise(wb.recalculateVolatile());
tick.changed.get("Summary")?.get("A3"); // { _tag: "Number", value: 20455 }
```

### `spreadsheet()` and `form()`

Use `spreadsheet()` for single-sheet A1 grids (with `defineName` support) and `form(fields)` for declared, case-sensitive form fields (unknown fields evaluate to `#REF!`):

```ts
import { Effect } from "effect";
import { form, number, spreadsheet } from "effect-formula";

const sheet = await Effect.runPromise(spreadsheet());
await Effect.runPromise(sheet.set({ A1: number(2), B1: { formula: "=A1*3" } }));
await Effect.runPromise(sheet.get("B1")); // { _tag: "Number", value: 6 }

const builder = await Effect.runPromise(form(["price", "quantity", "total"]));
await Effect.runPromise(
  builder.set({
    price: number(12),
    quantity: number(3),
    total: { formula: "=[price]*[quantity]" },
  }),
);
await Effect.runPromise(builder.get("total")); // { _tag: "Number", value: 36 }
```

Use `createWorkbook`, `createSpreadsheet`, or `createForm` with `configureFunctions` to register custom Effect functions, override built-ins, or remove functions (removed names evaluate to `#NAME?`):

```ts
import { Effect } from "effect";
import { configureFunctions, createSpreadsheet, number } from "effect-formula";

const profile = configureFunctions({
  register: {
    TRIPLE: ([value]) => Effect.succeed(number(value?._tag === "Number" ? value.value * 3 : 0)),
  },
  signatures: {
    TRIPLE: { parameters: ["Number"], returns: "Number" },
  },
  remove: ["NOW", "TODAY"],
});

const sheet = await Effect.runPromise(createSpreadsheet().pipe(Effect.provide(profile)));
await Effect.runPromise(sheet.set({ A1: number(4), B1: { formula: "=TRIPLE(A1)" } }));
await Effect.runPromise(sheet.get("B1")); // { _tag: "Number", value: 12 }
```

---

## Schema-backed `typedFormula` builder & strict checker

`typedFormula` pairs `effect/Schema` field/cell declarations with Schema-validated Effect custom functions (`defineFormulaFunction`). Both the type-safe builder (`f.if`, `f.multiply`, `f.call`) and `f.parse` produce the exact same AST, while `f.check` enforces strict type compatibility with UTF-16 source spans and `f.evaluate` / `f.createSession` preserve custom functions' Effect error and requirement channels:

```ts
import { Effect, Schema } from "effect";
import { defineFormulaFunction, memory, typedFormula } from "effect-formula";

const triple = defineFormulaFunction(
  "TRIPLE",
  [Schema.Number] as const,
  Schema.Number,
  ([value]) => Effect.succeed(value * 3),
);

const f = typedFormula(
  { price: Schema.Number, quantity: Schema.Number, discounted: Schema.Boolean },
  [triple],
);

const product = f.multiply(f.ref("price"), f.ref("quantity"));
const built = f.if(f.ref("discounted"), f.call(triple, product), product);

const entered = f.parse("=IF([discounted];TRIPLE([price]*[quantity]);[price]*[quantity])");
const checked = f.check(entered, Schema.Number);
// checked.passed === true

const inputs = await Effect.runPromise(
  f.decodeInputs({ price: 12, quantity: 3, discounted: true }),
);
const value = await Effect.runPromise(f.evaluate(built.ast).pipe(Effect.provide(memory(inputs))));
// { _tag: "Number", value: 108 }
```

---

## Async sessions (`cancellation: "supersede"`) & static analysis

### Superseding stale async updates

`createSession` defaults to `cancellation: "queue"` (serializing updates in arrival order). Pass `{ cancellation: "supersede" }` when using async reference resolvers or async custom functions so a newer update interrupts any slower in-flight update:

```ts
import { Deferred, Effect, Exit, Fiber, Layer } from "effect";
import { createSession, emptyFunctions, number, ReferenceResolver } from "effect-formula";

const started = await Effect.runPromise(Deferred.make<void>());
const gate = await Effect.runPromise(Deferred.make<void>());

const resolver = Layer.succeed(ReferenceResolver, {
  get: (key: string) =>
    key === "cell:Z1"
      ? Deferred.succeed(started, undefined).pipe(
          Effect.zipRight(Deferred.await(gate)),
          Effect.as(number(1)),
        )
      : Effect.succeed(number(42)),
});

const session = await Effect.runPromise(
  createSession({ cancellation: "supersede" }).pipe(
    Effect.provide(Layer.merge(resolver, emptyFunctions)),
  ),
);

const stale = Effect.runFork(
  session.update([{ _tag: "Formula", key: "cell:A1", formula: "=Z1+1" }]),
);
await Effect.runPromise(Deferred.await(started));

// Arriving update interrupts the in-flight slow update
const latest = await Effect.runPromise(
  session.update([{ _tag: "Formula", key: "cell:A1", formula: "=B1+1" }]),
);
const staleExit = await Effect.runPromise(Fiber.await(stale));
// Exit.isInterrupted(staleExit) === true
// latest.changed.get("cell:A1") === { _tag: "Number", value: 43 }
```

### Static input extraction, type analysis, and graph analysis

Inspect formula dependencies, generate `effect/Schema` input validators, infer possible result categories with UTF-16 diagnostics (`analyzeFormulaTypes`), and propagate types across multi-formula graphs with static cycle detection (`analyzeFormulaGraph`):

```ts
import { Effect, Schema } from "effect";
import {
  analyzeFormulaGraph,
  analyzeFormulaTypes,
  formulaInputSchema,
  formulaInputs,
  parse,
  parseSync,
} from "effect-formula";

const ast = await Effect.runPromise(parse("=[price]*[quantity]", { captureSpans: true }));
const inputs = await Effect.runPromise(formulaInputs(ast));
// ["field:price", "field:quantity"]

const inputSchema = await Effect.runPromise(
  formulaInputSchema(ast, {
    "field:price": Schema.Number,
    "field:quantity": Schema.Number,
  }),
);
await Effect.runPromise(
  Schema.decodeUnknown(inputSchema)({ "field:price": 12, "field:quantity": 3 }),
);

const typed = await Effect.runPromise(
  analyzeFormulaTypes(ast, { "field:price": "Number", "field:quantity": "Number" }),
);
// { types: ["Number"], diagnostics: [] }

const graph = await Effect.runPromise(
  analyzeFormulaGraph(
    new Map([
      ["field:subtotal", parseSync("=[price]*[quantity]", { captureSpans: true })],
      ["field:total", parseSync("=[subtotal]+[tax]", { captureSpans: true })],
    ]),
    { "field:price": "Number", "field:quantity": "Number", "field:tax": "Number" },
  ),
);
// graph.formulas.get("field:total")?.types -> ["Number"]
// graph.cycles -> []
```

---

## Architecture

```text
formula text -> dialect/parser -> typed AST -> evaluator -> tagged Value
                                     |              |
                           static analysis    Effect services
                        (inputs, types, graph) (ReferenceResolver, FunctionRegistry)
                                     |
                              FormulaSession -> workbook() / spreadsheet() / form()
```

---

## Standards & conformance

[OpenFormula (ODF 1.4 Part 4)](https://docs.oasis-open.org/office/OpenDocument/os/v1.4-os.html) is the primary public specification for syntax, conversions, operators, and functions.

- **ODF 1.4 Small Group**: **135/141** obligations `verified`, **6** `sampled`, **0** failing, **0** missing (`conformance/audits.json`). Every listed Small Group function, operator, syntax, conversion, and limit entry has passing executable coverage. Full Small Group conformance is not claimed until the remaining 6 host/edge-gated obligations complete audit.
- **ODF 1.4 Medium Group & modern functions**: 80 Medium & modern functions are wired end-to-end across `Engine`, `TypeAnalysis`, and `TypedFormula` — including `XLOOKUP`, `IFS`, `SWITCH`, `IFNA`, `XOR`, `SUMIFS`, `COUNTIFS`, `AVERAGEIFS`, `MAXIFS`, `MINIFS`, `ROUNDUP`, `ROUNDDOWN`, `FLOOR`, `CEILING`, `SIGN`, `MEDIAN`, `PERCENTILE`, `EDATE`, `EOMONTH`, `DAYS`, `WORKDAY`, `NETWORKDAYS`, `CONCATENATE`, `SEARCH`, `TEXT`, `ADDRESS`, `ROW`, `COLUMN`, `INDIRECT`, and `OFFSET` (`test/medium-modules.test.ts`, `test/medium-integration.test.ts`).
- **Effect-native observability, tracing, streams & formatting**: `FormulaSession`, `SpreadsheetHost`, `FormHost`, and `WorkbookHost` expose a reactive `changes` `Stream` backed by Effect `PubSub` and emit tracing spans (`effect-formula.session.update`, `effect-formula.session.recalculateVolatile`); `evaluateWithTrace` / `evaluateFormulaWithTrace` and `formatTrace` produce step-by-step evaluation trace trees for debugging; `formatFormula(ast, { dialect })` pretty-prints and translates ASTs between OpenFormula and Excel dialects.
- **Named-expression engine & HyperFormula compatibility**: `createNamedEngine` and one-shot `evaluateNamed` / `evaluateNamedPlain` provide an ergonomic Effect-first adapter for dotted/mixed-case named expressions with pluggable `convertValue` (including `numericStringConvertValue`) and `bindMissing` policies; pass `{ compatibility: "hyperformula" }` to treat `name:` references as direct values in numeric aggregates (validated against 201 production formula parity checks in [COMPATIBILITY.md](COMPATIBILITY.md)).
- **Structural sheet edits & copy shifting**: `SpreadsheetHost` and `WorkbookHost` support atomic `insertRows`, `deleteRows`, `insertColumns`, and `deleteColumns` with automatic formula reference rewriting (`rewriteAst`, `rewriteFormula`) across local, cross-sheet, and named formulas, plus `$`-aware copy-paste shifting (`shiftFormulaCopy`).
- **Excel dialect**: pass `{ dialect: "excel" }` for comma-separated arguments. Full Excel compatibility is not claimed.

See [SPEC.md](SPEC.md), [COMPATIBILITY.md](COMPATIBILITY.md), [PLAN.md](PLAN.md), and [conformance/README.md](conformance/README.md) for full details.

---

## Commands

```bash
pnpm install             # Install dependencies (Node 22+)
pnpm check               # Typecheck, run full Vitest suite, oxlint, oxfmt check, and build
pnpm conformance:report  # Print ODF 1.4 Small Group verification coverage
pnpm bench               # Run large-range, fan-out, and incremental update benchmarks
```

---

## License

[MIT](LICENSE)
