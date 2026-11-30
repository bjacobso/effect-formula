import { Option } from "effect";
import {
  type AddressKind,
  addressKey,
  columnLetters,
  columnNumber,
  parseAddress,
  sameSheet,
  sheetSpan,
} from "./Address.js";
import { type FormatOptions, formatFormula } from "./Formatter.js";
import { type Ast, type ParseOptions, parseSync } from "./Parser.js";
import { error } from "./Value.js";

export type StructuralEdit =
  | {
      readonly _tag: "InsertRows";
      readonly sheet?: string;
      readonly index: number;
      readonly count: number;
    }
  | {
      readonly _tag: "DeleteRows";
      readonly sheet?: string;
      readonly index: number;
      readonly count: number;
    }
  | {
      readonly _tag: "InsertColumns";
      readonly sheet?: string;
      readonly index: number;
      readonly count: number;
    }
  | {
      readonly _tag: "DeleteColumns";
      readonly sheet?: string;
      readonly index: number;
      readonly count: number;
    };

export interface RewriteFormulaOptions extends ParseOptions, FormatOptions {
  readonly sheetOrder?: ReadonlyArray<string>;
}

interface RewriteAddress {
  readonly kind: AddressKind;
  readonly sheet: Option.Option<string>;
  readonly column: number;
  readonly row: number;
  readonly colAbs: boolean;
  readonly rowAbs: boolean;
  readonly hasDollar: boolean;
}

interface AnchorFlags {
  readonly colAbs: boolean;
  readonly rowAbs: boolean;
}

const refErrorAst: Ast = { _tag: "Literal", value: error("#REF!") };

const encodedSheet = (name: string) => encodeURIComponent(name).replaceAll("!", "%21");

function parseRewriteAddress(key: string): Option.Option<RewriteAddress> {
  const standard = parseAddress(key);
  if (Option.isSome(standard)) {
    return Option.some({
      ...standard.value,
      colAbs: false,
      rowAbs: false,
      hasDollar: false,
    });
  }
  const match =
    /^(cell|column|row):(?:(.+)!)?(\$?[A-Z]+\$?[1-9][0-9]*|\$?[A-Z]+|\$?[1-9][0-9]*)$/.exec(key);
  if (!match) return Option.none();
  let sheet = Option.none<string>();
  if (match[2]) {
    try {
      const decoded = decodeURIComponent(match[2]);
      if (!decoded || encodedSheet(decoded) !== match[2]) return Option.none();
      sheet = Option.some(decoded);
    } catch {
      return Option.none();
    }
  }
  const kind = match[1] as AddressKind;
  const value = match[3]!;
  const parts = /^(\$)?([A-Z]+)?(\$)?([1-9][0-9]*)?$/.exec(value);
  if (!parts) return Option.none();
  const colAbs = parts[1] === "$";
  const colLetters = parts[2];
  const rowAbs = parts[3] === "$";
  const rowDigits = parts[4];
  if (kind === "cell" && (!colLetters || !rowDigits)) return Option.none();
  if (kind === "column" && (!colLetters || rowDigits || rowAbs)) return Option.none();
  if (kind === "row" && (colLetters || !rowDigits)) return Option.none();
  const effectiveRowAbs = kind === "row" ? colAbs || rowAbs : rowAbs;
  const effectiveColAbs = kind === "row" ? false : colAbs;
  const column = colLetters ? columnNumber(colLetters) : Option.some(0);
  const row = rowDigits ? Number(rowDigits) : 0;
  return Option.isSome(column) && Number.isSafeInteger(row)
    ? Option.some({
        kind,
        sheet,
        column: column.value,
        row,
        colAbs: effectiveColAbs,
        rowAbs: effectiveRowAbs,
        hasDollar: effectiveColAbs || effectiveRowAbs,
      })
    : Option.none();
}

