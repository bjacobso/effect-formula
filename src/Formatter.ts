import { Option } from "effect";
import { type Address, columnLetters, parseAddress, sameSheet } from "./Address.js";
import type { Ast, Dialect } from "./Parser.js";

export interface FormatOptions {
  readonly dialect?: Dialect;
  readonly leadingEquals?: boolean;
}

const binaryPrecedence: Readonly<Record<string, number>> = {
  "=": 1,
  "<>": 1,
  "<": 1,
  "<=": 1,
  ">": 1,
  ">=": 1,
  "&": 2,
  "+": 3,
  "-": 3,
  "*": 4,
  "/": 4,
  "^": 6,
  "!": 9,
};

const shortCellPattern = /^[A-Z]{1,3}[1-9][0-9]*$/i;
const simpleSheetPattern = /^[A-Za-z_][A-Za-z0-9_]*$/;

function prefixPrecedence(dialect: Dialect): number {
  return dialect === "openformula" ? 8 : 5;
}

function nodePrecedence(node: Ast, dialect: Dialect): number {
  switch (node._tag) {
    case "Binary":
      return binaryPrecedence[node.operator] ?? 100;
    case "Unary":
      return node.operator === "%" ? 7 : prefixPrecedence(dialect);
    case "Literal":
      return node.value._tag === "Number" && node.value.value < 0 ? prefixPrecedence(dialect) : 100;
    default:
      return 100;
  }
}

function formatCoord(address: Address): string {
  switch (address.kind) {
    case "cell":
      return `${columnLetters(address.column)}${address.row}`;
    case "column":
      return columnLetters(address.column);
    case "row":
      return String(address.row);
  }
}

function formatOdfSheet(sheet: string): string {
  if (simpleSheetPattern.test(sheet)) return sheet;
  return `'${sheet.replaceAll("'", "''")}'`;
}

function formatExcelSheet(sheet: string): string {
  const upper = sheet.toUpperCase();
  if (
    simpleSheetPattern.test(sheet) &&
    upper !== "TRUE" &&
    upper !== "FALSE" &&
    !shortCellPattern.test(sheet)
  ) {
    return sheet;
  }
  return `'${sheet.replaceAll("'", "''")}'`;
}

function formatReference(key: string, dialect: Dialect): string {
  if (key.startsWith("field:")) {
    return `[${key.slice("field:".length)}]`;
  }
  if (key.startsWith("name:")) {
    return key.slice("name:".length);
  }
  const parsed = parseAddress(key);
  if (Option.isNone(parsed)) return key;
  const addr = parsed.value;
  const coord = formatCoord(addr);
  if (Option.isNone(addr.sheet)) {
    return coord;
  }
  const sheet = addr.sheet.value;
  if (dialect === "excel") {
    return `${formatExcelSheet(sheet)}!${coord}`;
  }
  return `[${formatOdfSheet(sheet)}.${coord}]`;
}

function formatRange(startKey: string, endKey: string, dialect: Dialect): string {
  const aOpt = parseAddress(startKey);
  const bOpt = parseAddress(endKey);
  if (Option.isNone(aOpt) || Option.isNone(bOpt)) {
    return `${startKey}:${endKey}`;
  }
  const a = aOpt.value;
  const b = bOpt.value;
  const startCoord = formatCoord(a);
  const endCoord = formatCoord(b);

  if (sameSheet(a, b)) {
    if (Option.isNone(a.sheet)) {
      if (a.kind === "cell" && b.kind === "cell") {
        return `${startCoord}:${endCoord}`;
      }
      // Sheetless whole-row/column ranges use ODF bracket notation so both dialects parse them cleanly
      return `[.${startCoord}:.${endCoord}]`;
    }
    const sheet = a.sheet.value;
    if (dialect === "excel") {
      return `${formatExcelSheet(sheet)}!${startCoord}:${endCoord}`;
    }
    return `[${formatOdfSheet(sheet)}.${startCoord}:.${endCoord}]`;
  }

  // Cross-sheet (3D) range
  const startSheet = Option.getOrUndefined(a.sheet);
  const endSheet = Option.getOrUndefined(b.sheet);
  if (dialect === "excel" && startSheet !== undefined && endSheet !== undefined) {
    const sheetSpan = `${formatExcelSheet(startSheet)}:${formatExcelSheet(endSheet)}`;
    if (a.kind === "cell" && b.kind === "cell" && startCoord === endCoord) {
      return `${sheetSpan}!${startCoord}`;
    }
    return `${sheetSpan}!${startCoord}:${endCoord}`;
  }
  const leftPart = `${startSheet !== undefined ? formatOdfSheet(startSheet) : ""}.${startCoord}`;
  const rightPart = `${endSheet !== undefined ? formatOdfSheet(endSheet) : ""}.${endCoord}`;
  return `[${leftPart}:${rightPart}]`;
}

