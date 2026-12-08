import { Context, Data, Effect, Layer, Option, Result } from "effect";
import {
  addressKey,
  columnLetters,
  type GridBounds,
  parseAddress,
  sameSheet,
  sheetSpan,
} from "./Address.js";
import type { CriterionMode, CriterionOptions } from "./Criterion.js";
import type {
  Compatibility,
  EvalOptions,
  FunctionPack,
  SpecialCallHelpers,
} from "./FunctionPack.js";
import type { FunctionSignature } from "./FunctionSignature.js";
import { numberSequence } from "./NumberSequence.js";
import type { Ast } from "./Parser.js";
import { average } from "./Statistics.js";
import type { FormulaErrorCode, Scalar, Value } from "./Value.js";
import {
  blank,
  bool,
  entries,
  error,
  isError,
  number,
  range,
  scalar,
  text,
  toBoolean,
  toNumber,
  toText,
} from "./Value.js";

export type { Compatibility, CriterionMode, CriterionOptions, EvalOptions, FunctionPack };

export class ResolutionFailure extends Data.TaggedError("ResolutionFailure")<{
  readonly key: string;
  readonly message: string;
}> {}
export class EvaluationFailure extends Data.TaggedError("EvaluationFailure")<{
  readonly message: string;
}> {}
export interface ReferenceResolverService<E = ResolutionFailure | EvaluationFailure, R = never> {
  readonly get: (key: string) => Effect.Effect<Value, E, R>;
}
export class ReferenceResolver extends Context.Service<
  ReferenceResolver,
  ReferenceResolverService
>()("effect-formula/ReferenceResolver") {}
export type CustomFunction<E = EvaluationFailure, R = never> = (
  args: readonly Value[],
) => Effect.Effect<Value, E, R>;
export interface FunctionRegistryService<E = EvaluationFailure, R = never> {
  readonly functions: ReadonlyMap<string, CustomFunction<E, R>>;
  readonly disabled?: ReadonlySet<string>;
  readonly signatures?: ReadonlyMap<string, FunctionSignature>;
  /** Additional composable function packs to enable. */
  readonly packs?: readonly FunctionPack[];
  /**
   * When true, only core language operators/control-flow, `functions`, and `packs` are available
   * (disables the default all-built-ins fallback in `evaluate`).
   */
  readonly explicitOnly?: boolean;
}
export class FunctionRegistry extends Context.Service<FunctionRegistry, FunctionRegistryService>()(
  "effect-formula/FunctionRegistry",
) {}
export const emptyFunctions = Layer.succeed(FunctionRegistry, { functions: new Map() });
export interface FunctionConfiguration {
  readonly register?: Readonly<Record<string, CustomFunction>>;
  readonly remove?: readonly string[];
  readonly signatures?: Readonly<Record<string, FunctionSignature>>;
  readonly packs?: readonly FunctionPack[];
  readonly explicitOnly?: boolean;
}
/** Create a function profile. Names are case-insensitive. */
export function configureFunctions(config: FunctionConfiguration = {}) {
  const signatures = new Map<string, FunctionSignature>();
  for (const pack of config.packs ?? []) {
    if (pack.signatures) {
      for (const [name, signature] of pack.signatures) signatures.set(name, signature);
    }
  }
  for (const [name, signature] of Object.entries(config.signatures ?? {})) {
    signatures.set(name.toUpperCase(), signature);
  }
  return Layer.succeed(FunctionRegistry, {
    functions: new Map(
      Object.entries(config.register ?? {}).map(([name, fn]) => [name.toUpperCase(), fn]),
    ),
    disabled: new Set((config.remove ?? []).map((name) => name.toUpperCase())),
    signatures,
    ...(config.packs ? { packs: config.packs } : {}),
    ...(config.explicitOnly !== undefined ? { explicitOnly: config.explicitOnly } : {}),
  });
}
/** Create an explicit FunctionRegistry Layer containing only the supplied function packs. */
export function functionPacks(...packs: readonly FunctionPack[]) {
  return configureFunctions({ packs, explicitOnly: true });
}
export const memory = (values: ReadonlyMap<string, Value>) =>
  Layer.succeed(ReferenceResolver, {
    get: (key: string) =>
      Effect.succeed(values.get(key) ?? error(key.startsWith("name:") ? "#NAME?" : "#REF!")),
  });

