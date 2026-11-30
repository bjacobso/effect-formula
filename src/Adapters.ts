import { Effect, Layer, Option, Ref, Stream } from "effect";
import { addressKey, columnLetters, parseAddress } from "./Address.js";
import {
  EvaluationFailure,
  emptyFunctions,
  FunctionRegistry,
  ReferenceResolver,
  type ResolutionFailure,
} from "./Engine.js";
import type { Ast, ParseError } from "./Parser.js";
import {
  createSession,
  type FormulaSession,
  type Revision,
  type SessionOptions,
  type Update,
} from "./Session.js";
import { blank, error, type Scalar, type Value } from "./Value.js";

export type Entry = Scalar | { readonly formula: string | Ast } | null;
export interface HostRevision {
  readonly revision: number;
  readonly changed: ReadonlyMap<string, Value>;
}
export interface FormulaHost {
  readonly set: (
    entries: Readonly<Record<string, Entry>>,
  ) => Effect.Effect<HostRevision, EvaluationFailure | ParseError | ResolutionFailure>;
  readonly recalculateVolatile: () => Effect.Effect<
    HostRevision,
    EvaluationFailure | ResolutionFailure
  >;
  readonly get: (name: string) => Effect.Effect<Value, EvaluationFailure | ResolutionFailure>;
  readonly snapshot: () => Effect.Effect<ReadonlyMap<string, Value>>;
  readonly changes: Stream.Stream<HostRevision>;
}
export interface SpreadsheetHost extends FormulaHost {
  readonly defineName: (
    name: string,
    entry: Entry | null,
  ) => Effect.Effect<HostRevision, EvaluationFailure | ParseError | ResolutionFailure>;
  readonly getName: (name: string) => Effect.Effect<Value, EvaluationFailure | ResolutionFailure>;
}
const fieldName = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
const definedNamePattern = /^[A-Za-z_][A-Za-z0-9_.]*$/;

function cellKey(name: string): Option.Option<string> {
  const upper = name.toUpperCase();
  const match = /^([A-Z]+)([1-9][0-9]*)$/.exec(upper);
  return match &&
    Number.isSafeInteger(Number(match[2])) &&
    Number.isSafeInteger(
      [...match[1]!].reduce((col, letter) => col * 26 + letter.charCodeAt(0) - 64, 0),
    )
    ? Option.some(`cell:${upper}`)
    : Option.none();
}
function fieldKey(name: string): Option.Option<string> {
  return fieldName.test(name) ? Option.some(`field:${name}`) : Option.none();
}
function nameKey(name: string): Option.Option<string> {
  return definedNamePattern.test(name) ? Option.some(`name:${name.toUpperCase()}`) : Option.none();
}
function validateDefinedName(name: string): Effect.Effect<string, EvaluationFailure> {
  return Option.match(nameKey(name), {
    onNone: () => Effect.fail(new EvaluationFailure({ message: `Invalid defined name: ${name}` })),
    onSome: Effect.succeed,
  });
}
function entryToUpdate(key: string, entry: Entry | null): Update {
  if (entry === null) return { _tag: "Remove", key };
  if ("formula" in entry) return { _tag: "Formula", key, formula: entry.formula };
  return { _tag: "Input", key, value: entry };
}
function toHostChanged(changed: ReadonlyMap<string, Value>, prefix: string): Map<string, Value> {
  const mapped = new Map<string, Value>();
  const keyPrefix = `${prefix}:`;
  for (const [key, value] of changed) {
    if (key.startsWith(keyPrefix)) mapped.set(key.slice(keyPrefix.length), value);
    else if (key.startsWith("name:")) mapped.set(key, value);
  }
  return mapped;
}
function host(
  session: FormulaSession,
  keyOf: (name: string) => Option.Option<string>,
  prefix: string,
): FormulaHost {
  const validate = (name: string): Effect.Effect<string, EvaluationFailure> => {
    const key = keyOf(name);
    return Option.match(key, {
      onNone: () =>
        Effect.fail(new EvaluationFailure({ message: `Invalid ${prefix} name: ${name}` })),
      onSome: Effect.succeed,
    });
  };
  const keyPrefix = `${prefix}:`;
  return {
    set: (entries) =>
      Effect.gen(function* () {
        const updates: Update[] = [];
        for (const [name, entry] of Object.entries(entries)) {
          const key = yield* validate(name);
          updates.push(entryToUpdate(key, entry));
        }
        const result: Revision = yield* session.update(updates);
        return { revision: result.revision, changed: toHostChanged(result.changed, prefix) };
      }),
    recalculateVolatile: () =>
      Effect.map(session.recalculateVolatile(), (result) => ({
        revision: result.revision,
        changed: toHostChanged(result.changed, prefix),
      })),
    get: (name) => Effect.flatMap(validate(name), (key) => session.get(key)),
    snapshot: () =>
      Effect.map(session.snapshot(), (values) => {
        const mapped = new Map<string, Value>();
        for (const [key, value] of values)
          if (key.startsWith(keyPrefix)) mapped.set(key.slice(keyPrefix.length), value);
        return mapped;
      }),
    changes: (session.changes ?? Stream.empty).pipe(
      Stream.map((result) => ({
        revision: result.revision,
        changed: toHostChanged(result.changed, prefix),
      })),
    ),
  };
}

