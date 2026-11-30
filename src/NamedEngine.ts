import { Effect, Layer, Option, Schema, type Stream } from "effect";
import {
  type Compatibility,
  EvaluationFailure,
  evaluateWithServices,
  FunctionRegistry,
  type FunctionRegistryService,
  ReferenceResolver,
  type ResolutionFailure,
} from "./Engine.js";
import {
  type Ast,
  type Dialect,
  ParseError,
  type ParseOptions,
  parse,
  parseSync,
  references,
} from "./Parser.js";
import {
  createSessionWithRegistry,
  type Revision,
  type SessionOptions,
  type Update,
} from "./Session.js";
import {
  blank,
  bool,
  error,
  FormulaErrorCode,
  number,
  type Scalar,
  text,
  type Value,
} from "./Value.js";

export type PlainValue =
  | null
  | number
  | string
  | boolean
  | { readonly error: FormulaErrorCode }
  | ReadonlyArray<ReadonlyArray<PlainValue>>;

/**
 * Policy for resolving referenced `name:` identifiers that are not explicitly bound.
 * - `"declared"` (default): bind names listed in `declaredNames` to `convertValue(undefined)` (`Blank`); others return `#NAME?`.
 * - `"all"`: bind every missing referenced name to `convertValue(undefined)` (`Blank`).
 * - `"none"`: leave every missing referenced name unbound (`#NAME?`).
 * - `(name: string) => boolean`: predicate receiving the normalized lowercase bare name (e.g. `"form.q1"`).
 */
export type MissingBindingPolicy = "all" | "declared" | "none" | ((name: string) => boolean);

export interface NamedEngineOptions extends SessionOptions {
  /** Formula syntax dialect. Defaults to `"excel"`. */
  readonly dialect?: Dialect;
  /** Evaluation compatibility mode. Defaults to `"openformula"`. */
  readonly compatibility?: Compatibility;
  /** Converter from raw host values to formula `Scalar` values. Defaults to `defaultConvertValue`. */
  readonly convertValue?: (value: unknown) => Scalar;
  /** Policy for resolving referenced names that have not been bound. Defaults to `"declared"`. */
  readonly bindMissing?: MissingBindingPolicy;
  /** Names considered declared when `bindMissing` is `"declared"`. */
  readonly declaredNames?: Iterable<string>;
}

export interface NamedEngine {
  readonly setValue: (
    name: string,
    rawValue: unknown,
  ) => Effect.Effect<Revision, ParseError | ResolutionFailure | EvaluationFailure>;
  readonly setValues: (
    record: Readonly<Record<string, unknown>>,
  ) => Effect.Effect<Revision, ParseError | ResolutionFailure | EvaluationFailure>;
  readonly setFormula: (
    name: string,
    formula: string | Ast,
  ) => Effect.Effect<Revision, ParseError | ResolutionFailure | EvaluationFailure>;
  readonly setFormulas: (
    record: Readonly<Record<string, string | Ast>>,
  ) => Effect.Effect<Revision, ParseError | ResolutionFailure | EvaluationFailure>;
  readonly remove: (
    name: string,
  ) => Effect.Effect<Revision, ParseError | ResolutionFailure | EvaluationFailure>;
  readonly get: (name: string) => Effect.Effect<Value, ResolutionFailure | EvaluationFailure>;
  readonly getPlain: (
    name: string,
  ) => Effect.Effect<PlainValue, ResolutionFailure | EvaluationFailure>;
  readonly snapshot: () => Effect.Effect<ReadonlyMap<string, Value>>;
  readonly snapshotPlain: () => Effect.Effect<ReadonlyMap<string, PlainValue>>;
  readonly recalculateVolatile: () => Effect.Effect<
    Revision,
    ResolutionFailure | EvaluationFailure
  >;
  readonly changes: Stream.Stream<Revision>;
}

const definedNamePattern = /^[A-Za-z_][A-Za-z0-9_.]*$/;
const isFormulaErrorCode = Schema.is(FormulaErrorCode);

function isPlainError(value: unknown): value is { readonly error: FormulaErrorCode } {
  return (
    typeof value === "object" &&
    value !== null &&
    "error" in value &&
    isFormulaErrorCode((value as { readonly error: unknown }).error)
  );
}

/** Normalize a bare or prefixed named identifier (e.g. `"form.q1"`) to canonical `name:<UPPERCASE>`. */
export function normalizeName(name: string): Option.Option<string> {
  const bare = name.startsWith("name:") ? name.slice("name:".length) : name;
  return definedNamePattern.test(bare) ? Option.some(`name:${bare.toUpperCase()}`) : Option.none();
}

