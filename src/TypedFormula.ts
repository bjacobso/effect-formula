import { Data, Effect, Option, Schema } from "effect";
import { type GridBounds, parseAddress, sheetOfKey } from "./Address.js";
import {
  type CustomFunction,
  type EvalOptions,
  EvaluationFailure,
  evaluateWithRegistry,
  type FunctionRegistryService,
  offsetReferenceKeys,
  rangeKeys,
  referenceKeys,
} from "./Engine.js";
import type { FormulaType, FunctionSignature } from "./FunctionSignature.js";
import { type Ast, parse, parseSync, type SourceSpan } from "./Parser.js";
import {
  createSessionWithRegistry,
  type FormulaSession,
  type SessionOptions,
  type Update,
} from "./Session.js";
import { bool, error, number, text, type Value } from "./Value.js";

type PrimitiveSchema = typeof Schema.Number | typeof Schema.String | typeof Schema.Boolean;
type ScalarValue = number | string | boolean;
type SchemaValue<S> = S extends Schema.Schema<infer A, infer _I, infer _R> ? A : never;
type Fields = Readonly<Record<string, Schema.Schema.AnyNoContext>>;
type NumericKeys<F extends Fields> = {
  [K in keyof F]: SchemaValue<F[K]> extends number ? K : never;
}[keyof F] &
  string;
type PrimitiveKeys<F extends Fields> = {
  [K in keyof F]: SchemaValue<F[K]> extends ScalarValue ? K : never;
}[keyof F] &
  string;
type Arguments<P extends readonly PrimitiveSchema[]> = {
  readonly [K in keyof P]: SchemaValue<P[K]>;
};
type Expressions<P extends readonly PrimitiveSchema[]> = {
  readonly [K in keyof P]: Expression<SchemaValue<P[K]>>;
};
type ExpressionValue<E> = E extends Expression<infer T> ? T : never;

declare const expressionBrand: unique symbol;
const functionBrand = Symbol("effect-formula/typed-function");
/** An AST expression with a TypeScript successful-result type. Formula errors remain values. */
export interface Expression<out T> {
  readonly ast: Ast;
  readonly [expressionBrand]: () => T;
}

const expression = <T>(ast: Ast): Expression<T> => ({ ast }) as Expression<T>;

function category(schema: Schema.Schema.AnyNoContext): FormulaType | undefined {
  switch (schema.ast._tag) {
    case "NumberKeyword":
      return "Number";
    case "StringKeyword":
      return "Text";
    case "BooleanKeyword":
      return "Boolean";
    default:
      return undefined;
  }
}

function raw(value: Value): unknown {
  return value._tag === "Number" || value._tag === "Text" || value._tag === "Boolean"
    ? value.value
    : undefined;
}

function tagged(value: unknown, type: FormulaType): Value {
  if (type === "Number" && typeof value === "number") return number(value);
  if (type === "Text" && typeof value === "string") return text(value);
  if (type === "Boolean" && typeof value === "boolean") return bool(value);
  return error("#VALUE!");
}

/** A custom function whose schemas drive both static checking and runtime validation. */
export class FormulaFunction<
  P extends readonly PrimitiveSchema[],
  O extends PrimitiveSchema,
  E = EvaluationFailure,
  R = never,
> {
  readonly [functionBrand] = true;
  readonly name: string;
  readonly signature: FunctionSignature;

  constructor(
    name: string,
    readonly parameters: P,
    readonly returns: O,
    readonly run: (args: Arguments<P>) => Effect.Effect<SchemaValue<O>, E, R>,
  ) {
    if (!/^[A-Za-z_][A-Za-z0-9_.]*$/.test(name)) throw new Error(`Invalid function name: ${name}`);
    this.name = name.toUpperCase();
    if (this.name === "IF") throw new Error("IF cannot be replaced in a typed formula");
    this.parameters = Object.freeze([...parameters]) as unknown as P;
    this.signature = Object.freeze({
      parameters: Object.freeze(
        parameters.map((schema) => category(schema)!),
      ) as FunctionSignature["parameters"],
      returns: category(returns)!,
    });
    Object.freeze(this);
  }

  toCustomFunction(): CustomFunction<E, R> {
    return (values) => {
      if (values.length !== this.parameters.length) return Effect.succeed(error("#VALUE!"));
      const decoded: unknown[] = [];
      for (let index = 0; index < values.length; index++) {
        const value = values[index]!;
        if (value._tag === "Error") return Effect.succeed(value);
        const expected = category(this.parameters[index]!);
        if (value._tag !== expected) return Effect.succeed(error("#VALUE!"));
        const result = Schema.decodeUnknownEither(
          this.parameters[index]! as Schema.Schema.AnyNoContext,
        )(raw(value));
        if (result._tag === "Left") return Effect.succeed(error("#VALUE!"));
        decoded.push(result.right);
      }
      return Effect.flatMap(this.run(decoded as Arguments<P>), (output) => {
        const result = Schema.decodeUnknownEither(this.returns as Schema.Schema.AnyNoContext)(
          output,
        );
        return result._tag === "Left"
          ? Effect.succeed(error("#VALUE!"))
          : Effect.succeed(tagged(result.right, this.signature.returns));
      });
    };
  }
}

export const defineFormulaFunction = <
  const P extends readonly PrimitiveSchema[],
  O extends PrimitiveSchema,
  E,
  R,
>(
  name: string,
  parameters: P,
  returns: O,
  run: (args: Arguments<P>) => Effect.Effect<SchemaValue<O>, E, R>,
): FormulaFunction<P, O, E, R> => new FormulaFunction(name, parameters, returns, run);

type RuntimeFunction = Pick<
  FormulaFunction<readonly PrimitiveSchema[], PrimitiveSchema, unknown, unknown>,
  typeof functionBrand | "name" | "signature" | "toCustomFunction"
>;
type FunctionError<F> = F extends { toCustomFunction(): CustomFunction<infer E, infer _R> }
  ? E
  : never;
type FunctionRequirements<F> = F extends { toCustomFunction(): CustomFunction<infer _E, infer R> }
  ? R
  : never;

export interface CheckDiagnostic {
  readonly code: string;
  readonly message: string;
  readonly path: string;
  readonly span?: SourceSpan;
}
export interface CheckResult {
  readonly passed: boolean;
  readonly coverage: "complete" | "partial";
  readonly types: readonly FormulaType[];
  readonly diagnostics: readonly CheckDiagnostic[];
}
export class FormulaCheckFailure extends Data.TaggedError("FormulaCheckFailure")<{
  readonly message: string;
  readonly diagnostics: readonly CheckDiagnostic[];
}> {}
export interface TypedFormulaOptions<C extends Fields> {
  readonly cells?: C;
  readonly grid?: GridBounds;
  readonly maxRangeCells?: number;
}

function decodeValues(
  schemas: Fields,
  input: unknown,
  keyOf: (name: string) => string,
): Effect.Effect<ReadonlyMap<string, Value>, EvaluationFailure> {
  if (typeof input !== "object" || input === null || Array.isArray(input))
    return Effect.fail(new EvaluationFailure({ message: "Invalid typed formula inputs" }));
  const values = new Map<string, Value>();
  for (const [name, rawValue] of Object.entries(input)) {
    const schema = schemas[name];
    if (!schema) return Effect.fail(new EvaluationFailure({ message: `Unknown input ${name}` }));
    const type = category(schema);
    if (!type)
      return Effect.fail(new EvaluationFailure({ message: `Unsupported schema for ${name}` }));
    const decoded = Schema.decodeUnknownEither(schema)(rawValue);
    if (decoded._tag === "Left")
      return Effect.fail(new EvaluationFailure({ message: `Invalid value for ${name}` }));
    const value = tagged(decoded.right, type);
    if (value._tag !== type)
      return Effect.fail(new EvaluationFailure({ message: `Invalid value for ${name}` }));
    values.set(keyOf(name), value);
  }
  return Effect.succeed(values);
}

type StrictParameter = "Number" | "Text" | "Boolean";

interface StrictBuiltInSignature {
  readonly parameters: readonly StrictParameter[];
  readonly optionalParameters?: readonly StrictParameter[];
  readonly returns: FormulaType;
}