/** A1 cells are blank until assigned. Formulas and values share the same session. */
export const createSpreadsheet = (
  options: SessionOptions = {},
): Effect.Effect<SpreadsheetHost, never, FunctionRegistry> =>
  Effect.gen(function* () {
    const functions = yield* FunctionRegistry;
    const resolver = Layer.succeed(ReferenceResolver, {
      get: (key: string) =>
        Effect.succeed(
          key.startsWith("cell:") ? blank : error(key.startsWith("name:") ? "#NAME?" : "#REF!"),
        ),
    });
    const registry = Layer.succeed(FunctionRegistry, functions);
    const session = yield* createSession(options).pipe(
      Effect.provide(Layer.merge(resolver, registry)),
    );
    const base = host(session, cellKey, "cell");
    return {
      ...base,
      defineName: (name, entry) =>
        Effect.gen(function* () {
          const key = yield* validateDefinedName(name);
          const result: Revision = yield* session.update([entryToUpdate(key, entry)]);
          return { revision: result.revision, changed: toHostChanged(result.changed, "cell") };
        }),
      getName: (name) => Effect.flatMap(validateDefinedName(name), (key) => session.get(key)),
    } satisfies SpreadsheetHost;
  });

/** Declared fields are blank until assigned; references to unknown fields return #REF!. */
export const createForm = (
  fields: readonly string[],
  options: SessionOptions = {},
): Effect.Effect<FormulaHost, EvaluationFailure, FunctionRegistry> =>
  Effect.gen(function* () {
    const declared = new Set<string>();
    for (const name of fields) {
      const key = fieldKey(name);
      if (Option.isNone(key))
        return yield* Effect.fail(
          new EvaluationFailure({ message: `Invalid field name: ${name}` }),
        );
      if (declared.has(key.value))
        return yield* Effect.fail(
          new EvaluationFailure({ message: `Duplicate field name: ${name}` }),
        );
      declared.add(key.value);
    }
    const functions = yield* FunctionRegistry;
    const resolver = Layer.succeed(ReferenceResolver, {
      get: (key: string) =>
        Effect.succeed(
          declared.has(key) ? blank : error(key.startsWith("name:") ? "#NAME?" : "#REF!"),
        ),
    });
    const registry = Layer.succeed(FunctionRegistry, functions);
    const session = yield* createSession(options).pipe(
      Effect.provide(Layer.merge(resolver, registry)),
    );
    const base = host(session, fieldKey, "field");
    const checked = (name: string) =>
      declared.has(`field:${name}`)
        ? Effect.succeed(name)
        : Effect.fail(new EvaluationFailure({ message: `Unknown field: ${name}` }));
    return {
      set: (entries: Readonly<Record<string, Entry>>) =>
        Effect.gen(function* () {
          for (const name of Object.keys(entries)) yield* checked(name);
          return yield* base.set(entries);
        }),
      recalculateVolatile: base.recalculateVolatile,
      get: (name: string) => Effect.flatMap(checked(name), () => base.get(name)),
      snapshot: base.snapshot,
      changes: base.changes,
    } satisfies FormulaHost;
  });

