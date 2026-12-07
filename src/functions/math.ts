import { Option, Result } from "effect";
import { type Compatibility, type FunctionPack, mergePacks } from "../FunctionPack.js";
import { evaluateMediumMath, mediumMathNames } from "../MediumMath.js";
import { numberSequence } from "../NumberSequence.js";
import type { Scalar, Value } from "../Value.js";
import { error, isError, number, scalar, toNumber } from "../Value.js";

const smallMathNames = new Set([
  "PI",
  "ABS",
  "ACOS",
  "ASIN",
  "ATAN",
  "COS",
  "SIN",
  "TAN",
  "EXP",
  "LN",
  "LOG10",
  "DEGREES",
  "RADIANS",
  "EVEN",
  "ODD",
  "FACT",
  "SQRT",
  "INT",
  "POWER",
  "ATAN2",
  "MOD",
  "ROUND",
  "LOG",
  "TRUNC",
  "PRODUCT",
]);

function shiftDecimal(value: number, places: number): number {
  if (value === 0) return 0;
  const [coefficient, exponent = "0"] = value.toString().split("e");
  return Number(`${coefficient}e${Number(exponent) + places}`);
}

function roundDecimal(value: number, places: number, mode: "round" | "truncate"): Scalar {
  if (places > 1000) return number(value);
  if (places < -1000) return number(0);
  const scaled = shiftDecimal(Math.abs(value), places);
  if (!Number.isFinite(scaled)) return number(value);
  const rounded = mode === "round" ? Math.round(scaled) : Math.trunc(scaled);
  if (rounded === 0) return number(0);
  return number(Math.sign(value) * shiftDecimal(rounded, -places));
}

function evaluateSmallMath(
  name: string,
  args: readonly Value[],
  referenceArguments: readonly boolean[],
  compatibility?: Compatibility,
): Scalar {
  const unary = (fn: (value: number) => number): Scalar => {
    if (args.length !== 1) return error("#VALUE!");
    const value = toNumber(scalar(args[0]!), compatibility);
    return isError(value) ? value : number(fn(value.value));
  };
  const binary = (fn: (left: number, right: number) => Scalar): Scalar => {
    if (args.length !== 2) return error("#VALUE!");
    const left = toNumber(scalar(args[0]!), compatibility);
    const right = toNumber(scalar(args[1]!), compatibility);
    if (isError(left)) return left;
    if (isError(right)) return right;
    return fn(left.value, right.value);
  };
  switch (name) {
    case "PI":
      return args.length ? error("#VALUE!") : number(Math.PI);
    case "ABS":
      return unary(Math.abs);
    case "ACOS":
      return unary(Math.acos);
    case "ASIN":
      return unary(Math.asin);
    case "ATAN":
      return unary(Math.atan);
    case "COS":
      return unary(Math.cos);
    case "SIN":
      return unary(Math.sin);
    case "TAN":
      return unary(Math.tan);
    case "EXP":
      return unary(Math.exp);
    case "LN":
      return unary(Math.log);
    case "LOG10":
      return unary(Math.log10);
    case "DEGREES":
      return unary((value) => (value * 180) / Math.PI);
    case "RADIANS":
      return unary((value) => (value * Math.PI) / 180);
    case "EVEN":
      return unary((value) => Math.sign(value) * Math.ceil(Math.abs(value) / 2) * 2);
    case "ODD":
      return unary((value) =>
        value === 0 ? 1 : Math.sign(value) * (2 * Math.ceil((Math.abs(value) - 1) / 2) + 1),
      );
    case "FACT":
      return unary((value) => {
        if (value < 0) return Number.NaN;
        const n = Math.trunc(value);
        if (n > 170) return Number.NaN;
        let result = 1;
        for (let i = 2; i <= n; i++) result *= i;
        return result;
      });
    case "SQRT":
      return unary(Math.sqrt);
    case "INT":
      return unary(Math.floor);
    case "POWER":
      return binary((left, right) =>
        left === 0 && right === 0 ? error("#NUM!") : number(left ** right),
      );
    case "ATAN2":
      return binary((x, y) =>
        x === 0 && y === 0 ? error("#NUM!") : number(Math.atan2(y === 0 ? 0 : y, x)),
      );
    case "MOD":
      return binary((left, right) =>
        right === 0 ? error("#DIV/0!") : number(left - right * Math.floor(left / right)),
      );
    case "ROUND": {
      if (args.length < 1 || args.length > 2) return error("#VALUE!");
      const value = toNumber(scalar(args[0]!));
      const digits = args[1] ? toNumber(scalar(args[1])) : number(0);
      if (isError(value)) return value;
      if (isError(digits)) return digits;
      return roundDecimal(value.value, Math.trunc(digits.value), "round");
    }
    case "LOG": {
      if (args.length < 1 || args.length > 2) return error("#VALUE!");
      const value = toNumber(scalar(args[0]!));
      const base = args[1] ? toNumber(scalar(args[1])) : number(10);
      if (isError(value)) return value;
      if (isError(base)) return base;
      if (value.value <= 0 || base.value <= 0 || base.value === 1) return error("#NUM!");
      return number(
        base.value === 10
          ? Math.log10(value.value)
          : base.value === 2
            ? Math.log2(value.value)
            : Math.log(value.value) / Math.log(base.value),
      );
    }
    case "TRUNC": {
      if (args.length < 1 || args.length > 2) return error("#VALUE!");
      const value = toNumber(scalar(args[0]!));
      const digits = args[1] ? toNumber(scalar(args[1])) : number(0);
      if (isError(value)) return value;
      if (isError(digits)) return digits;
      return roundDecimal(value.value, Math.trunc(digits.value), "truncate");
    }
    case "PRODUCT": {
      if (!args.length) return error("#VALUE!");
      const sequence = numberSequence(args, referenceArguments, "propagate", compatibility);
      if (Result.isFailure(sequence)) return sequence.failure;
      const values = sequence.success;
      return number(values.length ? values.reduce((product, value) => product * value, 1) : 0);
    }
    default:
      return error("#NAME?");
  }
}

/** ODF 1.4 Small Group math & trigonometry functions. */
export const smallMathPack: FunctionPack = {
  name: "math:small",
  names: smallMathNames,
  evaluate: (name, args, context) =>
    smallMathNames.has(name)
      ? Option.some(
          evaluateSmallMath(name, args, context.referenceArguments, context.options.compatibility),
        )
      : Option.none(),
};

/** ODF 1.4 Medium Group math & trigonometry functions. */
export const mediumMathPack: FunctionPack = {
  name: "math:medium",
  names: new Set(mediumMathNames),
  evaluate: (name, args, context) => evaluateMediumMath(name, args, context.referenceArguments),
};

/** Combined Small + Medium Group math & trigonometry function pack. */
export const mathPack: FunctionPack = mergePacks("math", smallMathPack, mediumMathPack);
