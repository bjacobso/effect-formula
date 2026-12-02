import { Effect } from "effect";
import {
  type Compatibility,
  type CriterionMode,
  type CriterionOptions,
  type CustomFunction,
  configureFunctions,
  type EvalOptions,
  EvaluationFailure,
  emptyFunctions,
  evaluateAstWithDefaultPacks,
  evaluateCore,
  evaluateCoreWithRegistry,
  evaluateCoreWithServices,
  type FunctionConfiguration,
  type FunctionPack,
  FunctionRegistry,
  type FunctionRegistryService,
  functionPacks,
  isNamedValue,
  memory,
  offsetReferenceKeys,
  ReferenceResolver,
  type ReferenceResolverService,
  ResolutionFailure,
  rangeKeys,
  referenceKeys,
  resolveReferenceKeys,
} from "./CoreEngine.js";
import {
  type FunctionCallContext,
  mergePacks,
  pickFunctions,
  type SpecialCallHelpers,
} from "./FunctionPack.js";
import { allFunctionPacks } from "./functions/index.js";
import type { Ast } from "./Parser.js";
import type { Value } from "./Value.js";

export {
  type Compatibility,
  type CriterionMode,
  type CriterionOptions,
  type CustomFunction,
  configureFunctions,
  type EvalOptions,
  EvaluationFailure,
  emptyFunctions,
  evaluateCore,
  evaluateCoreWithRegistry,
  evaluateCoreWithServices,
  type FunctionCallContext,
  type FunctionConfiguration,
  type FunctionPack,
  FunctionRegistry,
  type FunctionRegistryService,
  functionPacks,
  isNamedValue,
  memory,
  mergePacks,
  offsetReferenceKeys,
  pickFunctions,
  ReferenceResolver,
  type ReferenceResolverService,
  ResolutionFailure,
  rangeKeys,
  referenceKeys,
  resolveReferenceKeys,
  type SpecialCallHelpers,
};

export function evaluate(
  ast: Ast,
  options: EvalOptions = {},
): Effect.Effect<
  Value,
  ResolutionFailure | EvaluationFailure,
  ReferenceResolver | FunctionRegistry
> {
  return Effect.gen(function* () {
    const registry = yield* FunctionRegistry;
    return yield* evaluateWithRegistry(ast, registry, options);
  });
}

/** Evaluate with an explicit registry, preserving custom function errors and requirements. */
export function evaluateWithRegistry<E, R>(
  ast: Ast,
  registry: FunctionRegistryService<E, R>,
  options: EvalOptions = {},
): Effect.Effect<Value, ResolutionFailure | EvaluationFailure | E, ReferenceResolver | R> {
  return Effect.gen(function* () {
    const resolver = yield* ReferenceResolver;
    return yield* evaluateWithServices(ast, registry, resolver, options);
  });
}

/** Evaluate with explicit services, including a resolver whose failures and requirements are typed. */
export function evaluateWithServices<E, R, ER, RR>(
  ast: Ast,
  registry: FunctionRegistryService<E, R>,
  resolver: ReferenceResolverService<ER, RR>,
  options: EvalOptions = {},
): Effect.Effect<Value, EvaluationFailure | E | ER, R | RR> {
  return evaluateAstWithDefaultPacks(ast, registry, resolver, options, allFunctionPacks);
}