export type SheetEntries = Readonly<Record<string, Entry>>;
export type WorkbookEntries = Readonly<Record<string, SheetEntries>>;
export type WorkbookInit = readonly string[] | WorkbookEntries;
export interface WorkbookRevision {
  readonly revision: number;
  readonly changed: ReadonlyMap<string, ReadonlyMap<string, Value>>;
}
export interface WorkbookHost {
  readonly set: (
    sheet: string,
    address: string,
    entry: Entry,
  ) => Effect.Effect<WorkbookRevision, EvaluationFailure | ParseError | ResolutionFailure>;
  readonly setMany: (
    entries: WorkbookEntries,
  ) => Effect.Effect<WorkbookRevision, EvaluationFailure | ParseError | ResolutionFailure>;
  readonly get: (
    sheet: string,
    address: string,
  ) => Effect.Effect<Value, EvaluationFailure | ResolutionFailure>;
  readonly snapshot: {
    (): Effect.Effect<ReadonlyMap<string, ReadonlyMap<string, Value>>>;
    (sheet: string): Effect.Effect<ReadonlyMap<string, Value>, EvaluationFailure>;
  };
  readonly addSheet: (
    name: string,
  ) => Effect.Effect<WorkbookRevision, EvaluationFailure | ParseError | ResolutionFailure>;
  readonly removeSheet: (
    name: string,
  ) => Effect.Effect<WorkbookRevision, EvaluationFailure | ParseError | ResolutionFailure>;
  readonly sheets: () => Effect.Effect<readonly string[]>;
  readonly recalculateVolatile: () => Effect.Effect<
    WorkbookRevision,
    EvaluationFailure | ResolutionFailure
  >;
  readonly defineName: (
    name: string,
    entry: Entry | null,
  ) => Effect.Effect<WorkbookRevision, EvaluationFailure | ParseError | ResolutionFailure>;
  readonly getName: (name: string) => Effect.Effect<Value, EvaluationFailure | ResolutionFailure>;
  readonly changes: Stream.Stream<WorkbookRevision>;
}
interface WorkbookState {
  readonly order: readonly string[];
  readonly names: ReadonlySet<string>;
  readonly cells: ReadonlyMap<string, ReadonlySet<string>>;
  readonly formulas: ReadonlyMap<string, string | Ast>;
}

function validateSheetName(name: string): Effect.Effect<string, EvaluationFailure> {
  if (!name) return Effect.fail(new EvaluationFailure({ message: `Invalid sheet name: ${name}` }));
  try {
    const key = addressKey("cell", "A1", Option.some(name));
    if (Option.isNone(parseAddress(key)))
      return Effect.fail(new EvaluationFailure({ message: `Invalid sheet name: ${name}` }));
  } catch {
    return Effect.fail(new EvaluationFailure({ message: `Invalid sheet name: ${name}` }));
  }
  return Effect.succeed(name);
}
function validateSheetCell(
  sheet: string,
  address: string,
): Effect.Effect<string, EvaluationFailure> {
  const upper = address.toUpperCase();
  if (!/^[A-Z]+[1-9][0-9]*$/.test(upper))
    return Effect.fail(new EvaluationFailure({ message: `Invalid cell name: ${address}` }));
  const key = addressKey("cell", upper, Option.some(sheet));
  return Option.isSome(parseAddress(key))
    ? Effect.succeed(key)
    : Effect.fail(new EvaluationFailure({ message: `Invalid cell name: ${address}` }));
}
function toWorkbookChanged(
  changed: ReadonlyMap<string, Value>,
  allowedSheets?: ReadonlySet<string>,
): ReadonlyMap<string, ReadonlyMap<string, Value>> {
  const bySheet = new Map<string, Map<string, Value>>();
  for (const [key, value] of changed) {
    const parsed = parseAddress(key);
    if (Option.isNone(parsed) || parsed.value.kind !== "cell" || Option.isNone(parsed.value.sheet))
      continue;
    const sheet = parsed.value.sheet.value;
    if (allowedSheets && !allowedSheets.has(sheet)) continue;
    const address = `${columnLetters(parsed.value.column)}${parsed.value.row}`;
    let sheetMap = bySheet.get(sheet);
    if (!sheetMap) {
      sheetMap = new Map<string, Value>();
      bySheet.set(sheet, sheetMap);
    }
    sheetMap.set(address, value);
  }
  return bySheet;
}

