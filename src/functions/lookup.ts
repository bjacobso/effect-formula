import { Effect, Option, Result } from "effect";
import { addressKey, columnLetters, parseAddress } from "../Address.js";
import { type FunctionPack, mergePacks, type SpecialCallHelpers } from "../FunctionPack.js";
import {
  evaluateMediumLookup,
  matchesSwitchValue,
  mediumLookupNames,
  parseIndirectReference,
  resolveXlookup,
} from "../MediumLookup.js";
import type { Ast } from "../Parser.js";
import { smallLookup } from "../SmallLookup.js";
import type { Scalar, Value } from "../Value.js";
import { error, isError, number, range, scalar, toBoolean, toNumber, toText } from "../Value.js";

const smallLookupNames = new Set(["INDEX", "MATCH", "HLOOKUP", "VLOOKUP"]);

/** ODF 1.4 Small Group lookup functions (INDEX, MATCH, HLOOKUP, VLOOKUP). */
export const smallLookupPack: FunctionPack = {
  name: "lookup:small",
  names: smallLookupNames,
  evaluate: (name, args, context) => {
    if (!smallLookupNames.has(name)) return Option.none();
    const sourcePosition = name === "INDEX" ? 0 : 1;
    const source = args[sourcePosition];
    const sourceNode = context.argNodes[sourcePosition];
    if (source && isError(source)) return Option.some(source);
    if (
      source &&
      source._tag !== "Range" &&
      sourceNode?._tag !== "Reference" &&
      sourceNode?._tag !== "Range" &&
      !(sourceNode?._tag === "Binary" && sourceNode.operator === "!")
    )
      return Option.some(error("#VALUE!"));
    return smallLookup(name, args);
  },
};

const mediumLookupAllNames = new Set([
  ...mediumLookupNames,
  "XLOOKUP",
  "SWITCH",
  "INDIRECT",
  "OFFSET",
]);

