import { Option } from "effect";
import { addressKey, columnLetters, columnNumber, parseAddress } from "./Address.js";
import type { Scalar, Value } from "./Value.js";
import { error, isError, range, scalar, text, toBoolean, toNumber, toText } from "./Value.js";

export const mediumLookupNames: ReadonlySet<string> = new Set([
  "XLOOKUP",
  "ADDRESS",
  "ROW",
  "COLUMN",
  "INDIRECT",
  "OFFSET",
  "IFS",
  "SWITCH",
  "IFNA",
  "XOR",
]);

const regexSpecial = /[.*+?^${}()|[\]\\]/;

function table(value: Value): readonly (readonly Scalar[])[] {
  return value._tag === "Range" ? value.rows : [[value]];
}

function compileWildcard(pattern: string): RegExp {
  let source = "";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (ch === "~" && i + 1 < pattern.length) {
      const next = pattern[i + 1]!;
      if (next === "*" || next === "?" || next === "~") {
        source += regexSpecial.test(next) ? `\\${next}` : next;
        i++;
        continue;
      }
    }
    if (ch === "*") {
      while (pattern[i + 1] === "*") i++;
      source += ".*";
    } else if (ch === "?") {
      source += ".";
    } else {
      source += regexSpecial.test(ch) ? `\\${ch}` : ch;
    }
  }
  return new RegExp(`^(?:${source})$`, "isu");
}

function compareSameType(left: Scalar, right: Scalar): Option.Option<number> {
  if (isError(left) || isError(right)) return Option.none();
  if (left._tag === "Blank" || right._tag === "Blank") return Option.none();
  if (left._tag !== right._tag) return Option.none();
  switch (left._tag) {
    case "Number": {
      const rv = (right as typeof left).value;
      return Option.some(left.value < rv ? -1 : left.value > rv ? 1 : 0);
    }
    case "Text": {
      const a = left.value.toLowerCase();
      const b = (right as typeof left).value.toLowerCase();
      return Option.some(a === b ? 0 : a < b ? -1 : 1);
    }
    case "Boolean":
      return Option.some(Number(left.value) - Number((right as typeof left).value));
  }
}

export function matchesSwitchValue(expr: Scalar, candidate: Scalar): boolean {
  if (expr._tag === "Blank" && candidate._tag === "Blank") return true;
  const cmp = compareSameType(expr, candidate);
  return Option.isSome(cmp) && cmp.value === 0;
}

export function findXlookupIndex(
  lookup: Scalar,
  candidates: readonly Scalar[],
  matchMode: number,
  searchMode: number,
): number {
  const reverse = searchMode < 0;
  const start = reverse ? candidates.length - 1 : 0;
  const end = reverse ? -1 : candidates.length;
  const step = reverse ? -1 : 1;

  if (matchMode === 2 && lookup._tag === "Text") {
    const regex = compileWildcard(lookup.value);
    for (let i = start; i !== end; i += step) {
      const cell = candidates[i]!;
      if (cell._tag === "Text" && regex.test(cell.value)) return i;
    }
    return -1;
  }

  for (let i = start; i !== end; i += step) {
    const cell = candidates[i]!;
    if (lookup._tag === "Blank" && cell._tag === "Blank") return i;
    const cmp = compareSameType(cell, lookup);
    if (Option.isSome(cmp) && cmp.value === 0) return i;
  }

  if (matchMode === 0 || matchMode === 2) return -1;

  let bestIndex = -1;
  let bestValue: Scalar | undefined;
  for (let i = start; i !== end; i += step) {
    const cell = candidates[i]!;
    const cmp = compareSameType(cell, lookup);
    if (Option.isNone(cmp)) continue;
    if (matchMode === -1 && cmp.value < 0) {
      if (bestValue === undefined) {
        bestIndex = i;
        bestValue = cell;
      } else {
        const vsBest = compareSameType(cell, bestValue);
        if (Option.isSome(vsBest) && vsBest.value > 0) {
          bestIndex = i;
          bestValue = cell;
        }
      }
    } else if (matchMode === 1 && cmp.value > 0) {
      if (bestValue === undefined) {
        bestIndex = i;
        bestValue = cell;
      } else {
        const vsBest = compareSameType(cell, bestValue);
        if (Option.isSome(vsBest) && vsBest.value < 0) {
          bestIndex = i;
          bestValue = cell;
        }
      }
    }
  }
  return bestIndex;
}

export type XlookupResolution =
  | { readonly _tag: "Value"; readonly value: Value }
  | { readonly _tag: "NotFound" };

