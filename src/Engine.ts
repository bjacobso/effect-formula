import { Context, Data, Effect, Either, Layer, Option, pipe } from "effect";
import {
  addressKey,
  columnLetters,
  type GridBounds,
  parseAddress,
  sameSheet,
  sheetSpan,
} from "./Address.js";
import { type CriterionMode, type CriterionOptions, matchesCriterion } from "./Criterion.js";
import type { FunctionSignature } from "./FunctionSignature.js";
import { evaluateMediumDate } from "./MediumDate.js";
import {
  evaluateMediumLookup,
  matchesSwitchValue,
  parseIndirectReference,
  resolveXlookup,
} from "./MediumLookup.js";
import { evaluateMediumMath } from "./MediumMath.js";
import { evaluateMediumStats } from "./MediumStats.js";
import { evaluateMediumText } from "./MediumText.js";
import { numberSequence } from "./NumberSequence.js";
import type { Ast } from "./Parser.js";
import { smallDatabase } from "./SmallDatabase.js";
import { type DateOptions, smallDate } from "./SmallDate.js";
import { smallExtra } from "./SmallExtra.js";
import { smallFinance } from "./SmallFinance.js";
import { smallLookup } from "./SmallLookup.js";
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
import { valueText } from "./ValueText.js";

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
export class ReferenceResolver extends Context.Tag("effect-formula/ReferenceResolver")<
  ReferenceResolver,
  ReferenceResolverService
>() {}
export type CustomFunction<E = EvaluationFailure, R = never> = (
  args: readonly Value[],
) => Effect.Effect<Value, E, R>;
export interface FunctionRegistryService<E = EvaluationFailure, R = never> {
  readonly functions: ReadonlyMap<string, CustomFunction<E, R>>;
  readonly disabled?: ReadonlySet<string>;
  readonly signatures?: ReadonlyMap<string, FunctionSignature>;
}
export class FunctionRegistry extends Context.Tag("effect-formula/FunctionRegistry")<
  FunctionRegistry,
  FunctionRegistryService
>() {}
export const emptyFunctions = Layer.succeed(FunctionRegistry, { functions: new Map() });
export interface FunctionConfiguration {
  readonly register?: Readonly<Record<string, CustomFunction>>;
  readonly remove?: readonly string[];
  readonly signatures?: Readonly<Record<string, FunctionSignature>>;
}
/** Create a function profile. Names are case-insensitive. */
export function configureFunctions(config: FunctionConfiguration = {}) {
  return Layer.succeed(FunctionRegistry, {
    functions: new Map(
      Object.entries(config.register ?? {}).map(([name, fn]) => [name.toUpperCase(), fn]),
    ),
    disabled: new Set((config.remove ?? []).map((name) => name.toUpperCase())),
    signatures: new Map(
      Object.entries(config.signatures ?? {}).map(([name, signature]) => [
        name.toUpperCase(),
        signature,
      ]),
    ),
  });
}
export const memory = (values: ReadonlyMap<string, Value>) =>
  Layer.succeed(ReferenceResolver, {
    get: (key: string) =>
      Effect.succeed(values.get(key) ?? error(key.startsWith("name:") ? "#NAME?" : "#REF!")),
  });
