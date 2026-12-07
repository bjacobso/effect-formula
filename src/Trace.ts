import { Effect, Option, Result } from "effect";
import { parseAddress } from "./Address.js";
import {
  type EvalOptions,
  EvaluationFailure,
  FunctionRegistry,
  type FunctionRegistryService,
  ReferenceResolver,
  type ReferenceResolverService,
  type ResolutionFailure,
  evaluateWithServices,
  isNamedValue,
  rangeKeys,
  referenceKeys,
} from "./Engine.js";
import { formatFormula } from "./Formatter.js";
import { matchesSwitchValue, resolveXlookup } from "./MediumLookup.js";
import { type Ast, type ParseError, type ParseOptions, type SourceSpan, parse } from "./Parser.js";
import type { FormulaErrorCode, Scalar, Value } from "./Value.js";
import {
  blank,
  bool,
  entries,
  error,
  isError,
  number,
  scalar,
  toBoolean,
  toNumber,
  toText,
} from "./Value.js";

/** Diagnostic trace tree node produced during step-by-step formula evaluation. */
export interface EvaluationTrace {
  readonly kind: Ast["_tag"];
  readonly expression: string;
  readonly value: Value;
  readonly span?: SourceSpan;
  readonly referenceKey?: string;
  readonly functionName?: string;
  readonly children: ReadonlyArray<EvaluationTrace>;
}

/** Combined result of formula evaluation and its step-by-step trace tree. */
export interface TraceResult {
  readonly value: Value;
  readonly trace: EvaluationTrace;
}

const emptyRegistryService: FunctionRegistryService<never, never> = {
  functions: new Map(),
};

const emptyResolverService: ReferenceResolverService<never, never> = {
  get: () => Effect.succeed(error("#REF!")),
};

function resolveReferenceKeys(
  node: Ast,
  max = 10000,
  grid?: EvalOptions["grid"],
  sheetOrder?: ReadonlyArray<string>,
): Result.Result<readonly (readonly string[])[], FormulaErrorCode> {
  if (node._tag === "Reference") {
    return Option.isSome(parseAddress(node.key)) && node.key.startsWith("cell:")
      ? Result.succeed([[node.key]])
      : Result.fail("#VALUE!");
  }
  if (node._tag === "Range") {
    const keys = rangeKeys(node.start, node.end, max, grid, sheetOrder);
    return Option.isSome(keys) ? Result.succeed(keys.value) : Result.fail("#REF!");
  }
  if (node._tag === "Binary" && node.operator === "!") {
    const left = resolveReferenceKeys(node.left, max, grid, sheetOrder);
    if (Result.isFailure(left)) return left;
    const right = resolveReferenceKeys(node.right, max, grid, sheetOrder);
    if (Result.isFailure(right)) return right;
    const rightKeys = new Set(right.success.flat());
    const common = left.success
      .map((row) => row.filter((key) => rightKeys.has(key)))
      .filter((row) => row.length > 0);
    return common.length > 0 ? Result.succeed(common) : Result.fail("#NULL!");
  }
  return Result.fail("#VALUE!");
}

function makeResult(
  node: Ast,
  value: Value,
  children: ReadonlyArray<EvaluationTrace>,
): TraceResult {
  const trace: EvaluationTrace = {
    kind: node._tag,
    expression: formatFormula(node, { leadingEquals: false }),
    value,
    ...(node.span !== undefined ? { span: node.span } : {}),
    ...(node._tag === "Reference" ? { referenceKey: node.key } : {}),
    ...(node._tag === "Call" ? { functionName: node.name } : {}),
    children,
  };
  return { value, trace };
}

function delegateOptions(options: EvalOptions, minSteps = 100000): EvalOptions {
  return {
    ...options,
    maxSteps: Math.max(options.maxSteps ?? 100000, minSteps),
  };
}