function evaluateMediumLookupSpecial<E, R>(
  name: string,
  args: readonly Ast[],
  helpers: SpecialCallHelpers<E, R>,
): Option.Option<Effect.Effect<Value, E, R>> {
  if (name === "SWITCH") {
    return Option.some(
      Effect.gen(function* () {
        if (args.length < 3) return error("#VALUE!");
        const expr = scalar(yield* helpers.visit(args[0]!));
        if (isError(expr)) return expr;
        const pairEnd = args.length - ((args.length - 1) % 2);
        for (let i = 1; i < pairEnd; i += 2) {
          const candidate = scalar(yield* helpers.visit(args[i]!));
          if (isError(candidate)) return candidate;
          if (matchesSwitchValue(expr, candidate)) {
            const branch = args[i + 1]!;
            return branch._tag === "Missing" ? number(0) : yield* helpers.visit(branch);
          }
        }
        if (pairEnd < args.length) {
          const fallback = args[pairEnd]!;
          return fallback._tag === "Missing" ? number(0) : yield* helpers.visit(fallback);
        }
        return error("#N/A");
      }),
    );
  }
  if (name === "XLOOKUP") {
    return Option.some(
      Effect.gen(function* () {
        if (args.length < 3 || args.length > 6) return error("#VALUE!");
        const lookupVal = yield* helpers.visit(args[0]!);
        const lookupArr = yield* helpers.visit(args[1]!);
        const returnArr = yield* helpers.visit(args[2]!);
        const matchMode =
          args[4] && args[4]._tag !== "Missing" ? yield* helpers.visit(args[4]) : undefined;
        const searchMode =
          args[5] && args[5]._tag !== "Missing" ? yield* helpers.visit(args[5]) : undefined;
        const resolved = resolveXlookup(lookupVal, lookupArr, returnArr, matchMode, searchMode);
        if (resolved._tag === "Value") return resolved.value;
        if (args[3] && args[3]._tag !== "Missing") return yield* helpers.visit(args[3]);
        return error("#N/A");
      }),
    );
  }
  if (name === "INDIRECT") {
    return Option.some(
      Effect.gen(function* () {
        if (args.length < 1 || args.length > 2) return error("#VALUE!");
        const refText = toText(scalar(yield* helpers.visit(args[0]!)));
        if (isError(refText)) return refText;
        let a1 = true;
        if (args[1] && args[1]._tag !== "Missing") {
          const a1Arg = toBoolean(scalar(yield* helpers.visit(args[1])));
          if (isError(a1Arg)) return a1Arg;
          a1 = a1Arg.value;
        }
        const parsed = parseIndirectReference(refText.value, a1);
        if (Option.isNone(parsed)) return error("#REF!");
        if (parsed.value.kind === "cell") return yield* helpers.get(parsed.value.key);
        if (parsed.value.kind === "name") {
          const resolved = yield* helpers.get(parsed.value.key);
          return isError(resolved) && resolved.code === "#NAME?" ? error("#REF!") : resolved;
        }
        const keys = helpers.rangeKeys(parsed.value.start, parsed.value.end);
        if (Option.isNone(keys)) return error("#REF!");
        const rows: Scalar[][] = [];
        for (const row of keys.value) {
          const values: Scalar[] = [];
          for (const key of row) values.push(scalar(yield* helpers.get(key)));
          rows.push(values);
        }
        return range(rows);
      }),
    );
  }
  if (name === "OFFSET") {
    return Option.some(
      Effect.gen(function* () {
        if (args.length < 3 || args.length > 5) return error("#VALUE!");
        const baseKeys = helpers.resolveReferenceKeys(args[0]!);
        if (Result.isFailure(baseKeys)) return error(baseKeys.failure);
        const topLeftKey = baseKeys.success[0]?.[0];
        if (!topLeftKey) return error("#REF!");
        const topLeft = parseAddress(topLeftKey);
        if (Option.isNone(topLeft) || topLeft.value.kind !== "cell") return error("#REF!");
        const rowOffsetArg = toNumber(scalar(yield* helpers.visit(args[1]!)));
        const colOffsetArg = toNumber(scalar(yield* helpers.visit(args[2]!)));
        if (isError(rowOffsetArg)) return rowOffsetArg;
        if (isError(colOffsetArg)) return colOffsetArg;
        let height = baseKeys.success.length;
        let width = baseKeys.success[0]?.length ?? 1;
        if (args[3] && args[3]._tag !== "Missing") {
          const heightArg = toNumber(scalar(yield* helpers.visit(args[3])));
          if (isError(heightArg)) return heightArg;
          height = Math.trunc(heightArg.value);
        }
        if (args[4] && args[4]._tag !== "Missing") {
          const widthArg = toNumber(scalar(yield* helpers.visit(args[4])));
          if (isError(widthArg)) return widthArg;
          width = Math.trunc(widthArg.value);
        }
        if (height < 1 || width < 1) return error("#REF!");
        const startRow = topLeft.value.row + Math.trunc(rowOffsetArg.value);
        const startCol = topLeft.value.column + Math.trunc(colOffsetArg.value);
        if (startRow < 1 || startCol < 1) return error("#REF!");
        const endRow = startRow + height - 1;
        const endCol = startCol + width - 1;
        if (
          helpers.options.grid &&
          (endRow > helpers.options.grid.rows || endCol > helpers.options.grid.columns)
        )
          return error("#REF!");
        const maxCells = helpers.options.maxRangeCells ?? 10000;
        if (!Number.isSafeInteger(height * width) || height * width > maxCells)
          return error("#REF!");
        if (height === 1 && width === 1) {
          return yield* helpers.get(
            addressKey("cell", `${columnLetters(startCol)}${startRow}`, topLeft.value.sheet),
          );
        }
        const rows: Scalar[][] = [];
        for (let r = startRow; r <= endRow; r++) {
          const values: Scalar[] = [];
          for (let c = startCol; c <= endCol; c++) {
            values.push(
              scalar(
                yield* helpers.get(
                  addressKey("cell", `${columnLetters(c)}${r}`, topLeft.value.sheet),
                ),
              ),
            );
          }
          rows.push(values);
        }
        return range(rows);
      }),
    );
  }
  return Option.none();
}

/** Modern & Medium Group lookup/reference functions (XLOOKUP, SWITCH, ADDRESS, INDIRECT, OFFSET). */
export const mediumLookupPack: FunctionPack = {
  name: "lookup:medium",
  names: mediumLookupAllNames,
  evaluate: (name, args) => evaluateMediumLookup(name, args),
  evaluateSpecial: evaluateMediumLookupSpecial,
};

/** Combined Small + Medium/modern lookup & reference function pack. */
export const lookupPack: FunctionPack = mergePacks("lookup", smallLookupPack, mediumLookupPack);