function formatRewriteKey(addr: RewriteAddress): string {
  if (!addr.hasDollar) {
    const coord =
      addr.kind === "cell"
        ? `${columnLetters(addr.column)}${addr.row}`
        : addr.kind === "column"
          ? columnLetters(addr.column)
          : String(addr.row);
    return addressKey(addr.kind, coord, addr.sheet);
  }
  const sheetPrefix = Option.match(addr.sheet, {
    onNone: () => "",
    onSome: (name) => `${encodedSheet(name)}!`,
  });
  switch (addr.kind) {
    case "cell":
      return `cell:${sheetPrefix}${addr.colAbs ? "$" : ""}${columnLetters(addr.column)}${addr.rowAbs ? "$" : ""}${addr.row}`;
    case "column":
      return `column:${sheetPrefix}${addr.colAbs ? "$" : ""}${columnLetters(addr.column)}`;
    case "row":
      return `row:${sheetPrefix}${addr.rowAbs ? "$" : ""}${addr.row}`;
  }
}

function targetsEditedSheet(
  addrSheet: Option.Option<string>,
  editSheet: string | undefined,
  currentSheet: string | undefined,
): boolean {
  if (editSheet === undefined) {
    return Option.isNone(addrSheet);
  }
  const effective = Option.isSome(addrSheet) ? addrSheet.value : currentSheet;
  return effective === editSheet;
}

function rangeTargetsEditedSheet(
  start: RewriteAddress,
  end: RewriteAddress,
  editSheet: string | undefined,
  currentSheet: string | undefined,
  sheetOrder?: ReadonlyArray<string>,
): boolean {
  if (sameSheet(start, end)) {
    return targetsEditedSheet(start.sheet, editSheet, currentSheet);
  }
  if (editSheet === undefined) return false;
  if (sheetOrder && sheetOrder.length > 0) {
    const span = sheetSpan(start, end, sheetOrder);
    if (Option.isSome(span)) {
      return span.value.some((s) => Option.isSome(s) && s.value === editSheet);
    }
  }
  return (
    targetsEditedSheet(start.sheet, editSheet, currentSheet) ||
    targetsEditedSheet(end.sheet, editSheet, currentSheet)
  );
}

function rewritePoint(coord: number, edit: StructuralEdit): number | null {
  if (edit._tag === "InsertRows" || edit._tag === "InsertColumns") {
    return coord >= edit.index ? coord + edit.count : coord;
  }
  const delStart = edit.index;
  const delEnd = edit.index + edit.count - 1;
  if (coord >= delStart && coord <= delEnd) return null;
  return coord > delEnd ? coord - edit.count : coord;
}

function rewriteInterval(
  a: number,
  b: number,
  edit: StructuralEdit,
): readonly [number, number] | null {
  const inverted = a > b;
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  if (edit._tag === "InsertRows" || edit._tag === "InsertColumns") {
    const newLo = lo >= edit.index ? lo + edit.count : lo;
    const newHi = hi >= edit.index ? hi + edit.count : hi;
    return inverted ? [newHi, newLo] : [newLo, newHi];
  }
  const delStart = edit.index;
  const delEnd = edit.index + edit.count - 1;
  if (lo >= delStart && hi <= delEnd) return null;
  const newLo = lo < delStart ? lo : lo > delEnd ? lo - edit.count : delStart;
  const newHi = hi < delStart ? hi : hi > delEnd ? hi - edit.count : delStart - 1;
  return inverted ? [newHi, newLo] : [newLo, newHi];
}

/**
 * Rewrite all cell and range references in an AST to account for a structural
 * row or column insert/delete edit.
 */