export function rangeKeys(
  start: string,
  end: string,
  max = 10000,
  grid?: GridBounds,
  sheetOrder?: ReadonlyArray<string>,
): Option.Option<readonly (readonly string[])[]> {
  const a = parseAddress(start);
  const b = parseAddress(end);
  if (Option.isNone(a) || Option.isNone(b) || a.value.kind !== b.value.kind) return Option.none();
  const sheets = sheetSpan(a.value, b.value, sheetOrder);
  if (Option.isNone(sheets)) return Option.none();
  if (
    grid &&
    (!Number.isSafeInteger(grid.rows) ||
      !Number.isSafeInteger(grid.columns) ||
      grid.rows < 1 ||
      grid.columns < 1)
  )
    return Option.none();
  if (a.value.kind !== "cell" && !grid) return Option.none();
  const firstColumn = a.value.kind === "row" ? 1 : Math.min(a.value.column, b.value.column);
  const lastColumn =
    a.value.kind === "row" ? grid!.columns : Math.max(a.value.column, b.value.column);
  const firstRow = a.value.kind === "column" ? 1 : Math.min(a.value.row, b.value.row);
  const lastRow = a.value.kind === "column" ? grid!.rows : Math.max(a.value.row, b.value.row);
  const width = lastColumn - firstColumn + 1;
  const height = lastRow - firstRow + 1;
  if (grid && (lastColumn > grid.columns || lastRow > grid.rows)) return Option.none();
  const planeCells = width * height;
  const totalCells = planeCells * sheets.value.length;
  if (
    !Number.isSafeInteger(max) ||
    max < 1 ||
    !Number.isSafeInteger(planeCells) ||
    !Number.isSafeInteger(totalCells) ||
    totalCells > max
  )
    return Option.none();
  const rows: string[][] = [];
  for (const sheet of sheets.value) {
    for (let row = firstRow; row <= lastRow; row++) {
      const keys: string[] = [];
      for (let col = firstColumn; col <= lastColumn; col++)
        keys.push(addressKey("cell", `${columnLetters(col)}${row}`, sheet));
      rows.push(keys);
    }
  }
  return Option.some(rows);
}