function needsIntersectionLeftParens(left: Ast, dialect: Dialect): boolean {
  if (left._tag === "Reference") {
    if (left.key.startsWith("name:")) return true;
    if (left.key.startsWith("cell:")) {
      const parsed = parseAddress(left.key);
      if (Option.isSome(parsed) && Option.isNone(parsed.value.sheet)) {
        if (dialect === "excel") return true;
        return !shortCellPattern.test(formatCoord(parsed.value));
      }
    }
    return false;
  }
  if (left._tag === "Range") {
    const a = parseAddress(left.start);
    const b = parseAddress(left.end);
    if (
      Option.isSome(a) &&
      Option.isSome(b) &&
      Option.isNone(a.value.sheet) &&
      Option.isNone(b.value.sheet) &&
      a.value.kind === "cell" &&
      b.value.kind === "cell"
    ) {
      if (dialect === "excel") return true;
      return (
        !shortCellPattern.test(formatCoord(a.value)) || !shortCellPattern.test(formatCoord(b.value))
      );
    }
  }
  return false;
}

function formatNode(node: Ast, dialect: Dialect): string {
  switch (node._tag) {
    case "Missing":
      return "";
    case "Literal": {
      const { value } = node;
      switch (value._tag) {
        case "Number":
          return Object.is(value.value, -0) ? "0" : String(value.value);
        case "Text":
          return `"${value.value.replaceAll('"', '""')}"`;
        case "Boolean":
          return value.value ? "TRUE" : "FALSE";
        case "Error":
          return value.code;
        default:
          return "";
      }
    }
    case "Reference":
      return formatReference(node.key, dialect);
    case "Range":
      return formatRange(node.start, node.end, dialect);
    case "Unary": {
      const inner = formatNode(node.value, dialect);
      const childPrec = nodePrecedence(node.value, dialect);
      if (node.operator === "%") {
        return childPrec < 7 ? `(${inner})%` : `${inner}%`;
      }
      const p = prefixPrecedence(dialect);
      return childPrec < p ? `${node.operator}(${inner})` : `${node.operator}${inner}`;
    }
    case "Binary": {
      const op = node.operator;
      const p = binaryPrecedence[op] ?? 0;
      const rightAssoc = op === "^" && dialect === "excel";
      const leftPrec = nodePrecedence(node.left, dialect);
      const rightPrec = nodePrecedence(node.right, dialect);
      const leftNeedsParens =
        (rightAssoc ? leftPrec <= p : leftPrec < p) ||
        (op === "!" && needsIntersectionLeftParens(node.left, dialect));
      const rightNeedsParens = rightAssoc ? rightPrec < p : rightPrec <= p;
      const leftText = formatNode(node.left, dialect);
      const rightText = formatNode(node.right, dialect);
      const formattedLeft = leftNeedsParens ? `(${leftText})` : leftText;
      const formattedRight = rightNeedsParens ? `(${rightText})` : rightText;
      return `${formattedLeft}${op}${formattedRight}`;
    }
    case "Call": {
      const separator = dialect === "excel" ? "," : ";";
      const args = node.args.map((arg) => formatNode(arg, dialect)).join(separator);
      return `${node.name}(${args})`;
    }
  }
}

/** Format a formula AST into canonical OpenFormula or Excel syntax with minimal parentheses. */
export function formatFormula(ast: Ast, options: FormatOptions = {}): string {
  const dialect: Dialect = options.dialect ?? "openformula";
  const leadingEquals = options.leadingEquals ?? true;
  const body = formatNode(ast, dialect);
  return leadingEquals ? `=${body}` : body;
}