export function rewriteAst(
  ast: Ast,
  edit: StructuralEdit,
  currentSheet?: string,
  sheetOrder?: ReadonlyArray<string>,
): Ast {
  if (!Number.isSafeInteger(edit.count) || edit.count <= 0) return ast;
  if (!Number.isSafeInteger(edit.index) || edit.index < 1) return ast;
  const isRowEdit = edit._tag === "InsertRows" || edit._tag === "DeleteRows";

  const visit = (node: Ast): Ast => {
    switch (node._tag) {
      case "Missing":
      case "Literal":
        return node;
      case "Reference": {
        const parsed = parseRewriteAddress(node.key);
        if (Option.isNone(parsed)) return node;
        const addr = parsed.value;
        if (!targetsEditedSheet(addr.sheet, edit.sheet, currentSheet)) return node;
        if (addr.kind === "cell") {
          if (isRowEdit) {
            const nextRow = rewritePoint(addr.row, edit);
            if (nextRow === null) return refErrorAst;
            return { _tag: "Reference", key: formatRewriteKey({ ...addr, row: nextRow }) };
          }
          const nextCol = rewritePoint(addr.column, edit);
          if (nextCol === null) return refErrorAst;
          return { _tag: "Reference", key: formatRewriteKey({ ...addr, column: nextCol }) };
        }
        if (addr.kind === "row" && isRowEdit) {
          const nextRow = rewritePoint(addr.row, edit);
          if (nextRow === null) return refErrorAst;
          return { _tag: "Reference", key: formatRewriteKey({ ...addr, row: nextRow }) };
        }
        if (addr.kind === "column" && !isRowEdit) {
          const nextCol = rewritePoint(addr.column, edit);
          if (nextCol === null) return refErrorAst;
          return { _tag: "Reference", key: formatRewriteKey({ ...addr, column: nextCol }) };
        }
        return node;
      }
      case "Range": {
        const startOpt = parseRewriteAddress(node.start);
        const endOpt = parseRewriteAddress(node.end);
        if (Option.isNone(startOpt) || Option.isNone(endOpt)) return node;
        const start = startOpt.value;
        const end = endOpt.value;
        if (start.kind !== end.kind) return node;
        if (!rangeTargetsEditedSheet(start, end, edit.sheet, currentSheet, sheetOrder)) return node;

        if (start.kind === "cell") {
          if (isRowEdit) {
            const nextRows = rewriteInterval(start.row, end.row, edit);
            if (nextRows === null) return refErrorAst;
            const nextStart = formatRewriteKey({ ...start, row: nextRows[0] });
            const nextEnd = formatRewriteKey({ ...end, row: nextRows[1] });
            return node.endSheet !== undefined
              ? { _tag: "Range", start: nextStart, end: nextEnd, endSheet: node.endSheet }
              : { _tag: "Range", start: nextStart, end: nextEnd };
          }
          const nextCols = rewriteInterval(start.column, end.column, edit);
          if (nextCols === null) return refErrorAst;
          const nextStart = formatRewriteKey({ ...start, column: nextCols[0] });
          const nextEnd = formatRewriteKey({ ...end, column: nextCols[1] });
          return node.endSheet !== undefined
            ? { _tag: "Range", start: nextStart, end: nextEnd, endSheet: node.endSheet }
            : { _tag: "Range", start: nextStart, end: nextEnd };
        }
        if (start.kind === "row" && isRowEdit) {
          const nextRows = rewriteInterval(start.row, end.row, edit);
          if (nextRows === null) return refErrorAst;
          const nextStart = formatRewriteKey({ ...start, row: nextRows[0] });
          const nextEnd = formatRewriteKey({ ...end, row: nextRows[1] });
          return node.endSheet !== undefined
            ? { _tag: "Range", start: nextStart, end: nextEnd, endSheet: node.endSheet }
            : { _tag: "Range", start: nextStart, end: nextEnd };
        }
        if (start.kind === "column" && !isRowEdit) {
          const nextCols = rewriteInterval(start.column, end.column, edit);
          if (nextCols === null) return refErrorAst;
          const nextStart = formatRewriteKey({ ...start, column: nextCols[0] });
          const nextEnd = formatRewriteKey({ ...end, column: nextCols[1] });
          return node.endSheet !== undefined
            ? { _tag: "Range", start: nextStart, end: nextEnd, endSheet: node.endSheet }
            : { _tag: "Range", start: nextStart, end: nextEnd };
        }
        return node;
      }
      case "Unary":
        return { _tag: "Unary", operator: node.operator, value: visit(node.value) };
      case "Binary":
        return {
          _tag: "Binary",
          operator: node.operator,
          left: visit(node.left),
          right: visit(node.right),
        };
      case "Call":
        return { _tag: "Call", name: node.name, args: node.args.map(visit) };
    }
  };

  return visit(ast);
}