const strictBuiltIns: Readonly<Record<string, StrictBuiltInSignature>> = {
  // Zero-arg built-ins
  TRUE: { parameters: [], returns: "Boolean" },
  FALSE: { parameters: [], returns: "Boolean" },
  PI: { parameters: [], returns: "Number" },
  NA: { parameters: [], returns: "Error" },
  // Logical built-ins
  NOT: { parameters: ["Boolean"], returns: "Boolean" },
  // Math built-ins implemented in Engine / SmallExtra / MediumMath
  ABS: { parameters: ["Number"], returns: "Number" },
  INT: { parameters: ["Number"], returns: "Number" },
  SQRT: { parameters: ["Number"], returns: "Number" },
  EXP: { parameters: ["Number"], returns: "Number" },
  LN: { parameters: ["Number"], returns: "Number" },
  LOG10: { parameters: ["Number"], returns: "Number" },
  SIN: { parameters: ["Number"], returns: "Number" },
  COS: { parameters: ["Number"], returns: "Number" },
  TAN: { parameters: ["Number"], returns: "Number" },
  ROUND: { parameters: ["Number"], optionalParameters: ["Number"], returns: "Number" },
  ROUNDUP: { parameters: ["Number"], optionalParameters: ["Number"], returns: "Number" },
  ROUNDDOWN: { parameters: ["Number"], optionalParameters: ["Number"], returns: "Number" },
  FLOOR: { parameters: ["Number"], optionalParameters: ["Number", "Number"], returns: "Number" },
  CEILING: { parameters: ["Number"], optionalParameters: ["Number", "Number"], returns: "Number" },
  SIGN: { parameters: ["Number"], returns: "Number" },
  TRUNC: { parameters: ["Number"], optionalParameters: ["Number"], returns: "Number" },
  LOG: { parameters: ["Number"], optionalParameters: ["Number"], returns: "Number" },
  MOD: { parameters: ["Number", "Number"], returns: "Number" },
  POWER: { parameters: ["Number", "Number"], returns: "Number" },
  // Text built-ins implemented in Engine / SmallExtra / MediumText
  LEN: { parameters: ["Text"], returns: "Number" },
  LOWER: { parameters: ["Text"], returns: "Text" },
  UPPER: { parameters: ["Text"], returns: "Text" },
  TRIM: { parameters: ["Text"], returns: "Text" },
  LEFT: { parameters: ["Text"], optionalParameters: ["Number"], returns: "Text" },
  RIGHT: { parameters: ["Text"], optionalParameters: ["Number"], returns: "Text" },
  MID: { parameters: ["Text", "Number", "Number"], returns: "Text" },
  EXACT: { parameters: ["Text", "Text"], returns: "Boolean" },
  FIND: { parameters: ["Text", "Text"], optionalParameters: ["Number"], returns: "Number" },
  SEARCH: { parameters: ["Text", "Text"], optionalParameters: ["Number"], returns: "Number" },
  SUBSTITUTE: {
    parameters: ["Text", "Text", "Text"],
    optionalParameters: ["Number"],
    returns: "Text",
  },
  REPLACE: { parameters: ["Text", "Number", "Number", "Text"], returns: "Text" },
  VALUE: { parameters: ["Text"], returns: "Number" },
  TEXT: { parameters: ["Number", "Text"], returns: "Text" },
  // Date built-ins implemented in MediumDate
  EDATE: { parameters: ["Number", "Number"], returns: "Number" },
  EOMONTH: { parameters: ["Number", "Number"], returns: "Number" },
  DAYS: { parameters: ["Number", "Number"], returns: "Number" },
};

const infoBuiltIns = new Set([
  "ISBLANK",
  "ISNUMBER",
  "ISTEXT",
  "ISLOGICAL",
  "ISERROR",
  "ISERR",
  "ISNA",
]);

const numericAggregates = new Set(["SUM", "AVERAGE", "MIN", "MAX", "PRODUCT", "MEDIAN"]);

function staticNumber(node: Ast): Option.Option<number> {
  if (node._tag === "Literal" && node.value._tag === "Number") return Option.some(node.value.value);
  if (node._tag === "Unary" && (node.operator === "+" || node.operator === "-")) {
    const inner = staticNumber(node.value);
    if (Option.isSome(inner))
      return Option.some(node.operator === "-" ? -inner.value : inner.value);
  }
  return Option.none();
}

function uniqueTypes(types: readonly FormulaType[]): readonly FormulaType[] {
  return [...new Set(types)];
}

/** Create a typed AST builder and a strict checker for parsed formulas over the same fields. */
export function typedFormula<
  const F extends Fields,
  const FS extends readonly RuntimeFunction[] = readonly [],
  const C extends Fields = Record<never, never>,
