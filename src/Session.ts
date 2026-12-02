import { Deferred, Effect, Option, PubSub, Ref, Result, Schema, Semaphore, Stream } from "effect";
import { type GridBounds, parseAddress, sheetOfKey } from "./Address.js";
import {
  type EvalOptions,
  EvaluationFailure,
  evaluateWithServices,
  FunctionRegistry,
  type FunctionRegistryService,
  offsetReferenceKeys,
  ReferenceResolver,
  type ReferenceResolverService,
  type ResolutionFailure,
  rangeKeys,
} from "./Engine.js";
import { type Ast, ParseError, type ParseOptions, parseSync, references } from "./Parser.js";
import type { Value } from "./Value.js";
import { error, ValueSchema } from "./Value.js";

export type Update =
  | { readonly _tag: "Input"; readonly key: string; readonly value: Value }
  | { readonly _tag: "Formula"; readonly key: string; readonly formula: string | Ast }
  | { readonly _tag: "Remove"; readonly key: string };
export interface Revision {
  readonly revision: number;
  readonly changed: ReadonlyMap<string, Value>;
}
export type SessionUpdateResult = Revision;
export interface FormulaSession<E = EvaluationFailure, R = never> {
  readonly update: (
    updates: readonly Update[],
  ) => Effect.Effect<Revision, ParseError | ResolutionFailure | EvaluationFailure | E, R>;
  readonly recalculateVolatile: () => Effect.Effect<
    Revision,
    ResolutionFailure | EvaluationFailure | E,
    R
  >;
  readonly get: (key: string) => Effect.Effect<Value, ResolutionFailure | EvaluationFailure>;
  readonly snapshot: () => Effect.Effect<ReadonlyMap<string, Value>>;
  readonly changes: Stream.Stream<Revision>;
}
export type CancellationPolicy = "queue" | "supersede";
export interface SessionOptions extends ParseOptions, EvalOptions {
  /** Validate tagged input values against these decoded host schemas on every update. */
  readonly inputSchemas?: Readonly<Record<string, Schema.Codec<any, any, never, never>>>;
  /**
   * Concurrency policy for overlapping updates.
   * - `"queue"` (default): serializes concurrent updates in arrival order.
   * - `"supersede"`: interrupts any in-flight older update when a newer update arrives.
   */
  readonly cancellation?: CancellationPolicy;
  /** Additional case-insensitive function names treated as volatile (beyond NOW, TODAY, RAND, RANDBETWEEN). */
  readonly volatileFunctions?: ReadonlyArray<string>;
  /** When true, every `update()` also recalculates volatile formulas and their transitive dependents. Defaults to `false`. */
  readonly recalculateVolatileOnUpdate?: boolean;
}
interface SessionState {
  readonly inputs: ReadonlyMap<string, Value>;
  readonly formulas: ReadonlyMap<string, Ast>;
  readonly results: ReadonlyMap<string, Value>;
  readonly volatile: ReadonlySet<string>;
  readonly revision: number;
}
const DEFAULT_VOLATILE_FUNCTIONS: ReadonlyArray<string> = ["NOW", "TODAY", "RAND", "RANDBETWEEN"];
function isVolatileAst(ast: Ast, volatileFunctions: ReadonlySet<string>): boolean {
  switch (ast._tag) {
    case "Call":
      return (
        volatileFunctions.has(ast.name.toUpperCase()) ||
        ast.args.some((arg) => isVolatileAst(arg, volatileFunctions))
      );
    case "Unary":
      return isVolatileAst(ast.value, volatileFunctions);
    case "Binary":
      return (
        isVolatileAst(ast.left, volatileFunctions) || isVolatileAst(ast.right, volatileFunctions)
      );
    default:
      return false;
  }
}
function dependencyKeys(
  ast: Ast,
  limit: number,
  grid?: GridBounds,
  sheetOrder?: ReadonlyArray<string>,
): ReadonlySet<string> {
  const keys = new Set<string>(references(ast));
  const emptyKeys: readonly (readonly string[])[] = [];
  const visit = (node: Ast): void => {
    switch (node._tag) {
      case "Range":
        for (const row of Option.getOrElse(
          rangeKeys(node.start, node.end, limit, grid, sheetOrder),
          () => emptyKeys,
        ))
          for (const key of row) keys.add(key);
        break;
      case "Unary":
        visit(node.value);
        break;
      case "Binary":
        visit(node.left);
        visit(node.right);
        break;
      case "Call":
        if ((node.name === "SUMIF" || node.name === "AVERAGEIF") && node.args[0] && node.args[2])
          for (const row of Option.getOrElse(
            offsetReferenceKeys(node.args[0], node.args[2], limit, grid, sheetOrder),
            () => emptyKeys,
          ))
            for (const key of row) keys.add(key);
        node.args.forEach(visit);
        break;
    }
  };
  visit(ast);
  return keys;
}
function affected(
  formulas: ReadonlyMap<string, Ast>,
  touched: ReadonlySet<string>,
  limit: number,
  grid?: GridBounds,
  sheetOrder?: ReadonlyArray<string>,
): Set<string> {
  const reverse = new Map<string, Set<string>>();
  for (const [key, ast] of formulas)
    for (const dep of dependencyKeys(ast, limit, grid, sheetOrder)) {
      const users = reverse.get(dep) ?? new Set<string>();
      users.add(key);
      reverse.set(dep, users);
    }
  const pending = [...touched];
  const result = new Set<string>();
  while (pending.length) {
    const key = pending.pop()!;
    for (const user of reverse.get(key) ?? [])
      if (!result.has(user)) {
        result.add(user);
        pending.push(user);
      }
  }
  for (const key of touched) if (formulas.has(key)) result.add(key);
  return result;
}
export const createSession = (
  options: SessionOptions = {},
): Effect.Effect<FormulaSession, never, ReferenceResolver | FunctionRegistry> =>
  Effect.flatMap(FunctionRegistry, (functions) => createSessionWithRegistry(functions, options));