/**
 * Parse a formula string, apply a structural row/column edit, and format the rewritten formula.
 */
export function rewriteFormula(
  formula: string,
  edit: StructuralEdit,
  options: RewriteFormulaOptions = {},
): string {
  const ast = parseSync(formula, options);
  const rewritten = rewriteAst(ast, edit, options.currentSheet, options.sheetOrder);
  const leadingEquals = options.leadingEquals ?? formula.startsWith("=");
  return formatFormula(rewritten, {
    ...(options.dialect !== undefined ? { dialect: options.dialect } : {}),
    leadingEquals,
  });
}

function splitUnquotedOnce(value: string, delimiter: string): readonly [string, string] | null {
  let quoted = false;
  for (let index = 0; index < value.length; index++) {
    if (value[index] === "'") {
      if (quoted && value[index + 1] === "'") {
        index++;
        continue;
      }
      quoted = !quoted;
    } else if (value[index] === delimiter && !quoted) {
      return [value.slice(0, index), value.slice(index + 1)];
    }
  }
  return null;
}

function parseAnchorsFromCoordToken(token: string, kind: AddressKind): AnchorFlags {
  const cleaned = token.trim();
  if (kind === "cell") {
    const match = /(\$)?([A-Z]+)(\$)?([1-9][0-9]*)$/i.exec(cleaned);
    if (match) return { colAbs: match[1] === "$", rowAbs: match[3] === "$" };
  } else if (kind === "column") {
    const match = /(\$)?([A-Z]+)$/i.exec(cleaned);
    if (match) return { colAbs: match[1] === "$", rowAbs: false };
  } else {
    const match = /(\$)?([1-9][0-9]*)$/.exec(cleaned);
    if (match) return { colAbs: false, rowAbs: match[1] === "$" };
  }
  return { colAbs: false, rowAbs: false };
}

function extractRangeAnchors(raw: string, kind: AddressKind): readonly [AnchorFlags, AnchorFlags] {
  const unwrapped = raw.startsWith("[") && raw.endsWith("]") ? raw.slice(1, -1) : raw;
  const bangSplit = splitUnquotedOnce(unwrapped, "!");
  const coordSection = bangSplit ? bangSplit[1] : unwrapped;
  const colonSplit = splitUnquotedOnce(coordSection, ":");
  if (colonSplit) {
    return [
      parseAnchorsFromCoordToken(colonSplit[0], kind),
      parseAnchorsFromCoordToken(colonSplit[1], kind),
    ];
  }
  const flags = parseAnchorsFromCoordToken(coordSection, kind);
  return [flags, flags];
}

function shiftAddress(
  addr: RewriteAddress,
  anchors: AnchorFlags,
  deltaRows: number,
  deltaCols: number,
): string | null {
  const colAbs = addr.colAbs || anchors.colAbs;
  const rowAbs = addr.rowAbs || anchors.rowAbs;
  if (addr.kind === "cell") {
    const nextCol = colAbs ? addr.column : addr.column + deltaCols;
    const nextRow = rowAbs ? addr.row : addr.row + deltaRows;
    if (
      nextCol < 1 ||
      nextRow < 1 ||
      !Number.isSafeInteger(nextCol) ||
      !Number.isSafeInteger(nextRow)
    ) {
      return null;
    }
    return formatRewriteKey({ ...addr, column: nextCol, row: nextRow });
  }
  if (addr.kind === "column") {
    const nextCol = colAbs ? addr.column : addr.column + deltaCols;
    if (nextCol < 1 || !Number.isSafeInteger(nextCol)) return null;
    return formatRewriteKey({ ...addr, column: nextCol });
  }
  const nextRow = rowAbs ? addr.row : addr.row + deltaRows;
  if (nextRow < 1 || !Number.isSafeInteger(nextRow)) return null;
  return formatRewriteKey({ ...addr, row: nextRow });
}