/** Evaluate a parsed AST and capture a step-by-step evaluation trace tree. */
export function evaluateWithTrace(
  ast: Ast,
  options: EvalOptions = {},
): Effect.Effect<
  TraceResult,
  ResolutionFailure | EvaluationFailure,
  ReferenceResolver | FunctionRegistry
> {
  return Effect.flatMap(FunctionRegistry, (registry) =>
    evaluateWithTraceRegistry(ast, registry, options),
  );
}

/** Evaluate with trace using an explicit registry, preserving custom function errors and requirements. */
export function evaluateWithTraceRegistry<E, R>(
  ast: Ast,
  registry: FunctionRegistryService<E, R>,
  options: EvalOptions = {},
): Effect.Effect<TraceResult, ResolutionFailure | EvaluationFailure | E, ReferenceResolver | R> {
  return Effect.flatMap(ReferenceResolver, (resolver) =>
    evaluateWithTraceServices(ast, registry, resolver, options),
  );
}

/** Evaluate with trace using explicit registry and resolver services. */
export function evaluateWithTraceServices<E, R, ER, RR>(
  ast: Ast,
  registry: FunctionRegistryService<E, R>,
  resolver: ReferenceResolverService<ER, RR>,
  options: EvalOptions = {},
): Effect.Effect<TraceResult, EvaluationFailure | E | ER, R | RR> {
  return Effect.gen(function* () {
    let steps = 0;

    const visit = (node: Ast): Effect.Effect<TraceResult, EvaluationFailure | E | ER, R | RR> =>
      Effect.gen(function* () {
        if (++steps > (options.maxSteps ?? 100000)) {
          return yield* Effect.fail(
            new EvaluationFailure({ message: "Evaluation step limit exceeded" }),
          );
        }

        switch (node._tag) {
          case "Missing":
            return makeResult(node, blank, []);

          case "Literal":
            return makeResult(node, node.value, []);

          case "Reference": {
            const value = yield* resolver.get(node.key);
            return makeResult(node, value, []);
          }

          case "Range": {
            const value = yield* evaluateWithServices(
              node,
              emptyRegistryService,
              resolver,
              delegateOptions(options),
            );
            return makeResult(node, value, []);
          }

          case "Unary": {
            const inner = yield* visit(node.value);
            if (node.operator === "+") {
              return makeResult(node, inner.value, [inner.trace]);
            }
            const num = toNumber(scalar(inner.value), options.compatibility);
            const value = isError(num)
              ? num
              : number(node.operator === "-" ? -num.value : num.value / 100);
            return makeResult(node, value, [inner.trace]);
          }

          case "Binary": {
            if (node.operator === "!") {
              const value = yield* evaluateWithServices(
                node,
                emptyRegistryService,
                resolver,
                delegateOptions(options),
              );
              return makeResult(node, value, []);
            }
            const left = yield* visit(node.left);
            const right = yield* visit(node.right);
            const value = yield* evaluateWithServices(
              {
                _tag: "Binary",
                operator: node.operator,
                left: { _tag: "Literal", value: scalar(left.value) },
                right: { _tag: "Literal", value: scalar(right.value) },
              },
              emptyRegistryService,
              emptyResolverService,
              delegateOptions(options),
            );
            return makeResult(node, value, [left.trace, right.trace]);
          }

          case "Call": {
            const name = node.name;
            if (registry.disabled?.has(name)) {
              return makeResult(node, error("#NAME?"), []);
            }

            const custom = Option.fromNullishOr(registry.functions.get(name));
            if (Option.isSome(custom)) {
              const args: Value[] = [];
              const children: EvaluationTrace[] = [];
              for (const arg of node.args) {
                const res = yield* visit(arg);
                args.push(res.value);
                children.push(res.trace);
              }
              const value = yield* custom.value(args);
              return makeResult(node, value, children);
            }

            if (name === "COUNTIF" || name === "SUMIF" || name === "AVERAGEIF") {
              if (node.args.length < 2 || node.args.length > (name === "COUNTIF" ? 2 : 3)) {
                return makeResult(node, error("#VALUE!"), []);
              }
              const source = node.args[0]!;
              if (source._tag !== "Reference" && source._tag !== "Range") {
                return makeResult(node, error("#VALUE!"), []);
              }
              const sourceKeys = referenceKeys(
                source,
                options.maxRangeCells ?? 10000,
                options.grid,
                options.sheetOrder,
              );
              if (Option.isNone(sourceKeys) || !sourceKeys.value[0]?.length) {
                return makeResult(node, error("#REF!"), []);
              }
              const criterionRes = yield* visit(node.args[1]!);
              const criterion = scalar(criterionRes.value);
              if (isError(criterion)) {
                return makeResult(node, criterion, [criterionRes.trace]);
              }
              const syntheticArgs: Ast[] = [source, { _tag: "Literal", value: criterion }];
              if (node.args[2]) syntheticArgs.push(node.args[2]);
              const value = yield* evaluateWithServices(
                { _tag: "Call", name, args: syntheticArgs },
                emptyRegistryService,
                resolver,
                delegateOptions(options),
              );
              return makeResult(node, value, [criterionRes.trace]);
            }

            if (name === "CHOOSE") {
              if (node.args.length < 2) {
                return makeResult(node, error("#VALUE!"), []);
              }
              const indexRes = yield* visit(node.args[0]!);
              const children: EvaluationTrace[] = [indexRes.trace];
              const index = toNumber(scalar(indexRes.value), options.compatibility);
              if (isError(index)) {
                return makeResult(node, index, children);
              }
              const selected = Math.trunc(index.value);
              if (selected < 1 || selected >= node.args.length) {
                return makeResult(node, error("#VALUE!"), children);
              }
              const branchRes = yield* visit(node.args[selected]!);
              children.push(branchRes.trace);
              return makeResult(node, branchRes.value, children);
            }

            if (name === "IF") {
              if (node.args.length < 1 || node.args.length > 3) {
                return makeResult(node, error("#VALUE!"), []);
              }
              const condRes = yield* visit(node.args[0]!);
              const children: EvaluationTrace[] = [condRes.trace];
              const condition = toBoolean(scalar(condRes.value), options.compatibility);
              if (isError(condition)) {
                return makeResult(node, condition, children);
              }
              if (node.args.length === 1) {
                return makeResult(node, condition, children);
              }
              if (condition.value) {
                if (node.args[1]?._tag === "Missing") {
                  return makeResult(node, number(0), children);
                }
                const branchRes = yield* visit(node.args[1]!);
                children.push(branchRes.trace);
                return makeResult(node, branchRes.value, children);
              }
              if (node.args[2]) {
                if (node.args[2]._tag === "Missing") {
                  return makeResult(node, number(0), children);
                }
                const branchRes = yield* visit(node.args[2]);
                children.push(branchRes.trace);
                return makeResult(node, branchRes.value, children);
              }
              return makeResult(node, bool(false), children);
            }

            if (name === "IFERROR") {
              if (node.args.length !== 2) {
                return makeResult(node, error("#VALUE!"), []);
              }
              const firstRes = yield* visit(node.args[0]!);
              const children: EvaluationTrace[] = [firstRes.trace];
              if (isError(firstRes.value)) {
                const fallbackRes = yield* visit(node.args[1]!);
                children.push(fallbackRes.trace);
                return makeResult(node, fallbackRes.value, children);
              }
              return makeResult(node, firstRes.value, children);
            }

            if (name === "IFNA") {
              if (node.args.length !== 2) {
                return makeResult(node, error("#VALUE!"), []);
              }
              const firstRes = yield* visit(node.args[0]!);
              const children: EvaluationTrace[] = [firstRes.trace];
              if (isError(firstRes.value) && firstRes.value.code === "#N/A") {
                const fallbackRes = yield* visit(node.args[1]!);
                children.push(fallbackRes.trace);
                return makeResult(node, fallbackRes.value, children);
              }
              return makeResult(node, firstRes.value, children);
            }

            if (name === "IFS") {
              if (node.args.length < 2 || node.args.length % 2 !== 0) {
                return makeResult(node, error("#VALUE!"), []);
              }
              const children: EvaluationTrace[] = [];
              for (let i = 0; i < node.args.length; i += 2) {
                const condRes = yield* visit(node.args[i]!);
                children.push(condRes.trace);
                const condition = toBoolean(scalar(condRes.value), options.compatibility);
                if (isError(condition)) {
                  return makeResult(node, condition, children);
                }
                if (condition.value) {
                  const branch = node.args[i + 1]!;
                  if (branch._tag === "Missing") {
                    return makeResult(node, number(0), children);
                  }
                  const branchRes = yield* visit(branch);
                  children.push(branchRes.trace);
                  return makeResult(node, branchRes.value, children);
                }
              }
              return makeResult(node, error("#N/A"), children);
            }

            if (name === "SWITCH") {
              if (node.args.length < 3) {
                return makeResult(node, error("#VALUE!"), []);
              }
              const exprRes = yield* visit(node.args[0]!);
              const children: EvaluationTrace[] = [exprRes.trace];
              const expr = scalar(exprRes.value);
              if (isError(expr)) {
                return makeResult(node, expr, children);
              }
              const pairEnd = node.args.length - ((node.args.length - 1) % 2);
              for (let i = 1; i < pairEnd; i += 2) {
                const candRes = yield* visit(node.args[i]!);
                children.push(candRes.trace);
                const candidate = scalar(candRes.value);
                if (isError(candidate)) {
                  return makeResult(node, candidate, children);
                }
                if (matchesSwitchValue(expr, candidate)) {
                  const branch = node.args[i + 1]!;
                  if (branch._tag === "Missing") {
                    return makeResult(node, number(0), children);
                  }
                  const branchRes = yield* visit(branch);
                  children.push(branchRes.trace);
                  return makeResult(node, branchRes.value, children);
                }
              }
              if (pairEnd < node.args.length) {
                const fallback = node.args[pairEnd]!;
                if (fallback._tag === "Missing") {
                  return makeResult(node, number(0), children);
                }
                const fallbackRes = yield* visit(fallback);
                children.push(fallbackRes.trace);
                return makeResult(node, fallbackRes.value, children);
              }
              return makeResult(node, error("#N/A"), children);
            }

            if (name === "XOR") {
              if (!node.args.length) {
                return makeResult(node, error("#VALUE!"), []);
              }
              const children: EvaluationTrace[] = [];
              let trueCount = 0;
              let seen = false;
              for (const arg of node.args) {
                const evaluated = yield* visit(arg);
                children.push(evaluated.trace);
                for (const entry of entries(evaluated.value)) {
                  if (
                    evaluated.value._tag === "Range" &&
                    entry._tag !== "Number" &&
                    entry._tag !== "Boolean" &&
                    !isError(entry)
                  ) {
                    continue;
                  }
                  const value = toBoolean(entry, options.compatibility);
                  if (isError(value)) {
                    return makeResult(node, value, children);
                  }
                  seen = true;
                  if (value.value) trueCount++;
                }
              }
              return makeResult(
                node,
                seen ? bool(trueCount % 2 === 1) : error("#VALUE!"),
                children,
              );
            }

            if (name === "XLOOKUP") {
              if (node.args.length < 3 || node.args.length > 6) {
                return makeResult(node, error("#VALUE!"), []);
              }
              const children: EvaluationTrace[] = [];
              const lookupVal = yield* visit(node.args[0]!);
              children.push(lookupVal.trace);
              const lookupArr = yield* visit(node.args[1]!);
              children.push(lookupArr.trace);
              const returnArr = yield* visit(node.args[2]!);
              children.push(returnArr.trace);
              let matchMode: Value | undefined;
              if (node.args[4] && node.args[4]._tag !== "Missing") {
                const res = yield* visit(node.args[4]);
                children.push(res.trace);
                matchMode = res.value;
              }
              let searchMode: Value | undefined;
              if (node.args[5] && node.args[5]._tag !== "Missing") {
                const res = yield* visit(node.args[5]);
                children.push(res.trace);
                searchMode = res.value;
              }
              const resolved = resolveXlookup(
                lookupVal.value,
                lookupArr.value,
                returnArr.value,
                matchMode,
                searchMode,
              );
              if (resolved._tag === "Value") {
                return makeResult(node, resolved.value, children);
              }
              if (node.args[3] && node.args[3]._tag !== "Missing") {
                const fallbackRes = yield* visit(node.args[3]);
                children.push(fallbackRes.trace);
                return makeResult(node, fallbackRes.value, children);
              }
              return makeResult(node, error("#N/A"), children);
            }

            if (name === "ROW" || name === "COLUMN") {
              const value = yield* evaluateWithServices(
                node,
                emptyRegistryService,
                resolver,
                delegateOptions(options),
              );
              return makeResult(node, value, []);
            }

            if (name === "INDIRECT") {
              if (node.args.length < 1 || node.args.length > 2) {
                return makeResult(node, error("#VALUE!"), []);
              }
              const refRes = yield* visit(node.args[0]!);
              const children: EvaluationTrace[] = [refRes.trace];
              const refText = toText(scalar(refRes.value));
              if (isError(refText)) {
                return makeResult(node, refText, children);
              }
              const syntheticArgs: Ast[] = [{ _tag: "Literal", value: refText }];
              if (node.args[1] && node.args[1]._tag !== "Missing") {
                const a1Res = yield* visit(node.args[1]);
                children.push(a1Res.trace);
                const a1Arg = toBoolean(scalar(a1Res.value));
                if (isError(a1Arg)) {
                  return makeResult(node, a1Arg, children);
                }
                syntheticArgs.push({ _tag: "Literal", value: a1Arg });
              }
              const value = yield* evaluateWithServices(
                { _tag: "Call", name, args: syntheticArgs },
                emptyRegistryService,
                resolver,
                delegateOptions(options),
              );
              return makeResult(node, value, children);
            }

            if (name === "OFFSET") {
              if (node.args.length < 3 || node.args.length > 5) {
                return makeResult(node, error("#VALUE!"), []);
              }
              const baseKeys = resolveReferenceKeys(
                node.args[0]!,
                options.maxRangeCells ?? 10000,
                options.grid,
                options.sheetOrder,
              );
              if (Result.isFailure(baseKeys)) {
                return makeResult(node, error(baseKeys.failure), []);
              }
              const topLeftKey = baseKeys.success[0]?.[0];
              if (!topLeftKey) {
                return makeResult(node, error("#REF!"), []);
              }
              const topLeft = parseAddress(topLeftKey);
              if (Option.isNone(topLeft) || topLeft.value.kind !== "cell") {
                return makeResult(node, error("#REF!"), []);
              }
              const rowRes = yield* visit(node.args[1]!);
              const colRes = yield* visit(node.args[2]!);
              const children: EvaluationTrace[] = [rowRes.trace, colRes.trace];
              const rowOffsetArg = toNumber(scalar(rowRes.value));
              const colOffsetArg = toNumber(scalar(colRes.value));
              if (isError(rowOffsetArg)) {
                return makeResult(node, rowOffsetArg, children);
              }
              if (isError(colOffsetArg)) {
                return makeResult(node, colOffsetArg, children);
              }
              const syntheticArgs: Ast[] = [
                node.args[0]!,
                { _tag: "Literal", value: rowOffsetArg },
                { _tag: "Literal", value: colOffsetArg },
              ];
              if (node.args[3]) {
                if (node.args[3]._tag === "Missing") {
                  syntheticArgs.push({ _tag: "Missing" });
                } else {
                  const heightRes = yield* visit(node.args[3]);
                  children.push(heightRes.trace);
                  const heightArg = toNumber(scalar(heightRes.value));
                  if (isError(heightArg)) {
                    return makeResult(node, heightArg, children);
                  }
                  syntheticArgs.push({ _tag: "Literal", value: heightArg });
                }
              }
              if (node.args[4]) {
                if (node.args[4]._tag === "Missing") {
                  syntheticArgs.push({ _tag: "Missing" });
                } else {
                  const widthRes = yield* visit(node.args[4]);
                  children.push(widthRes.trace);
                  const widthArg = toNumber(scalar(widthRes.value));
                  if (isError(widthArg)) {
                    return makeResult(node, widthArg, children);
                  }
                  syntheticArgs.push({ _tag: "Literal", value: widthArg });
                }
              }
              const value = yield* evaluateWithServices(
                { _tag: "Call", name, args: syntheticArgs },
                emptyRegistryService,
                resolver,
                delegateOptions(options),
              );
              return makeResult(node, value, children);
            }

            if (name === "AND" || name === "OR") {
              if (!node.args.length) {
                return makeResult(node, error("#VALUE!"), []);
              }
              const children: EvaluationTrace[] = [];
              let result = name === "AND";
              let seen = false;
              for (const arg of node.args) {
                const evaluated = yield* visit(arg);
                children.push(evaluated.trace);
                for (const entry of entries(evaluated.value)) {
                  if (
                    evaluated.value._tag === "Range" &&
                    entry._tag !== "Number" &&
                    !isError(entry)
                  ) {
                    continue;
                  }
                  const value = toBoolean(entry, options.compatibility);
                  if (isError(value)) {
                    return makeResult(node, value, children);
                  }
                  seen = true;
                  result = name === "AND" ? result && value.value : result || value.value;
                }
              }
              return makeResult(node, seen ? bool(result) : error("#VALUE!"), children);
            }

            if (name === "ROWS" || name === "COLUMNS") {
              if (node.args.length !== 1) {
                return makeResult(node, error("#VALUE!"), []);
              }
              const target = node.args[0]!;
              const evaluated = yield* visit(target);
              const children: EvaluationTrace[] = [evaluated.trace];
              if (target._tag === "Binary" && target.operator === "!") {
                const intersected = resolveReferenceKeys(
                  target,
                  options.maxRangeCells ?? 10000,
                  options.grid,
                  options.sheetOrder,
                );
                if (Result.isFailure(intersected)) {
                  return makeResult(node, error(intersected.failure), children);
                }
                return makeResult(
                  node,
                  number(
                    name === "ROWS"
                      ? intersected.success.length
                      : (intersected.success[0]?.length ?? 0),
                  ),
                  children,
                );
              }
              if (evaluated.value._tag === "Range") {
                return makeResult(
                  node,
                  number(
                    name === "ROWS"
                      ? evaluated.value.rows.length
                      : (evaluated.value.rows[0]?.length ?? 0),
                  ),
                  children,
                );
              }
              if (
                target._tag === "Reference" &&
                (target.key.startsWith("cell:") || target.key.startsWith("field:"))
              ) {
                return makeResult(node, number(1), children);
              }
              if (isError(evaluated.value)) {
                return makeResult(node, evaluated.value, children);
              }
              return makeResult(node, number(1), children);
            }

            if (name === "NOT") {
              if (node.args.length !== 1) {
                return makeResult(node, error("#VALUE!"), []);
              }
              const argRes = yield* visit(node.args[0]!);
              const value = toBoolean(scalar(argRes.value), options.compatibility);
              return makeResult(node, isError(value) ? value : bool(!value.value), [argRes.trace]);
            }

            // Eager built-in functions: evaluate each argument once, capture traces,
            // then delegate final function execution to Engine.evaluateWithServices
            // with synthetic pre-evaluated arguments preserving reference-argument metadata.
            const children: EvaluationTrace[] = [];
            const syntheticArgs: Ast[] = [];
            const refValues = new Map<string, Value>();
            const rangeHelpers = new Map<string, () => Effect.Effect<Value, never, never>>();

            for (let i = 0; i < node.args.length; i++) {
              const arg = node.args[i]!;
              const argRes = yield* visit(arg);
              children.push(argRes.trace);
              const isRefArg =
                (arg._tag === "Reference" && !isNamedValue(arg, options.compatibility)) ||
                arg._tag === "Range" ||
                (arg._tag === "Binary" && arg.operator === "!");
              if (isRefArg) {
                const key = `field:__trace_${i}`;
                refValues.set(key, argRes.value);
                syntheticArgs.push({ _tag: "Reference", key });
              } else if (argRes.value._tag === "Range") {
                const helperName = `__TRACE_VAL_${i}`;
                const val = argRes.value;
                rangeHelpers.set(helperName, () => Effect.succeed(val));
                syntheticArgs.push({ _tag: "Call", name: helperName, args: [] });
              } else {
                syntheticArgs.push({ _tag: "Literal", value: argRes.value });
              }
            }

            const syntheticRegistry: FunctionRegistryService<never, never> = {
              functions: rangeHelpers,
            };
            const syntheticResolver: ReferenceResolverService<never, never> = {
              get: (key) => Effect.succeed(refValues.get(key) ?? error("#REF!")),
            };
            const value = yield* evaluateWithServices(
              { _tag: "Call", name, args: syntheticArgs },
              syntheticRegistry,
              syntheticResolver,
              delegateOptions(options, node.args.length + 10),
            );
            return makeResult(node, value, children);
          }
        }
      });

    return yield* visit(ast);
  });
}

