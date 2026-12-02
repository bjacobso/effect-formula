import { Data, Effect, Option } from "effect";
import { addressKey, parseAddress, sameSheet } from "./Address.js";
import type { Scalar } from "./Value.js";
import { bool, error, number, text } from "./Value.js";

export type Dialect = "openformula" | "excel";
export interface ParseOptions {
  readonly dialect?: Dialect;
  readonly maxLength?: number;
  readonly maxDepth?: number;
  readonly currentSheet?: string;
  readonly captureSpans?: boolean;
}
export interface SourceSpan {
  /** Zero-based UTF-16 offsets into the original formula; end is exclusive. */
  readonly start: number;
  readonly end: number;
}
export type Ast = {
  readonly span?: SourceSpan;
} & (
  | { readonly _tag: "Missing" }
  | { readonly _tag: "Literal"; readonly value: Scalar }
  | { readonly _tag: "Reference"; readonly key: string }
  | {
      readonly _tag: "Range";
      readonly start: string;
      readonly end: string;
      readonly endSheet?: string;
    }
  | { readonly _tag: "Unary"; readonly operator: "+" | "-" | "%"; readonly value: Ast }
  | { readonly _tag: "Binary"; readonly operator: string; readonly left: Ast; readonly right: Ast }
  | { readonly _tag: "Call"; readonly name: string; readonly args: readonly Ast[] }
);
export class ParseError extends Data.TaggedError("ParseError")<{
  readonly message: string;
  readonly offset: number;
}> {}
interface Token {
  readonly kind:
    | "number"
    | "string"
    | "error"
    | "word"
    | "quotedName"
    | "field"
    | "odfReference"
    | "symbol"
    | "eof";
  readonly value: string;
  readonly offset: number;
  readonly end: number;
}
const cellPattern = /^\$?[A-Z]+\$?[1-9][0-9]*$/i;
const shortCellPattern = /^\$?[A-Z]{1,3}\$?[1-9][0-9]*$/i;
const columnPattern = /^\$?[A-Z]+$/i;
const rowPattern = /^[1-9][0-9]*$/;
const externalIriPattern = /^'(?:[^']|'')+'#/;
function splitUnquoted(value: string, delimiter: string): string[] {
  const parts: string[] = [];
  let quoted = false;
  let startIndex = 0;
  for (let index = 0; index < value.length; index++) {
    if (value[index] === "'") {
      if (quoted && value[index + 1] === "'") {
        index++;
        continue;
      }
      quoted = !quoted;
    } else if (value[index] === delimiter && !quoted) {
      parts.push(value.slice(startIndex, index));
      startIndex = index + 1;
    }
  }
  parts.push(value.slice(startIndex));
  return parts;
}
function odfAddress(part: string, localSheet: Option.Option<string>, offset: number): string {
  if (externalIriPattern.test(part))
    throw new ParseError({ message: "External IRI references are not supported", offset });
  const match = /^(.*)\.(\$?[A-Z]+\$?[1-9][0-9]*|\$?[A-Z]+|\$?[1-9][0-9]*)$/.exec(part);
  if (!match) throw new ParseError({ message: "Invalid OpenFormula reference", offset });
  const locator = match[1]!;
  let sheet = localSheet;
  if (locator) {
    const segments = splitUnquoted(locator, ".");
    if (segments.length > 1) {
      if (segments.slice(1).every((segment) => segment.length > 0))
        throw new ParseError({ message: "Subtable locators are not supported", offset });
      throw new ParseError({ message: "Invalid OpenFormula reference", offset });
    }
    const raw = locator.startsWith("$") ? locator.slice(1) : locator;
    if (raw.startsWith("'")) {
      if (!/^'(?:[^']|'')+'$/.test(raw))
        throw new ParseError({ message: "Invalid sheet name", offset });
      sheet = Option.some(raw.slice(1, -1).replaceAll("''", "'"));
    } else {
      if (!raw || [...raw].some((character) => "]. #$'".includes(character)))
        throw new ParseError({ message: "Invalid sheet name", offset });
      sheet = Option.some(raw);
    }
  }
  const value = match[2]!.replaceAll("$", "");
  const kind = /^[A-Z]+[1-9]/.test(value) ? "cell" : /^[A-Z]+$/.test(value) ? "column" : "row";
  const key = addressKey(kind, value, sheet);
  if (Option.isNone(parseAddress(key)))
    throw new ParseError({ message: "Invalid OpenFormula address", offset });
  return key;
}
function odfReference(value: string, localSheet: Option.Option<string>, offset: number): Ast {
  if (value === "#REF!") return { _tag: "Literal", value: error("#REF!") };
  const parts = splitUnquoted(value, ":");
  if (parts.length > 2) throw new ParseError({ message: "Invalid OpenFormula range", offset });
  const start = odfAddress(parts[0]!, localSheet, offset);
  if (parts.length === 1) {
    if (!start.startsWith("cell:"))
      throw new ParseError({
        message: "Whole-row and whole-column references require a range",
        offset,
      });
    return { _tag: "Reference", key: start };
  }
  const inheritedSheet = Option.flatMap(parseAddress(start), (address) => address.sheet);
  const end = odfAddress(parts[1]!, inheritedSheet, offset);
  const a = parseAddress(start);
  const b = parseAddress(end);
  if (Option.isNone(a) || Option.isNone(b) || a.value.kind !== b.value.kind)
    throw new ParseError({ message: "Range endpoints must have the same kind", offset });
  if (!sameSheet(a.value, b.value)) {
    const endSheet = Option.getOrUndefined(b.value.sheet);
    return endSheet !== undefined
      ? { _tag: "Range", start, end, endSheet }
      : { _tag: "Range", start, end };
  }
  return { _tag: "Range", start, end };
}
function lex(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    if (/\s/.test(source[i]!)) {
      i++;
      continue;
    }
    const offset = i;
    const rest = source.slice(i);
    const constantError = /^#(?:DIV\/0!|VALUE!|REF!|NAME\?|NUM!|CYCLE!|N\/A|NULL!)/.exec(rest);
    if (constantError) {
      i += constantError[0].length;
      tokens.push({ kind: "error", value: constantError[0], offset, end: i });
      continue;
    }
    const numeric = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?/.exec(rest);
    if (numeric) {
      i += numeric[0].length;
      tokens.push({ kind: "number", value: numeric[0], offset, end: i });
      continue;
    }
    if (source[i] === '"') {
      i++;
      let value = "";
      let closed = false;
      while (i < source.length) {
        if (source[i] === '"') {
          if (source[i + 1] === '"') {
            value += '"';
            i += 2;
            continue;
          }
          i++;
          closed = true;
          break;
        }
        value += source[i++];
      }
      if (!closed) throw new ParseError({ message: "Unclosed string", offset });
      tokens.push({ kind: "string", value, offset, end: i });
      continue;
    }
    if (source[i] === "'") {
      i++;
      let value = "";
      let closed = false;
      while (i < source.length) {
        if (source[i] === "'") {
          if (source[i + 1] === "'") {
            value += "'";
            i += 2;
            continue;
          }
          i++;
          closed = true;
          break;
        }
        value += source[i++];
      }
      if (!closed) throw new ParseError({ message: "Unclosed quoted sheet name", offset });
      if (!value) throw new ParseError({ message: "Invalid sheet name", offset });
      tokens.push({ kind: "quotedName", value, offset, end: i });
      continue;
    }
    if (source[i] === "[") {
      let end = i + 1;
      let quoted = false;
      for (; end < source.length; end++) {
        if (source[end] === "'") {
          if (quoted && source[end + 1] === "'") {
            end++;
            continue;
          }
          quoted = !quoted;
        }
        if (source[end] === "]" && !quoted) break;
      }
      if (end === source.length)
        throw new ParseError({ message: "Unclosed field reference", offset });
      const value = source.slice(i + 1, end);
      if (
        /\.(?:\$?[A-Z][A-Z0-9$]*|\$?[0-9]+)(?::|$)/.test(value) ||
        value === "#REF!" ||
        splitUnquoted(value, ":").some((part) => externalIriPattern.test(part))
      ) {
        i = end + 1;
        tokens.push({ kind: "odfReference", value, offset, end: i });
        continue;
      }
      if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(value))
        throw new ParseError({ message: "Invalid field key", offset });
      i = end + 1;
      tokens.push({ kind: "field", value, offset, end: i });
      continue;
    }
    const word = /^(?:\$\$|\$)?[A-Za-z_][A-Za-z0-9_.$]*/.exec(rest);
    if (word) {
      i += word[0].length;
      tokens.push({ kind: "word", value: word[0], offset, end: i });
      continue;
    }
    const symbol = /^(?:<=|>=|<>|[+\-*/^&=<>():;,%!])/.exec(rest);
    if (symbol) {
      i += symbol[0].length;
      tokens.push({ kind: "symbol", value: symbol[0], offset, end: i });
      continue;
    }
    throw new ParseError({ message: `Unexpected character ${source[i]}`, offset });
  }
  tokens.push({ kind: "eof", value: "", offset: i, end: i });
  return tokens;
}
const precedence: Readonly<Record<string, number>> = {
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
class Reader {
  index = 0;
  depth = 0;
  constructor(
    readonly tokens: readonly Token[],
    readonly separator: string,
    readonly maxDepth: number,
    readonly dialect: Dialect,
    readonly currentSheet: Option.Option<string>,
    readonly captureSpans: boolean,
    readonly sourceOffset: number,
  ) {}
  span<T extends Ast>(node: T, start: number, end: number): T {
    return this.captureSpans ? { ...node, span: { start, end } } : node;
  }
  get previousEnd(): number {
    return this.tokens[this.index - 1]!.end + this.sourceOffset;
  }
  get current(): Token {
    return this.tokens[this.index]!;
  }
  take(value: string): boolean {
    if (this.current.kind === "symbol" && this.current.value === value) {
      this.index++;
      return true;
    }
    return false;
  }
  need(value: string): void {
    if (!this.take(value)) this.fail(`Expected ${value}`);
  }
  fail(message: string): never {
    throw new ParseError({ message, offset: this.current.offset });
  }
  expression(min = 0): Ast {
    if (++this.depth > this.maxDepth) this.fail("Formula nesting limit exceeded");
    let left = this.primary();
    while (this.current.kind === "symbol") {
      const op = this.current.value;
      if (op === "%" && 7 >= min) {
        this.index++;
        left = this.span(
          { _tag: "Unary", operator: "%", value: left },
          left.span?.start ?? 0,
          this.previousEnd,
        );
        continue;
      }
      if (op === ":" && 10 >= min) {
        this.index++;
        const right = this.primary();
        if (
          left._tag !== "Reference" ||
          right._tag !== "Reference" ||
          !left.key.startsWith("cell:") ||
          !right.key.startsWith("cell:")
        )
          this.fail("Range endpoints must be cells");
        const a = parseAddress(left.key);
        const b = parseAddress(right.key);
        if (Option.isNone(a) || Option.isNone(b) || !sameSheet(a.value, b.value))
          this.fail("Range endpoints must be on the same sheet");
        left = this.span(
          { _tag: "Range", start: left.key, end: right.key },
          left.span?.start ?? 0,
          this.previousEnd,
        );
        continue;
      }
      const precedenceOption = Option.fromNullishOr(precedence[op]);
      if (Option.isNone(precedenceOption) || precedenceOption.value < min) break;
      const p = precedenceOption.value;
      this.index++;
      const right = this.expression(op === "^" && this.dialect === "excel" ? p : p + 1);
      left = this.span(
        { _tag: "Binary", operator: op, left, right },
        left.span?.start ?? 0,
        this.previousEnd,
      );
    }
    this.depth--;
    return left;
  }
  excelSheetReference(start: number): Ast | undefined {
    const token = this.current;
    const next = this.tokens[this.index + 1];
    const next2 = this.tokens[this.index + 2];
    const next3 = this.tokens[this.index + 3];
    let startSheet: string;
    let endSheet: string | undefined;
    if (token.kind === "quotedName") {
      if (
        next?.value === ":" &&
        (next2?.kind === "quotedName" || next2?.kind === "word") &&
        next3?.value === "!"
      ) {
        startSheet = token.value;
        endSheet = next2.value;
        this.index += 4;
      } else if (next?.value === "!") {
        if (token.value.includes(":")) {
          const parts = token.value.split(":");
          if (parts.length !== 2 || !parts[0] || !parts[1]) this.fail("Invalid sheet name");
          startSheet = parts[0];
          endSheet = parts[1];
        } else {
          startSheet = token.value;
        }
        this.index += 2;
      } else {
        this.fail("Expected ! after quoted sheet name");
      }
    } else if (token.kind === "word") {
      const upper = token.value.toUpperCase();
      if (upper === "TRUE" || upper === "FALSE") return undefined;
      if (
        next?.value === ":" &&
        (next2?.kind === "word" || next2?.kind === "quotedName") &&
        next3?.value === "!"
      ) {
        if (
          this.dialect !== "excel" &&
          (shortCellPattern.test(token.value) ||
            (next2.kind === "word" && shortCellPattern.test(next2.value)))
        )
          return undefined;
        startSheet = token.value;
        endSheet = next2.value;
        this.index += 4;
      } else if (next?.value === "!") {
        if (this.dialect !== "excel" && shortCellPattern.test(token.value)) return undefined;
        if (this.dialect !== "excel" && next2?.kind !== "word" && next2?.kind !== "number")
          return undefined;
        startSheet = token.value;
        this.index += 2;
      } else {
        return undefined;
      }
    } else {
      return undefined;
    }
    const target = this.current;
    const targetEndSheet = endSheet ?? startSheet;
    const makeRange = (startKey: string, endKey: string): Ast => {
      if (Option.isNone(parseAddress(startKey)) || Option.isNone(parseAddress(endKey)))
        this.fail("Invalid address");
      return this.span(
        endSheet !== undefined && endSheet !== startSheet
          ? { _tag: "Range", start: startKey, end: endKey, endSheet }
          : { _tag: "Range", start: startKey, end: endKey },
        start,
        this.previousEnd,
      );
    };
    if (target.kind === "word" && cellPattern.test(target.value)) {
      this.index++;
      const startAddress = target.value.replaceAll("$", "");
      const startKey = addressKey("cell", startAddress, Option.some(startSheet));
      if (this.take(":")) {
        const endToken = this.current;
        if (endToken.kind !== "word" || !cellPattern.test(endToken.value))
          this.fail("Expected cell address");
        this.index++;
        const endKey = addressKey(
          "cell",
          endToken.value.replaceAll("$", ""),
          Option.some(targetEndSheet),
        );
        return makeRange(startKey, endKey);
      }
      if (endSheet !== undefined && endSheet !== startSheet) {
        const endKey = addressKey("cell", startAddress, Option.some(endSheet));
        return makeRange(startKey, endKey);
      }
      if (Option.isNone(parseAddress(startKey))) this.fail("Invalid address");
      return this.span({ _tag: "Reference", key: startKey }, start, this.previousEnd);
    }
    if (
      target.kind === "word" &&
      columnPattern.test(target.value) &&
      this.tokens[this.index + 1]?.value === ":"
    ) {
      this.index += 2;
      const endToken = this.current;
      if (endToken.kind !== "word" || !columnPattern.test(endToken.value))
        this.fail("Expected column address");
      this.index++;
      const startKey = addressKey(
        "column",
        target.value.replaceAll("$", ""),
        Option.some(startSheet),
      );
      const endKey = addressKey(
        "column",
        endToken.value.replaceAll("$", ""),
        Option.some(targetEndSheet),
      );
      return makeRange(startKey, endKey);
    }
    if (
      target.kind === "number" &&
      rowPattern.test(target.value) &&
      this.tokens[this.index + 1]?.value === ":"
    ) {
      this.index += 2;
      const endToken = this.current;
      if (endToken.kind !== "number" || !rowPattern.test(endToken.value))
        this.fail("Expected row address");
      this.index++;
      const startKey = addressKey("row", target.value, Option.some(startSheet));
      const endKey = addressKey("row", endToken.value, Option.some(targetEndSheet));
      return makeRange(startKey, endKey);
    }
    this.fail("Expected cell or range address after !");
  }
  primary(): Ast {
    const token = this.current;
    const start = token.offset + this.sourceOffset;
    if (token.kind === "eof") this.fail("Expected expression");
    const prefixPrecedence = this.dialect === "openformula" ? 8 : 5;
    if (this.take("+"))
      return this.span(
        { _tag: "Unary", operator: "+", value: this.expression(prefixPrecedence) },
        start,
        this.previousEnd,
      );
    if (this.take("-"))
      return this.span(
        { _tag: "Unary", operator: "-", value: this.expression(prefixPrecedence) },
        start,
        this.previousEnd,
      );
    if (this.take("(")) {
      const value = this.expression();
      this.need(")");
      return this.span(value, start, this.previousEnd);
    }
    const excelRef = this.excelSheetReference(start);
    if (excelRef) return excelRef;
    this.index++;
    if (token.kind === "number") {
      const value = number(Number(token.value));
      if (value._tag === "Error") this.fail("Numeric literal is not finite");
      return this.span({ _tag: "Literal", value }, start, this.previousEnd);
    }
    if (token.kind === "string")
      return this.span({ _tag: "Literal", value: text(token.value) }, start, this.previousEnd);
    if (token.kind === "error")
      return this.span(
        { _tag: "Literal", value: error(token.value as Parameters<typeof error>[0]) },
        start,
        this.previousEnd,
      );
    if (token.kind === "odfReference")
      return this.span(
        odfReference(token.value, this.currentSheet, token.offset),
        start,
        this.previousEnd,
      );
    if (token.kind === "field")
      return this.span({ _tag: "Reference", key: `field:${token.value}` }, start, this.previousEnd);
    if (token.kind === "word") {
      const word = token.value.toUpperCase();
      if (this.take("(")) {
        if (token.value.includes("$")) this.fail("Invalid function name");
        const args: Ast[] = [];
        if (!this.take(")")) {
          while (true) {
            args.push(
              this.current.kind === "symbol" &&
                (this.current.value === this.separator || this.current.value === ")")
                ? this.span(
                    { _tag: "Missing" },
                    this.current.offset + this.sourceOffset,
                    this.current.offset + this.sourceOffset,
                  )
                : this.expression(),
            );
            if (this.take(")")) break;
            this.need(this.separator);
          }
        }
        return this.span({ _tag: "Call", name: word, args }, start, this.previousEnd);
      }
      if (word === "TRUE" || word === "FALSE")
        return this.span(
          { _tag: "Literal", value: bool(word === "TRUE") },
          start,
          this.previousEnd,
        );
      if (cellPattern.test(word))
        return this.span(
          {
            _tag: "Reference",
            key: addressKey("cell", word.replaceAll("$", ""), this.currentSheet),
          },
          start,
          this.previousEnd,
        );
      const name = word.startsWith("$$") ? word.slice(2) : word;
      if (!name || name.includes("$")) this.fail("Invalid named expression");
      return this.span({ _tag: "Reference", key: `name:${name}` }, start, this.previousEnd);
    }
    this.fail("Expected expression");
  }
}
export function parseSync(formula: string, options: ParseOptions = {}): Ast {
  if (formula.length > (options.maxLength ?? 65536))
    throw new ParseError({ message: "Formula length limit exceeded", offset: 0 });
  const source = formula.startsWith("==")
    ? formula.slice(2)
    : formula.startsWith("=")
      ? formula.slice(1)
      : formula;
  const sourceOffset = formula.length - source.length;
  const reader = new Reader(
    lex(source),
    options.dialect === "excel" ? "," : ";",
    options.maxDepth ?? 100,
    options.dialect ?? "openformula",
    Option.fromNullishOr(options.currentSheet),
    options.captureSpans === true,
    sourceOffset,
  );
  const ast = reader.expression();
  if (reader.current.kind !== "eof") reader.fail("Unexpected token");
  return ast;
}
export const parse = (
  formula: string,
  options: ParseOptions = {},
): Effect.Effect<Ast, ParseError> =>
  Effect.try({
    try: () => parseSync(formula, options),
    catch: (cause) =>
      cause instanceof ParseError ? cause : new ParseError({ message: String(cause), offset: 0 }),
  });
export function references(ast: Ast): ReadonlySet<string> {
  const keys = new Set<string>();
  const visit = (node: Ast): void => {
    switch (node._tag) {
      case "Reference":
        keys.add(node.key);
        break;
      case "Range":
        keys.add(node.start);
        keys.add(node.end);
        break;
      case "Unary":
        visit(node.value);
        break;
      case "Binary":
        visit(node.left);
        visit(node.right);
        break;
      case "Call":
        node.args.forEach(visit);
        break;
    }
  };
  visit(ast);
  return keys;
}