function validateName(name: string): Effect.Effect<string, EvaluationFailure> {
  return Option.match(normalizeName(name), {
    onNone: () => Effect.fail(new EvaluationFailure({ message: `Invalid defined name: ${name}` })),
    onSome: Effect.succeed,
  });
}

/** Convert an engine `Value` into a plain JavaScript value. */
export function toPlainValue(value: Value): PlainValue {
  switch (value._tag) {
    case "Blank":
      return null;
    case "Number":
    case "Text":
    case "Boolean":
      return value.value;
    case "Error":
      return { error: value.code };
    case "Range":
      return value.rows.map((row) => row.map(toPlainValue));
  }
}

export type FormulaValidationResult =
  | { readonly ok: true; readonly ast: Ast }
  | { readonly ok: false; readonly error?: ParseError; readonly message: string };

/**
 * Extract the unique list of referenced named-expression identifiers from a formula string or AST.
 *
 * - When given a formula string, parses with `captureSpans: true` (defaulting `dialect: "excel"`)
 *   and preserves each identifier's original spelling/casing in source order.
 * - When given a pre-parsed `Ast`, returns the unique unprefixed `name:` keys (stripped of `"name:"`).
 */
export function referencedNames(
  formula: string | Ast,
  options: ParseOptions = {},
): ReadonlyArray<string> {
  const source = typeof formula === "string" ? formula : undefined;
  const ast: Ast =
    typeof formula === "string"
      ? parseSync(formula, { ...options, dialect: options.dialect ?? "excel", captureSpans: true })
      : formula;
  const seen = new Set<string>();
  const names: string[] = [];
  const visit = (node: Ast): void => {
    switch (node._tag) {
      case "Reference":
        if (node.key.startsWith("name:") && !seen.has(node.key)) {
          seen.add(node.key);
          if (source !== undefined && node.span) {
            let raw = source.slice(node.span.start, node.span.end).trim();
            while (raw.startsWith("(") && raw.endsWith(")")) {
              raw = raw.slice(1, -1).trim();
            }
            if (raw.startsWith("$$")) raw = raw.slice(2);
            names.push(raw);
          } else {
            names.push(node.key.slice("name:".length));
          }
        }
        break;
      case "Unary":
        visit(node.value);
        break;
      case "Binary":
        visit(node.left);
        visit(node.right);
        break;
      case "Call":
        for (const arg of node.args) visit(arg);
        break;
    }
  };
  visit(ast);
  return names;
}

function checkParenthesisBalance(source: string): "ok" | "unmatched_close" | "missing_close" {
  let depth = 0;
  let inDoubleQuote = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!;
    if (inDoubleQuote) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
          i++;
        } else {
          inDoubleQuote = false;
        }
      }
      continue;
    }
    if (ch === '"') {
      inDoubleQuote = true;
    } else if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth--;
      if (depth < 0) return "unmatched_close";
    }
  }
  return depth > 0 ? "missing_close" : "ok";
}

function describeParseError(trimmed: string, err: ParseError): string {
  if (err.message === "Unclosed string") {
    return 'Unclosed double quote (") in formula';
  }
  if (
    err.message === "Unclosed quoted sheet name" ||
    err.message === "Expected ! after quoted sheet name" ||
    err.message === "Invalid sheet name"
  ) {
    return 'Single quotes are not supported for text; use double quotes (") instead';
  }
  const balance = checkParenthesisBalance(trimmed);
  if (balance === "unmatched_close") {
    return 'Unmatched closing parenthesis ")"';
  }
  if (balance === "missing_close" || err.message === "Expected )") {
    return 'Missing closing parenthesis ")"';
  }
  if (err.message === "Expected expression") {
    return "Incomplete expression: expected a value or operand";
  }
  return err.message;
}

/**
 * Validate a formula string synchronously and return either its parsed `Ast`
 * or a human-friendly validation failure (with the underlying `ParseError` when available).
 */
export function validateFormula(
  formula: string,
  options: ParseOptions = {},
): FormulaValidationResult {
  const trimmed = formula.trim();
  if (trimmed.length === 0) {
    return { ok: false, message: "Formula cannot be empty" };
  }
  if (!trimmed.startsWith("=")) {
    return { ok: false, message: 'Formula must start with "="' };
  }
  try {
    const ast = parseSync(trimmed, { ...options, dialect: options.dialect ?? "excel" });
    return { ok: true, ast };
  } catch (cause) {
    const parseError =
      cause instanceof ParseError
        ? cause
        : new ParseError({
            message: cause instanceof Error ? cause.message : String(cause),
            offset: 0,
          });
    return {
      ok: false,
      error: parseError,
      message: describeParseError(trimmed, parseError),
    };
  }
}