/** Parse a formula string (with `captureSpans: true` by default) and evaluate it with a trace. */
export function evaluateFormulaWithTrace(
  formula: string,
  options: ParseOptions & EvalOptions = {},
): Effect.Effect<
  TraceResult,
  ParseError | ResolutionFailure | EvaluationFailure,
  ReferenceResolver | FunctionRegistry
> {
  return Effect.flatMap(
    parse(formula, { ...options, captureSpans: options.captureSpans ?? true }),
    (ast) => evaluateWithTrace(ast, options),
  );
}

function formatScalarValue(value: Scalar): string {
  switch (value._tag) {
    case "Blank":
      return "<blank>";
    case "Number":
      return Object.is(value.value, -0) ? "0" : String(value.value);
    case "Text":
      return JSON.stringify(value.value);
    case "Boolean":
      return value.value ? "TRUE" : "FALSE";
    case "Error":
      return value.code;
  }
}

function formatTraceValue(value: Value): string {
  if (value._tag !== "Range") return formatScalarValue(value);
  const rows = value.rows.length;
  const cols = value.rows[0]?.length ?? 0;
  const totalCells = rows * cols;
  if (totalCells <= 12) {
    const formattedRows = value.rows.map((row) => `[${row.map(formatScalarValue).join(", ")}]`);
    return `[${formattedRows.join(", ")}]`;
  }
  return `Range(${rows}x${cols})`;
}

/** Render an EvaluationTrace as a readable indented diagnostic tree. */
export function formatTrace(trace: EvaluationTrace, indent = 0): string {
  const prefix = "  ".repeat(indent);
  const expr = trace.expression || "<missing>";
  const val = formatTraceValue(trace.value);
  const spanSuffix = trace.span ? ` [${trace.span.start}..${trace.span.end}]` : "";
  const line = `${prefix}${expr} => ${val}${spanSuffix}`;
  if (trace.children.length === 0) return line;
  const childLines = trace.children.map((child) => formatTrace(child, indent + 1));
  return `${line}\n${childLines.join("\n")}`;
}