export function resolveXlookup(
  lookupArg: Value,
  lookupArrayArg: Value,
  returnArrayArg: Value,
  matchModeArg: Value | undefined,
  searchModeArg: Value | undefined,
): XlookupResolution {
  const lookup = scalar(lookupArg);
  if (isError(lookup)) return { _tag: "Value", value: lookup };
  if (isError(lookupArrayArg)) return { _tag: "Value", value: lookupArrayArg };
  if (isError(returnArrayArg)) return { _tag: "Value", value: returnArrayArg };

  const lookupRows = table(lookupArrayArg);
  const lookupRowCount = lookupRows.length;
  const lookupColCount = lookupRows[0]?.length ?? 0;
  if (lookupRowCount === 0 || lookupColCount === 0)
    return { _tag: "Value", value: error("#VALUE!") };
  if (lookupRowCount > 1 && lookupColCount > 1) return { _tag: "Value", value: error("#VALUE!") };

  const returnRows = table(returnArrayArg);
  const returnRowCount = returnRows.length;
  const returnColCount = returnRows[0]?.length ?? 0;
  if (returnRowCount === 0 || returnColCount === 0)
    return { _tag: "Value", value: error("#VALUE!") };

  const candidates = lookupRows.flat();
  const isHorizontal = lookupRowCount === 1 && lookupColCount > 1;
  const isSingle = candidates.length === 1;

  if (isSingle) {
    if (returnRowCount > 1 && returnColCount > 1) return { _tag: "Value", value: error("#VALUE!") };
  } else if (isHorizontal) {
    if (returnColCount !== candidates.length) return { _tag: "Value", value: error("#VALUE!") };
  } else {
    if (returnRowCount !== candidates.length) return { _tag: "Value", value: error("#VALUE!") };
  }

  let matchMode = 0;
  if (matchModeArg !== undefined) {
    const parsed = toNumber(scalar(matchModeArg));
    if (isError(parsed)) return { _tag: "Value", value: parsed };
    matchMode = Math.trunc(parsed.value);
    if (![-1, 0, 1, 2].includes(matchMode)) return { _tag: "Value", value: error("#VALUE!") };
  }

  let searchMode = 1;
  if (searchModeArg !== undefined) {
    const parsed = toNumber(scalar(searchModeArg));
    if (isError(parsed)) return { _tag: "Value", value: parsed };
    searchMode = Math.trunc(parsed.value);
    if (![-2, -1, 1, 2].includes(searchMode)) return { _tag: "Value", value: error("#VALUE!") };
  }

  const index = findXlookupIndex(lookup, candidates, matchMode, searchMode);
  if (index < 0) return { _tag: "NotFound" };

  if (isSingle) {
    if (returnRowCount === 1 && returnColCount === 1)
      return { _tag: "Value", value: returnRows[0]![0]! };
    return { _tag: "Value", value: range(returnRows) };
  }
  if (isHorizontal) {
    if (returnRowCount === 1) return { _tag: "Value", value: returnRows[0]![index]! };
    return { _tag: "Value", value: range(returnRows.map((row) => [row[index]!])) };
  }
  if (returnColCount === 1) return { _tag: "Value", value: returnRows[index]![0]! };
  return { _tag: "Value", value: range([returnRows[index]!]) };
}

export function evaluateAddress(args: readonly Value[]): Scalar {
  if (args.length < 2 || args.length > 5) return error("#VALUE!");
  const rowArg = toNumber(scalar(args[0]!));
  const colArg = toNumber(scalar(args[1]!));
  if (isError(rowArg)) return rowArg;
  if (isError(colArg)) return colArg;
  const row = Math.trunc(rowArg.value);
  const col = Math.trunc(colArg.value);
  if (row < 1 || col < 1) return error("#VALUE!");

  let absNum = 1;
  if (args[2] !== undefined && scalar(args[2])._tag !== "Blank") {
    const absArg = toNumber(scalar(args[2]));
    if (isError(absArg)) return absArg;
    absNum = Math.trunc(absArg.value);
    if (absNum < 1 || absNum > 4) return error("#VALUE!");
  }

  let a1 = true;
  if (args[3] !== undefined && scalar(args[3])._tag !== "Blank") {
    const a1Arg = toBoolean(scalar(args[3]));
    if (isError(a1Arg)) return a1Arg;
    a1 = a1Arg.value;
  }

  let sheetPrefix = "";
  if (args[4] !== undefined && scalar(args[4])._tag !== "Blank") {
    const sheetArg = toText(scalar(args[4]));
    if (isError(sheetArg)) return sheetArg;
    if (sheetArg.value.length > 0) {
      const sheetName = /^[A-Za-z_][A-Za-z0-9_.]*$/.test(sheetArg.value)
        ? sheetArg.value
        : `'${sheetArg.value.replaceAll("'", "''")}'`;
      sheetPrefix = `${sheetName}!`;
    }
  }

  if (a1) {
    const colStr = columnLetters(col);
    const colAbs = absNum === 1 || absNum === 3 ? "$" : "";
    const rowAbs = absNum === 1 || absNum === 2 ? "$" : "";
    return text(`${sheetPrefix}${colAbs}${colStr}${rowAbs}${row}`);
  }
  const rPart = absNum === 1 || absNum === 2 ? `R${row}` : `R[${row}]`;
  const cPart = absNum === 1 || absNum === 3 ? `C${col}` : `C[${col}]`;
  return text(`${sheetPrefix}${rPart}${cPart}`);
}

