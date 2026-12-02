import { Option, Result } from "effect";
import { numberSequence } from "./NumberSequence.js";
import type { Scalar, Value } from "./Value.js";
import { error, isError, number, scalar, toNumber } from "./Value.js";

export const mediumMathNames: ReadonlySet<string> = new Set([
  "ROUNDUP",
  "ROUNDDOWN",
  "FLOOR",
  "CEILING",
  "SIGN",
  "RAND",
  "RANDBETWEEN",
  "MROUND",
  "GCD",
  "LCM",
  "COMBIN",
  "PERMUT",
  "ACOSH",
  "ASINH",
  "ATANH",
  "ACOT",
  "ACOTH",
  "COT",
  "CSC",
  "SEC",
  "SINH",
  "COSH",
  "TANH",
  "QUOTIENT",
  "SQRTPI",
  "SUMSQ",
  "SUMPRODUCT",
]);

function shiftDecimal(value: number, places: number): number {
  if (value === 0) return 0;
  const [coefficient, exponent = "0"] = value.toString().split("e");
  return Number(`${coefficient}e${Number(exponent) + places}`);
}

function snapNearInteger(value: number): number {
  const nearest = Math.round(value);
  return Math.abs(value - nearest) <= 1e-12 * Math.max(1, Math.abs(value)) ? nearest : value;
}

function roundDirectional(value: number, places: number, direction: "up" | "down"): Scalar {
  if (value === 0) return number(0);
  if (places > 1000) return number(value);
  if (places < -1000) return direction === "down" ? number(0) : error("#NUM!");
  const scaled = shiftDecimal(Math.abs(value), places);
  if (!Number.isFinite(scaled)) return direction === "down" ? number(value) : error("#NUM!");
  const snapped = snapNearInteger(scaled);
  const rounded = direction === "up" ? Math.ceil(snapped) : Math.trunc(snapped);
  if (rounded === 0) return number(0);
  return number(Math.sign(value) * shiftDecimal(rounded, -places));
}

function gcdPair(a: number, b: number): number {
  let x = a;
  let y = b;
  while (y !== 0) {
    const temp = x % y;
    x = y;
    y = temp;
  }
  return x;
}

function toGrid(value: Value): readonly (readonly Scalar[])[] {
  return value._tag === "Range" ? value.rows : [[value]];
}

export function evaluateMediumMath(
  name: string,
  args: readonly Value[],
  referenceArguments: readonly boolean[] = [],
): Option.Option<Scalar> {
  return mediumMathNames.has(name)
    ? Option.some(dispatchMediumMath(name, args, referenceArguments))
    : Option.none();
}

