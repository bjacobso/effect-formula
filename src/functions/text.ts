import { Option } from "effect";
import { type EvalOptions, type FunctionPack, mergePacks } from "../FunctionPack.js";
import { evaluateMediumText, mediumTextNames } from "../MediumText.js";
import { smallExtra } from "../SmallExtra.js";
import type { Scalar, Value } from "../Value.js";
import { bool, error, isError, number, scalar, text, toNumber, toText } from "../Value.js";
import { valueText } from "../ValueText.js";

const smallTextNames = new Set([
  "LEN",
  "LOWER",
  "UPPER",
  "TRIM",
  "LEFT",
  "RIGHT",
  "MID",
  "EXACT",
  "FIND",
  "REPT",
  "T",
  "VALUE",
  "PROPER",
  "REPLACE",
  "SUBSTITUTE",
]);

function evaluateSmallText(name: string, args: readonly Value[], options: EvalOptions): Scalar {
  if (name === "PROPER" || name === "REPLACE" || name === "SUBSTITUTE") {
    return Option.getOrElse(smallExtra(name, args, []), () => error("#NAME?"));
  }
  const stringArg = (index: number): Extract<Scalar, { _tag: "Text" | "Error" }> =>
    toText(scalar(args[index]!));
  const countArg = (index: number): Extract<Scalar, { _tag: "Number" | "Error" }> =>
    toNumber(scalar(args[index]!));
  switch (name) {
    case "LEN":
    case "LOWER":
    case "UPPER":
    case "TRIM": {
      if (args.length !== 1) return error("#VALUE!");
      const value = stringArg(0);
      if (isError(value)) return value;
      if (name === "LEN") return number(Array.from(value.value).length);
      if (name === "LOWER") return text(value.value.toLowerCase());
      if (name === "UPPER") return text(value.value.toUpperCase());
      return text(value.value.replace(/^ +| +$/g, "").replace(/ +/g, " "));
    }
    case "LEFT":
    case "RIGHT": {
      if (args.length < 1 || args.length > 2) return error("#VALUE!");
      const value = stringArg(0);
      const length = args.length === 2 ? countArg(1) : number(1);
      if (isError(value)) return value;
      if (isError(length)) return length;
      if (length.value < 0) return error("#VALUE!");
      const chars = Array.from(value.value);
      const n = Math.trunc(length.value);
      return text(
        (name === "LEFT" ? chars.slice(0, n) : chars.slice(Math.max(0, chars.length - n))).join(""),
      );
    }
    case "MID": {
      if (args.length !== 3) return error("#VALUE!");
      const value = stringArg(0);
      const start = countArg(1);
      const length = countArg(2);
      if (isError(value)) return value;
      if (isError(start)) return start;
      if (isError(length)) return length;
      if (start.value < 1 || length.value < 0) return error("#VALUE!");
      return text(
        Array.from(value.value)
          .slice(
            Math.trunc(start.value) - 1,
            Math.trunc(start.value) - 1 + Math.trunc(length.value),
          )
          .join(""),
      );
    }
    case "EXACT": {
      if (args.length !== 2) return error("#VALUE!");
      const left = stringArg(0);
      const right = stringArg(1);
      return isError(left) ? left : isError(right) ? right : bool(left.value === right.value);
    }
    case "FIND": {
      if (args.length < 2 || args.length > 3) return error("#VALUE!");
      const needle = stringArg(0);
      const haystack = stringArg(1);
      const start = args.length === 3 ? countArg(2) : number(1);
      if (isError(needle)) return needle;
      if (isError(haystack)) return haystack;
      if (isError(start)) return start;
      const chars = Array.from(haystack.value);
      const index = Math.trunc(start.value) - 1;
      if (index < 0 || index > chars.length) return error("#VALUE!");
      const rest = chars.slice(index).join("");
      const position = rest.indexOf(needle.value);
      return position < 0
        ? error("#VALUE!")
        : number(index + Array.from(rest.slice(0, position)).length + 1);
    }
    case "REPT": {
      if (args.length !== 2) return error("#VALUE!");
      const value = stringArg(0);
      const count = countArg(1);
      if (isError(value)) return value;
      if (isError(count)) return count;
      if (count.value < 0 || count.value > 32767) return error("#VALUE!");
      return text(value.value.repeat(Math.trunc(count.value)));
    }
    case "T": {
      if (args.length !== 1) return error("#VALUE!");
      const value = scalar(args[0]!);
      return isError(value) ? value : value._tag === "Text" ? value : text("");
    }
    case "VALUE": {
      if (args.length !== 1) return error("#VALUE!");
      const value = stringArg(0);
      return isError(value) ? value : valueText(value.value, options);
    }
    default:
      return error("#NAME?");
  }
}

/** ODF 1.4 Small Group text functions. */
export const smallTextPack: FunctionPack = {
  name: "text:small",
  names: smallTextNames,
  evaluate: (name, args, context) =>
    smallTextNames.has(name)
      ? Option.some(evaluateSmallText(name, args, context.options))
      : Option.none(),
};

/** ODF 1.4 Medium Group text functions (including SEARCH, TEXT, CONCATENATE). */
export const mediumTextPack: FunctionPack = {
  name: "text:medium",
  names: new Set(mediumTextNames),
  evaluate: (name, args, context) => evaluateMediumText(name, args, context.options),
};

/** Combined Small + Medium Group text function pack. */
export const textPack: FunctionPack = mergePacks("text", smallTextPack, mediumTextPack);
