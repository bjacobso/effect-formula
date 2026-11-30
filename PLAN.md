# Implementation plan

Status: in progress. The first executable slice is implemented; the checklist below records completed and remaining work.

## Phase 0 — lock the baseline

- [x] Add MIT `LICENSE`, package metadata, GitHub Actions CI, and executable README tests (`test/readme.test.ts`). Keep HyperFormula out of runtime and test dependencies unless a separate license decision explicitly allows it.
- [x] Pin Effect 3 and TypeScript/toolchain versions. Create the package, typecheck, test, and formatting commands.
- [x] Document current dialect and context-by-context coercion behavior in [SPEC.md](SPEC.md). Audit mixed-type comparisons and locale-dependent conversion before a compatibility claim.
- [x] Add [conformance/rules.json](conformance/rules.json), a machine-readable matrix keyed to [ODF 1.4 OpenFormula](https://docs.oasis-open.org/office/OpenDocument/os/v1.4-os.html) sections. The checked cases remain `partial` until each full section is audited.

**Exit:** a buildable package skeleton and a reviewed, testable first-slice contract.

## Phase 1 — one-shot evaluator

- [x] Define tagged formula values, formula errors, typed operational failures, schemas, and AST nodes.
- [x] Implement tokenizer and parser with error offsets, an explicit dialect option, and opt-in AST source spans.
- [x] Implement central conversions and operators, then the first functions from SPEC section 7.
- [x] Define Effect services for reference resolution and custom functions. Provide an in-memory resolver and spreadsheet/form adapters.
- [x] Expose parse and evaluate APIs with examples for a cell range and a form field.
- [x] Expose AST input extraction, host-supplied input schemas, and a first type analysis pass for operators and `IF`.
- [x] Add exact-arity function signature metadata for registered functions and an initial set of built-ins.
- [x] Include source spans in type diagnostics when parsing with `captureSpans`.
- [x] Analyze a graph of formulas in dependency order, propagating possible types and reporting static cycles.
- [x] Analyze lazy `IF`, `IFERROR`, and `CHOOSE` result categories, narrowing statically known selections.
- [x] Analyze numeric aggregate return categories using declared range cell types and NumberSequence conversion rules.
- [x] Expand audited function signatures so type diagnostics cover all ODF 1.4 Small Group built-in calls.

**Exit:** both examples run against the same core; table-driven tests cover precedence, coercion, blank/error behavior, ranges, and `IF` branch laziness. Unsupported syntax fails clearly.

## Phase 2 — recalculation session

- [x] Add stable dependency keys, formula/input registration, invalidation, batch updates, and changed-result delivery.
- [x] Detect cycles, serialize async updates, and support explicit cancellation policies (`"queue"` and `"supersede"`).
- [x] Exercise multi-step spreadsheet and form scenarios, including changed inputs and an async update race.

**Exit:** a host can update inputs and receive consistent affected results without rebuilding the whole engine. Tests prove cycle and revision behavior.

## Typed formula path

- [x] Build a typed AST for declared primitive fields, numeric operators, `IF`, and schema-backed custom functions.
- [x] Check parsed strings against the same declarations with located diagnostics and explicit complete or partial coverage.
- [x] Validate registered custom function arguments and results at runtime; cover builder mistakes with compile-time tests.
- [x] Check declared numeric ranges and selected built-ins; reject unimplemented operations with partial coverage.
- [x] Accept built ASTs in session updates and decode host inputs against declared schemas for one-shot evaluation.
- [x] Check formulas against their destination schemas and validate every input update in typed sessions.
- [x] Preserve custom function Effect error and requirement types through explicit evaluation and typed sessions.
- [x] Expand strict checker rules for logical/branching, math, text, info/counting, conditional aggregates, and lookup built-ins, plus ranges outside numeric aggregation and lazy evaluation behavior.

**Exit:** a built formula and equivalent parsed string share an AST and evaluator; strict checking passes only for fully covered, type-compatible expressions. Typed sessions enforce input and formula contracts on each update. Broader function coverage remains a separate gate.

## Phase 3 — compatibility expansion

- [x] Extract the ODF 1.4 Small, Medium, and Large group function lists and listed nonfunction requirements into an auditable inventory.
- [x] Add executable OpenFormula examples and a strict gate that remains red while requirements lack a full semantic audit.
- [x] Add a shared criterion matcher and `COUNTIF`, `SUMIF`, and `AVERAGEIF`; support host function profiles that register, override, and remove names.
- [x] Provide implementation paths and passing examples for all 110 listed Small Group functions and all 31 tracked nonfunction entries.
- [x] Advance ODF 5.8 reference syntax: sheet-qualified references, bounded whole-row/column ranges, and cross-sheet 3D range spans work (with `sheetOrder`); external IRI sources and subtable locators produce explicit `ParseError` diagnostics.
- [x] Audit `AND`/`OR`, `ROWS`/`COLUMNS` single-cell error refs, all 31 Small Group nonfunction obligations (operators, conversions, syntax, intersection `!`, named expressions, criteria), volatile recalculation (`recalculateVolatile`), and `CriterionOptions` (`exact`/`wildcard`/`regex`, `caseSensitive`, `wholeCell`): **135/141** Small Group obligations `verified` (`conformance/audits.json`).
- [ ] Audit remaining 6 sampled Small Group functions (`AVERAGEIF`, `COUNTIF`, `NOW`, `SUMIF`, `TODAY`, `VALUE`) before claiming full ODF 1.4 Small Group conformance.
- [x] Implement and wire 80 ODF Medium Group & modern functions (`MediumMath`, `MediumText`, `MediumDate`, `MediumStats`, `MediumLookup`) across `Engine`, `TypeAnalysis`, and `TypedFormula`, plus Effect-native reactive `changes` `Stream`, tracing spans, and `formatFormula` dialect formatter.
- [ ] Expand examples into boundary, error, type, reference, and locale cases for every required function and operator; review all general evaluator provisions.
- [ ] Audit each tracked requirement against the full normative section before moving it to `verified`.
- [x] Add `SEARCH` and an opt-in HyperFormula compatibility mode that passes the recorded production corpus.
- [x] Add an ergonomic named-expression / form-engine adapter (`createNamedEngine`, `evaluateNamed`, `evaluateNamedPlain`) with pluggable `convertValue` (including `numericStringConvertValue`) and `bindMissing` policies matching HyperFormula call sites.
- [x] Add step-by-step evaluation tracing (`evaluateWithTrace`, `evaluateFormulaWithTrace`, `formatTrace`) and structural sheet operations (`insertRows`, `deleteRows`, `insertColumns`, `deleteColumns`) with AST rewriting (`rewriteAst`, `rewriteFormula`) and `$`-aware copy shifting (`shiftFormulaCopy`).
- Fill the remaining unsupported matrix entries from product needs, prioritizing dates, lookup/reference functions, cross-sheet references, and locale or Excel dialect support based on actual consumers.
- Build independent fixtures from OpenFormula rules and run optional differential comparisons. Record mismatches with the rule, dialect, and chosen behavior.
- Audit the full ODF 1.4 Small Group requirements before making any conformance claim. Treat Medium and Large as separate later targets.
- [x] Add multi-sheet `workbook()` host adapter built on `createSession` and baseline benchmarks (`scripts/benchmark.mjs` / `pnpm bench`) for large ranges, dependency fan-out, and incremental update latency.

**Exit:** published support matrix, versioned compatibility notes, and benchmarks for the supported workloads.

## Release gates

- The README examples compile and run.
- Public API and behavior match SPEC or the SPEC is updated with an explicit decision.
- Every `supported` matrix entry has a semantic test; errors and async behavior have scenario tests.
- License, package metadata, and third-party notices are set before package publication.