/**
 * Default host-value converter:
 * - `null` / `undefined` -> `Blank`
 * - `boolean` -> `Boolean`
 * - `number` -> `Number` (non-finite -> `#NUM!`)
 * - `string` -> `Text`
 * - `Array` (including non-string elements) -> comma-joined `Text`
 * - `{ error: FormulaErrorCode }` -> `Error`
 * - `symbol` -> `Text` (`value.toString()`)
 * - plain objects / records -> `Text` (`JSON.stringify(value)`)
 * - other values -> `#VALUE!`
 */
export function defaultConvertValue(value: unknown): Scalar {
  if (value === null || value === undefined) return blank;
  if (typeof value === "boolean") return bool(value);
  if (typeof value === "number") return number(value);
  if (typeof value === "string") return text(value);
  if (Array.isArray(value)) return text(value.join(","));
  if (isPlainError(value)) return error(value.error);
  if (typeof value === "symbol") return text(value.toString());
  if (typeof value === "object") {
    try {
      const serialized = JSON.stringify(value);
      return serialized !== undefined ? text(serialized) : error("#VALUE!");
    } catch {
      return error("#VALUE!");
    }
  }
  return error("#VALUE!");
}

/**
 * Converter preset matching HyperFormula form/production coercion policy:
 * canonical safe integer strings (e.g. `"7956297"`, `"0"`, `"-42"`) become `Number`,
 * while leading zeros (`"071824288"`, `"001234567"`), dates (`"2026-01-01"`),
 * and >15-digit / unsafe integer IDs (`"12345678901234567890"`) stay `Text`.
 */
export function numericStringConvertValue(value: unknown): Scalar {
  if (typeof value === "string") {
    const numeric = Number(value);
    return Number.isSafeInteger(numeric) && String(numeric) === value
      ? number(numeric)
      : text(value);
  }
  return defaultConvertValue(value);
}

/** Convert an arbitrary host value into a formula `Scalar` using `convertValue` (defaults to `defaultConvertValue`). */
export function fromPlainValue(
  value: unknown,
  convertValue: (value: unknown) => Scalar = defaultConvertValue,
): Scalar {
  return convertValue(value);
}

function convertSafe(
  value: unknown,
  convertValue: (value: unknown) => Scalar,
): Effect.Effect<Scalar, EvaluationFailure> {
  return Effect.try({
    try: () => fromPlainValue(value, convertValue),
    catch: (cause) =>
      new EvaluationFailure({
        message: cause instanceof Error ? cause.message : String(cause),
      }),
  });
}

function buildDeclaredKeys(declaredNames?: Iterable<string>): ReadonlySet<string> {
  const keys = new Set<string>();
  if (!declaredNames) return keys;
  for (const name of declaredNames) {
    const key = normalizeName(name);
    if (Option.isSome(key)) keys.add(key.value);
  }
  return keys;
}

function shouldBindMissing(
  key: string,
  policy: MissingBindingPolicy,
  declaredKeys: ReadonlySet<string>,
): boolean {
  if (policy === "all") return true;
  if (policy === "none") return false;
  if (policy === "declared") return declaredKeys.has(key);
  return policy(key.slice("name:".length).toLowerCase());
}

const emptyRegistry: FunctionRegistryService = { functions: new Map() };

function resolveFunctionRegistry(): Effect.Effect<FunctionRegistryService> {
  return Effect.map(Effect.serviceOption(FunctionRegistry), (opt) =>
    Option.getOrElse(opt, () => emptyRegistry),
  );
}

/** One-shot evaluation of a named-expression formula against a plain data record. */
export function evaluateNamed(
  formula: string | Ast,
  data: Readonly<Record<string, unknown>> = {},
  options: NamedEngineOptions = {},
): Effect.Effect<Value, ParseError | EvaluationFailure | ResolutionFailure> {
  return Effect.gen(function* () {
    const dialect: Dialect = options.dialect ?? "excel";
    const compatibility: Compatibility = options.compatibility ?? "openformula";
    const convertValue = options.convertValue ?? defaultConvertValue;
    const bindMissing: MissingBindingPolicy = options.bindMissing ?? "declared";
    const declaredKeys = buildDeclaredKeys(options.declaredNames);

    const ast =
      typeof formula === "string" ? yield* parse(formula, { ...options, dialect }) : formula;

    const dataMap = new Map<string, unknown>();
    for (const [name, raw] of Object.entries(data)) {
      const normalized = normalizeName(name);
      if (Option.isSome(normalized)) dataMap.set(normalized.value, raw);
    }

    const bound = new Map<string, Value>();
    for (const key of references(ast)) {
      if (!key.startsWith("name:")) continue;
      if (dataMap.has(key)) {
        bound.set(key, yield* convertSafe(dataMap.get(key), convertValue));
      } else if (shouldBindMissing(key, bindMissing, declaredKeys)) {
        bound.set(key, yield* convertSafe(undefined, convertValue));
      }
    }

    const registry = yield* resolveFunctionRegistry();
    return yield* evaluateWithServices(
      ast,
      registry,
      {
        get: (key: string) =>
          Effect.succeed(bound.get(key) ?? error(key.startsWith("name:") ? "#NAME?" : "#REF!")),
      },
      { ...options, compatibility },
    );
  });
}

