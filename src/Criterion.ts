import type { Scalar } from "./Value.js";
import { bool, isError, number, text, toNumber } from "./Value.js";

export type CriterionMode = "exact" | "wildcard" | "regex";

export interface CriterionOptions {
  readonly mode?: CriterionMode;
  readonly caseSensitive?: boolean;
  readonly wholeCell?: boolean;
}

const regexSpecial = /[.*+?^${}()|[\]\\]/;

function parseCriterionTarget(raw: string): Scalar {
  const trimmed = raw.trim();
  if (trimmed === "") return text(raw);
  const upper = trimmed.toUpperCase();
  if (upper === "TRUE") return bool(true);
  if (upper === "FALSE") return bool(false);
  const converted = toNumber(text(raw));
  return isError(converted) ? text(raw) : converted;
}

function wildcardToRegExp(pattern: string, caseSensitive: boolean, wholeCell: boolean): RegExp {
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
  const anchored = wholeCell ? `^(?:${source})$` : source;
  return new RegExp(anchored, caseSensitive ? "su" : "isu");
}

function compileRegex(pattern: string, caseSensitive: boolean, wholeCell: boolean): RegExp | null {
  const flags = caseSensitive ? "" : "i";
  try {
    const inner = new RegExp(pattern, flags);
    return wholeCell ? new RegExp(`^(?:${pattern})$`, flags) : inner;
  } catch {
    return null;
  }
}

function compareOrdered(
  operator: string,
  left: number | boolean | string,
  right: number | boolean | string,
): boolean {
  switch (operator) {
    case "=":
      return left === right;
    case "<>":
      return left !== right;
    case "<":
      return left < right;
    case "<=":
      return left <= right;
    case ">":
      return left > right;
    default:
      return left >= right;
  }
}

/**
 * Matches a cell scalar against an OpenFormula criterion (§4.11.11 / §4.11.8).
 * Defaults to exact, whole-cell, case-insensitive text matching.
 */
export function matchesCriterion(cell: Scalar, input: Scalar, options?: CriterionOptions): boolean {
  if (isError(cell) || isError(input)) return false;
  const criterion = input._tag === "Blank" ? number(0) : input;
  if (criterion._tag === "Number" || criterion._tag === "Boolean")
    return cell._tag === criterion._tag && cell.value === criterion.value;
  if (criterion._tag !== "Text") return false;
  if (criterion.value === "")
    return cell._tag === "Blank" || (cell._tag === "Text" && cell.value === "");

  const match = /^(<=|>=|<>|=|<|>)(.*)$/s.exec(criterion.value);
  const operator = match?.[1] ?? "=";
  const raw = match?.[2] ?? criterion.value;
  if (match && raw === "")
    return operator === "=" ? cell._tag === "Blank" : operator === "<>" && cell._tag !== "Blank";

  const mode = options?.mode ?? "exact";
  const caseSensitive = options?.caseSensitive ?? false;
  const wholeCell = options?.wholeCell ?? true;

  const target = parseCriterionTarget(raw);
  const isEquality = operator === "=" || operator === "<>";
  let compiledRegex: RegExp | null = null;
  if (target._tag === "Text" && isEquality && mode === "regex") {
    compiledRegex = compileRegex(target.value, caseSensitive, wholeCell);
    if (!compiledRegex) return false;
  }

  if (cell._tag === "Blank") return operator === "<>";
  if (cell._tag !== target._tag) return operator === "<>";

  if (cell._tag === "Text" && target._tag === "Text") {
    if (isEquality) {
      let matched: boolean;
      if (mode === "regex") {
        matched = compiledRegex!.test(cell.value);
      } else if (mode === "wildcard") {
        matched = wildcardToRegExp(target.value, caseSensitive, wholeCell).test(cell.value);
      } else {
        const left = caseSensitive ? cell.value : cell.value.toLowerCase();
        const right = caseSensitive ? target.value : target.value.toLowerCase();
        matched = wholeCell ? left === right : left.includes(right);
      }
      return operator === "=" ? matched : !matched;
    }
    const left = caseSensitive ? cell.value : cell.value.toLowerCase();
    const right = caseSensitive ? target.value : target.value.toLowerCase();
    return compareOrdered(operator, left, right);
  }

  return compareOrdered(operator, cell.value, target.value);
}