/** Multi-sheet workbook host. Unset cells on existing sheets are Blank; unknown sheets return #REF!. */
export const createWorkbook = (
  initial?: WorkbookInit,
  options: SessionOptions = {},
): Effect.Effect<
  WorkbookHost,
  EvaluationFailure | ParseError | ResolutionFailure,
  FunctionRegistry
> =>
  Effect.gen(function* () {
    const initialNames: string[] = [];
    const seen = new Set<string>();
    const initialCells = new Map<string, ReadonlySet<string>>();
    const initialItems: Array<readonly [string, string, Entry]> = [];
    if (Array.isArray(initial)) {
      const sheetNames: readonly string[] = initial;
      for (const name of sheetNames) {
        yield* validateSheetName(name);
        if (seen.has(name))
          return yield* Effect.fail(
            new EvaluationFailure({ message: `Duplicate sheet name: ${name}` }),
          );
        seen.add(name);
        initialNames.push(name);
        initialCells.set(name, new Set());
      }
    } else if (initial) {
      const workbookEntries = initial as WorkbookEntries;
      for (const [name, entries] of Object.entries(workbookEntries)) {
        yield* validateSheetName(name);
        seen.add(name);
        initialNames.push(name);
        initialCells.set(name, new Set());
        for (const [address, entry] of Object.entries(entries))
          initialItems.push([name, address, entry]);
      }
    }
    const state = yield* Ref.make<WorkbookState>({
      order: initialNames,
      names: seen,
      cells: initialCells,
      formulas: new Map(),
    });
    const semaphore = yield* Effect.makeSemaphore(1);
    const functions = yield* FunctionRegistry;
    const resolver = Layer.succeed(ReferenceResolver, {
      get: (key: string) =>
        Effect.map(Ref.get(state), (current) => {
          if (key.startsWith("name:")) return error("#NAME?");
          const parsed = parseAddress(key);
          if (
            Option.isSome(parsed) &&
            parsed.value.kind === "cell" &&
            Option.isSome(parsed.value.sheet) &&
            current.names.has(parsed.value.sheet.value)
          )
            return blank;
          return error("#REF!");
        }),
    });
    const registry = Layer.succeed(FunctionRegistry, functions);
    const liveSheetOrder = [...initialNames];
    const syncSheetOrder = (order: readonly string[]) =>
      Effect.sync(() => {
        liveSheetOrder.splice(0, liveSheetOrder.length, ...order);
      });
    const session = yield* createSession({
      ...options,
      sheetOrder: options.sheetOrder ?? liveSheetOrder,
    }).pipe(Effect.provide(Layer.merge(resolver, registry)));
    const applyBatch = (
      items: readonly (readonly [string, string, Entry])[],
      referencedSheets: readonly string[] = [],
    ) =>
      semaphore.withPermits(1)(
        Effect.gen(function* () {
          const current = yield* Ref.get(state);
          for (const sheet of referencedSheets)
            if (!current.names.has(sheet))
              return yield* Effect.fail(
                new EvaluationFailure({ message: `Unknown sheet: ${sheet}` }),
              );
          const updates: Update[] = [];
          const nextCells = new Map<string, Set<string>>();
          for (const [sheet, keys] of current.cells) nextCells.set(sheet, new Set(keys));
          const nextFormulas = new Map(current.formulas);
          for (const [sheet, address, entry] of items) {
            if (!current.names.has(sheet))
              return yield* Effect.fail(
                new EvaluationFailure({ message: `Unknown sheet: ${sheet}` }),
              );
            const key = yield* validateSheetCell(sheet, address);
            const tracked = nextCells.get(sheet)!;
            if (entry === null) {
              updates.push({ _tag: "Remove", key });
              tracked.delete(key);
              nextFormulas.delete(key);
            } else if ("formula" in entry) {
              updates.push({ _tag: "Formula", key, formula: entry.formula });
              tracked.add(key);
              nextFormulas.set(key, entry.formula);
            } else {
              updates.push({ _tag: "Input", key, value: entry });
              tracked.add(key);
              nextFormulas.delete(key);
            }
          }
          const result: Revision = yield* session.update(updates);
          yield* Ref.set(state, { ...current, cells: nextCells, formulas: nextFormulas });
          return {
            revision: result.revision,
            changed: toWorkbookChanged(result.changed, current.names),
          };
        }),
      );
    if (initialItems.length > 0) yield* applyBatch(initialItems);
    function snapshot(): Effect.Effect<ReadonlyMap<string, ReadonlyMap<string, Value>>>;
    function snapshot(sheet: string): Effect.Effect<ReadonlyMap<string, Value>, EvaluationFailure>;
    function snapshot(
      sheet?: string,
    ): Effect.Effect<
      ReadonlyMap<string, ReadonlyMap<string, Value>> | ReadonlyMap<string, Value>,
      EvaluationFailure
    > {
      return semaphore.withPermits(1)(
        Effect.gen(function* () {
          const current = yield* Ref.get(state);
          if (sheet !== undefined) {
            if (!current.names.has(sheet))
              return yield* Effect.fail(
                new EvaluationFailure({ message: `Unknown sheet: ${sheet}` }),
              );
            const values = yield* session.snapshot();
            const result = new Map<string, Value>();
            for (const [key, value] of values) {
              const parsed = parseAddress(key);
              if (
                Option.isSome(parsed) &&
                parsed.value.kind === "cell" &&
                Option.isSome(parsed.value.sheet) &&
                parsed.value.sheet.value === sheet
              )
                result.set(`${columnLetters(parsed.value.column)}${parsed.value.row}`, value);
            }
            return result;
          }
          const values = yield* session.snapshot();
          const bySheet = new Map<string, Map<string, Value>>();
          for (const name of current.order) bySheet.set(name, new Map());
          for (const [key, value] of values) {
            const parsed = parseAddress(key);
            if (
              Option.isSome(parsed) &&
              parsed.value.kind === "cell" &&
              Option.isSome(parsed.value.sheet)
            ) {
              const sheetMap = bySheet.get(parsed.value.sheet.value);
              if (sheetMap)
                sheetMap.set(`${columnLetters(parsed.value.column)}${parsed.value.row}`, value);
            }
          }
          return bySheet;
        }),
      );
    }
    return {
      set: (sheet, address, entry) => applyBatch([[sheet, address, entry]]),
      setMany: (entries) => {
        const sheetsToCheck = Object.keys(entries);
        const items: Array<readonly [string, string, Entry]> = [];
        for (const [sheet, sheetEntries] of Object.entries(entries))
          for (const [address, entry] of Object.entries(sheetEntries))
            items.push([sheet, address, entry]);
        return applyBatch(items, sheetsToCheck);
      },
      get: (sheet, address) =>
        semaphore.withPermits(1)(
          Effect.gen(function* () {
            const current = yield* Ref.get(state);
            if (!current.names.has(sheet))
              return yield* Effect.fail(
                new EvaluationFailure({ message: `Unknown sheet: ${sheet}` }),
              );
            const key = yield* validateSheetCell(sheet, address);
            return yield* session.get(key);
          }),
        ),
      snapshot,
      addSheet: (name) =>
        semaphore.withPermits(1)(
          Effect.gen(function* () {
            yield* validateSheetName(name);
            const current = yield* Ref.get(state);
            if (current.names.has(name))
              return yield* Effect.fail(
                new EvaluationFailure({ message: `Duplicate sheet name: ${name}` }),
              );
            const nextNames = new Set(current.names);
            nextNames.add(name);
            const nextCells = new Map(current.cells);
            nextCells.set(name, new Set());
            const nextState: WorkbookState = {
              order: [...current.order, name],
              names: nextNames,
              cells: nextCells,
              formulas: current.formulas,
            };
            yield* Ref.set(state, nextState);
            yield* syncSheetOrder(nextState.order);
            const updates: Update[] = [...current.formulas].map(([key, formula]) => ({
              _tag: "Formula",
              key,
              formula,
            }));
            const result = yield* session
              .update(updates)
              .pipe(
                Effect.onError(() =>
                  Effect.zipRight(Ref.set(state, current), syncSheetOrder(current.order)),
                ),
              );
            return {
              revision: result.revision,
              changed: toWorkbookChanged(result.changed, nextNames),
            };
          }),
        ),
      removeSheet: (name) =>
        semaphore.withPermits(1)(
          Effect.gen(function* () {
            const current = yield* Ref.get(state);
            if (!current.names.has(name))
              return yield* Effect.fail(
                new EvaluationFailure({ message: `Unknown sheet: ${name}` }),
              );
            const nextOrder = current.order.filter((sheet) => sheet !== name);
            const nextNames = new Set(nextOrder);
            const removedKeys = current.cells.get(name) ?? new Set<string>();
            const nextCells = new Map(current.cells);
            nextCells.delete(name);
            const nextFormulas = new Map<string, string | Ast>();
            for (const [key, formula] of current.formulas)
              if (!removedKeys.has(key)) nextFormulas.set(key, formula);
            const nextState: WorkbookState = {
              order: nextOrder,
              names: nextNames,
              cells: nextCells,
              formulas: nextFormulas,
            };
            yield* Ref.set(state, nextState);
            yield* syncSheetOrder(nextState.order);
            const updates: Update[] = [
              ...[...removedKeys].map((key): Update => ({ _tag: "Remove", key })),
              ...[...nextFormulas].map(
                ([key, formula]): Update => ({ _tag: "Formula", key, formula }),
              ),
            ];
            const result = yield* session
              .update(updates)
              .pipe(
                Effect.onError(() =>
                  Effect.zipRight(Ref.set(state, current), syncSheetOrder(current.order)),
                ),
              );
            return {
              revision: result.revision,
              changed: toWorkbookChanged(result.changed, nextNames),
            };
          }),
        ),
      sheets: () => semaphore.withPermits(1)(Effect.map(Ref.get(state), (s) => [...s.order])),
      recalculateVolatile: () =>
        semaphore.withPermits(1)(
          Effect.gen(function* () {
            const current = yield* Ref.get(state);
            const result: Revision = yield* session.recalculateVolatile();
            return {
              revision: result.revision,
              changed: toWorkbookChanged(result.changed, current.names),
            };
          }),
        ),
      defineName: (name, entry) =>
        semaphore.withPermits(1)(
          Effect.gen(function* () {
            const key = yield* validateDefinedName(name);
            const current = yield* Ref.get(state);
            const nextFormulas = new Map(current.formulas);
            if (entry !== null && "formula" in entry) nextFormulas.set(key, entry.formula);
            else nextFormulas.delete(key);
            const result: Revision = yield* session.update([entryToUpdate(key, entry)]);
            yield* Ref.set(state, { ...current, formulas: nextFormulas });
            return {
              revision: result.revision,
              changed: toWorkbookChanged(result.changed, current.names),
            };
          }),
        ),
      getName: (name) =>
        semaphore.withPermits(1)(
          Effect.flatMap(validateDefinedName(name), (key) => session.get(key)),
        ),
      changes: (session.changes ?? Stream.empty).pipe(
        Stream.mapEffect((result) =>
          Effect.map(Ref.get(state), (current) => ({
            revision: result.revision,
            changed: toWorkbookChanged(result.changed, current.names),
          })),
        ),
      ),
    } satisfies WorkbookHost;
  });

export const spreadsheet = (options: SessionOptions = {}) =>
  createSpreadsheet(options).pipe(Effect.provide(emptyFunctions));
export const form = (fields: readonly string[], options: SessionOptions = {}) =>
  createForm(fields, options).pipe(Effect.provide(emptyFunctions));
export const workbook = (initial?: WorkbookInit, options: SessionOptions = {}) =>
  createWorkbook(initial, options).pipe(Effect.provide(emptyFunctions));