export type { CriterionMode, CriterionOptions };
/** Evaluation rules. HyperFormula mode follows HyperFormula where it departs from OpenFormula. */
export type Compatibility = "openformula" | "hyperformula";
export interface EvalOptions extends DateOptions {
  /**
   * In "hyperformula" mode, Blank compares as the other operand's empty value (0, "", or
   * FALSE), and `name:` references are direct values rather than references in numeric
   * aggregates, so their Text converts or gives `#VALUE!`.
   */
  readonly compatibility?: Compatibility;
  readonly maxSteps?: number;
  readonly maxRangeCells?: number;
  readonly grid?: GridBounds;
  readonly sheetOrder?: ReadonlyArray<string>;
  readonly criteria?: CriterionOptions;
}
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
function resolveReferenceKeys(
  node: Ast,
  max = 10000,
  grid?: GridBounds,
  sheetOrder?: ReadonlyArray<string>,
): Either.Either<readonly (readonly string[])[], FormulaErrorCode> {
  if (node._tag === "Reference") {
    return Option.isSome(parseAddress(node.key)) && node.key.startsWith("cell:")
      ? Either.right([[node.key]])
      : Either.left("#VALUE!");
  }
  if (node._tag === "Range") {
    const keys = rangeKeys(node.start, node.end, max, grid, sheetOrder);
    return Option.isSome(keys) ? Either.right(keys.value) : Either.left("#REF!");
  }
  if (node._tag === "Binary" && node.operator === "!") {
    const left = resolveReferenceKeys(node.left, max, grid, sheetOrder);
    if (Either.isLeft(left)) return left;
    const right = resolveReferenceKeys(node.right, max, grid, sheetOrder);
    if (Either.isLeft(right)) return right;
    const rightKeys = new Set(right.right.flat());
    const common = left.right
      .map((row) => row.filter((key) => rightKeys.has(key)))
      .filter((row) => row.length > 0);
    return common.length > 0 ? Either.right(common) : Either.left("#NULL!");
  }
  return Either.left("#VALUE!");
}
export function referenceKeys(
  node: Ast,
  max = 10000,
  grid?: GridBounds,
  sheetOrder?: ReadonlyArray<string>,
): Option.Option<readonly (readonly string[])[]> {
  const resolved = resolveReferenceKeys(node, max, grid, sheetOrder);
  return Either.isRight(resolved) ? Option.some(resolved.right) : Option.none();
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
function arithmetic(op: string, left: Scalar, right: Scalar): Scalar {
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
  const a = toNumber(left);
  const b = toNumber(right);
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
  );
  if (Either.isLeft(sequence)) return sequence.left;
  const numbers = sequence.right;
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
const builtInNames = new Set(
  "TRUE FALSE PI NA ABS ACOS ASIN ATAN COS SIN TAN EXP LN LOG10 DEGREES RADIANS EVEN ODD FACT SQRT INT POWER ATAN2 MOD ROUND LOG TRUNC LEN LOWER UPPER TRIM LEFT RIGHT MID EXACT FIND REPT N T VALUE ISBLANK ISERROR ISERR ISNA ISNUMBER ISTEXT ISLOGICAL ISNONTEXT".split(
    " ",
  ),
);
function shiftDecimal(value: number, places: number): number {
  if (value === 0) return 0;
  const [coefficient, exponent = "0"] = value.toString().split("e");
  return Number(`${coefficient}e${Number(exponent) + places}`);
}
function roundDecimal(value: number, places: number, mode: "round" | "truncate"): Scalar {
  if (places > 1000) return number(value);
  if (places < -1000) return number(0);
  const scaled = shiftDecimal(Math.abs(value), places);
  if (!Number.isFinite(scaled)) return number(value);
  const rounded = mode === "round" ? Math.round(scaled) : Math.trunc(scaled);
  if (rounded === 0) return number(0);
  return number(Math.sign(value) * shiftDecimal(rounded, -places));
}
function builtIn(
  name: string,
  args: readonly Value[],
  options: EvalOptions,
): Option.Option<Scalar> {
  return builtInNames.has(name) ? Option.some(evaluateBuiltIn(name, args, options)) : Option.none();
}
function evaluateBuiltIn(name: string, args: readonly Value[], options: EvalOptions): Scalar {
  const unary = (fn: (value: number) => number): Scalar => {
    if (args.length !== 1) return error("#VALUE!");
    const value = toNumber(scalar(args[0]!));
    return isError(value) ? value : number(fn(value.value));
  };
  const binary = (fn: (left: number, right: number) => Scalar): Scalar => {
    if (args.length !== 2) return error("#VALUE!");
    const left = toNumber(scalar(args[0]!));
    const right = toNumber(scalar(args[1]!));
    if (isError(left)) return left;
    if (isError(right)) return right;
    return fn(left.value, right.value);
  };
  const stringArg = (index: number): Extract<Scalar, { _tag: "Text" | "Error" }> =>
    toText(scalar(args[index]!));
  const countArg = (index: number): Extract<Scalar, { _tag: "Number" | "Error" }> =>
    toNumber(scalar(args[index]!));
  switch (name) {
    case "TRUE":
      return args.length ? error("#VALUE!") : bool(true);
    case "FALSE":
      return args.length ? error("#VALUE!") : bool(false);
    case "PI":
      return args.length ? error("#VALUE!") : number(Math.PI);
    case "NA":
      return args.length ? error("#VALUE!") : error("#N/A");
    case "ABS":
      return unary(Math.abs);
    case "ACOS":
      return unary(Math.acos);
    case "ASIN":
      return unary(Math.asin);
    case "ATAN":
      return unary(Math.atan);
    case "COS":
      return unary(Math.cos);
    case "SIN":
      return unary(Math.sin);
    case "TAN":
      return unary(Math.tan);
    case "EXP":
      return unary(Math.exp);
    case "LN":
      return unary(Math.log);
    case "LOG10":
      return unary(Math.log10);
    case "DEGREES":
      return unary((value) => (value * 180) / Math.PI);
    case "RADIANS":
      return unary((value) => (value * Math.PI) / 180);
    case "EVEN":
      return unary((value) => Math.sign(value) * Math.ceil(Math.abs(value) / 2) * 2);
    case "ODD":
      return unary((value) =>
        value === 0 ? 1 : Math.sign(value) * (2 * Math.ceil((Math.abs(value) - 1) / 2) + 1),
      );
    case "FACT":
      return unary((value) => {
        if (value < 0) return Number.NaN;
        const n = Math.trunc(value);
        if (n > 170) return Number.NaN;
        let result = 1;
        for (let i = 2; i <= n; i++) result *= i;
        return result;
      });
    case "SQRT":
      return unary(Math.sqrt);
    case "INT":
      return unary(Math.floor);
    case "POWER":
      return binary((left, right) =>
        left === 0 && right === 0 ? error("#NUM!") : number(left ** right),
      );
    case "ATAN2":
      return binary((x, y) =>
        x === 0 && y === 0 ? error("#NUM!") : number(Math.atan2(y === 0 ? 0 : y, x)),
      );
    case "MOD":
      return binary((left, right) =>
        right === 0 ? error("#DIV/0!") : number(left - right * Math.floor(left / right)),
      );
    case "ROUND": {
      if (args.length < 1 || args.length > 2) return error("#VALUE!");
      const value = toNumber(scalar(args[0]!));
      const digits = args[1] ? toNumber(scalar(args[1])) : number(0);
      if (isError(value)) return value;
      if (isError(digits)) return digits;
      return roundDecimal(value.value, Math.trunc(digits.value), "round");
    }
    case "LOG": {
      if (args.length < 1 || args.length > 2) return error("#VALUE!");
      const value = toNumber(scalar(args[0]!));
      const base = args[1] ? toNumber(scalar(args[1])) : number(10);
      if (isError(value)) return value;
      if (isError(base)) return base;
      if (value.value <= 0 || base.value <= 0 || base.value === 1) return error("#NUM!");
      return number(
        base.value === 10
          ? Math.log10(value.value)
          : base.value === 2
            ? Math.log2(value.value)
            : Math.log(value.value) / Math.log(base.value),
      );
    }
    case "TRUNC": {
      if (args.length < 1 || args.length > 2) return error("#VALUE!");
      const value = toNumber(scalar(args[0]!));
      const digits = args[1] ? toNumber(scalar(args[1])) : number(0);
      if (isError(value)) return value;
      if (isError(digits)) return digits;
      return roundDecimal(value.value, Math.trunc(digits.value), "truncate");
    }
    case "LEN":
    case "LOWER":
    case "UPPER":
    case "TRIM": {
      if (args.length !== 1) return error("#VALUE!");
      const value = stringArg(0);
      if (isError(value)) return value;
      if (name === "LEN") return number(Array.from(value.value).length);
      if (name === "LOWER") return text(value.value.toLowerCase());
      if (name === "UPPER") return text(value.value.toUpperCase());
      return text(value.value.replace(/^ +| +$/g, "").replace(/ +/g, " "));
    }
    case "LEFT":
    case "RIGHT": {
      if (args.length < 1 || args.length > 2) return error("#VALUE!");
      const value = stringArg(0);
      const length = args.length === 2 ? countArg(1) : number(1);
      if (isError(value)) return value;
      if (isError(length)) return length;
      if (length.value < 0) return error("#VALUE!");
      const chars = Array.from(value.value);
      const n = Math.trunc(length.value);
      return text(
        (name === "LEFT" ? chars.slice(0, n) : chars.slice(Math.max(0, chars.length - n))).join(""),
      );
    }
    case "MID": {
      if (args.length !== 3) return error("#VALUE!");
      const value = stringArg(0);
      const start = countArg(1);
      const length = countArg(2);
      if (isError(value)) return value;
      if (isError(start)) return start;
      if (isError(length)) return length;
      if (start.value < 1 || length.value < 0) return error("#VALUE!");
      return text(
        Array.from(value.value)
          .slice(
            Math.trunc(start.value) - 1,
            Math.trunc(start.value) - 1 + Math.trunc(length.value),
          )
          .join(""),
      );
    }
    case "EXACT": {
      if (args.length !== 2) return error("#VALUE!");
      const left = stringArg(0);
      const right = stringArg(1);
      return isError(left) ? left : isError(right) ? right : bool(left.value === right.value);
    }
    case "FIND": {
      if (args.length < 2 || args.length > 3) return error("#VALUE!");
      const needle = stringArg(0);
      const haystack = stringArg(1);
      const start = args.length === 3 ? countArg(2) : number(1);
      if (isError(needle)) return needle;
      if (isError(haystack)) return haystack;
      if (isError(start)) return start;
      const chars = Array.from(haystack.value);
      const index = Math.trunc(start.value) - 1;
      if (index < 0 || index > chars.length) return error("#VALUE!");
      const rest = chars.slice(index).join("");
      const position = rest.indexOf(needle.value);
      return position < 0
        ? error("#VALUE!")
        : number(index + Array.from(rest.slice(0, position)).length + 1);
    }
    case "REPT": {
      if (args.length !== 2) return error("#VALUE!");
      const value = stringArg(0);
      const count = countArg(1);
      if (isError(value)) return value;
      if (isError(count)) return count;
      if (count.value < 0 || count.value > 32767) return error("#VALUE!");
      return text(value.value.repeat(Math.trunc(count.value)));
    }
    case "N": {
      if (args.length !== 1) return error("#VALUE!");
      const value = scalar(args[0]!);
      return isError(value)
        ? value
        : value._tag === "Number"
          ? value
          : value._tag === "Boolean"
            ? number(value.value ? 1 : 0)
            : number(0);
    }
    case "T": {
      if (args.length !== 1) return error("#VALUE!");
      const value = scalar(args[0]!);
      return isError(value) ? value : value._tag === "Text" ? value : text("");
    }
    case "VALUE": {
      if (args.length !== 1) return error("#VALUE!");
      const value = stringArg(0);
      return isError(value) ? value : valueText(value.value, options);
    }
    case "ISBLANK":
      return args.length === 1 ? bool(scalar(args[0]!)._tag === "Blank") : error("#VALUE!");
    case "ISERROR":
      return args.length === 1 ? bool(isError(scalar(args[0]!))) : error("#VALUE!");
    case "ISERR": {
      if (args.length !== 1) return error("#VALUE!");
      const value = scalar(args[0]!);
      return bool(isError(value) && value.code !== "#N/A");
    }
    case "ISNA": {
      if (args.length !== 1) return error("#VALUE!");
      const value = scalar(args[0]!);
      return bool(isError(value) && value.code === "#N/A");
    }
    case "ISNUMBER":
      return args.length === 1 ? bool(scalar(args[0]!)._tag === "Number") : error("#VALUE!");
    case "ISTEXT":
      return args.length === 1 ? bool(scalar(args[0]!)._tag === "Text") : error("#VALUE!");
    case "ISLOGICAL":
      return args.length === 1 ? bool(scalar(args[0]!)._tag === "Boolean") : error("#VALUE!");
    case "ISNONTEXT":
      return args.length === 1 ? bool(scalar(args[0]!)._tag !== "Text") : error("#VALUE!");
  }
  return error("#NAME?");
}
export function evaluate(
  ast: Ast,
  options: EvalOptions = {},
): Effect.Effect<
  Value,
  ResolutionFailure | EvaluationFailure,
  ReferenceResolver | FunctionRegistry
> {
  return Effect.flatMap(FunctionRegistry, (registry) =>
    evaluateWithRegistry(ast, registry, options),
  );
}
/** Evaluate with an explicit registry, preserving custom function errors and requirements. */
export function evaluateWithRegistry<E, R>(
  ast: Ast,
  registry: FunctionRegistryService<E, R>,
  options: EvalOptions = {},
): Effect.Effect<Value, ResolutionFailure | EvaluationFailure | E, ReferenceResolver | R> {
  return Effect.flatMap(ReferenceResolver, (resolver) =>
    evaluateWithServices(ast, registry, resolver, options),
  );
}
/** Evaluate with explicit services, including a resolver whose failures and requirements are typed. */
export function evaluateWithServices<E, R, ER, RR>(
  ast: Ast,
  registry: FunctionRegistryService<E, R>,
  resolver: ReferenceResolverService<ER, RR>,
  options: EvalOptions = {},
): Effect.Effect<Value, EvaluationFailure | E | ER, R | RR> {
  return Effect.gen(function* () {
    let steps = 0;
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
            const value = toNumber(scalar(yield* visit(node.value)));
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
              if (Either.isLeft(intersected)) return error(intersected.left);
              const rows: Scalar[][] = [];
              for (const row of intersected.right) {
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
            );
          case "Call": {
            const name = node.name;
            if (registry.disabled?.has(name)) return error("#NAME?");
            const custom = Option.fromNullable(registry.functions.get(name));
            if (Option.isSome(custom)) {
              const args: Value[] = [];
              for (const arg of node.args) args.push(yield* visit(arg));
              return yield* custom.value(args);
            }
            if (name === "COUNTIF" || name === "SUMIF" || name === "AVERAGEIF") {
              if (node.args.length < 2 || node.args.length > (name === "COUNTIF" ? 2 : 3))
                return error("#VALUE!");
              const source = node.args[0]!;
              if (source._tag !== "Reference" && source._tag !== "Range") return error("#VALUE!");
              const sourceKeys = referenceKeys(
                source,
                options.maxRangeCells ?? 10000,
                options.grid,
                options.sheetOrder,
              );
              if (Option.isNone(sourceKeys) || !sourceKeys.value[0]?.length) return error("#REF!");
              const criterion = scalar(yield* visit(node.args[1]!));
              if (isError(criterion)) return criterion;
              let resultKeys: readonly (readonly string[])[] = sourceKeys.value;
              if (node.args[2] && node.args[2]._tag !== "Missing") {
                const result = node.args[2];
                if (result._tag !== "Reference" && result._tag !== "Range") return error("#VALUE!");
                const offset = offsetReferenceKeys(
                  source,
                  result,
                  options.maxRangeCells ?? 10000,
                  options.grid,
                  options.sheetOrder,
                );
                if (Option.isNone(offset)) return error("#REF!");
                resultKeys = offset.value;
              }
              let matched = 0;
              let sum = 0;
              const averageValues: number[] = [];
              for (let row = 0; row < sourceKeys.value.length; row++)
                for (let col = 0; col < sourceKeys.value[row]!.length; col++) {
                  const candidate = scalar(yield* resolver.get(sourceKeys.value[row]![col]!));
                  if (!matchesCriterion(candidate, criterion, options.criteria)) continue;
                  matched++;
                  if (name === "COUNTIF") continue;
                  const resultKey = resultKeys[row]![col]!;
                  if ((name === "SUMIF" || name === "AVERAGEIF") && options.grid) {
                    const address = parseAddress(resultKey);
                    if (
                      Option.isSome(address) &&
                      (address.value.row > options.grid.rows ||
                        address.value.column > options.grid.columns)
                    )
                      continue;
                  }
                  const value = scalar(yield* resolver.get(resultKey));
                  if (isError(value)) return value;
                  if (value._tag === "Number") {
                    if (name === "SUMIF") sum += value.value;
                    else averageValues.push(value.value);
                  }
                }
              if (name === "COUNTIF") return number(matched);
              if (name === "SUMIF") return number(sum);
              return averageValues.length ? number(average(averageValues)) : error("#DIV/0!");
            }
            if (name === "CHOOSE") {
              if (node.args.length < 2) return error("#VALUE!");
              const index = toNumber(scalar(yield* visit(node.args[0]!)));
              if (isError(index)) return index;
              const selected = Math.trunc(index.value);
              if (selected < 1 || selected >= node.args.length) return error("#VALUE!");
              return yield* visit(node.args[selected]!);
            }
            if (name === "IF") {
              if (node.args.length < 1 || node.args.length > 3) return error("#VALUE!");
              const condition = toBoolean(scalar(yield* visit(node.args[0]!)));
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
                const condition = toBoolean(scalar(yield* visit(node.args[i]!)));
                if (isError(condition)) return condition;
                if (condition.value) {
                  const branch = node.args[i + 1]!;
                  return branch._tag === "Missing" ? number(0) : yield* visit(branch);
                }
              }
              return error("#N/A");
            }
            if (name === "SWITCH") {
              if (node.args.length < 3) return error("#VALUE!");
              const expr = scalar(yield* visit(node.args[0]!));
              if (isError(expr)) return expr;
              const pairEnd = node.args.length - ((node.args.length - 1) % 2);
              for (let i = 1; i < pairEnd; i += 2) {
                const candidate = scalar(yield* visit(node.args[i]!));
                if (isError(candidate)) return candidate;
                if (matchesSwitchValue(expr, candidate)) {
                  const branch = node.args[i + 1]!;
                  return branch._tag === "Missing" ? number(0) : yield* visit(branch);
                }
              }
              if (pairEnd < node.args.length) {
                const fallback = node.args[pairEnd]!;
                return fallback._tag === "Missing" ? number(0) : yield* visit(fallback);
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
                  const value = toBoolean(entry);
                  if (isError(value)) return value;
                  seen = true;
                  if (value.value) trueCount++;
                }
              }
              return seen ? bool(trueCount % 2 === 1) : error("#VALUE!");
            }
            if (name === "XLOOKUP") {
              if (node.args.length < 3 || node.args.length > 6) return error("#VALUE!");
              const lookupVal = yield* visit(node.args[0]!);
              const lookupArr = yield* visit(node.args[1]!);
              const returnArr = yield* visit(node.args[2]!);
              const matchMode =
                node.args[4] && node.args[4]._tag !== "Missing"
                  ? yield* visit(node.args[4])
                  : undefined;
              const searchMode =
                node.args[5] && node.args[5]._tag !== "Missing"
                  ? yield* visit(node.args[5])
                  : undefined;
              const resolved = resolveXlookup(
                lookupVal,
                lookupArr,
                returnArr,
                matchMode,
                searchMode,
              );
              if (resolved._tag === "Value") return resolved.value;
              if (node.args[3] && node.args[3]._tag !== "Missing") {
                return yield* visit(node.args[3]);
              }
              return error("#N/A");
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
                if (Either.isLeft(intersected)) return error(intersected.left);
                const topLeft = intersected.right[0]?.[0];
                if (!topLeft) return error("#REF!");
                const addr = parseAddress(topLeft);
                if (Option.isNone(addr)) return error("#REF!");
                return number(name === "ROW" ? addr.value.row : addr.value.column);
              }
              return error("#VALUE!");
            }
            if (name === "INDIRECT") {
              if (node.args.length < 1 || node.args.length > 2) return error("#VALUE!");
              const refText = toText(scalar(yield* visit(node.args[0]!)));
              if (isError(refText)) return refText;
              let a1 = true;
              if (node.args[1] && node.args[1]._tag !== "Missing") {
                const a1Arg = toBoolean(scalar(yield* visit(node.args[1])));
                if (isError(a1Arg)) return a1Arg;
                a1 = a1Arg.value;
              }
              const parsed = parseIndirectReference(refText.value, a1);
              if (Option.isNone(parsed)) return error("#REF!");
              if (parsed.value.kind === "cell") return yield* resolver.get(parsed.value.key);
              if (parsed.value.kind === "name") {
                const resolved = yield* resolver.get(parsed.value.key);
                return isError(resolved) && resolved.code === "#NAME?" ? error("#REF!") : resolved;
              }
              const keys = rangeKeys(
                parsed.value.start,
                parsed.value.end,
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
            if (name === "OFFSET") {
              if (node.args.length < 3 || node.args.length > 5) return error("#VALUE!");
              const baseKeys = resolveReferenceKeys(
                node.args[0]!,
                options.maxRangeCells ?? 10000,
                options.grid,
                options.sheetOrder,
              );
              if (Either.isLeft(baseKeys)) return error(baseKeys.left);
              const topLeftKey = baseKeys.right[0]?.[0];
              if (!topLeftKey) return error("#REF!");
              const topLeft = parseAddress(topLeftKey);
              if (Option.isNone(topLeft) || topLeft.value.kind !== "cell") return error("#REF!");
              const rowOffsetArg = toNumber(scalar(yield* visit(node.args[1]!)));
              const colOffsetArg = toNumber(scalar(yield* visit(node.args[2]!)));
              if (isError(rowOffsetArg)) return rowOffsetArg;
              if (isError(colOffsetArg)) return colOffsetArg;
              let height = baseKeys.right.length;
              let width = baseKeys.right[0]?.length ?? 1;
              if (node.args[3] && node.args[3]._tag !== "Missing") {
                const heightArg = toNumber(scalar(yield* visit(node.args[3])));
                if (isError(heightArg)) return heightArg;
                height = Math.trunc(heightArg.value);
              }
              if (node.args[4] && node.args[4]._tag !== "Missing") {
                const widthArg = toNumber(scalar(yield* visit(node.args[4])));
                if (isError(widthArg)) return widthArg;
                width = Math.trunc(widthArg.value);
              }
              if (height < 1 || width < 1) return error("#REF!");
              const startRow = topLeft.value.row + Math.trunc(rowOffsetArg.value);
              const startCol = topLeft.value.column + Math.trunc(colOffsetArg.value);
              if (startRow < 1 || startCol < 1) return error("#REF!");
              const endRow = startRow + height - 1;
              const endCol = startCol + width - 1;
              if (options.grid && (endRow > options.grid.rows || endCol > options.grid.columns))
                return error("#REF!");
              const maxCells = options.maxRangeCells ?? 10000;
              if (!Number.isSafeInteger(height * width) || height * width > maxCells)
                return error("#REF!");
              if (height === 1 && width === 1) {
                return yield* resolver.get(
                  addressKey("cell", `${columnLetters(startCol)}${startRow}`, topLeft.value.sheet),
                );
              }
              const rows: Scalar[][] = [];
              for (let r = startRow; r <= endRow; r++) {
                const values: Scalar[] = [];
                for (let c = startCol; c <= endCol; c++) {
                  values.push(
                    scalar(
                      yield* resolver.get(
                        addressKey("cell", `${columnLetters(c)}${r}`, topLeft.value.sheet),
                      ),
                    ),
                  );
                }
                rows.push(values);
              }
              return range(rows);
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
                  const value = toBoolean(entry);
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
                if (Either.isLeft(intersected)) return error(intersected.left);
                return number(
                  name === "ROWS" ? intersected.right.length : (intersected.right[0]?.length ?? 0),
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
              const value = toBoolean(scalar(yield* visit(node.args[0]!)));
              return isError(value) ? value : bool(!value.value);
            }
            const args: Value[] = [];
            for (const arg of node.args) args.push(yield* visit(arg));
            if (["INDEX", "MATCH", "HLOOKUP", "VLOOKUP"].includes(name)) {
              const sourcePosition = name === "INDEX" ? 0 : 1;
              const source = args[sourcePosition];
              const sourceNode = node.args[sourcePosition];
              if (source && isError(source)) return source;
              if (
                source &&
                source._tag !== "Range" &&
                sourceNode?._tag !== "Reference" &&
                sourceNode?._tag !== "Range" &&
                !(sourceNode?._tag === "Binary" && sourceNode.operator === "!")
              )
                return error("#VALUE!");
            }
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
              return aggregate(name, args, referenceArguments);
            return Option.getOrElse(
              pipe(
                builtIn(name, args, options),
                Option.orElse(() => smallExtra(name, args, referenceArguments)),
                Option.orElse(() => smallDate(name, args, options)),
                Option.orElse(() => smallFinance(name, args, referenceArguments)),
                Option.orElse(() => smallLookup(name, args)),
                Option.orElse(() => smallDatabase(name, args, options.criteria)),
                Option.orElse(() => evaluateMediumMath(name, args, referenceArguments)),
                Option.orElse(() => evaluateMediumText(name, args, options)),
                Option.orElse(() => evaluateMediumDate(name, args, options)),
                Option.orElse(() => evaluateMediumStats(name, args, referenceArguments)),
                Option.orElse(() => evaluateMediumLookup(name, args)),
              ),
              () => error("#NAME?"),
            );
          }
        }
      });
    return yield* visit(ast);
  });
}