function dispatchMediumMath(
  name: string,
  args: readonly Value[],
  referenceArguments: readonly boolean[],
): Scalar {
  const unary = (fn: (value: number) => Scalar): Scalar => {
    if (args.length !== 1) return error("#VALUE!");
    const value = toNumber(scalar(args[0]!));
    return isError(value) ? value : fn(value.value);
  };

  const binary = (fn: (left: number, right: number) => Scalar): Scalar => {
    if (args.length !== 2) return error("#VALUE!");
    const left = toNumber(scalar(args[0]!));
    const right = toNumber(scalar(args[1]!));
    if (isError(left)) return left;
    if (isError(right)) return right;
    return fn(left.value, right.value);
  };

  switch (name) {
    case "ROUNDUP":
    case "ROUNDDOWN": {
      if (args.length < 1 || args.length > 2) return error("#VALUE!");
      const value = toNumber(scalar(args[0]!));
      const digits = args[1] !== undefined ? toNumber(scalar(args[1])) : number(0);
      if (isError(value)) return value;
      if (isError(digits)) return digits;
      return roundDirectional(
        value.value,
        Math.trunc(digits.value),
        name === "ROUNDUP" ? "up" : "down",
      );
    }

    case "FLOOR": {
      if (args.length < 1 || args.length > 3) return error("#VALUE!");
      const n = toNumber(scalar(args[0]!));
      if (isError(n)) return n;
      const sig = args[1] !== undefined ? toNumber(scalar(args[1])) : number(n.value < 0 ? -1 : 1);
      if (isError(sig)) return sig;
      const mode = args[2] !== undefined ? toNumber(scalar(args[2])) : number(0);
      if (isError(mode)) return mode;
      if (n.value === 0) return number(0);
      if (sig.value === 0) return error("#DIV/0!");
      if ((n.value > 0 && sig.value < 0) || (n.value < 0 && sig.value > 0)) return error("#NUM!");
      const q = snapNearInteger(n.value / sig.value);
      if (n.value < 0 && mode.value !== 0) return number(Math.ceil(q) * sig.value);
      return number(Math.floor(q) * sig.value);
    }

    case "CEILING": {
      if (args.length < 1 || args.length > 3) return error("#VALUE!");
      const n = toNumber(scalar(args[0]!));
      if (isError(n)) return n;
      const sig = args[1] !== undefined ? toNumber(scalar(args[1])) : number(n.value < 0 ? -1 : 1);
      if (isError(sig)) return sig;
      const mode = args[2] !== undefined ? toNumber(scalar(args[2])) : number(0);
      if (isError(mode)) return mode;
      if (n.value === 0 || sig.value === 0) return number(0);
      if (n.value > 0 && sig.value < 0) return error("#NUM!");
      const q = snapNearInteger(n.value / sig.value);
      if (n.value < 0 && sig.value > 0) {
        return number((mode.value === 0 ? Math.ceil(q) : Math.floor(q)) * sig.value);
      }
      if (n.value < 0 && sig.value < 0 && mode.value !== 0) {
        return number(Math.floor(q) * sig.value);
      }
      return number(Math.ceil(q) * sig.value);
    }

    case "SIGN":
      return unary((value) => number(value > 0 ? 1 : value < 0 ? -1 : 0));

    case "RAND":
      return args.length ? error("#VALUE!") : number(Math.random());

    case "RANDBETWEEN":
      return binary((low, high) => {
        const min = Math.ceil(low);
        const max = Math.floor(high);
        if (min > max) return error("#NUM!");
        return number(min + Math.floor(Math.random() * (max - min + 1)));
      });

    case "MROUND":
      return binary((value, multiple) => {
        if (multiple === 0) return number(0);
        if ((value > 0 && multiple < 0) || (value < 0 && multiple > 0)) return error("#NUM!");
        const ratio = snapNearInteger(Math.abs(value / multiple));
        return number(Math.sign(value) * Math.floor(ratio + 0.5) * Math.abs(multiple));
      });

    case "GCD": {
      if (!args.length) return error("#VALUE!");
      const sequence = numberSequence(args, referenceArguments, "propagate");
      if (Result.isFailure(sequence)) return sequence.failure;
      const values = sequence.success;
      if (!values.length) return error("#VALUE!");
      let result = 0;
      for (const value of values) {
        if (value < 0 || value > Number.MAX_SAFE_INTEGER) return error("#NUM!");
        result = gcdPair(result, Math.trunc(value));
      }
      return number(result);
    }

    case "LCM": {
      if (!args.length) return error("#VALUE!");
      const sequence = numberSequence(args, referenceArguments, "propagate");
      if (Result.isFailure(sequence)) return sequence.failure;
      const values = sequence.success;
      if (!values.length) return error("#VALUE!");
      let result = 1;
      for (const value of values) {
        if (value < 0 || value > Number.MAX_SAFE_INTEGER) return error("#NUM!");
        const n = Math.trunc(value);
        if (n === 0) return number(0);
        result = (result / gcdPair(result, n)) * n;
        if (!Number.isFinite(result)) return error("#NUM!");
      }
      return number(result);
    }

    case "COMBIN":
      return binary((rawN, rawK) => {
        const n = Math.trunc(rawN);
        const k = Math.trunc(rawK);
        if (n < 0 || k < 0 || k > n) return error("#NUM!");
        const m = Math.min(k, n - k);
        let result = 1;
        for (let i = 1; i <= m; i++) {
          result = (result * (n - m + i)) / i;
          if (!Number.isFinite(result)) return error("#NUM!");
        }
        return number(result <= Number.MAX_SAFE_INTEGER ? Math.round(result) : result);
      });

    case "PERMUT":
      return binary((rawN, rawK) => {
        const n = Math.trunc(rawN);
        const k = Math.trunc(rawK);
        if (n < 0 || k < 0 || k > n) return error("#NUM!");
        let result = 1;
        for (let i = 0; i < k; i++) {
          result *= n - i;
          if (!Number.isFinite(result)) return error("#NUM!");
        }
        return number(result);
      });

    case "ACOSH":
      return unary((value) => (value < 1 ? error("#NUM!") : number(Math.acosh(value))));

    case "ASINH":
      return unary((value) => number(Math.asinh(value)));

    case "ATANH":
      return unary((value) =>
        value <= -1 || value >= 1 ? error("#NUM!") : number(Math.atanh(value)),
      );

    case "ACOT":
      return unary((value) => number(Math.PI / 2 - Math.atan(value)));

    case "ACOTH":
      return unary((value) =>
        Math.abs(value) <= 1 ? error("#NUM!") : number(Math.atanh(1 / value)),
      );

    case "COT":
      return unary((value) => {
        const s = Math.sin(value);
        return s === 0 ? error("#DIV/0!") : number(Math.cos(value) / s);
      });

    case "CSC":
      return unary((value) => {
        const s = Math.sin(value);
        return s === 0 ? error("#DIV/0!") : number(1 / s);
      });

    case "SEC":
      return unary((value) => {
        const c = Math.cos(value);
        return c === 0 ? error("#DIV/0!") : number(1 / c);
      });

    case "SINH":
      return unary((value) => number(Math.sinh(value)));

    case "COSH":
      return unary((value) => number(Math.cosh(value)));

    case "TANH":
      return unary((value) => number(Math.tanh(value)));

    case "QUOTIENT":
      return binary((numerator, denominator) =>
        denominator === 0 ? error("#DIV/0!") : number(Math.trunc(numerator / denominator)),
      );

    case "SQRTPI":
      return unary((value) => (value < 0 ? error("#NUM!") : number(Math.sqrt(value * Math.PI))));

    case "SUMSQ": {
      if (!args.length) return error("#VALUE!");
      const sequence = numberSequence(args, referenceArguments, "propagate");
      if (Result.isFailure(sequence)) return sequence.failure;
      return number(sequence.success.reduce((sum, value) => sum + value * value, 0));
    }

    case "SUMPRODUCT": {
      if (!args.length) return error("#VALUE!");
      const grids = args.map(toGrid);
      const rowCount = grids[0]!.length;
      const colCount = grids[0]![0]?.length ?? 0;
      for (const grid of grids) {
        if (grid.length !== rowCount) return error("#VALUE!");
        for (const row of grid) {
          if (row.length !== colCount) return error("#VALUE!");
        }
      }
      let total = 0;
      for (let r = 0; r < rowCount; r++) {
        for (let c = 0; c < colCount; c++) {
          let product = 1;
          for (const grid of grids) {
            const cell = grid[r]![c]!;
            if (isError(cell)) return cell;
            product *= cell._tag === "Number" ? cell.value : 0;
          }
          total += product;
        }
      }
      return number(total);
    }

    default:
      return error("#NAME?");
  }
}
