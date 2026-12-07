import type { Effect, Option, Result } from "effect";
import { Option as OptionValue } from "effect";
import type { GridBounds } from "./Address.js";
import type { CriterionOptions } from "./Criterion.js";
import type { FunctionSignature } from "./FunctionSignature.js";
import type { Ast } from "./Parser.js";
import type { DateOptions } from "./SmallDate.js";
import type { FormulaErrorCode, Value } from "./Value.js";

/** Evaluation rules. HyperFormula mode follows HyperFormula where it departs from OpenFormula. */
export type Compatibility = "openformula" | "hyperformula";

export interface EvalOptions extends DateOptions {
  /**
   * In "hyperformula" mode, Blank compares as the other operand's empty value (0, "", or
   * FALSE), `name:` references are direct values rather than references in numeric
   * aggregates, and empty text `""` coerces to `0` (numeric) or `FALSE` (boolean) rather
   * than `#VALUE!`.
   */
  readonly compatibility?: Compatibility;
  readonly maxSteps?: number;
  readonly maxRangeCells?: number;
  readonly grid?: GridBounds;
  readonly sheetOrder?: ReadonlyArray<string>;
  readonly criteria?: CriterionOptions;
}

export interface FunctionCallContext {
  readonly options: EvalOptions;
  readonly referenceArguments: readonly boolean[];
  readonly argNodes: readonly Ast[];
}

export interface SpecialCallHelpers<E, R> {
  readonly visit: (node: Ast) => Effect.Effect<Value, E, R>;
  readonly get: (key: string) => Effect.Effect<Value, E, R>;
  readonly options: EvalOptions;
  readonly resolveReferenceKeys: (
    node: Ast,
  ) => Result.Result<readonly (readonly string[])[], FormulaErrorCode>;
  readonly referenceKeys: (node: Ast) => Option.Option<readonly (readonly string[])[]>;
  readonly offsetReferenceKeys: (
    source: Ast,
    result: Ast,
  ) => Option.Option<readonly (readonly string[])[]>;
  readonly rangeKeys: (start: string, end: string) => Option.Option<readonly (readonly string[])[]>;
}

/** A composable, tree-shakeable collection of built-in formula functions. */
export interface FunctionPack {
  readonly name: string;
  readonly names: ReadonlySet<string>;
  readonly evaluate: (
    name: string,
    args: readonly Value[],
    context: FunctionCallContext,
  ) => Option.Option<Value>;
  readonly evaluateSpecial?: <E, R>(
    name: string,
    args: readonly Ast[],
    helpers: SpecialCallHelpers<E, R>,
  ) => Option.Option<Effect.Effect<Value, E, R>>;
  readonly signatures?: ReadonlyMap<string, FunctionSignature>;
}

/** Merge multiple function packs into one. Earlier packs take precedence on name collisions. */
export function mergePacks(name: string, ...packs: readonly FunctionPack[]): FunctionPack {
  const names = new Set<string>();
  const signatures = new Map<string, FunctionSignature>();
  let hasSpecial = false;
  for (const pack of packs) {
    for (const fnName of pack.names) names.add(fnName);
    if (pack.evaluateSpecial) hasSpecial = true;
    if (pack.signatures) {
      for (const [k, v] of pack.signatures) {
        if (!signatures.has(k)) signatures.set(k, v);
      }
    }
  }
  return {
    name,
    names,
    evaluate(fnName, args, context) {
      for (const pack of packs) {
        if (!pack.names.has(fnName)) continue;
        const result = pack.evaluate(fnName, args, context);
        if (OptionValue.isSome(result)) return result;
      }
      return OptionValue.none();
    },
    ...(hasSpecial
      ? {
          evaluateSpecial<E, R>(
            fnName: string,
            args: readonly Ast[],
            helpers: SpecialCallHelpers<E, R>,
          ): Option.Option<Effect.Effect<Value, E, R>> {
            for (const pack of packs) {
              if (!pack.names.has(fnName) || !pack.evaluateSpecial) continue;
              const result = pack.evaluateSpecial(fnName, args, helpers);
              if (OptionValue.isSome(result)) return result;
            }
            return OptionValue.none();
          },
        }
      : {}),
    ...(signatures.size > 0 ? { signatures } : {}),
  };
}

/** Restrict a function pack to a specific subset of function names (case-insensitive). */
export function pickFunctions(
  pack: FunctionPack,
  selected: readonly string[],
  name = `${pack.name}:pick`,
): FunctionPack {
  const allowed = new Set(selected.map((n) => n.toUpperCase()).filter((n) => pack.names.has(n)));
  const signatures = pack.signatures
    ? new Map([...pack.signatures].filter(([k]) => allowed.has(k)))
    : undefined;
  return {
    name,
    names: allowed,
    evaluate(fnName, args, context) {
      return allowed.has(fnName) ? pack.evaluate(fnName, args, context) : OptionValue.none();
    },
    ...(pack.evaluateSpecial
      ? {
          evaluateSpecial<E, R>(
            fnName: string,
            args: readonly Ast[],
            helpers: SpecialCallHelpers<E, R>,
          ): Option.Option<Effect.Effect<Value, E, R>> {
            return allowed.has(fnName)
              ? pack.evaluateSpecial!(fnName, args, helpers)
              : OptionValue.none();
          },
        }
      : {}),
    ...(signatures && signatures.size > 0 ? { signatures } : {}),
  };
}