/** One-shot evaluation of a named-expression formula returning a plain JS value. */
export function evaluateNamedPlain(
  formula: string | Ast,
  data: Readonly<Record<string, unknown>> = {},
  options: NamedEngineOptions = {},
): Effect.Effect<PlainValue, ParseError | EvaluationFailure | ResolutionFailure> {
  return Effect.map(evaluateNamed(formula, data, options), toPlainValue);
}

/** Create a stateful, incremental named-expression engine backed by `FormulaSession`. */
export function createNamedEngine(options: NamedEngineOptions = {}): Effect.Effect<NamedEngine> {
  return Effect.gen(function* () {
    const dialect: Dialect = options.dialect ?? "excel";
    const compatibility: Compatibility = options.compatibility ?? "openformula";
    const convertValue = options.convertValue ?? defaultConvertValue;
    const bindMissing: MissingBindingPolicy = options.bindMissing ?? "declared";
    const declaredKeys = buildDeclaredKeys(options.declaredNames);

    const normalizedInputSchemas = options.inputSchemas
      ? Object.fromEntries(
          Object.entries(options.inputSchemas).map(([name, schema]) => {
            const key = normalizeName(name);
            return [Option.isSome(key) ? key.value : name, schema];
          }),
        )
      : undefined;

    const sessionOptions: SessionOptions = {
      ...options,
      dialect,
      compatibility,
      ...(normalizedInputSchemas ? { inputSchemas: normalizedInputSchemas } : {}),
    };

    const registry = yield* resolveFunctionRegistry();
    const resolver = Layer.succeed(ReferenceResolver, {
      get: (key: string) => {
        if (!key.startsWith("name:")) return Effect.succeed(error("#REF!"));
        if (shouldBindMissing(key, bindMissing, declaredKeys))
          return convertSafe(undefined, convertValue);
        return Effect.succeed(error("#NAME?"));
      },
    });

    const session = yield* createSessionWithRegistry(registry, sessionOptions).pipe(
      Effect.provide(resolver),
    );

    const setValues = (
      record: Readonly<Record<string, unknown>>,
    ): Effect.Effect<Revision, ParseError | ResolutionFailure | EvaluationFailure> =>
      Effect.gen(function* () {
        const updates: Update[] = [];
        for (const [name, rawValue] of Object.entries(record)) {
          const key = yield* validateName(name);
          const value = yield* convertSafe(rawValue, convertValue);
          updates.push({ _tag: "Input", key, value });
        }
        return yield* session.update(updates);
      });

    const setFormulas = (
      record: Readonly<Record<string, string | Ast>>,
    ): Effect.Effect<Revision, ParseError | ResolutionFailure | EvaluationFailure> =>
      Effect.gen(function* () {
        const updates: Update[] = [];
        for (const [name, formula] of Object.entries(record)) {
          const key = yield* validateName(name);
          updates.push({ _tag: "Formula", key, formula });
        }
        return yield* session.update(updates);
      });

    return {
      setValue: (name, rawValue) =>
        Effect.gen(function* () {
          const key = yield* validateName(name);
          const value = yield* convertSafe(rawValue, convertValue);
          return yield* session.update([{ _tag: "Input", key, value }]);
        }),
      setValues,
      setFormula: (name, formula) =>
        Effect.gen(function* () {
          const key = yield* validateName(name);
          return yield* session.update([{ _tag: "Formula", key, formula }]);
        }),
      setFormulas,
      remove: (name) =>
        Effect.flatMap(validateName(name), (key) => session.update([{ _tag: "Remove", key }])),
      get: (name) => Effect.flatMap(validateName(name), (key) => session.get(key)),
      getPlain: (name) =>
        Effect.map(
          Effect.flatMap(validateName(name), (key) => session.get(key)),
          toPlainValue,
        ),
      snapshot: () => session.snapshot(),
      snapshotPlain: () =>
        Effect.map(session.snapshot(), (values) => {
          const plain = new Map<string, PlainValue>();
          for (const [key, value] of values) plain.set(key, toPlainValue(value));
          return plain;
        }),
      recalculateVolatile: () => session.recalculateVolatile(),
      changes: session.changes,
    } satisfies NamedEngine;
  });
}