export function resolveReferenceKeys(
  node: Ast,
  max = 10000,
  grid?: GridBounds,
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

export function referenceKeys(
  node: Ast,
  max = 10000,
  grid?: GridBounds,
  sheetOrder?: ReadonlyArray<string>,
): Option.Option<readonly (readonly string[])[]> {
  const resolved = resolveReferenceKeys(node, max, grid, sheetOrder);
  return Result.isSuccess(resolved) ? Option.some(resolved.success) : Option.none();
}

/** Expand a result reference from its top-left cell to the criteria range geometry. */
export function offsetReferenceKeys(
  source: Ast,
  result: Ast,
  max = 10000,
  grid?: GridBounds,
  sheetOrder?: ReadonlyArray<string>,
): Option.Option<readonly (readonly string[])[]> {
  if (source._tag === "Range") {
    const start = parseAddress(source.start);
    const end = parseAddress(source.end);
    if (Option.isNone(start) || Option.isNone(end) || !sameSheet(start.value, end.value))
      return Option.none();
  }
  const shape = referenceKeys(source, max, grid, sheetOrder);
  const topLeft =
    result._tag === "Reference"
      ? parseAddress(result.key)
      : result._tag === "Range"
        ? parseAddress(result.start)
        : Option.none();
  if (Option.isNone(shape) || Option.isNone(topLeft) || topLeft.value.kind !== "cell")
    return Option.none();
  const position = { ...topLeft.value };
  if (result._tag === "Range") {
    const end = parseAddress(result.end);
    if (Option.isNone(end) || end.value.kind !== "cell" || !sameSheet(topLeft.value, end.value))
      return Option.none();
    position.column = Math.min(position.column, end.value.column);
    position.row = Math.min(position.row, end.value.row);
  }
  return Option.some(
    shape.value.map((row, rowIndex) =>
      row.map((_, colIndex) =>
        addressKey(
          "cell",
          `${columnLetters(position.column + colIndex)}${position.row + rowIndex}`,
          position.sheet,
        ),
      ),
    ),
  );
}

/** In HyperFormula mode a named expression holding a scalar is a value, not a reference. */
export const isNamedValue = (node: Ast, compatibility?: Compatibility): boolean =>
  compatibility === "hyperformula" && node._tag === "Reference" && node.key.startsWith("name:");

function compareScalars(left: Scalar, right: Scalar): number {
  if (left._tag === "Blank" && right._tag === "Blank") return 0;
  const coerceBlank = (other: Scalar): Scalar => {
    switch (other._tag) {
      case "Number":
        return number(0);
      case "Text":
        return text("");
      case "Boolean":
        return bool(false);
      default:
        return blank;
    }
  };
  const a = left._tag === "Blank" ? coerceBlank(right) : left;
  const b = right._tag === "Blank" ? coerceBlank(left) : right;
  const rank = (value: Scalar): number =>
    value._tag === "Number" ? 0 : value._tag === "Text" ? 1 : 2;
  if (a._tag !== b._tag) return rank(a) - rank(b);
  switch (a._tag) {
    case "Number": {
      const bv = (b as typeof a).value;
      return a.value < bv ? -1 : a.value > bv ? 1 : 0;
    }
    case "Text": {
      const av = a.value.toLowerCase();
      const bv = (b as typeof a).value.toLowerCase();
      return av < bv ? -1 : av > bv ? 1 : 0;
    }
    case "Boolean":
      return Number(a.value) - Number((b as typeof a).value);
    default:
      return 0;
  }
}

function arithmetic(
  op: string,
  left: Scalar,
  right: Scalar,
  compatibility?: Compatibility,
): Scalar {
  if (isError(left)) return left;
  if (isError(right)) return right;
  if (op === "&") {
    const a = toText(left);
    const b = toText(right);
    return isError(a) ? a : isError(b) ? b : text(a.value + b.value);
  }
  if (["=", "<>", "<", "<=", ">", ">="].includes(op)) {
    const cmp = compareScalars(left, right);
    switch (op) {
      case "=":
        return bool(cmp === 0);
      case "<>":
        return bool(cmp !== 0);
      case "<":
        return bool(cmp < 0);
      case "<=":
        return bool(cmp <= 0);
      case ">":
        return bool(cmp > 0);
      default:
        return bool(cmp >= 0);
    }
  }
  const a = toNumber(left, compatibility);
  const b = toNumber(right, compatibility);
  if (isError(a)) return a;
  if (isError(b)) return b;
  switch (op) {
    case "+":
      return number(a.value + b.value);
    case "-":
      return number(a.value - b.value);
    case "*":
      return number(a.value * b.value);
    case "/":
      return b.value === 0 ? error("#DIV/0!") : number(a.value / b.value);
    case "^":
      return a.value === 0 && b.value === 0 ? error("#NUM!") : number(a.value ** b.value);
    default:
      return error("#VALUE!");
  }
}

function aggregate(
  name: string,
  args: readonly Value[],
  referenceArguments: readonly boolean[],
  compatibility?: Compatibility,
): Scalar {
  if (!args.length) return error("#VALUE!");
  if (name === "COUNTA" || name === "COUNTBLANK") {
    const values = args.flatMap(entries);
    return number(
      values.filter((value) =>
        name === "COUNTA" ? value._tag !== "Blank" : value._tag === "Blank",
      ).length,
    );
  }
  const sequence = numberSequence(
    args,
    referenceArguments,
    name === "COUNT" ? "ignore" : "propagate",
    compatibility,
  );
  if (Result.isFailure(sequence)) return sequence.failure;
  const numbers = sequence.success;
  switch (name) {
    case "COUNT":
      return number(numbers.length);
    case "SUM":
      return number(numbers.reduce((a, b) => a + b, 0));
    case "AVERAGE":
      return numbers.length ? number(average(numbers)) : error("#DIV/0!");
    case "MIN":
      return number(numbers.length ? numbers.reduce((a, b) => (b < a ? b : a)) : 0);
    default:
      return number(numbers.length ? numbers.reduce((a, b) => (b > a ? b : a)) : 0);
  }
}

/** Core evaluator with zero default function packs (only operators, control flow, basic logic/aggregates, and registered packs/functions). */
export function evaluateCore(
  ast: Ast,
  options: EvalOptions = {},
): Effect.Effect<
  Value,
  ResolutionFailure | EvaluationFailure,
  ReferenceResolver | FunctionRegistry
> {
  return Effect.gen(function* () {
    const registry = yield* FunctionRegistry;
    return yield* evaluateCoreWithRegistry(ast, registry, options);
  });
}

/** Evaluate using the core engine with an explicit registry, preserving custom function errors and requirements. */
export function evaluateCoreWithRegistry<E, R>(
  ast: Ast,
  registry: FunctionRegistryService<E, R>,
  options: EvalOptions = {},
): Effect.Effect<Value, ResolutionFailure | EvaluationFailure | E, ReferenceResolver | R> {
  return Effect.gen(function* () {
    const resolver = yield* ReferenceResolver;
    return yield* evaluateCoreWithServices(ast, registry, resolver, options);
  });
}

/** Evaluate using the core engine with explicit services and zero default function packs. */
export function evaluateCoreWithServices<E, R, ER, RR>(
  ast: Ast,
  registry: FunctionRegistryService<E, R>,
  resolver: ReferenceResolverService<ER, RR>,
  options: EvalOptions = {},
): Effect.Effect<Value, EvaluationFailure | E | ER, R | RR> {
  return evaluateAstWithDefaultPacks(ast, registry, resolver, options, []);
}

/** Internal shared evaluator parameterized by fallback default function packs. */
export function evaluateAstWithDefaultPacks<E, R, ER, RR>(
  ast: Ast,
  registry: FunctionRegistryService<E, R>,
  resolver: ReferenceResolverService<ER, RR>,
  options: EvalOptions,
  defaultPacks: readonly FunctionPack[],
): Effect.Effect<Value, EvaluationFailure | E | ER, R | RR> {
  return Effect.gen(function* () {
    let steps = 0;
    const activePacks: readonly FunctionPack[] = registry.explicitOnly
      ? (registry.packs ?? [])
      : registry.packs && registry.packs.length > 0
        ? [...registry.packs, ...defaultPacks]
        : defaultPacks;

    const visit = (node: Ast): Effect.Effect<Value, EvaluationFailure | E | ER, R | RR> =>
      Effect.gen(function* () {
        if (++steps > (options.maxSteps ?? 100000))
          return yield* Effect.fail(
            new EvaluationFailure({ message: "Evaluation step limit exceeded" }),
          );
        switch (node._tag) {
          case "Missing":
            return blank;
          case "Literal":
            return node.value;
          case "Reference":
            return yield* resolver.get(node.key);
          case "Range": {
            const keys = rangeKeys(
              node.start,
              node.end,
              options.maxRangeCells ?? 10000,
              options.grid,
              options.sheetOrder,
            );
            if (Option.isNone(keys)) return error("#REF!");
            const rows: Scalar[][] = [];
            for (const row of keys.value) {
              const values: Scalar[] = [];
              for (const key of row) values.push(scalar(yield* resolver.get(key)));
              rows.push(values);
            }
            return range(rows);
          }
          case "Unary": {
            if (node.operator === "+") return yield* visit(node.value);
            const value = toNumber(scalar(yield* visit(node.value)), options.compatibility);
            return isError(value)
              ? value
              : number(node.operator === "-" ? -value.value : value.value / 100);
          }
          case "Binary":
            if (node.operator === "!") {
              const intersected = resolveReferenceKeys(
                node,
                options.maxRangeCells ?? 10000,
                options.grid,
                options.sheetOrder,
              );
              if (Result.isFailure(intersected)) return error(intersected.failure);
              const rows: Scalar[][] = [];
              for (const row of intersected.success) {
                const values: Scalar[] = [];
                for (const key of row) values.push(scalar(yield* resolver.get(key)));
                rows.push(values);
              }
              return rows.length === 1 && rows[0]!.length === 1 ? rows[0]![0]! : range(rows);
            }
            return arithmetic(
              node.operator,
              scalar(yield* visit(node.left)),
              scalar(yield* visit(node.right)),
              options.compatibility,
            );
          case "Call": {
            const name = node.name;
            if (registry.disabled?.has(name)) return error("#NAME?");
            const custom = Option.fromNullishOr(registry.functions.get(name));
            if (Option.isSome(custom)) {
              const args: Value[] = [];
              for (const arg of node.args) args.push(yield* visit(arg));
              return yield* custom.value(args);
            }
            if (name === "CHOOSE") {
              if (node.args.length < 2) return error("#VALUE!");
              const index = toNumber(scalar(yield* visit(node.args[0]!)), options.compatibility);
              if (isError(index)) return index;
              const selected = Math.trunc(index.value);
              if (selected < 1 || selected >= node.args.length) return error("#VALUE!");
              return yield* visit(node.args[selected]!);
            }
            if (name === "IF") {
              if (node.args.length < 1 || node.args.length > 3) return error("#VALUE!");
              const condition = toBoolean(
                scalar(yield* visit(node.args[0]!)),
                options.compatibility,
              );
              if (isError(condition)) return condition;
              if (node.args.length === 1) return condition;
              return condition.value
                ? node.args[1]?._tag === "Missing"
                  ? number(0)
                  : yield* visit(node.args[1]!)
                : node.args[2]
                  ? node.args[2]._tag === "Missing"
                    ? number(0)
                    : yield* visit(node.args[2])
                  : bool(false);
            }
            if (name === "IFERROR") {
              if (node.args.length !== 2) return error("#VALUE!");
              const value = yield* visit(node.args[0]!);
              return isError(value) ? yield* visit(node.args[1]!) : value;
            }
            if (name === "IFNA") {
              if (node.args.length !== 2) return error("#VALUE!");
              const value = yield* visit(node.args[0]!);
              return isError(value) && value.code === "#N/A" ? yield* visit(node.args[1]!) : value;
            }
            if (name === "IFS") {
              if (node.args.length < 2 || node.args.length % 2 !== 0) return error("#VALUE!");
              for (let i = 0; i < node.args.length; i += 2) {
                const condition = toBoolean(
                  scalar(yield* visit(node.args[i]!)),
                  options.compatibility,
                );
                if (isError(condition)) return condition;
                if (condition.value) {
                  const branch = node.args[i + 1]!;
                  return branch._tag === "Missing" ? number(0) : yield* visit(branch);
                }
              }
              return error("#N/A");
            }
            if (name === "XOR") {
              if (!node.args.length) return error("#VALUE!");
              let trueCount = 0;
              let seen = false;
              for (const arg of node.args) {
                const evaluated = yield* visit(arg);
                for (const entry of entries(evaluated)) {
                  if (
                    evaluated._tag === "Range" &&
                    entry._tag !== "Number" &&
                    entry._tag !== "Boolean" &&
                    !isError(entry)
                  )
                    continue;
                  const value = toBoolean(entry, options.compatibility);
                  if (isError(value)) return value;
                  seen = true;
                  if (value.value) trueCount++;
                }
              }
              return seen ? bool(trueCount % 2 === 1) : error("#VALUE!");
            }
            if (name === "ROW" || name === "COLUMN") {
              if (node.args.length !== 1) return error("#VALUE!");
              const target = node.args[0]!;
              if (target._tag === "Reference") {
                const addr = parseAddress(target.key);
                if (Option.isNone(addr)) return error("#VALUE!");
                if (name === "ROW")
                  return number(addr.value.kind === "column" ? 1 : addr.value.row);
                return number(addr.value.kind === "row" ? 1 : addr.value.column);
              }
              if (target._tag === "Range") {
                const start = parseAddress(target.start);
                const end = parseAddress(target.end);
                if (Option.isNone(start) || Option.isNone(end)) return error("#REF!");
                if (name === "ROW")
                  return number(
                    start.value.kind === "column" ? 1 : Math.min(start.value.row, end.value.row),
                  );
                return number(
                  start.value.kind === "row" ? 1 : Math.min(start.value.column, end.value.column),
                );
              }
              if (target._tag === "Binary" && target.operator === "!") {
                const intersected = resolveReferenceKeys(
                  target,
                  options.maxRangeCells ?? 10000,
                  options.grid,
                  options.sheetOrder,
                );
                if (Result.isFailure(intersected)) return error(intersected.failure);
                const topLeft = intersected.success[0]?.[0];
                if (!topLeft) return error("#REF!");
                const addr = parseAddress(topLeft);
                if (Option.isNone(addr)) return error("#REF!");
                return number(name === "ROW" ? addr.value.row : addr.value.column);
              }
              return error("#VALUE!");
            }
            if (name === "AND" || name === "OR") {
              if (!node.args.length) return error("#VALUE!");
              let result = name === "AND";
              let seen = false;
              for (const arg of node.args) {
                const evaluated = yield* visit(arg);
                for (const entry of entries(evaluated)) {
                  if (evaluated._tag === "Range" && entry._tag !== "Number" && !isError(entry))
                    continue;
                  const value = toBoolean(entry, options.compatibility);
                  if (isError(value)) return value;
                  seen = true;
                  result = name === "AND" ? result && value.value : result || value.value;
                }
              }
              return seen ? bool(result) : error("#VALUE!");
            }
            if (name === "ROWS" || name === "COLUMNS") {
              if (node.args.length !== 1) return error("#VALUE!");
              const target = node.args[0]!;
              const evaluated = yield* visit(target);
              if (target._tag === "Binary" && target.operator === "!") {
                const intersected = resolveReferenceKeys(
                  target,
                  options.maxRangeCells ?? 10000,
                  options.grid,
                  options.sheetOrder,
                );
                if (Result.isFailure(intersected)) return error(intersected.failure);
                return number(
                  name === "ROWS"
                    ? intersected.success.length
                    : (intersected.success[0]?.length ?? 0),
                );
              }
              if (evaluated._tag === "Range")
                return number(
                  name === "ROWS" ? evaluated.rows.length : (evaluated.rows[0]?.length ?? 0),
                );
              if (
                target._tag === "Reference" &&
                (target.key.startsWith("cell:") || target.key.startsWith("field:"))
              )
                return number(1);
              if (isError(evaluated)) return evaluated;
              return number(1);
            }
            if (name === "NOT") {
              if (node.args.length !== 1) return error("#VALUE!");
              const value = toBoolean(scalar(yield* visit(node.args[0]!)), options.compatibility);
              return isError(value) ? value : bool(!value.value);
            }

            // Check special (lazy / AST-aware) handlers on active packs before eager evaluation
            const specialHelpers: SpecialCallHelpers<EvaluationFailure | E | ER, R | RR> = {
              visit,
              get: (key) => resolver.get(key),
              options,
              resolveReferenceKeys: (n) =>
                resolveReferenceKeys(
                  n,
                  options.maxRangeCells ?? 10000,
                  options.grid,
                  options.sheetOrder,
                ),
              referenceKeys: (n) =>
                referenceKeys(n, options.maxRangeCells ?? 10000, options.grid, options.sheetOrder),
              offsetReferenceKeys: (s, r) =>
                offsetReferenceKeys(
                  s,
                  r,
                  options.maxRangeCells ?? 10000,
                  options.grid,
                  options.sheetOrder,
                ),
              rangeKeys: (s, e) =>
                rangeKeys(s, e, options.maxRangeCells ?? 10000, options.grid, options.sheetOrder),
            };
            for (const pack of activePacks) {
              if (!pack.names.has(name) || !pack.evaluateSpecial) continue;
              const special = pack.evaluateSpecial(name, node.args, specialHelpers);
              if (Option.isSome(special)) return yield* special.value;
            }

            const args: Value[] = [];
            for (const arg of node.args) args.push(yield* visit(arg));
            if (
              name === "COUNTBLANK" &&
              (node.args.length !== 1 ||
                !(
                  node.args[0]?._tag === "Reference" ||
                  node.args[0]?._tag === "Range" ||
                  (node.args[0]?._tag === "Binary" && node.args[0].operator === "!")
                ))
            )
              return error("#VALUE!");
            const referenceArguments = node.args.map(
              (arg) =>
                (arg._tag === "Reference" && !isNamedValue(arg, options.compatibility)) ||
                arg._tag === "Range" ||
                (arg._tag === "Binary" && arg.operator === "!"),
            );
            if (["SUM", "AVERAGE", "MIN", "MAX", "COUNT", "COUNTA", "COUNTBLANK"].includes(name))
              return aggregate(name, args, referenceArguments, options.compatibility);

            const context = { options, referenceArguments, argNodes: node.args };
            for (const pack of activePacks) {
              if (!pack.names.has(name)) continue;
              const evaluated = pack.evaluate(name, args, context);
              if (Option.isSome(evaluated)) return evaluated.value;
            }
            return error("#NAME?");
          }
        }
      });
    return yield* visit(ast);
  });
}