/**
 * Shift relative references in an AST by `(deltaRows, deltaCols)` for copy-paste,
 * preserving `$`-anchored absolute coordinates (from either `$`-marked keys or
 * `sourceFormula` spans captured via `parseSync(formula, { captureSpans: true })`).
 * Any shifted coordinate that falls below 1 becomes `#REF!`.
 */
export function shiftFormulaCopy(
  ast: Ast,
  deltaRows: number,
  deltaCols: number,
  sourceFormula?: string,
): Ast {
  if (deltaRows === 0 && deltaCols === 0) return ast;

  const visit = (node: Ast): Ast => {
    switch (node._tag) {
      case "Missing":
      case "Literal":
        return node;
      case "Reference": {
        const parsed = parseRewriteAddress(node.key);
        if (Option.isNone(parsed)) return node;
        const addr = parsed.value;
        let anchors: AnchorFlags = { colAbs: addr.colAbs, rowAbs: addr.rowAbs };
        if (sourceFormula !== undefined && node.span !== undefined) {
          const raw = sourceFormula.slice(node.span.start, node.span.end);
          const unwrapped = raw.startsWith("[") && raw.endsWith("]") ? raw.slice(1, -1) : raw;
          anchors = parseAnchorsFromCoordToken(unwrapped, addr.kind);
        }
        const nextKey = shiftAddress(addr, anchors, deltaRows, deltaCols);
        if (nextKey === null) return refErrorAst;
        return { _tag: "Reference", key: nextKey };
      }
      case "Range": {
        const startOpt = parseRewriteAddress(node.start);
        const endOpt = parseRewriteAddress(node.end);
        if (Option.isNone(startOpt) || Option.isNone(endOpt)) return node;
        const start = startOpt.value;
        const end = endOpt.value;
        let startAnchors: AnchorFlags = { colAbs: start.colAbs, rowAbs: start.rowAbs };
        let endAnchors: AnchorFlags = { colAbs: end.colAbs, rowAbs: end.rowAbs };
        if (sourceFormula !== undefined && node.span !== undefined) {
          const raw = sourceFormula.slice(node.span.start, node.span.end);
          [startAnchors, endAnchors] = extractRangeAnchors(raw, start.kind);
        }
        const nextStart = shiftAddress(start, startAnchors, deltaRows, deltaCols);
        const nextEnd = shiftAddress(end, endAnchors, deltaRows, deltaCols);
        if (nextStart === null || nextEnd === null) return refErrorAst;
        return node.endSheet !== undefined
          ? { _tag: "Range", start: nextStart, end: nextEnd, endSheet: node.endSheet }
          : { _tag: "Range", start: nextStart, end: nextEnd };
      }
      case "Unary":
        return { _tag: "Unary", operator: node.operator, value: visit(node.value) };
      case "Binary":
        return {
          _tag: "Binary",
          operator: node.operator,
          left: visit(node.left),
          right: visit(node.right),
        };
      case "Call":
        return { _tag: "Call", name: node.name, args: node.args.map(visit) };
    }
  };

  return visit(ast);
}

/**
 * Parse a formula string with spans, shift relative references by `(deltaRows, deltaCols)`
 * while respecting `$` anchors, and format the resulting formula.
 */
export function shiftFormula(
  formula: string,
  deltaRows: number,
  deltaCols: number,
  options: ParseOptions & FormatOptions = {},
): string {
  const ast = parseSync(formula, { ...options, captureSpans: true });
  const shifted = shiftFormulaCopy(ast, deltaRows, deltaCols, formula);
  const leadingEquals = options.leadingEquals ?? formula.startsWith("=");
  return formatFormula(shifted, {
    ...(options.dialect !== undefined ? { dialect: options.dialect } : {}),
    leadingEquals,
  });
}