export type IndirectTarget =
  | { readonly kind: "cell"; readonly key: string }
  | { readonly kind: "range"; readonly start: string; readonly end: string }
  | { readonly kind: "name"; readonly key: string };

export function parseIndirectReference(raw: string, a1 = true): Option.Option<IndirectTarget> {
  const trimmed = raw.trim();
  if (!trimmed) return Option.none();

  let sheet = Option.none<string>();
  let rest = trimmed;
  const quoted = /^'((?:[^']|'')+)'!(.+)$/.exec(trimmed);
  if (quoted) {
    sheet = Option.some(quoted[1]!.replaceAll("''", "'"));
    rest = quoted[2]!.trim();
  } else {
    const unquoted = /^([A-Za-z_][A-Za-z0-9_.]*)!(.+)$/.exec(trimmed);
    if (unquoted) {
      sheet = Option.some(unquoted[1]!);
      rest = unquoted[2]!.trim();
    }
  }

  if (!a1) {
    const r1c1Range = /^R([1-9][0-9]*)C([1-9][0-9]*):R([1-9][0-9]*)C([1-9][0-9]*)$/i.exec(rest);
    if (r1c1Range) {
      const r1 = Number(r1c1Range[1]);
      const c1 = Number(r1c1Range[2]);
      const r2 = Number(r1c1Range[3]);
      const c2 = Number(r1c1Range[4]);
      if (!Number.isSafeInteger(r1) || !Number.isSafeInteger(c1)) return Option.none();
      if (!Number.isSafeInteger(r2) || !Number.isSafeInteger(c2)) return Option.none();
      return Option.some({
        kind: "range",
        start: addressKey("cell", `${columnLetters(c1)}${r1}`, sheet),
        end: addressKey("cell", `${columnLetters(c2)}${r2}`, sheet),
      });
    }
    const r1c1Cell = /^R([1-9][0-9]*)C([1-9][0-9]*)$/i.exec(rest);
    if (r1c1Cell) {
      const r = Number(r1c1Cell[1]);
      const c = Number(r1c1Cell[2]);
      if (!Number.isSafeInteger(r) || !Number.isSafeInteger(c)) return Option.none();
      return Option.some({
        kind: "cell",
        key: addressKey("cell", `${columnLetters(c)}${r}`, sheet),
      });
    }
    return Option.none();
  }

  if (rest.includes(":")) {
    const parts = rest.split(":");
    if (parts.length !== 2) return Option.none();
    const leftClean = parts[0]!.trim().replaceAll("$", "").toUpperCase();
    const rightClean = parts[1]!.trim().replaceAll("$", "").toUpperCase();
    if (/^[A-Z]+[1-9][0-9]*$/.test(leftClean) && /^[A-Z]+[1-9][0-9]*$/.test(rightClean)) {
      const start = addressKey("cell", leftClean, sheet);
      const end = addressKey("cell", rightClean, sheet);
      if (Option.isSome(parseAddress(start)) && Option.isSome(parseAddress(end))) {
        return Option.some({ kind: "range", start, end });
      }
      return Option.none();
    }
    if (/^[A-Z]+$/.test(leftClean) && /^[A-Z]+$/.test(rightClean)) {
      if (Option.isSome(columnNumber(leftClean)) && Option.isSome(columnNumber(rightClean))) {
        return Option.some({
          kind: "range",
          start: addressKey("column", leftClean, sheet),
          end: addressKey("column", rightClean, sheet),
        });
      }
      return Option.none();
    }
    if (/^[1-9][0-9]*$/.test(leftClean) && /^[1-9][0-9]*$/.test(rightClean)) {
      return Option.some({
        kind: "range",
        start: addressKey("row", leftClean, sheet),
        end: addressKey("row", rightClean, sheet),
      });
    }
    return Option.none();
  }

  const cleaned = rest.replaceAll("$", "").toUpperCase();
  if (/^[A-Z]+[1-9][0-9]*$/.test(cleaned)) {
    const key = addressKey("cell", cleaned, sheet);
    return Option.isSome(parseAddress(key)) ? Option.some({ kind: "cell", key }) : Option.none();
  }

  if (Option.isNone(sheet) && !rest.includes("$") && /^[A-Za-z_][A-Za-z0-9_.]*$/.test(rest)) {
    return Option.some({ kind: "name", key: `name:${rest}` });
  }

  return Option.none();
}

export function evaluateMediumLookup(name: string, args: readonly Value[]): Option.Option<Value> {
  if (name === "ADDRESS") return Option.some(evaluateAddress(args));
  if (name === "XLOOKUP") {
    if (args.length < 3 || args.length > 6) return Option.some(error("#VALUE!"));
    const resolved = resolveXlookup(args[0]!, args[1]!, args[2]!, args[4], args[5]);
    if (resolved._tag === "Value") return Option.some(resolved.value);
    return Option.some(args.length >= 4 ? args[3]! : error("#N/A"));
  }
  return Option.none();
}
