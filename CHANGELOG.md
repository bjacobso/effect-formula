# Changelog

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