function isMatchingNamedReference(key: string, fromUpper: string): boolean {
  return key.startsWith("name:") && key.slice("name:".length).toUpperCase() === fromUpper;
}

function unwrapNamedReferenceSpan(
  formula: string,
  spanStart: number,
  spanEnd: number,
): readonly [number, number] {
  let start = spanStart;
  let end = spanEnd;
  while (start < end) {
    while (start < end && /\s/.test(formula[start]!)) start++;
    while (end > start && /\s/.test(formula[end - 1]!)) end--;
    if (start < end && formula[start] === "(" && formula[end - 1] === ")") {
      start++;
      end--;
      continue;
    }
    break;
  }
  if (formula.slice(start, start + 2) === "$$") {
    start += 2;
  }
  return [start, end];
}

/**
 * Rewrite every named `Reference` node in an AST whose key matches
 * `name:<from.toUpperCase()>` (case-insensitive) to `name:<to.toUpperCase()>`.
 */
export function renameNamedReference(ast: Ast, from: string, to: string): Ast {
  if (!from || !to) return ast;
  const fromUpper = from.toUpperCase();
  const toUpper = to.toUpperCase();
  if (fromUpper === toUpper) return ast;
  const nextKey = `name:${toUpper}`;

  const visit = (node: Ast): Ast => {
    switch (node._tag) {
      case "Missing":
      case "Literal":
      case "Range":
        return node;
      case "Reference":
        return isMatchingNamedReference(node.key, fromUpper)
          ? { _tag: "Reference", key: nextKey }
          : node;
      case "Unary":
        return { _tag: "Unary", operator: node.operator, value: visit(node.value) };
      case "Binary":
        return {
          _tag: "Binary",
          operator: node.operator,
          left: visit(node.left),
          right: visit(node.right),
        };
      case "Call":
        return { _tag: "Call", name: node.name, args: node.args.map(visit) };
    }
  };

  return visit(ast);
}

/**
 * Parse a formula string with source spans and rename every matching named
 * reference from `from` (case-insensitive) to the exact spelling `to`,
 * preserving surrounding whitespace, quoting, strings, and other identifiers.
 */
export function renameNamedReferenceInFormula(
  formula: string,
  from: string,
  to: string,
  options: ParseOptions & FormatOptions = {},
): string {
  if (!from || !to || from === to) return formula;
  const fromUpper = from.toUpperCase();
  const ast = parseSync(formula, { ...options, captureSpans: true });

  const replacements: Array<{ readonly start: number; readonly end: number }> = [];
  const collect = (node: Ast): void => {
    switch (node._tag) {
      case "Missing":
      case "Literal":
      case "Range":
        break;
      case "Reference":
        if (isMatchingNamedReference(node.key, fromUpper) && node.span !== undefined) {
          const [start, end] = unwrapNamedReferenceSpan(formula, node.span.start, node.span.end);
          if (formula.slice(start, end).toUpperCase() === fromUpper) {
            replacements.push({ start, end });
          }
        }
        break;
      case "Unary":
        collect(node.value);
        break;
      case "Binary":
        collect(node.left);
        collect(node.right);
        break;
      case "Call":
        for (const arg of node.args) collect(arg);
        break;
    }
  };
  collect(ast);

  let result = formula;
  if (replacements.length > 0) {
    replacements.sort((a, b) => a.start - b.start);
    let out = "";
    let cursor = 0;
    for (const { start, end } of replacements) {
      if (start < cursor) continue;
      out += formula.slice(cursor, start) + to;
      cursor = end;
    }
    out += formula.slice(cursor);
    result = out;
  }

  if (options.leadingEquals === true && !result.startsWith("=")) {
    return `=${result}`;
  }
  if (options.leadingEquals === false && result.startsWith("=")) {
    return result.startsWith("==") ? result.slice(2) : result.slice(1);
  }
  return result;
}