>(fields: F, functions: FS = [] as unknown as FS, options: TypedFormulaOptions<C> = {}) {
  for (const name of Object.keys(fields))
    if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(name)) throw new Error(`Invalid field name: ${name}`);
  const cellSchemas = options.cells ?? ({} as C);
  const normalizedCells = new Set<string>();
  for (const name of Object.keys(cellSchemas))
    if (
      !/^[A-Za-z]+[1-9][0-9]*$/.test(name) ||
      Option.isNone(parseAddress(`cell:${name.toUpperCase()}`))
    )
      throw new Error(`Invalid cell address: ${name}`);
    else if (normalizedCells.has(name.toUpperCase()))
      throw new Error(`Duplicate cell address: ${name}`);
    else normalizedCells.add(name.toUpperCase());
  const declarations = new Map<string, FormulaType | undefined>([
    ...Object.entries(fields).map(([name, schema]) => [`field:${name}`, category(schema)] as const),
    ...Object.entries(cellSchemas).map(
      ([name, schema]) => [`cell:${name.toUpperCase()}`, category(schema)] as const,
    ),
  ]);
  const inputSchemas: Readonly<Record<string, Schema.Schema.AnyNoContext>> = Object.fromEntries([
    ...Object.entries(fields).map(([name, schema]) => [`field:${name}`, schema] as const),
    ...Object.entries(cellSchemas).map(
      ([name, schema]) => [`cell:${name.toUpperCase()}`, schema] as const,
    ),
  ]);
  for (const fn of functions)
    if (fn.name === "IF" || fn.name !== fn.name.toUpperCase())
      throw new Error(`Invalid typed function name: ${fn.name}`);
  const registered = new Map(functions.map((fn) => [fn.name, fn]));
  if (registered.size !== functions.length) throw new Error("Duplicate function name");
  const registry = {
    functions: new Map(functions.map((fn) => [fn.name, fn.toCustomFunction()])),
    signatures: new Map(functions.map((fn) => [fn.name, fn.signature])),
  } as FunctionRegistryService<FunctionError<FS[number]>, FunctionRequirements<FS[number]>>;

  const check = (ast: Ast, expected: PrimitiveSchema): CheckResult => {
    const diagnostics: CheckDiagnostic[] = [];
    let coverage: CheckResult["coverage"] = "complete";
    const maxRangeCells = options.maxRangeCells ?? 10000;
    const report = (node: Ast, path: string, code: string, message: string): void => {
      diagnostics.push({ code, message, path, ...(node.span ? { span: node.span } : {}) });
    };
    const unknown = (node: Ast, path: string, message: string): readonly FormulaType[] => {
      coverage = "partial";
      report(node, path, "UnknownCoverage", message);
      return ["Unknown"];
    };
    const knownBoolean = (node: Ast): Option.Option<boolean> => {
      if (node._tag === "Literal" && node.value._tag === "Boolean")
        return Option.some(node.value.value);
      if (
        node._tag === "Call" &&
        node.args.length === 0 &&
        (node.name === "TRUE" || node.name === "FALSE") &&
        !registered.has(node.name)
      )
        return Option.some(node.name === "TRUE");
      return Option.none();
    };
    const isScalarOnly = (types: readonly FormulaType[]): boolean =>
      types.every(
        (type) => type === "Number" || type === "Text" || type === "Boolean" || type === "Error",
      );
    const isDefiniteError = (types: readonly FormulaType[]): boolean =>
      types.length === 1 && types[0] === "Error";
    const inspectDeclaredKeys = (
      node: Ast,
      path: string,
      gridKeys: readonly (readonly string[])[],
      requireNumber: boolean,
    ): boolean => {
      let ok = true;
      for (const key of gridKeys.flat()) {
        if (!declarations.has(key)) {
          unknown(node, path, `Unknown range cell ${key}`);
          return false;
        }
        const cellType = declarations.get(key);
        if (!cellType) {
          unknown(node, path, `Unsupported schema for ${key}`);
          return false;
        }
        if (requireNumber && cellType !== "Number") {
          report(node, path, "RangeType", `Range cell ${key} must be Number`);
          ok = false;
        }
      }
      return ok;
    };
    const inspectRangeNode = (
      node: Extract<Ast, { _tag: "Range" }>,
      path: string,
      requireNumber: boolean,
    ): Option.Option<readonly (readonly string[])[]> => {
      const keys = rangeKeys(node.start, node.end, maxRangeCells, options.grid);
      if (Option.isNone(keys)) {
        unknown(node, path, "Range cannot be expanded");
        return Option.none();
      }
      inspectDeclaredKeys(node, path, keys.value, requireNumber);
      return keys;
    };
    const inspectCellSource = (
      node: Ast,
      path: string,
      fnName: string,
      requireNumber: boolean,
    ): Option.Option<readonly (readonly string[])[]> => {
      if (node._tag !== "Reference" && node._tag !== "Range") {
        report(node, path, "ArgumentType", `${fnName} expects a cell reference or range`);
        return Option.none();
      }
      const keys = referenceKeys(node, maxRangeCells, options.grid);
      if (Option.isNone(keys) || !keys.value[0]?.length) {
        if (node._tag === "Reference" && !node.key.startsWith("cell:")) {
          report(node, path, "ArgumentType", `${fnName} expects a cell reference or range`);
        } else {
          unknown(node, path, "Range cannot be expanded");
        }
        return Option.none();
      }
      inspectDeclaredKeys(node, path, keys.value, requireNumber);
      return keys;
    };
    const typesForKeys = (keys: readonly string[]): readonly FormulaType[] => {
      const collected: FormulaType[] = [];
      for (const key of keys) {
        const cellType = declarations.get(key);
        if (cellType) collected.push(cellType);
      }
      return uniqueTypes(collected);
    };
    const infer = (node: Ast, path: string): readonly FormulaType[] => {
      switch (node._tag) {
        case "Missing":
          return ["Blank"];
        case "Literal":
          return [node.value._tag];
        case "Reference": {
          if (!declarations.has(node.key))
            return unknown(node, path, `Unknown reference ${node.key}`);
          const type = declarations.get(node.key);
          return type ? [type] : unknown(node, path, `Unsupported schema for ${node.key}`);
        }
        case "Range": {
          const keys = inspectRangeNode(node, path, false);
          return Option.isNone(keys) ? ["Unknown"] : ["Range"];
        }
        case "Unary": {
          const value = infer(node.value, `${path}.value`);
          if (node.operator === "+") return value;
          if (!value.every((type) => type === "Number" || type === "Error"))
            report(node.value, `${path}.value`, "OperandType", `${node.operator} requires Number`);
          return isDefiniteError(value)
            ? ["Error"]
            : value.includes("Error")
              ? ["Number", "Error"]
              : ["Number"];
        }
        case "Binary": {
          const left = infer(node.left, `${path}.left`);
          const right = infer(node.right, `${path}.right`);
          if (["+", "-", "*", "/", "^"].includes(node.operator)) {
            if (!left.every((type) => type === "Number" || type === "Error"))
              report(node.left, `${path}.left`, "OperandType", `${node.operator} requires Number`);
            if (!right.every((type) => type === "Number" || type === "Error"))
              report(
                node.right,
                `${path}.right`,
                "OperandType",
                `${node.operator} requires Number`,
              );
            if (isDefiniteError(left) || isDefiniteError(right)) return ["Error"];
            return left.includes("Error") || right.includes("Error")
              ? ["Number", "Error"]
              : ["Number"];
          }
          if (node.operator === "&") {
            if (!left.every((type) => type === "Text" || type === "Error"))
              report(node.left, `${path}.left`, "OperandType", "& requires Text");
            if (!right.every((type) => type === "Text" || type === "Error"))
              report(node.right, `${path}.right`, "OperandType", "& requires Text");
            if (isDefiniteError(left) || isDefiniteError(right)) return ["Error"];
            return left.includes("Error") || right.includes("Error") ? ["Text", "Error"] : ["Text"];
          }
          if (["=", "<>", "<", "<=", ">", ">="].includes(node.operator)) {
            const leftNonError = left.filter((type) => type !== "Error");
            const rightNonError = right.filter((type) => type !== "Error");
            const compatible =
              leftNonError.length === 1 &&
              rightNonError.length === 1 &&
              leftNonError[0] === rightNonError[0] &&
              (leftNonError[0] === "Number" ||
                leftNonError[0] === "Text" ||
                leftNonError[0] === "Boolean");
            if (!isDefiniteError(left) && !isDefiniteError(right) && !compatible)
              report(node, path, "OperandType", "Comparison requires matching operand types");
            if (isDefiniteError(left) || isDefiniteError(right)) return ["Error"];
            return left.includes("Error") || right.includes("Error")
              ? ["Boolean", "Error"]
              : ["Boolean"];
          }
          return unknown(node, path, `Unsupported operator ${node.operator}`);
        }
        case "Call": {
          if (node.name === "IF") {
            if (node.args.length !== 3) {
              report(node, path, "Arity", "IF requires three arguments in strict formulas");
              return ["Unknown"];
            }
            const conditionNode = node.args[0]!;
            const condition = infer(conditionNode, `${path}.args[0]`);
            if (!condition.every((type) => type === "Boolean" || type === "Error"))
              report(conditionNode, `${path}.args[0]`, "ArgumentType", "IF requires Boolean");
            if (isDefiniteError(condition)) return ["Error"];
            const known = knownBoolean(conditionNode);
            if (Option.isSome(known)) {
              const branchIndex = known.value ? 1 : 2;
              return infer(node.args[branchIndex]!, `${path}.args[${branchIndex}]`);
            }
            const yes = infer(node.args[1]!, `${path}.args[1]`);
            const no = infer(node.args[2]!, `${path}.args[2]`);
            return uniqueTypes([
              ...yes,
              ...no,
              ...(condition.includes("Error") ? ["Error" as const] : []),
            ]);
          }
          const fn = registered.get(node.name);
          if (fn) {
            if (node.args.length !== fn.signature.parameters.length) {
              report(
                node,
                path,
                "Arity",
                `${node.name} expects ${fn.signature.parameters.length} arguments`,
              );
              return ["Unknown"];
            }
            let possibleError = false;
            let definiteError = false;
            node.args.forEach((arg, index) => {
              const types = infer(arg, `${path}.args[${index}]`);
              if (types.includes("Error")) possibleError = true;
              if (isDefiniteError(types)) definiteError = true;
              const expectedType = fn.signature.parameters[index];
              if (!types.every((type) => type === expectedType || type === "Error"))
                report(
                  arg,
                  `${path}.args[${index}]`,
                  "ArgumentType",
                  `${node.name} expects ${expectedType}`,
                );
            });
            return definiteError
              ? ["Error"]
              : possibleError
                ? [fn.signature.returns, "Error"]
                : [fn.signature.returns];
          }
          if (node.name === "IFERROR") {
            if (node.args.length !== 2) {
              report(node, path, "Arity", "IFERROR expects 2 arguments");
              return ["Error"];
            }
            const firstNode = node.args[0]!;
            const first = infer(firstNode, `${path}.args[0]`);
            if (firstNode._tag === "Literal" && firstNode.value._tag !== "Error") return first;
            const fallback = infer(node.args[1]!, `${path}.args[1]`);
            if (isDefiniteError(first)) return fallback;
            return uniqueTypes([...first.filter((type) => type !== "Error"), ...fallback]);
          }
          if (node.name === "IFNA") {
            if (node.args.length !== 2) {
              report(node, path, "Arity", "IFNA expects 2 arguments");
              return ["Error"];
            }
            const firstNode = node.args[0]!;
            const first = infer(firstNode, `${path}.args[0]`);
            if (firstNode._tag === "Literal" && firstNode.value._tag !== "Error") return first;
            const fallback = infer(node.args[1]!, `${path}.args[1]`);
            return uniqueTypes([...first, ...fallback]);
          }
          if (node.name === "IFS") {
            if (node.args.length < 2 || node.args.length % 2 !== 0) {
              report(node, path, "Arity", "IFS expects an even number of arguments");
              return ["Error"];
            }
            const branchTypes: FormulaType[] = [];
            let guaranteed = false;
            for (let i = 0; i < node.args.length; i += 2) {
              const condNode = node.args[i]!;
              const condTypes = infer(condNode, `${path}.args[${i}]`);
              if (!condTypes.every((type) => type === "Boolean" || type === "Error"))
                report(condNode, `${path}.args[${i}]`, "ArgumentType", "IFS expects Boolean");
              if (condTypes.includes("Error")) branchTypes.push("Error");
              const known = knownBoolean(condNode);
              if (Option.isSome(known) && known.value === false) continue;
              const valTypes = infer(node.args[i + 1]!, `${path}.args[${i + 1}]`);
              branchTypes.push(...valTypes);
              if (Option.isSome(known) && known.value === true) {
                guaranteed = true;
                break;
              }
            }
            if (!guaranteed) branchTypes.push("Error");
            return uniqueTypes(branchTypes);
          }
          if (node.name === "SWITCH") {
            if (node.args.length < 3) {
              report(node, path, "Arity", "SWITCH expects at least 3 arguments");
              return ["Error"];
            }
            const exprNode = node.args[0]!;
            const exprTypes = infer(exprNode, `${path}.args[0]`);
            if (!isScalarOnly(exprTypes))
              report(exprNode, `${path}.args[0]`, "ArgumentType", "SWITCH expects a scalar value");
            const exprNonError = exprTypes.filter((type) => type !== "Error");
            const branchTypes: FormulaType[] = [];
            if (exprTypes.includes("Error")) branchTypes.push("Error");
            const pairEnd = node.args.length - ((node.args.length - 1) % 2);
            for (let i = 1; i < pairEnd; i += 2) {
              const caseNode = node.args[i]!;
              const caseTypes = infer(caseNode, `${path}.args[${i}]`);
              const caseNonError = caseTypes.filter((type) => type !== "Error");
              if (
                exprNonError.length === 1 &&
                caseNonError.length > 0 &&
                !caseNonError.every((type) => type === exprNonError[0])
              ) {
                report(
                  caseNode,
                  `${path}.args[${i}]`,
                  "ArgumentType",
                  `SWITCH case expects ${exprNonError[0]}`,
                );
              }
              if (caseTypes.includes("Error")) branchTypes.push("Error");
              branchTypes.push(...infer(node.args[i + 1]!, `${path}.args[${i + 1}]`));
            }
            if (pairEnd < node.args.length) {
              branchTypes.push(...infer(node.args[pairEnd]!, `${path}.args[${pairEnd}]`));
            } else {
              branchTypes.push("Error");
            }
            return uniqueTypes(branchTypes);
          }
          if (node.name === "CONCATENATE") {
            if (!node.args.length) {
              report(node, path, "Arity", "CONCATENATE expects an argument");
              return ["Error"];
            }
            let definiteError = false;
            let possibleError = false;
            node.args.forEach((arg, index) => {
              const types = infer(arg, `${path}.args[${index}]`);
              if (types.includes("Error")) possibleError = true;
              if (isDefiniteError(types)) definiteError = true;
              if (!types.every((type) => type === "Text" || type === "Error"))
                report(arg, `${path}.args[${index}]`, "ArgumentType", "CONCATENATE expects Text");
            });
            return definiteError ? ["Error"] : possibleError ? ["Text", "Error"] : ["Text"];
          }
          if (node.name === "SUMIFS" || node.name === "COUNTIFS" || node.name === "AVERAGEIFS") {
            const hasTarget = node.name !== "COUNTIFS";
            const minArgs = hasTarget ? 3 : 2;
            const pairStart = hasTarget ? 1 : 0;
            if (node.args.length < minArgs || (node.args.length - pairStart) % 2 !== 0) {
              report(node, path, "Arity", `${node.name} has invalid argument count`);
              return ["Error"];
            }
            let expectedRows: number | undefined;
            let expectedCols: number | undefined;
            const checkShape = (
              arg: Ast,
              argPath: string,
              keysOpt: Option.Option<readonly (readonly string[])[]>,
            ) => {
              if (Option.isNone(keysOpt)) return;
              const rows = keysOpt.value.length;
              const cols = keysOpt.value[0]?.length ?? 0;
              if (expectedRows === undefined) {
                expectedRows = rows;
                expectedCols = cols;
              } else if (rows !== expectedRows || cols !== expectedCols) {
                report(arg, argPath, "RangeShape", `${node.name} ranges must have matching shapes`);
              }
            };
            if (hasTarget) {
              checkShape(
                node.args[0]!,
                `${path}.args[0]`,
                inspectCellSource(node.args[0]!, `${path}.args[0]`, node.name, true),
              );
            }
            let definiteError = false;
            let possibleError = false;
            for (let i = pairStart; i < node.args.length; i += 2) {
              checkShape(
                node.args[i]!,
                `${path}.args[${i}]`,
                inspectCellSource(node.args[i]!, `${path}.args[${i}]`, node.name, false),
              );
              const critNode = node.args[i + 1]!;
              const critTypes = infer(critNode, `${path}.args[${i + 1}]`);
              if (!isScalarOnly(critTypes))
                report(
                  critNode,
                  `${path}.args[${i + 1}]`,
                  "ArgumentType",
                  `${node.name} expects a scalar criterion`,
                );
              if (critTypes.includes("Error")) possibleError = true;
              if (isDefiniteError(critTypes)) definiteError = true;
            }
            if (definiteError) return ["Error"];
            return possibleError ? ["Number", "Error"] : ["Number"];
          }
          if (node.name === "XLOOKUP") {
            if (node.args.length < 3 || node.args.length > 6) {
              report(node, path, "Arity", "XLOOKUP expects 3 to 6 arguments");
              return ["Error"];
            }
            const lookupNode = node.args[0]!;
            const lookupTypes = infer(lookupNode, `${path}.args[0]`);
            if (!isScalarOnly(lookupTypes))
              report(
                lookupNode,
                `${path}.args[0]`,
                "ArgumentType",
                "XLOOKUP expects a scalar lookup value",
              );
            const lookupKeysOpt = inspectCellSource(
              node.args[1]!,
              `${path}.args[1]`,
              "XLOOKUP",
              false,
            );
            const returnKeysOpt = inspectCellSource(
              node.args[2]!,
              `${path}.args[2]`,
              "XLOOKUP",
              false,
            );
            if (
              Option.isSome(lookupKeysOpt) &&
              lookupKeysOpt.value.length > 1 &&
              (lookupKeysOpt.value[0]?.length ?? 0) > 1
            ) {
              report(
                node.args[1]!,
                `${path}.args[1]`,
                "RangeShape",
                "XLOOKUP lookup_array must be a single row or column",
              );
            }
            if (Option.isSome(lookupKeysOpt) && Option.isSome(returnKeysOpt)) {
              const lRows = lookupKeysOpt.value.length;
              const lCols = lookupKeysOpt.value[0]?.length ?? 0;
              const rRows = returnKeysOpt.value.length;
              const rCols = returnKeysOpt.value[0]?.length ?? 0;
              const isHoriz = lRows === 1 && lCols > 1;
              if (lRows * lCols > 1 && (isHoriz ? rCols !== lCols : rRows !== lRows)) {
                report(
                  node.args[2]!,
                  `${path}.args[2]`,
                  "RangeShape",
                  "XLOOKUP return_array dimension must match lookup_array",
                );
              }
            }
            const fallbackTypes =
              node.args[3] && node.args[3]._tag !== "Missing"
                ? infer(node.args[3], `${path}.args[3]`)
                : undefined;
            let matchModeTypes: readonly FormulaType[] = ["Number"];
            if (node.args[4] && node.args[4]._tag !== "Missing") {
              matchModeTypes = infer(node.args[4], `${path}.args[4]`);
              if (!matchModeTypes.every((type) => type === "Number" || type === "Error"))
                report(node.args[4], `${path}.args[4]`, "ArgumentType", "XLOOKUP expects Number");
              const knownMode = staticNumber(node.args[4]);
              if (Option.isSome(knownMode) && ![-1, 0, 1, 2].includes(Math.trunc(knownMode.value)))
                report(
                  node.args[4],
                  `${path}.args[4]`,
                  "ArgumentType",
                  "XLOOKUP match_mode must be -1, 0, 1, or 2",
                );
            }
            let searchModeTypes: readonly FormulaType[] = ["Number"];
            if (node.args[5] && node.args[5]._tag !== "Missing") {
              searchModeTypes = infer(node.args[5], `${path}.args[5]`);
              if (!searchModeTypes.every((type) => type === "Number" || type === "Error"))
                report(node.args[5], `${path}.args[5]`, "ArgumentType", "XLOOKUP expects Number");
              const knownSearch = staticNumber(node.args[5]);
              if (
                Option.isSome(knownSearch) &&
                ![-2, -1, 1, 2].includes(Math.trunc(knownSearch.value))
              )
                report(
                  node.args[5],
                  `${path}.args[5]`,
                  "ArgumentType",
                  "XLOOKUP search_mode must be -2, -1, 1, or 2",
                );
            }
            if (
              isDefiniteError(lookupTypes) ||
              isDefiniteError(matchModeTypes) ||
              isDefiniteError(searchModeTypes)
            )
              return ["Error"];
            if (Option.isNone(returnKeysOpt)) return ["Unknown"];
            const resultTypes = typesForKeys(returnKeysOpt.value.flat());
            if (!resultTypes.length) return ["Unknown"];
            const possibleError =
              lookupTypes.includes("Error") ||
              matchModeTypes.includes("Error") ||
              searchModeTypes.includes("Error");
            return uniqueTypes([
              ...resultTypes,
              ...(fallbackTypes ?? []),
              ...(possibleError ? ["Error" as const] : []),
            ]);
          }
          if (node.name === "CHOOSE") {
            if (node.args.length < 2) {
              report(node, path, "Arity", "CHOOSE expects at least 2 arguments");
              return ["Error"];
            }
            const indexNode = node.args[0]!;
            const indexTypes = infer(indexNode, `${path}.args[0]`);
            if (!indexTypes.every((type) => type === "Number" || type === "Error"))
              report(indexNode, `${path}.args[0]`, "ArgumentType", "CHOOSE expects Number");
            if (isDefiniteError(indexTypes)) return ["Error"];
            const knownIndex = staticNumber(indexNode);
            if (Option.isSome(knownIndex)) {
              const selected = Math.trunc(knownIndex.value);
              if (selected < 1 || selected >= node.args.length) {
                report(
                  indexNode,
                  `${path}.args[0]`,
                  "ArgumentType",
                  "CHOOSE index is out of range",
                );
                return ["Error"];
              }
              return infer(node.args[selected]!, `${path}.args[${selected}]`);
            }
            const branchTypes = node.args
              .slice(1)
              .flatMap((arg, offset) => infer(arg, `${path}.args[${offset + 1}]`));
            return uniqueTypes(["Error", ...branchTypes]);
          }
          if (node.name === "AND" || node.name === "OR" || node.name === "XOR") {
            if (!node.args.length) {
              report(node, path, "Arity", `${node.name} expects an argument`);
              return ["Error"];
            }
            let definiteError = false;
            let possibleError = false;
            node.args.forEach((arg, index) => {
              const types = infer(arg, `${path}.args[${index}]`);
              if (types.includes("Error")) possibleError = true;
              if (isDefiniteError(types)) definiteError = true;
              if (!types.every((type) => type === "Boolean" || type === "Error"))
                report(
                  arg,
                  `${path}.args[${index}]`,
                  "ArgumentType",
                  `${node.name} expects Boolean`,
                );
            });
            return definiteError ? ["Error"] : possibleError ? ["Boolean", "Error"] : ["Boolean"];
          }
          if (infoBuiltIns.has(node.name)) {
            if (node.args.length !== 1) {
              report(node, path, "Arity", `${node.name} expects 1 argument`);
              return ["Error"];
            }
            const arg = node.args[0]!;
            const types = infer(arg, `${path}.args[0]`);
            if (types.includes("Range"))
              report(arg, `${path}.args[0]`, "ArgumentType", `${node.name} expects a scalar value`);
            return ["Boolean"];
          }
          if (numericAggregates.has(node.name)) {
            if (!node.args.length) {
              report(node, path, "Arity", `${node.name} expects an argument`);
              return ["Error"];
            }
            let definiteError = false;
            let possibleError = false;
            node.args.forEach((arg, index) => {
              const argPath = `${path}.args[${index}]`;
              if (arg._tag === "Range") {
                inspectRangeNode(arg, argPath, true);
                return;
              }
              const types = infer(arg, argPath);
              if (!types.every((type) => type === "Number" || type === "Error"))
                report(
                  arg,
                  argPath,
                  "ArgumentType",
                  `${node.name} expects Number or numeric range`,
                );
              if (types.includes("Error")) possibleError = true;
              if (isDefiniteError(types)) definiteError = true;
            });
            return definiteError ? ["Error"] : possibleError ? ["Number", "Error"] : ["Number"];
          }
          if (node.name === "COUNT" || node.name === "COUNTA") {
            if (!node.args.length) {
              report(node, path, "Arity", `${node.name} expects an argument`);
              return ["Error"];
            }
            node.args.forEach((arg, index) => {
              infer(arg, `${path}.args[${index}]`);
            });
            return ["Number"];
          }
          if (node.name === "COUNTBLANK") {
            if (node.args.length !== 1) {
              report(node, path, "Arity", "COUNTBLANK expects 1 argument");
              return ["Error"];
            }
            const arg = node.args[0]!;
            if (arg._tag !== "Reference" && arg._tag !== "Range") {
              report(
                arg,
                `${path}.args[0]`,
                "ArgumentType",
                "COUNTBLANK expects a reference or range",
              );
              return ["Error"];
            }
            infer(arg, `${path}.args[0]`);
            return ["Number"];
          }
          if (node.name === "COUNTIF" || node.name === "SUMIF" || node.name === "AVERAGEIF") {
            const maxArgs = node.name === "COUNTIF" ? 2 : 3;
            if (node.args.length < 2 || node.args.length > maxArgs) {
              report(
                node,
                path,
                "Arity",
                maxArgs === 2
                  ? `${node.name} expects 2 arguments`
                  : `${node.name} expects 2 to 3 arguments`,
              );
              return ["Error"];
            }
            const sourceNode = node.args[0]!;
            const requireNumericSource = node.name !== "COUNTIF" && node.args.length === 2;
            inspectCellSource(sourceNode, `${path}.args[0]`, node.name, requireNumericSource);
            const criterionNode = node.args[1]!;
            const criterionTypes = infer(criterionNode, `${path}.args[1]`);
            if (!isScalarOnly(criterionTypes))
              report(
                criterionNode,
                `${path}.args[1]`,
                "ArgumentType",
                `${node.name} expects a scalar criterion`,
              );
            if (node.args[2]) {
              const resultNode = node.args[2];
              const resultPath = `${path}.args[2]`;
              if (resultNode._tag !== "Reference" && resultNode._tag !== "Range") {
                report(
                  resultNode,
                  resultPath,
                  "ArgumentType",
                  `${node.name} expects a cell reference or range`,
                );
              } else {
                const offset = offsetReferenceKeys(
                  sourceNode,
                  resultNode,
                  maxRangeCells,
                  options.grid,
                );
                if (Option.isNone(offset)) {
                  if (resultNode._tag === "Reference" && !resultNode.key.startsWith("cell:")) {
                    report(
                      resultNode,
                      resultPath,
                      "ArgumentType",
                      `${node.name} expects a cell reference or range`,
                    );
                  } else {
                    unknown(resultNode, resultPath, "Range cannot be expanded");
                  }
                } else {
                  inspectDeclaredKeys(resultNode, resultPath, offset.value, true);
                }
              }
            }
            if (isDefiniteError(criterionTypes)) return ["Error"];
            return criterionTypes.includes("Error") ? ["Number", "Error"] : ["Number"];
          }
          if (node.name === "MATCH") {
            if (node.args.length < 2 || node.args.length > 3) {
              report(node, path, "Arity", "MATCH expects 2 to 3 arguments");
              return ["Error"];
            }
            const lookupNode = node.args[0]!;
            const lookupTypes = infer(lookupNode, `${path}.args[0]`);
            if (!isScalarOnly(lookupTypes))
              report(
                lookupNode,
                `${path}.args[0]`,
                "ArgumentType",
                "MATCH expects a scalar lookup value",
              );
            const rangeKeysOpt = inspectCellSource(
              node.args[1]!,
              `${path}.args[1]`,
              "MATCH",
              false,
            );
            if (
              Option.isSome(rangeKeysOpt) &&
              rangeKeysOpt.value.length > 1 &&
              (rangeKeysOpt.value[0]?.length ?? 0) > 1
            )
              report(
                node.args[1]!,
                `${path}.args[1]`,
                "RangeShape",
                "MATCH requires a single-row or single-column range",
              );
            let modeTypes: readonly FormulaType[] = ["Number"];
            if (node.args[2]) {
              const modeNode = node.args[2];
              modeTypes = infer(modeNode, `${path}.args[2]`);
              if (!modeTypes.every((type) => type === "Number" || type === "Error"))
                report(modeNode, `${path}.args[2]`, "ArgumentType", "MATCH expects Number");
              const knownMode = staticNumber(modeNode);
              if (Option.isSome(knownMode) && ![-1, 0, 1].includes(knownMode.value))
                report(
                  modeNode,
                  `${path}.args[2]`,
                  "ArgumentType",
                  "MATCH mode must be -1, 0, or 1",
                );
            }
            if (isDefiniteError(lookupTypes) || isDefiniteError(modeTypes)) return ["Error"];
            return lookupTypes.includes("Error") || modeTypes.includes("Error")
              ? ["Number", "Error"]
              : ["Number"];
          }
          if (node.name === "INDEX") {
            if (node.args.length < 1 || node.args.length > 4) {
              report(node, path, "Arity", "INDEX expects 1 to 4 arguments");
              return ["Error"];
            }
            const sourceKeysOpt = inspectCellSource(
              node.args[0]!,
              `${path}.args[0]`,
              "INDEX",
              false,
            );
            let definiteError = false;
            let possibleError = false;
            let knownRow: number | undefined = 0;
            let knownCol: number | undefined = 0;
            if (node.args[1] && node.args[1]._tag !== "Missing") {
              const rowNode = node.args[1];
              const rowTypes = infer(rowNode, `${path}.args[1]`);
              if (!rowTypes.every((type) => type === "Number" || type === "Error"))
                report(rowNode, `${path}.args[1]`, "ArgumentType", "INDEX expects Number");
              if (rowTypes.includes("Error")) possibleError = true;
              if (isDefiniteError(rowTypes)) definiteError = true;
              const staticRow = staticNumber(rowNode);
              knownRow = Option.isSome(staticRow) ? Math.trunc(staticRow.value) : undefined;
            }
            if (node.args[2] && node.args[2]._tag !== "Missing") {
              const colNode = node.args[2];
              const colTypes = infer(colNode, `${path}.args[2]`);
              if (!colTypes.every((type) => type === "Number" || type === "Error"))
                report(colNode, `${path}.args[2]`, "ArgumentType", "INDEX expects Number");
              if (colTypes.includes("Error")) possibleError = true;
              if (isDefiniteError(colTypes)) definiteError = true;
              const staticCol = staticNumber(colNode);
              knownCol = Option.isSome(staticCol) ? Math.trunc(staticCol.value) : undefined;
            }
            if (node.args[3] && node.args[3]._tag !== "Missing") {
              const areaNode = node.args[3];
              const areaTypes = infer(areaNode, `${path}.args[3]`);
              if (!areaTypes.every((type) => type === "Number" || type === "Error"))
                report(areaNode, `${path}.args[3]`, "ArgumentType", "INDEX expects Number");
              if (areaTypes.includes("Error")) possibleError = true;
              if (isDefiniteError(areaTypes)) definiteError = true;
              const staticArea = staticNumber(areaNode);
              if (Option.isSome(staticArea) && staticArea.value !== 1)
                report(areaNode, `${path}.args[3]`, "ArgumentType", "INDEX area must be 1");
            }
            if (definiteError) return ["Error"];
            if (Option.isNone(sourceKeysOpt)) return ["Unknown"];
            const gridKeys = sourceKeysOpt.value;
            const numRows = gridKeys.length;
            const numCols = gridKeys[0]?.length ?? 0;
            if (knownRow !== undefined && (knownRow < 0 || knownRow > numRows)) {
              report(
                node.args[1] ?? node,
                `${path}.args[1]`,
                "ArgumentType",
                "INDEX row is out of range",
              );
              return ["Error"];
            }
            if (knownCol !== undefined && (knownCol < 0 || knownCol > numCols)) {
              report(
                node.args[2] ?? node,
                `${path}.args[2]`,
                "ArgumentType",
                "INDEX column is out of range",
              );
              return ["Error"];
            }
            if (knownRow === 0 || knownCol === 0)
              return possibleError ? ["Range", "Error"] : ["Range"];
            let targetKeys: readonly string[];
            if (knownRow !== undefined && knownCol !== undefined) {
              targetKeys = [gridKeys[knownRow - 1]![knownCol - 1]!];
            } else if (knownRow !== undefined) {
              targetKeys = gridKeys[knownRow - 1]!;
            } else if (knownCol !== undefined) {
              targetKeys = gridKeys.map((row) => row[knownCol - 1]!);
            } else {
              targetKeys = gridKeys.flat();
            }
            const resultTypes = typesForKeys(targetKeys);
            if (!resultTypes.length) return ["Unknown"];
            return possibleError ? uniqueTypes([...resultTypes, "Error"]) : resultTypes;
          }
          if (node.name === "VLOOKUP" || node.name === "HLOOKUP") {
            if (node.args.length < 3 || node.args.length > 4) {
              report(node, path, "Arity", `${node.name} expects 3 to 4 arguments`);
              return ["Error"];
            }
            const lookupNode = node.args[0]!;
            const lookupTypes = infer(lookupNode, `${path}.args[0]`);
            if (!isScalarOnly(lookupTypes))
              report(
                lookupNode,
                `${path}.args[0]`,
                "ArgumentType",
                `${node.name} expects a scalar lookup value`,
              );
            const tableKeysOpt = inspectCellSource(
              node.args[1]!,
              `${path}.args[1]`,
              node.name,
              false,
            );
            const indexNode = node.args[2]!;
            const indexTypes = infer(indexNode, `${path}.args[2]`);
            if (!indexTypes.every((type) => type === "Number" || type === "Error"))
              report(indexNode, `${path}.args[2]`, "ArgumentType", `${node.name} expects Number`);
            let approxTypes: readonly FormulaType[] = ["Boolean"];
            if (node.args[3]) {
              const approxNode = node.args[3];
              approxTypes = infer(approxNode, `${path}.args[3]`);
              if (!approxTypes.every((type) => type === "Boolean" || type === "Error"))
                report(
                  approxNode,
                  `${path}.args[3]`,
                  "ArgumentType",
                  `${node.name} expects Boolean`,
                );
            }
            if (
              isDefiniteError(lookupTypes) ||
              isDefiniteError(indexTypes) ||
              isDefiniteError(approxTypes)
            )
              return ["Error"];
            if (Option.isNone(tableKeysOpt)) return ["Unknown"];
            const gridKeys = tableKeysOpt.value;
            const bound = node.name === "VLOOKUP" ? (gridKeys[0]?.length ?? 0) : gridKeys.length;
            const staticOrdinal = staticNumber(indexNode);
            let targetKeys: readonly string[];
            if (Option.isSome(staticOrdinal)) {
              const ordinal = Math.trunc(staticOrdinal.value);
              if (ordinal < 1 || ordinal > bound) {
                report(
                  indexNode,
                  `${path}.args[2]`,
                  "ArgumentType",
                  `${node.name} index is out of range`,
                );
                return ["Error"];
              }
              targetKeys =
                node.name === "VLOOKUP"
                  ? gridKeys.map((row) => row[ordinal - 1]!)
                  : gridKeys[ordinal - 1]!;
            } else {
              targetKeys = gridKeys.flat();
            }
            const resultTypes = typesForKeys(targetKeys);
            if (!resultTypes.length) return ["Unknown"];
            const possibleError =
              lookupTypes.includes("Error") ||
              indexTypes.includes("Error") ||
              approxTypes.includes("Error");
            return possibleError ? uniqueTypes([...resultTypes, "Error"]) : resultTypes;
          }
          const builtIn = strictBuiltIns[node.name];
          if (builtIn) {
            const minArgs = builtIn.parameters.length;
            const maxArgs = minArgs + (builtIn.optionalParameters?.length ?? 0);
            if (node.args.length < minArgs || node.args.length > maxArgs) {
              report(
                node,
                path,
                "Arity",
                minArgs === maxArgs
                  ? minArgs === 0
                    ? `${node.name} expects no arguments`
                    : `${node.name} expects ${minArgs} argument${minArgs === 1 ? "" : "s"}`
                  : `${node.name} expects ${minArgs} to ${maxArgs} arguments`,
              );
              return ["Error"];
            }
            const expectedParams = [
              ...builtIn.parameters,
              ...(builtIn.optionalParameters ?? []),
            ].slice(0, node.args.length);
            let possibleError = false;
            let definiteError = false;
            node.args.forEach((arg, index) => {
              const types = infer(arg, `${path}.args[${index}]`);
              if (types.includes("Error")) possibleError = true;
              if (isDefiniteError(types)) definiteError = true;
              const expectedType = expectedParams[index]!;
              if (!types.every((type) => type === expectedType || type === "Error"))
                report(
                  arg,
                  `${path}.args[${index}]`,
                  "ArgumentType",
                  `${node.name} expects ${expectedType}`,
                );
            });
            if (definiteError) return ["Error"];
            if (builtIn.returns === "Error") return ["Error"];
            return possibleError ? [builtIn.returns, "Error"] : [builtIn.returns];
          }
          return unknown(node, path, `Unknown function ${node.name}`);
        }
      }
    };
    const types = infer(ast, "root");
    const expectedType = category(expected)!;
    if (
      !types.includes(expectedType) ||
      types.some((type) => type !== expectedType && type !== "Error")
    )
      report(ast, "root", "ResultType", `Expected ${expectedType} result`);
    return {
      passed: diagnostics.length === 0 && coverage === "complete",
      coverage,
      types,
      diagnostics,
    };
  };

  function sumIf(
    range: Expression<readonly number[]>,
    criterion: Expression<ScalarValue>,
  ): Expression<number>;
  function sumIf(
    range: Expression<readonly ScalarValue[]>,
    criterion: Expression<ScalarValue>,
    sumRange: Expression<readonly number[]>,
  ): Expression<number>;
  function sumIf(
    range: Expression<readonly ScalarValue[]>,
    criterion: Expression<ScalarValue>,
    sumRange?: Expression<readonly number[]>,
  ): Expression<number> {
    return expression({
      _tag: "Call",
      name: "SUMIF",
      args: sumRange ? [range.ast, criterion.ast, sumRange.ast] : [range.ast, criterion.ast],
    });
  }

  function averageIf(
    range: Expression<readonly number[]>,
    criterion: Expression<ScalarValue>,
  ): Expression<number>;
  function averageIf(
    range: Expression<readonly ScalarValue[]>,
    criterion: Expression<ScalarValue>,
    averageRange: Expression<readonly number[]>,
  ): Expression<number>;
  function averageIf(
    range: Expression<readonly ScalarValue[]>,
    criterion: Expression<ScalarValue>,
    averageRange?: Expression<readonly number[]>,
  ): Expression<number> {
    return expression({
      _tag: "Call",
      name: "AVERAGEIF",
      args: averageRange
        ? [range.ast, criterion.ast, averageRange.ast]
        : [range.ast, criterion.ast],
    });
  }

  return {
    registry,
    inputSchemas,
    evaluate: (ast: Ast, options: EvalOptions = {}) => evaluateWithRegistry(ast, registry, options),
    createSession: (sessionOptions: Omit<SessionOptions, "inputSchemas"> = {}) =>
      Effect.map(
        createSessionWithRegistry(registry, { ...sessionOptions, inputSchemas }),
        (
          session,
        ): FormulaSession<
          FunctionError<FS[number]> | FormulaCheckFailure,
          FunctionRequirements<FS[number]>
        > => ({
          get: session.get,
          snapshot: session.snapshot,
          changes: session.changes,
          recalculateVolatile: session.recalculateVolatile,
          update: (updates) =>
            Effect.gen(function* () {
              const checked: Update[] = [];
              for (const update of updates) {
                if (update._tag === "Input" && !inputSchemas[update.key])
                  return yield* Effect.fail(
                    new EvaluationFailure({ message: `Unknown typed input ${update.key}` }),
                  );
                if (update._tag !== "Formula") {
                  checked.push(update);
                  continue;
                }
                const schema = inputSchemas[update.key];
                if (!schema || !category(schema))
                  return yield* Effect.fail(
                    new FormulaCheckFailure({
                      message: `No supported output schema for ${update.key}`,
                      diagnostics: [
                        {
                          code: "UnknownOutput",
                          message: `No supported output schema for ${update.key}`,
                          path: "root",
                        },
                      ],
                    }),
                  );
                const sheet = sheetOfKey(update.key);
                const ast =
                  typeof update.formula === "string"
                    ? yield* parse(update.formula, {
                        ...sessionOptions,
                        captureSpans: true,
                        ...(Option.isSome(sheet) ? { currentSheet: sheet.value } : {}),
                      })
                    : update.formula;
                const result = check(ast, schema as PrimitiveSchema);
                if (!result.passed)
                  return yield* Effect.fail(
                    new FormulaCheckFailure({
                      message: `Formula for ${update.key} did not pass strict checking`,
                      diagnostics: result.diagnostics,
                    }),
                  );
                checked.push({ ...update, formula: ast });
              }
              return yield* session.update(checked);
            }),
        }),
      ),
    decodeInputs: (input: unknown) => decodeValues(fields, input, (name) => `field:${name}`),
    decodeCells: (input: unknown) =>
      decodeValues(cellSchemas, input, (name) => `cell:${name.toUpperCase()}`),
    ref<K extends keyof F & string>(name: K): Expression<SchemaValue<F[K]>> {
      return expression({ _tag: "Reference", key: `field:${name}` });
    },
    cell<K extends keyof C & string>(name: K): Expression<SchemaValue<C[K]>> {
      return expression({ _tag: "Reference", key: `cell:${name.toUpperCase()}` });
    },
    range<S extends NumericKeys<C>, E extends NumericKeys<C>>(
      start: S,
      end: E,
    ): Expression<readonly number[]> {
      const startKey = `cell:${start.toUpperCase()}`;
      const endKey = `cell:${end.toUpperCase()}`;
      const keys = rangeKeys(startKey, endKey, options.maxRangeCells ?? 10000, options.grid);
      if (
        Option.isNone(keys) ||
        keys.value.flat().some((key) => declarations.get(key) !== "Number")
      )
        throw new Error(`Range ${start}:${end} requires declared Number cells`);
      return expression({ _tag: "Range", start: startKey, end: endKey });
    },
    cellRange<S extends PrimitiveKeys<C>, E extends PrimitiveKeys<C>>(
      start: S,
      end: E,
    ): Expression<readonly ScalarValue[]> {
      const startKey = `cell:${start.toUpperCase()}`;
      const endKey = `cell:${end.toUpperCase()}`;
      const keys = rangeKeys(startKey, endKey, options.maxRangeCells ?? 10000, options.grid);
      if (Option.isNone(keys) || keys.value.flat().some((key) => !declarations.get(key)))
        throw new Error(`Range ${start}:${end} requires declared primitive cells`);
      return expression({ _tag: "Range", start: startKey, end: endKey });
    },
    number: (value: number): Expression<number> =>
      expression({ _tag: "Literal", value: number(value) }),
    text: (value: string): Expression<string> =>
      expression({ _tag: "Literal", value: text(value) }),
    boolean: (value: boolean): Expression<boolean> =>
      expression({ _tag: "Literal", value: bool(value) }),
    negate: (value: Expression<number>): Expression<number> =>
      expression({ _tag: "Unary", operator: "-", value: value.ast }),
    add: (left: Expression<number>, right: Expression<number>): Expression<number> =>
      expression({ _tag: "Binary", operator: "+", left: left.ast, right: right.ast }),
    subtract: (left: Expression<number>, right: Expression<number>): Expression<number> =>
      expression({ _tag: "Binary", operator: "-", left: left.ast, right: right.ast }),
    multiply: (left: Expression<number>, right: Expression<number>): Expression<number> =>
      expression({ _tag: "Binary", operator: "*", left: left.ast, right: right.ast }),
    divide: (left: Expression<number>, right: Expression<number>): Expression<number> =>
      expression({ _tag: "Binary", operator: "/", left: left.ast, right: right.ast }),
    power: (left: Expression<number>, right: Expression<number>): Expression<number> =>
      expression({ _tag: "Binary", operator: "^", left: left.ast, right: right.ast }),
    concat: (left: Expression<string>, right: Expression<string>): Expression<string> =>
      expression({ _tag: "Binary", operator: "&", left: left.ast, right: right.ast }),
    equal<T extends ScalarValue>(
      left: Expression<T>,
      right: Expression<NoInfer<T>>,
    ): Expression<boolean> {
      return expression({ _tag: "Binary", operator: "=", left: left.ast, right: right.ast });
    },
    notEqual<T extends ScalarValue>(
      left: Expression<T>,
      right: Expression<NoInfer<T>>,
    ): Expression<boolean> {
      return expression({ _tag: "Binary", operator: "<>", left: left.ast, right: right.ast });
    },
    lessThan: (left: Expression<number>, right: Expression<number>): Expression<boolean> =>
      expression({ _tag: "Binary", operator: "<", left: left.ast, right: right.ast }),
    lessThanOrEqual: (left: Expression<number>, right: Expression<number>): Expression<boolean> =>
      expression({ _tag: "Binary", operator: "<=", left: left.ast, right: right.ast }),
    greaterThan: (left: Expression<number>, right: Expression<number>): Expression<boolean> =>
      expression({ _tag: "Binary", operator: ">", left: left.ast, right: right.ast }),
    greaterThanOrEqual: (
      left: Expression<number>,
      right: Expression<number>,
    ): Expression<boolean> =>
      expression({ _tag: "Binary", operator: ">=", left: left.ast, right: right.ast }),
    and: (
      first: Expression<boolean>,
      ...rest: readonly Expression<boolean>[]
    ): Expression<boolean> =>
      expression({ _tag: "Call", name: "AND", args: [first.ast, ...rest.map((arg) => arg.ast)] }),
    or: (
      first: Expression<boolean>,
      ...rest: readonly Expression<boolean>[]
    ): Expression<boolean> =>
      expression({ _tag: "Call", name: "OR", args: [first.ast, ...rest.map((arg) => arg.ast)] }),
    xor: (
      first: Expression<boolean>,
      ...rest: readonly Expression<boolean>[]
    ): Expression<boolean> =>
      expression({ _tag: "Call", name: "XOR", args: [first.ast, ...rest.map((arg) => arg.ast)] }),
    not: (value: Expression<boolean>): Expression<boolean> =>
      expression({ _tag: "Call", name: "NOT", args: [value.ast] }),
    if<T, U>(
      condition: Expression<boolean>,
      yes: Expression<T>,
      no: Expression<U>,
    ): Expression<T | U> {
      return expression({ _tag: "Call", name: "IF", args: [condition.ast, yes.ast, no.ast] });
    },
    ifError<T, U>(value: Expression<T>, fallback: Expression<U>): Expression<T | U> {
      return expression({ _tag: "Call", name: "IFERROR", args: [value.ast, fallback.ast] });
    },
    ifNa<T, U>(value: Expression<T>, fallback: Expression<U>): Expression<T | U> {
      return expression({ _tag: "Call", name: "IFNA", args: [value.ast, fallback.ast] });
    },
    ifs<T extends ScalarValue>(
      ...pairs: readonly [
        Expression<boolean>,
        Expression<T>,
        ...(Expression<boolean> | Expression<T>)[],
      ]
    ): Expression<T> {
      return expression({ _tag: "Call", name: "IFS", args: pairs.map((arg) => arg.ast) });
    },
    switch<K extends ScalarValue, V extends ScalarValue>(
      value: Expression<K>,
      ...branches: readonly [Expression<K>, Expression<V>, ...(Expression<K> | Expression<V>)[]]
    ): Expression<V> {
      return expression({
        _tag: "Call",
        name: "SWITCH",
        args: [value.ast, ...branches.map((arg) => arg.ast)],
      });
    },
    choose<const Choices extends readonly [Expression<ScalarValue>, ...Expression<ScalarValue>[]]>(
      index: Expression<number>,
      ...choices: Choices
    ): Expression<ExpressionValue<Choices[number]>> {
      return expression({
        _tag: "Call",
        name: "CHOOSE",
        args: [index.ast, ...choices.map((choice) => choice.ast)],
      });
    },
    abs: (value: Expression<number>): Expression<number> =>
      expression({ _tag: "Call", name: "ABS", args: [value.ast] }),
    round: (value: Expression<number>, digits?: Expression<number>): Expression<number> =>
      expression({
        _tag: "Call",
        name: "ROUND",
        args: digits ? [value.ast, digits.ast] : [value.ast],
      }),
    roundUp: (value: Expression<number>, digits?: Expression<number>): Expression<number> =>
      expression({
        _tag: "Call",
        name: "ROUNDUP",
        args: digits ? [value.ast, digits.ast] : [value.ast],
      }),
    roundDown: (value: Expression<number>, digits?: Expression<number>): Expression<number> =>
      expression({
        _tag: "Call",
        name: "ROUNDDOWN",
        args: digits ? [value.ast, digits.ast] : [value.ast],
      }),
    floor: (
      value: Expression<number>,
      significance?: Expression<number>,
      mode?: Expression<number>,
    ): Expression<number> =>
      expression({
        _tag: "Call",
        name: "FLOOR",
        args: mode
          ? [value.ast, significance ? significance.ast : { _tag: "Missing" }, mode.ast]
          : significance
            ? [value.ast, significance.ast]
            : [value.ast],
      }),
    ceiling: (
      value: Expression<number>,
      significance?: Expression<number>,
      mode?: Expression<number>,
    ): Expression<number> =>
      expression({
        _tag: "Call",
        name: "CEILING",
        args: mode
          ? [value.ast, significance ? significance.ast : { _tag: "Missing" }, mode.ast]
          : significance
            ? [value.ast, significance.ast]
            : [value.ast],
      }),
    sign: (value: Expression<number>): Expression<number> =>
      expression({ _tag: "Call", name: "SIGN", args: [value.ast] }),
    trunc: (value: Expression<number>, digits?: Expression<number>): Expression<number> =>
      expression({
        _tag: "Call",
        name: "TRUNC",
        args: digits ? [value.ast, digits.ast] : [value.ast],
      }),
    int: (value: Expression<number>): Expression<number> =>
      expression({ _tag: "Call", name: "INT", args: [value.ast] }),
    mod: (left: Expression<number>, right: Expression<number>): Expression<number> =>
      expression({ _tag: "Call", name: "MOD", args: [left.ast, right.ast] }),
    sqrt: (value: Expression<number>): Expression<number> =>
      expression({ _tag: "Call", name: "SQRT", args: [value.ast] }),
    sum: (
      first: Expression<number> | Expression<readonly number[]>,
      ...rest: readonly (Expression<number> | Expression<readonly number[]>)[]
    ): Expression<number> =>
      expression({ _tag: "Call", name: "SUM", args: [first.ast, ...rest.map((arg) => arg.ast)] }),
    average: (
      first: Expression<number> | Expression<readonly number[]>,
      ...rest: readonly (Expression<number> | Expression<readonly number[]>)[]
    ): Expression<number> =>
      expression({
        _tag: "Call",
        name: "AVERAGE",
        args: [first.ast, ...rest.map((arg) => arg.ast)],
      }),
    min: (
      first: Expression<number> | Expression<readonly number[]>,
      ...rest: readonly (Expression<number> | Expression<readonly number[]>)[]
    ): Expression<number> =>
      expression({ _tag: "Call", name: "MIN", args: [first.ast, ...rest.map((arg) => arg.ast)] }),
    max: (
      first: Expression<number> | Expression<readonly number[]>,
      ...rest: readonly (Expression<number> | Expression<readonly number[]>)[]
    ): Expression<number> =>
      expression({ _tag: "Call", name: "MAX", args: [first.ast, ...rest.map((arg) => arg.ast)] }),
    product: (
      first: Expression<number> | Expression<readonly number[]>,
      ...rest: readonly (Expression<number> | Expression<readonly number[]>)[]
    ): Expression<number> =>
      expression({
        _tag: "Call",
        name: "PRODUCT",
        args: [first.ast, ...rest.map((arg) => arg.ast)],
      }),
    median: (
      first: Expression<number> | Expression<readonly number[]>,
      ...rest: readonly (Expression<number> | Expression<readonly number[]>)[]
    ): Expression<number> =>
      expression({
        _tag: "Call",
        name: "MEDIAN",
        args: [first.ast, ...rest.map((arg) => arg.ast)],
      }),
    concatenate: (
      first: Expression<string>,
      ...rest: readonly Expression<string>[]
    ): Expression<string> =>
      expression({
        _tag: "Call",
        name: "CONCATENATE",
        args: [first.ast, ...rest.map((arg) => arg.ast)],
      }),
    len: (value: Expression<string>): Expression<number> =>
      expression({ _tag: "Call", name: "LEN", args: [value.ast] }),
    lower: (value: Expression<string>): Expression<string> =>
      expression({ _tag: "Call", name: "LOWER", args: [value.ast] }),
    upper: (value: Expression<string>): Expression<string> =>
      expression({ _tag: "Call", name: "UPPER", args: [value.ast] }),
    trim: (value: Expression<string>): Expression<string> =>
      expression({ _tag: "Call", name: "TRIM", args: [value.ast] }),
    left: (value: Expression<string>, count?: Expression<number>): Expression<string> =>
      expression({
        _tag: "Call",
        name: "LEFT",
        args: count ? [value.ast, count.ast] : [value.ast],
      }),
    right: (value: Expression<string>, count?: Expression<number>): Expression<string> =>
      expression({
        _tag: "Call",
        name: "RIGHT",
        args: count ? [value.ast, count.ast] : [value.ast],
      }),
    mid: (
      value: Expression<string>,
      start: Expression<number>,
      length: Expression<number>,
    ): Expression<string> =>
      expression({ _tag: "Call", name: "MID", args: [value.ast, start.ast, length.ast] }),
    exact: (left: Expression<string>, right: Expression<string>): Expression<boolean> =>
      expression({ _tag: "Call", name: "EXACT", args: [left.ast, right.ast] }),
    find: (
      needle: Expression<string>,
      haystack: Expression<string>,
      start?: Expression<number>,
    ): Expression<number> =>
      expression({
        _tag: "Call",
        name: "FIND",
        args: start ? [needle.ast, haystack.ast, start.ast] : [needle.ast, haystack.ast],
      }),
    search: (
      needle: Expression<string>,
      haystack: Expression<string>,
      start?: Expression<number>,
    ): Expression<number> =>
      expression({
        _tag: "Call",
        name: "SEARCH",
        args: start ? [needle.ast, haystack.ast, start.ast] : [needle.ast, haystack.ast],
      }),
    formatText: (value: Expression<number>, format: Expression<string>): Expression<string> =>
      expression({ _tag: "Call", name: "TEXT", args: [value.ast, format.ast] }),
    edate: (startDate: Expression<number>, months: Expression<number>): Expression<number> =>
      expression({ _tag: "Call", name: "EDATE", args: [startDate.ast, months.ast] }),
    eomonth: (startDate: Expression<number>, months: Expression<number>): Expression<number> =>
      expression({ _tag: "Call", name: "EOMONTH", args: [startDate.ast, months.ast] }),
    days: (endDate: Expression<number>, startDate: Expression<number>): Expression<number> =>
      expression({ _tag: "Call", name: "DAYS", args: [endDate.ast, startDate.ast] }),
    substitute: (
      source: Expression<string>,
      oldText: Expression<string>,
      newText: Expression<string>,
      instance?: Expression<number>,
    ): Expression<string> =>
      expression({
        _tag: "Call",
        name: "SUBSTITUTE",
        args: instance
          ? [source.ast, oldText.ast, newText.ast, instance.ast]
          : [source.ast, oldText.ast, newText.ast],
      }),
    replace: (
      source: Expression<string>,
      start: Expression<number>,
      length: Expression<number>,
      replacement: Expression<string>,
    ): Expression<string> =>
      expression({
        _tag: "Call",
        name: "REPLACE",
        args: [source.ast, start.ast, length.ast, replacement.ast],
      }),
    value: (input: Expression<string>): Expression<number> =>
      expression({ _tag: "Call", name: "VALUE", args: [input.ast] }),
    isBlank: (value: Expression<ScalarValue>): Expression<boolean> =>
      expression({ _tag: "Call", name: "ISBLANK", args: [value.ast] }),
    isNumber: (value: Expression<ScalarValue>): Expression<boolean> =>
      expression({ _tag: "Call", name: "ISNUMBER", args: [value.ast] }),
    isText: (value: Expression<ScalarValue>): Expression<boolean> =>
      expression({ _tag: "Call", name: "ISTEXT", args: [value.ast] }),
    isLogical: (value: Expression<ScalarValue>): Expression<boolean> =>
      expression({ _tag: "Call", name: "ISLOGICAL", args: [value.ast] }),
    isError: (value: Expression<ScalarValue>): Expression<boolean> =>
      expression({ _tag: "Call", name: "ISERROR", args: [value.ast] }),
    isErr: (value: Expression<ScalarValue>): Expression<boolean> =>
      expression({ _tag: "Call", name: "ISERR", args: [value.ast] }),
    isNa: (value: Expression<ScalarValue>): Expression<boolean> =>
      expression({ _tag: "Call", name: "ISNA", args: [value.ast] }),
    count: (
      first: Expression<ScalarValue> | Expression<readonly ScalarValue[]>,
      ...rest: readonly (Expression<ScalarValue> | Expression<readonly ScalarValue[]>)[]
    ): Expression<number> =>
      expression({ _tag: "Call", name: "COUNT", args: [first.ast, ...rest.map((arg) => arg.ast)] }),
    countA: (
      first: Expression<ScalarValue> | Expression<readonly ScalarValue[]>,
      ...rest: readonly (Expression<ScalarValue> | Expression<readonly ScalarValue[]>)[]
    ): Expression<number> =>
      expression({
        _tag: "Call",
        name: "COUNTA",
        args: [first.ast, ...rest.map((arg) => arg.ast)],
      }),
    countBlank: (target: Expression<readonly ScalarValue[]>): Expression<number> =>
      expression({ _tag: "Call", name: "COUNTBLANK", args: [target.ast] }),
    countIf: (
      range: Expression<readonly ScalarValue[]>,
      criterion: Expression<ScalarValue>,
    ): Expression<number> =>
      expression({ _tag: "Call", name: "COUNTIF", args: [range.ast, criterion.ast] }),
    sumIf,
    averageIf,
    sumIfs: (
      sumRange: Expression<readonly number[]>,
      criteriaRange: Expression<readonly ScalarValue[]>,
      criterion: Expression<ScalarValue>,
      ...more: readonly (Expression<readonly ScalarValue[]> | Expression<ScalarValue>)[]
    ): Expression<number> =>
      expression({
        _tag: "Call",
        name: "SUMIFS",
        args: [sumRange.ast, criteriaRange.ast, criterion.ast, ...more.map((arg) => arg.ast)],
      }),
    countIfs: (
      criteriaRange: Expression<readonly ScalarValue[]>,
      criterion: Expression<ScalarValue>,
      ...more: readonly (Expression<readonly ScalarValue[]> | Expression<ScalarValue>)[]
    ): Expression<number> =>
      expression({
        _tag: "Call",
        name: "COUNTIFS",
        args: [criteriaRange.ast, criterion.ast, ...more.map((arg) => arg.ast)],
      }),
    averageIfs: (
      averageRange: Expression<readonly number[]>,
      criteriaRange: Expression<readonly ScalarValue[]>,
      criterion: Expression<ScalarValue>,
      ...more: readonly (Expression<readonly ScalarValue[]> | Expression<ScalarValue>)[]
    ): Expression<number> =>
      expression({
        _tag: "Call",
        name: "AVERAGEIFS",
        args: [averageRange.ast, criteriaRange.ast, criterion.ast, ...more.map((arg) => arg.ast)],
      }),
    xlookup: <R extends ScalarValue>(
      lookup: Expression<ScalarValue>,
      lookupRange: Expression<readonly ScalarValue[]>,
      returnRange: Expression<readonly R[]>,
      ifNotFound?: Expression<R>,
      matchMode?: Expression<number>,
      searchMode?: Expression<number>,
    ): Expression<R> => {
      const args: Ast[] = [lookup.ast, lookupRange.ast, returnRange.ast];
      if (ifNotFound !== undefined || matchMode !== undefined || searchMode !== undefined) {
        args.push(ifNotFound ? ifNotFound.ast : { _tag: "Missing" });
      }
      if (matchMode !== undefined || searchMode !== undefined) {
        args.push(matchMode ? matchMode.ast : { _tag: "Missing" });
      }
      if (searchMode !== undefined) {
        args.push(searchMode.ast);
      }
      return expression({ _tag: "Call", name: "XLOOKUP", args });
    },
    match: (
      lookup: Expression<ScalarValue>,
      lookupRange: Expression<readonly ScalarValue[]>,
      mode?: Expression<number>,
    ): Expression<number> =>
      expression({
        _tag: "Call",
        name: "MATCH",
        args: mode ? [lookup.ast, lookupRange.ast, mode.ast] : [lookup.ast, lookupRange.ast],
      }),
    call<P extends readonly PrimitiveSchema[], O extends PrimitiveSchema, E, R>(
      fn: FormulaFunction<P, O, E, R>,
      ...args: Expressions<P>
    ): Expression<SchemaValue<O>> {
      if (registered.get(fn.name) !== fn) throw new Error(`Unregistered function ${fn.name}`);
      return expression({ _tag: "Call", name: fn.name, args: args.map((arg) => arg.ast) });
    },
    parse: (source: string): Ast => parseSync(source, { captureSpans: true }),
    check,
  };
}
