import { Effect, Option } from "effect";
import {
  type EvalOptions,
  type EvaluationFailure,
  evaluateCoreWithServices,
  FunctionRegistry,
  type FunctionRegistryService,
} from "./CoreEngine.js";
import type { FunctionPack } from "./FunctionPack.js";
import { type Ast, type Dialect, type ParseError, parse, references } from "./Parser.js";
import type { FormulaErrorCode, Scalar, Value } from "./Value.js";
import { blank, bool, error, number, text } from "./Value.js";

export * from "./Address.js";
export * from "./Analysis.js";
export * from "./CoreEngine.js";
export * from "./FunctionPack.js";
export * from "./Parser.js";
export * from "./Value.js";

export type CorePlainValue =
  | null
  | number
  | string
  | boolean
  | { readonly error: FormulaErrorCode }
  | ReadonlyArray<ReadonlyArray<CorePlainValue>>;

export function toCorePlainValue(value: Value): CorePlainValue {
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
      return value.rows.map((row) => row.map(toCorePlainValue));
  }
}

function defaultCoreConvert(value: unknown): Scalar {
  if (value === null || value === undefined) return blank;
  if (typeof value === "boolean") return bool(value);
  if (typeof value === "number") return Number.isFinite(value) ? number(value) : error("#NUM!");
  if (typeof value === "string") return text(value);
  if (Array.isArray(value)) return text(value.join(","));
  if (typeof value === "symbol") return text(value.toString());
  if (typeof value === "object") return text(JSON.stringify(value));
  return text("");
}

export interface CoreNamedEvalOptions extends EvalOptions {
  readonly dialect?: Dialect;
  readonly packs?: readonly FunctionPack[];
  readonly convertValue?: (value: unknown) => Scalar;
  readonly bindMissing?: "all" | "declared" | "none" | ((name: string) => boolean);
}

/**
 * Lightweight, tree-shakeable one-shot evaluator for named expressions.
 * Only bundles the core evaluator + whatever `packs` you pass (or provide via `FunctionRegistry`).
 */
export function evaluateNamedCore(
  formula: string | Ast,
  data: Readonly<Record<string, unknown>> = {},
  options: CoreNamedEvalOptions = {},
): Effect.Effect<Value, ParseError | EvaluationFailure> {
  return Effect.gen(function* () {
    const ast =
      typeof formula === "string"
        ? yield* parse(formula, { dialect: options.dialect ?? "excel" })
        : formula;
    const convert = options.convertValue ?? defaultCoreConvert;
    const bindMissing = options.bindMissing ?? "declared";
    const normalizedData = new Map<string, Scalar>();
    for (const [key, raw] of Object.entries(data)) {
      normalizedData.set(`name:${key.toUpperCase()}`, convert(raw));
    }
    const resolver = {
      get: (key: string): Effect.Effect<Value> => {
        const hit = normalizedData.get(key);
        if (hit !== undefined) return Effect.succeed(hit);
        if (key.startsWith("name:")) {
          const rawName = key.slice("name:".length).toLowerCase();
          if (bindMissing === "all") return Effect.succeed(blank);
          if (typeof bindMissing === "function" && bindMissing(rawName)) {
            return Effect.succeed(blank);
          }
          return Effect.succeed(error("#NAME?"));
        }
        return Effect.succeed(error("#REF!"));
      },
    };
    const maybeReg = yield* Effect.serviceOption(FunctionRegistry);
    const registry: FunctionRegistryService = Option.isSome(maybeReg)
      ? options.packs && options.packs.length > 0
        ? {
            ...maybeReg.value,
            packs: [...options.packs, ...(maybeReg.value.packs ?? [])],
            explicitOnly: true,
          }
        : { ...maybeReg.value, explicitOnly: true }
      : {
          functions: new Map(),
          packs: options.packs ?? [],
          explicitOnly: true,
        };
    // Ensure referenced names in "all" mode bind cleanly
    void references;
    return yield* evaluateCoreWithServices(ast, registry, resolver, options);
  });
}

/** Lightweight, tree-shakeable one-shot evaluator returning plain JS values. */
export function evaluateNamedCorePlain(
  formula: string | Ast,
  data: Readonly<Record<string, unknown>> = {},
  options: CoreNamedEvalOptions = {},
): Effect.Effect<CorePlainValue, ParseError | EvaluationFailure> {
  return Effect.map(evaluateNamedCore(formula, data, options), toCorePlainValue);
}
