import { Option, Result } from "effect";
import { numberSequence } from "./NumberSequence.js";
import type { Scalar, Value } from "./Value.js";
import { error, isError, number, scalar, toNumber } from "./Value.js";

function cleanNumber(value: number): Scalar {
  return number(value === 0 ? 0 : value);
}
function parameters(args: readonly Value[], min: number, max: number): number[] | Scalar {
  if (args.length < min || args.length > max) return error("#VALUE!");
  const values: number[] = [];
  for (const arg of args) {
    const converted = toNumber(scalar(arg));
    if (isError(converted)) return converted;
    values.push(converted.value);
  }
  return values;
}
function cashflow(
  rate: number,
  nper: number,
  payment: number,
  pv: number,
  fv: number,
  type: number,
): number {
  if (rate === 0) return pv + payment * nper + fv;
  const compoundMinus1 = Math.expm1(nper * Math.log1p(rate));
  const compound = compoundMinus1 + 1;
  const annuity = compoundMinus1 / rate;
  return pv * compound + payment * (1 + rate * type) * annuity + fv;
}
function cashflowDerivative(
  rate: number,
  nper: number,
  payment: number,
  pv: number,
  type: number,
): number {
  if (Math.abs(rate) < 1e-8) {
    const d0 = pv * nper + payment * nper * (type + (nper - 1) / 2);
    const d1 = pv * nper * (nper - 1) + payment * nper * (nper - 1) * (type + (nper - 2) / 3);
    return d0 + d1 * rate;
  }
  const compoundMinus1 = Math.expm1(nper * Math.log1p(rate));
  const compound = compoundMinus1 + 1;
  const dCompound = (nper * compound) / (1 + rate);
  const annuity = compoundMinus1 / rate;
  const dAnnuity = (dCompound - annuity) / rate;
  return pv * dCompound + payment * (type * annuity + (1 + rate * type) * dAnnuity);
}
function solve(
  fn: (rate: number) => number,
  derivativeFn: (rate: number) => number,
  guess: number,
  scale: number,
): Scalar {
  if (!Number.isFinite(guess) || guess <= -1) return error("#NUM!");
  const magnitude = Math.max(scale, 1e-300);
  const tol = magnitude * 1e-12;
  let rate = guess;
  for (let i = 0; i < 100; i++) {
    const value = fn(rate);
    if (!Number.isFinite(value)) return error("#NUM!");
    if (Math.abs(value) <= tol) return cleanNumber(rate);
    const derivative = derivativeFn(rate);
    if (!Number.isFinite(derivative) || Math.abs(derivative) <= tol * 1e-4) return error("#NUM!");
    let next = rate - value / derivative;
    if (!Number.isFinite(next)) return error("#NUM!");
    if (next <= -1) {
      next = (rate - 1) / 2;
      if (next <= -1 || next === rate) return error("#NUM!");
    }
    if (
      Math.abs(next - rate) <= 1e-12 * Math.max(1, Math.abs(next)) &&
      Math.abs(fn(next)) <= magnitude * 1e-7
    ) {
      return cleanNumber(next);
    }
    rate = next;
  }
  return error("#NUM!");
}
const names = new Set(["NPV", "IRR", "SLN", "SYD", "DDB", "FV", "NPER", "PMT", "PV", "RATE"]);
export function smallFinance(
  name: string,
  args: readonly Value[],
  referenceArguments: readonly boolean[],
): Option.Option<Scalar> {
  return names.has(name)
    ? Option.some(evaluateFinance(name, args, referenceArguments))
    : Option.none();
}
function evaluateFinance(
  name: string,
  args: readonly Value[],
  referenceArguments: readonly boolean[],
): Scalar {
  if (name === "NPV") {
    if (args.length < 2) return error("#VALUE!");
    const rate = toNumber(scalar(args[0]!));
    if (isError(rate)) return rate;
    const values = numberSequence(args.slice(1), referenceArguments.slice(1), "propagate");
    if (Result.isFailure(values)) return values.failure;
    if (rate.value === -1 && values.success.length > 0) return error("#DIV/0!");
    return cleanNumber(
      values.success.reduce(
        (sum, value, index) => sum + value / (1 + rate.value) ** (index + 1),
        0,
      ),
    );
  }
  if (name === "IRR") {
    if (args.length < 1 || args.length > 2) return error("#VALUE!");
    const values = numberSequence(args.slice(0, 1), referenceArguments.slice(0, 1), "propagate");
    if (Result.isFailure(values)) return values.failure;
    const guess = args[1] !== undefined ? toNumber(scalar(args[1])) : number(0.1);
    if (isError(guess)) return guess;
    if (!values.success.some((value) => value > 0) || !values.success.some((value) => value < 0))
      return error("#NUM!");
    const firstNonZero = values.success.findIndex((value) => value !== 0);
    const flows = firstNonZero > 0 ? values.success.slice(firstNonZero) : values.success;
    const scale = flows.reduce((sum, value) => sum + Math.abs(value), 0);
    return solve(
      (rate) => flows.reduce((sum, value, index) => sum + value / (1 + rate) ** index, 0),
      (rate) =>
        flows.reduce(
          (sum, value, index) =>
            index === 0 ? sum : sum - (index * value) / (1 + rate) ** (index + 1),
          0,
        ),
      guess.value,
      scale,
    );
  }
  if (["SLN", "SYD", "DDB"].includes(name)) {
    const values = parameters(
      args,
      name === "SLN" ? 3 : 4,
      name === "DDB" ? 5 : name === "SLN" ? 3 : 4,
    );
    if (!Array.isArray(values)) return values as Scalar;
    const [cost, salvage, life, period] = values;
    if (life! <= 0) return error("#NUM!");
    if (name === "SLN") return cleanNumber((cost! - salvage!) / life!);
    if (period! < 1 || period! > life!) return error("#NUM!");
    if (name === "SYD")
      return cleanNumber(((cost! - salvage!) * (life! + 1 - period!) * 2) / ((life! + 1) * life!));
    const factor = values[4] ?? 2;
    if (cost! < 0 || salvage! < 0 || salvage! > cost! || factor <= 0) return error("#NUM!");
    let rate = factor / life!;
    let oldValue: number;
    if (rate >= 1) {
      rate = 1;
      oldValue = period! === 1 ? cost! : 0;
    } else {
      oldValue = cost! * (1 - rate) ** (period! - 1);
    }
    const newValue = cost! * (1 - rate) ** period!;
    const depreciation = newValue < salvage! ? oldValue - salvage! : oldValue - newValue;
    return cleanNumber(Math.max(0, depreciation));
  }
  if (["FV", "NPER", "PMT", "PV", "RATE"].includes(name)) {
    const values = parameters(args, 3, name === "RATE" ? 6 : 5);
    if (!Array.isArray(values)) return values as Scalar;
    const [a, b, c] = values;
    const fourth = values[3] ?? 0;
    const type = values[4] ?? 0;
    if (type !== 0 && type !== 1) return error("#NUM!");
    if (name === "RATE") {
      if (a! <= 0) return error("#NUM!");
      const guess = values[5] ?? 0.1;
      if (!Number.isFinite(guess) || guess <= -1) return error("#NUM!");
      if (b === 0) {
        if (c === 0 && fourth === 0) return cleanNumber(guess);
        if (c === 0 || fourth === 0) return error("#NUM!");
        const ratio = -fourth / c!;
        if (ratio <= 0) return error("#NUM!");
        const solved = ratio ** (1 / a!) - 1;
        return solved > -1 ? cleanNumber(solved) : error("#NUM!");
      }
      const scale = Math.max(Math.abs(c!), Math.abs(fourth), Math.abs(b!) * a!);
      return solve(
        (rate) => cashflow(rate, a!, b!, c!, fourth, type),
        (rate) => cashflowDerivative(rate, a!, b!, c!, type),
        guess,
        scale,
      );
    }
    if (name === "NPER") {
      if (a === 0) return b === 0 ? error("#DIV/0!") : cleanNumber(-(c! + fourth) / b!);
      if (a! <= -1) return error("#NUM!");
      const payment = (b! * (1 + a! * type)) / a!;
      const denom = c! + payment;
      const ratio = (payment - fourth) / denom;
      if (!(ratio > 0) || !Number.isFinite(ratio)) return error("#NUM!");
      return cleanNumber(Math.log1p(-(c! + fourth) / denom) / Math.log1p(a!));
    }
    let compound: number;
    let annuity: number;
    if (a === 0) {
      compound = 1;
      annuity = b!;
    } else if (a! > -1) {
      const compoundMinus1 = Math.expm1(b! * Math.log1p(a!));
      compound = compoundMinus1 + 1;
      annuity = compoundMinus1 / a!;
    } else {
      compound = (1 + a!) ** b!;
      annuity = (compound - 1) / a!;
    }
    if (name === "FV") return cleanNumber(-(c! * (1 + a! * type) * annuity + fourth * compound));
    if (name === "PV") {
      if (compound === Number.POSITIVE_INFINITY && a! > 0 && b! > 0) {
        return cleanNumber(-(c! * (1 + a! * type)) / a!);
      }
      return cleanNumber(-(c! * (1 + a! * type) * annuity + fourth) / compound);
    }
    if (b! <= 0) return error("#NUM!");
    if (compound === Number.POSITIVE_INFINITY && a! > 0) {
      return cleanNumber(-(c! * a!) / (1 + a! * type));
    }
    return cleanNumber(-(c! * compound + fourth) / ((1 + a! * type) * annuity));
  }
  return error("#NAME?");
}