/** Create a session with an explicit typed function registry. */
export const createSessionWithRegistry = <E, R>(
  functions: FunctionRegistryService<E, R>,
  options: SessionOptions = {},
): Effect.Effect<FormulaSession<E, R>, never, ReferenceResolver> =>
  Effect.gen(function* () {
    const policy: CancellationPolicy = options.cancellation ?? "queue";
    const volatileFunctions = new Set<string>(DEFAULT_VOLATILE_FUNCTIONS);
    for (const name of options.volatileFunctions ?? []) volatileFunctions.add(name.toUpperCase());
    const external = yield* ReferenceResolver;
    const semaphore = yield* Semaphore.make(1);
    const pubsub = yield* PubSub.unbounded<Revision>();
    const changes = Stream.fromPubSub(pubsub);
    const state = yield* Ref.make<SessionState>({
      inputs: new Map(),
      formulas: new Map(),
      results: new Map(),
      volatile: new Set(),
      revision: 0,
    });
    const nextToken = yield* Ref.make(0);
    const activeUpdate = yield* Ref.make<
      Option.Option<{ readonly token: number; readonly cancel: Deferred.Deferred<void> }>
    >(Option.none());
    const get = (key: string) =>
      semaphore.withPermits(1)(
        Effect.flatMap(Ref.get(state), (current) =>
          current.inputs.has(key)
            ? Effect.succeed(current.inputs.get(key)!)
            : current.results.has(key)
              ? Effect.succeed(current.results.get(key)!)
              : external.get(key),
        ),
      );
    const snapshot = () =>
      semaphore.withPermits(1)(Effect.map(Ref.get(state), (current) => new Map(current.results)));
    const runUpdate = (
      updates: readonly Update[],
      supersededToken?: number,
    ): Effect.Effect<Revision, ParseError | ResolutionFailure | EvaluationFailure | E, R> =>
      Effect.gen(function* () {
        const current = yield* Ref.get(state);
        const nextInputs = new Map(current.inputs);
        const nextFormulas = new Map(current.formulas);
        const nextResults = new Map(current.results);
        const nextVolatile = new Set(current.volatile);
        const touched = new Set<string>();
        for (const entry of updates) {
          if (
            !entry.key ||
            (!(entry.key.startsWith("cell:") && Option.isSome(parseAddress(entry.key))) &&
              !/^(?:field:[A-Za-z_][A-Za-z0-9_.-]*|name:[A-Za-z_][A-Za-z0-9_.]*)$/.test(entry.key))
          )
            return yield* Effect.fail(
              new EvaluationFailure({ message: `Invalid reference key: ${entry.key}` }),
            );
          touched.add(entry.key);
          switch (entry._tag) {
            case "Input": {
              const decoded = Schema.decodeUnknownResult(ValueSchema)(entry.value);
              if (Result.isFailure(decoded))
                return yield* Effect.fail(
                  new EvaluationFailure({ message: `Invalid value at ${entry.key}` }),
                );
              if (decoded.success._tag === "Range") {
                const width = decoded.success.rows[0]?.length ?? 0;
                if (!width || decoded.success.rows.some((row) => row.length !== width))
                  return yield* Effect.fail(
                    new EvaluationFailure({ message: `Invalid range at ${entry.key}` }),
                  );
              }
              const inputSchema = options.inputSchemas?.[entry.key];
              if (inputSchema) {
                const raw =
                  decoded.success._tag === "Number" ||
                  decoded.success._tag === "Text" ||
                  decoded.success._tag === "Boolean"
                    ? decoded.success.value
                    : undefined;
                const checked = Schema.decodeUnknownResult(inputSchema)(raw);
                if (
                  Result.isFailure(checked) ||
                  (typeof checked.success === "number" && decoded.success._tag !== "Number") ||
                  (typeof checked.success === "string" && decoded.success._tag !== "Text") ||
                  (typeof checked.success === "boolean" && decoded.success._tag !== "Boolean") ||
                  (typeof checked.success !== "number" &&
                    typeof checked.success !== "string" &&
                    typeof checked.success !== "boolean")
                )
                  return yield* Effect.fail(
                    new EvaluationFailure({ message: `Input schema rejected ${entry.key}` }),
                  );
              }
              nextInputs.set(entry.key, decoded.success);
              nextFormulas.delete(entry.key);
              nextResults.delete(entry.key);
              nextVolatile.delete(entry.key);
              break;
            }
            case "Formula": {
              const ast = yield* Effect.try({
                try: () => {
                  if (typeof entry.formula !== "string") return entry.formula;
                  const sheet = sheetOfKey(entry.key);
                  return parseSync(
                    entry.formula,
                    Option.isSome(sheet) ? { ...options, currentSheet: sheet.value } : options,
                  );
                },
                catch: (cause) =>
                  cause instanceof ParseError
                    ? cause
                    : new ParseError({ message: String(cause), offset: 0 }),
              });
              nextFormulas.set(entry.key, ast);
              nextInputs.delete(entry.key);
              if (isVolatileAst(ast, volatileFunctions)) nextVolatile.add(entry.key);
              else nextVolatile.delete(entry.key);
              break;
            }
            case "Remove":
              nextInputs.delete(entry.key);
              nextFormulas.delete(entry.key);
              nextResults.delete(entry.key);
              nextVolatile.delete(entry.key);
              break;
          }
        }
        const seeds = new Set<string>(touched);
        if (options.recalculateVolatileOnUpdate) {
          for (const key of nextVolatile) seeds.add(key);
        }
        const dirty = affected(
          nextFormulas,
          seeds,
          options.maxRangeCells ?? 10000,
          options.grid,
          options.sheetOrder,
        );
        const active = new Set<string>();
        const computed = new Map<string, Value>();
        const compute = (
          key: string,
        ): Effect.Effect<Value, ResolutionFailure | EvaluationFailure | E, R> =>
          Effect.gen(function* () {
            if (nextInputs.has(key)) return nextInputs.get(key)!;
            const ast = nextFormulas.get(key);
            if (!ast) return yield* external.get(key);
            if (active.has(key)) return error("#CYCLE!");
            if (computed.has(key)) return computed.get(key)!;
            if (!dirty.has(key) && nextResults.has(key)) return nextResults.get(key)!;
            active.add(key);
            const local: ReferenceResolverService<ResolutionFailure | EvaluationFailure | E, R> = {
              get: compute,
            };
            const value = yield* evaluateWithServices(ast, functions, local, options);
            active.delete(key);
            computed.set(key, value);
            return value;
          });
        for (const key of dirty) yield* compute(key);
        for (const [key, value] of computed) nextResults.set(key, value);
        const changed = new Map<string, Value>();
        for (const key of touched) {
          const value = nextInputs.get(key) ?? nextResults.get(key) ?? error("#REF!");
          if (
            JSON.stringify(value) !==
            JSON.stringify(current.inputs.get(key) ?? current.results.get(key))
          )
            changed.set(key, value);
        }
        for (const [key, value] of computed)
          if (JSON.stringify(value) !== JSON.stringify(current.results.get(key)))
            changed.set(key, value);
        const revision = current.revision + 1;
        const result: Revision = { revision, changed };
        const committed = yield* Effect.uninterruptible(
          Effect.gen(function* () {
            if (supersededToken !== undefined) {
              const stillCurrent = yield* Ref.modify(activeUpdate, (cur) =>
                Option.isSome(cur) && cur.value.token === supersededToken
                  ? [true, Option.none()]
                  : [false, cur],
              );
              if (!stillCurrent) return false;
            }
            yield* Ref.set(state, {
              inputs: nextInputs,
              formulas: nextFormulas,
              results: nextResults,
              volatile: nextVolatile,
              revision,
            });
            yield* PubSub.publish(pubsub, result);
            return true;
          }),
        );
        if (!committed) return yield* Effect.interrupt;
        return result;
      });
    const runRecalculateVolatile = (): Effect.Effect<
      Revision,
      ResolutionFailure | EvaluationFailure | E,
      R
    > =>
      Effect.gen(function* () {
        const current = yield* Ref.get(state);
        if (current.volatile.size === 0) {
          return { revision: current.revision, changed: new Map<string, Value>() };
        }
        const dirty = affected(
          current.formulas,
          current.volatile,
          options.maxRangeCells ?? 10000,
          options.grid,
          options.sheetOrder,
        );
        const active = new Set<string>();
        const computed = new Map<string, Value>();
        const compute = (
          key: string,
        ): Effect.Effect<Value, ResolutionFailure | EvaluationFailure | E, R> =>
          Effect.gen(function* () {
            if (current.inputs.has(key)) return current.inputs.get(key)!;
            const ast = current.formulas.get(key);
            if (!ast) return yield* external.get(key);
            if (active.has(key)) return error("#CYCLE!");
            if (computed.has(key)) return computed.get(key)!;
            if (!dirty.has(key) && current.results.has(key)) return current.results.get(key)!;
            active.add(key);
            const local: ReferenceResolverService<ResolutionFailure | EvaluationFailure | E, R> = {
              get: compute,
            };
            const value = yield* evaluateWithServices(ast, functions, local, options);
            active.delete(key);
            computed.set(key, value);
            return value;
          });
        for (const key of dirty) yield* compute(key);
        const nextResults = new Map(current.results);
        const changed = new Map<string, Value>();
        for (const [key, value] of computed) {
          nextResults.set(key, value);
          if (JSON.stringify(value) !== JSON.stringify(current.results.get(key)))
            changed.set(key, value);
        }
        if (changed.size === 0) {
          return { revision: current.revision, changed };
        }
        const revision = current.revision + 1;
        const result: Revision = { revision, changed };
        yield* Effect.uninterruptible(
          Effect.gen(function* () {
            yield* Ref.set(state, { ...current, results: nextResults, revision });
            yield* PubSub.publish(pubsub, result);
          }),
        );
        return result;
      });
    const recalculateVolatile = (): Effect.Effect<
      Revision,
      ResolutionFailure | EvaluationFailure | E,
      R
    > =>
      semaphore
        .withPermits(1)(runRecalculateVolatile())
        .pipe(
          Effect.tap((result) =>
            Effect.annotateCurrentSpan({
              revision: result.revision,
              changedCount: result.changed.size,
            }),
          ),
          Effect.withSpan("effect-formula.session.recalculateVolatile", {
            attributes: {
              cancellationPolicy: policy,
            },
          }),
        );
    const SUPERSEDED = Symbol("superseded");
    const update = (
      updates: readonly Update[],
    ): Effect.Effect<Revision, ParseError | ResolutionFailure | EvaluationFailure | E, R> =>
      Effect.gen(function* () {
        const result =
          policy === "queue"
            ? yield* semaphore.withPermits(1)(runUpdate(updates))
            : yield* Effect.uninterruptibleMask((restore) =>
                Effect.gen(function* () {
                  const token = yield* Ref.updateAndGet(nextToken, (n) => n + 1);
                  const cancel = yield* Deferred.make<void>();
                  const previous = yield* Ref.getAndSet(
                    activeUpdate,
                    Option.some({ token, cancel }),
                  );
                  if (Option.isSome(previous)) {
                    yield* Deferred.succeed(previous.value.cancel, undefined);
                  }
                  const outcome = yield* restore(
                    Effect.raceFirst(
                      Deferred.await(cancel).pipe(Effect.as(SUPERSEDED)),
                      semaphore.withPermits(1)(
                        Effect.gen(function* () {
                          if (yield* Deferred.isDone(cancel)) {
                            return SUPERSEDED;
                          }
                          return yield* runUpdate(updates, token);
                        }),
                      ),
                    ),
                  ).pipe(
                    Effect.ensuring(
                      Ref.update(activeUpdate, (cur) =>
                        Option.isSome(cur) && cur.value.token === token ? Option.none() : cur,
                      ),
                    ),
                  );
                  if (outcome === SUPERSEDED) {
                    return yield* Effect.interrupt;
                  }
                  return outcome;
                }),
              );
        yield* Effect.annotateCurrentSpan({
          revision: result.revision,
          changedCount: result.changed.size,
        });
        return result;
      }).pipe(
        Effect.withSpan("effect-formula.session.update", {
          attributes: {
            cancellationPolicy: policy,
            updateCount: updates.length,
          },
        }),
      );
    return { update, recalculateVolatile, get, snapshot, changes };
  });
