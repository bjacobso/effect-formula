# Changelog

## 0.2.1

### Patch Changes

- 985354b: In `compatibility: "hyperformula"` mode, coerce empty text `""` to `0` in numeric conversions (`SUM`, `PRODUCT`, arithmetic) and to `FALSE` in boolean conversions (`NOT`, `IF`, `AND`, `OR`, `XOR`, `IFS`), while preserving empty text as `Text` (not `Blank`) and keeping default OpenFormula mode strict.

## 0.2.0

### Minor Changes

- 34c0409: Add composable, tree-shakeable function packs (`effect-formula/functions/*`) and a zero-pack core entrypoint (`effect-formula/core`) with explicit subpath exports in `package.json`, allowing consumers to bundle only the formula function domains they need.
- 062ef8a: Upgrade to Effect v4 (`effect@^4.2.0`) and latest toolchain dependencies (`typescript@7.0.2`, `vitest@5.1.2`, `oxlint@1.96.0`, `oxfmt@0.81.0`, `@types/node@^24.10.0`). Migrates internal services, results, schemas, semaphores, and tests to Effect v4 APIs.

## 0.1.1

### Patch Changes

- cb8c423: Add npm package badges to README and configure npm Trusted Publishing (OIDC) with Changesets.

## 0.1.0

Initial public release of `effect-formula`, an independent, clean-room MIT-licensed Effect-native formula engine.

### Highlights

- **Core parser & evaluator**: OpenFormula and Excel dialects, opt-in UTF-16 source spans, 3D cross-sheet range spans, named expressions, intersection (`!`), and `formatFormula` AST dialect pretty-printer.
- **Built-in functions**: 110 ODF 1.4 Small Group functions (135/141 Small Group obligations audited & verified) + 80 ODF 1.4 Medium Group and modern functions (`XLOOKUP`, `IFS`, `SWITCH`, `IFNA`, `XOR`, `SUMIFS`, `COUNTIFS`, `AVERAGEIFS`, `MAXIFS`, `MINIFS`, `SEARCH`, `TEXT`, `EDATE`, `EOMONTH`, `DATEDIF`, `NETWORKDAYS`, `MEDIAN`, `PERCENTILE`, `ADDRESS`, `INDIRECT`, `OFFSET`, and more).
- **Effect-native sessions & hosts**: Incremental recalculation with cycle detection (`#CYCLE!`), `"queue"` and `"supersede"` async cancellation policies, volatile recalculation, reactive `changes` `Stream`, OpenTelemetry tracing spans, `spreadsheet()`, `workbook()`, `form()`, and `createNamedEngine()` / `evaluateNamed()`.
- **Static typing & debugging**: Schema-backed `typedFormula` builder & strict checker, `analyzeFormulaTypes` / `analyzeFormulaGraph` (Tarjan SCC), `evaluateWithTrace` / `formatTrace`, and structural AST/sheet rewriting (`insertRows`, `deleteRows`, `insertColumns`, `deleteColumns`, `renameNamedReference`, `shiftFormulaCopy`).
- **HyperFormula compatibility mode**: Opt-in `{ compatibility: "hyperformula" }` mode validated against 201 production formula parity checks.
