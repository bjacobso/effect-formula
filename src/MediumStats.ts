import { Option, Result } from "effect";
import { matchesCriterion } from "./Criterion.js";
import { numberSequence } from "./NumberSequence.js";
import { average } from "./Statistics.js";
import type { Scalar, Value } from "./Value.js";
import { entries, error, isError, number, scalar, toNumber } from "./Value.js";

export const mediumStatsNames: ReadonlySet<string> = new Set([
  "MEDIAN",
  "MODE",
  "LARGE",
  "SMALL",
  "PERCENTILE",
  "QUARTILE",
  "RANK",
  "AVEDEV",
  "GEOMEAN",
  "HARMEAN",
  "SLOPE",
  "INTERCEPT",
  "CORREL",
  "COVAR",
  "FORECAST",
  "SUMIFS",
  "COUNTIFS",
  "AVERAGEIFS",
  "MAXIFS",
  "MINIFS",
]);

function toGrid(value: Value): readonly (readonly Scalar[])[] {
  return value._tag === "Range" ? value.rows : [[value]];
}

function sameShape(
  grids: readonly (readonly (readonly Scalar[])[])[],
): { rows: number; cols: number } | undefined {
  const first = grids[0];
  if (!first) return undefined;
  const rows = first.length;
  const cols = first[0]?.length ?? 0;
  for (const grid of grids) {
    if (grid.length !== rows) return undefined;
    for (const row of grid) {
      if (row.length !== cols) return undefined;
    }
  }
  return { rows, cols };
}

function extractPairedNumbers(
  first: Value,
  second: Value,
): Result.Result<
  { readonly xs: readonly number[]; readonly ys: readonly number[] },
  Extract<Scalar, { _tag: "Error" }>
> {
  const ysRaw = entries(first);
  const xsRaw = entries(second);
  if (ysRaw.length !== xsRaw.length) return Result.fail(error("#N/A"));
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i < ysRaw.length; i++) {
    const y = ysRaw[i]!;
    const x = xsRaw[i]!;
    if (isError(y)) return Result.fail(y);
    if (isError(x)) return Result.fail(x);
    if (y._tag === "Number" && x._tag === "Number") {
      ys.push(y.value);
      xs.push(x.value);
    }
  }
  return Result.succeed({ xs, ys });
}

function computePercentile(sorted: readonly number[], k: number): number {
  const pos = k * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const frac = pos - lo;
  return sorted[lo]! + frac * (sorted[hi]! - sorted[lo]!);
}

function linearRegression(
  knownY: Value,
  knownX: Value,
): Result.Result<
  { readonly slope: number; readonly intercept: number },
  Extract<Scalar, { _tag: "Error" }>
> {
  const paired = extractPairedNumbers(knownY, knownX);
  if (Result.isFailure(paired)) return Result.fail(paired.failure);
  const { xs, ys } = paired.success;
  if (xs.length < 2) return Result.fail(error("#DIV/0!"));
  const mx = average(xs);
  const my = average(ys);
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < xs.length; i++) {
    const dx = xs[i]! - mx;
    sxx += dx * dx;
    sxy += dx * (ys[i]! - my);
  }
  if (sxx === 0) return Result.fail(error("#DIV/0!"));
  const slope = sxy / sxx;
  return Result.succeed({ slope, intercept: my - slope * mx });
}

function evaluateCriteriaIfs(
  name: "SUMIFS" | "COUNTIFS" | "AVERAGEIFS" | "MAXIFS" | "MINIFS",
  args: readonly Value[],
): Scalar {
  const hasTarget = name !== "COUNTIFS";
  const minArgs = hasTarget ? 3 : 2;
  const pairStart = hasTarget ? 1 : 0;
  if (args.length < minArgs || (args.length - pairStart) % 2 !== 0) return error("#VALUE!");

  const targetGrid = hasTarget ? toGrid(args[0]!) : undefined;
  const criteriaGrids: (readonly (readonly Scalar[])[])[] = [];
  const criteriaValues: Scalar[] = [];

  for (let i = pairStart; i < args.length; i += 2) {
    criteriaGrids.push(toGrid(args[i]!));
    const crit = scalar(args[i + 1]!);
    if (isError(crit)) return crit;
    criteriaValues.push(crit);
  }

  const allGrids = targetGrid ? [targetGrid, ...criteriaGrids] : criteriaGrids;
  const shape = sameShape(allGrids);
  if (!shape) return error("#VALUE!");

  let count = 0;
  let sum = 0;
  const matchedNumbers: number[] = [];

  for (let r = 0; r < shape.rows; r++) {
    for (let c = 0; c < shape.cols; c++) {
      let allMatch = true;
      for (let p = 0; p < criteriaGrids.length; p++) {
        const cell = criteriaGrids[p]![r]![c]!;
        if (!matchesCriterion(cell, criteriaValues[p]!)) {
          allMatch = false;
          break;
        }
      }
      if (!allMatch) continue;
      count++;
      if (!targetGrid) continue;
      const value = targetGrid[r]![c]!;
      if (isError(value)) return value;
      if (value._tag === "Number") {
        sum += value.value;
        matchedNumbers.push(value.value);
      }
    }
  }

  if (name === "COUNTIFS") return number(count);
  if (name === "SUMIFS") return number(sum);
  if (name === "AVERAGEIFS") {
    return matchedNumbers.length ? number(average(matchedNumbers)) : error("#DIV/0!");
  }
  if (!matchedNumbers.length) return number(0);
  return number(
    name === "MAXIFS"
      ? matchedNumbers.reduce((a, b) => (b > a ? b : a))
      : matchedNumbers.reduce((a, b) => (b < a ? b : a)),
  );
}

export function evaluateMediumStats(
  name: string,
  args: readonly Value[],
  referenceArguments: readonly boolean[] = [],
): Option.Option<Scalar> {
  return mediumStatsNames.has(name)
    ? Option.some(dispatchMediumStats(name, args, referenceArguments))
    : Option.none();
}

function dispatchMediumStats(
  name: string,
  args: readonly Value[],
  referenceArguments: readonly boolean[],
): Scalar {
  switch (name) {
    case "MEDIAN": {
      if (!args.length) return error("#VALUE!");
      const seq = numberSequence(args, referenceArguments, "propagate");
      if (Result.isFailure(seq)) return seq.failure;
      const values = [...seq.success].sort((a, b) => a - b);
      if (!values.length) return error("#NUM!");
      const mid = Math.floor(values.length / 2);
      return number(values.length % 2 === 1 ? values[mid]! : (values[mid - 1]! + values[mid]!) / 2);
    }

    case "MODE": {
      if (!args.length) return error("#VALUE!");
      const seq = numberSequence(args, referenceArguments, "propagate");
      if (Result.isFailure(seq)) return seq.failure;
      const counts = new Map<number, number>();
      for (const value of seq.success) {
        counts.set(value, (counts.get(value) ?? 0) + 1);
      }
      let bestValue: number | undefined;
      let bestCount = 1;
      for (const [value, count] of counts) {
        if (count > bestCount) {
          bestCount = count;
          bestValue = value;
        }
      }
      return bestValue === undefined ? error("#N/A") : number(bestValue);
    }

    case "LARGE":
    case "SMALL": {
      if (args.length !== 2) return error("#VALUE!");
      const seq = numberSequence([args[0]!], [referenceArguments[0] ?? false], "propagate");
      if (Result.isFailure(seq)) return seq.failure;
      const kArg = toNumber(scalar(args[1]!));
      if (isError(kArg)) return kArg;
      const k = Math.trunc(kArg.value);
      const values = [...seq.success];
      if (k < 1 || k > values.length) return error("#NUM!");
      values.sort((a, b) => (name === "LARGE" ? b - a : a - b));
      return number(values[k - 1]!);
    }

    case "PERCENTILE": {
      if (args.length !== 2) return error("#VALUE!");
      const seq = numberSequence([args[0]!], [referenceArguments[0] ?? false], "propagate");
      if (Result.isFailure(seq)) return seq.failure;
      const kArg = toNumber(scalar(args[1]!));
      if (isError(kArg)) return kArg;
      if (kArg.value < 0 || kArg.value > 1 || !seq.success.length) return error("#NUM!");
      const sorted = [...seq.success].sort((a, b) => a - b);
      return number(computePercentile(sorted, kArg.value));
    }

    case "QUARTILE": {
      if (args.length !== 2) return error("#VALUE!");
      const seq = numberSequence([args[0]!], [referenceArguments[0] ?? false], "propagate");
      if (Result.isFailure(seq)) return seq.failure;
      const qArg = toNumber(scalar(args[1]!));
      if (isError(qArg)) return qArg;
      const q = Math.trunc(qArg.value);
      if (q < 0 || q > 4 || !seq.success.length) return error("#NUM!");
      const sorted = [...seq.success].sort((a, b) => a - b);
      return number(computePercentile(sorted, q / 4));
    }

    case "RANK": {
      if (args.length < 2 || args.length > 3) return error("#VALUE!");
      const target = toNumber(scalar(args[0]!));
      if (isError(target)) return target;
      const seq = numberSequence([args[1]!], [referenceArguments[1] ?? true], "propagate");
      if (Result.isFailure(seq)) return seq.failure;
      const orderArg = args[2] !== undefined ? toNumber(scalar(args[2])) : number(0);
      if (isError(orderArg)) return orderArg;
      const ascending = orderArg.value !== 0;
      let found = false;
      let ahead = 0;
      for (const value of seq.success) {
        if (value === target.value) found = true;
        else if (ascending ? value < target.value : value > target.value) ahead++;
      }
      return found ? number(ahead + 1) : error("#N/A");
    }

    case "AVEDEV": {
      if (!args.length) return error("#VALUE!");
      const seq = numberSequence(args, referenceArguments, "propagate");
      if (Result.isFailure(seq)) return seq.failure;
      const values = seq.success;
      if (!values.length) return error("#NUM!");
      const mean = average(values);
      return number(average(values.map((value) => Math.abs(value - mean))));
    }

    case "GEOMEAN": {
      if (!args.length) return error("#VALUE!");
      const seq = numberSequence(args, referenceArguments, "propagate");
      if (Result.isFailure(seq)) return seq.failure;
      const values = seq.success;
      if (!values.length) return error("#NUM!");
      const logs: number[] = [];
      for (const value of values) {
        if (value <= 0) return error("#NUM!");
        logs.push(Math.log(value));
      }
      return number(Math.exp(average(logs)));
    }

    case "HARMEAN": {
      if (!args.length) return error("#VALUE!");
      const seq = numberSequence(args, referenceArguments, "propagate");
      if (Result.isFailure(seq)) return seq.failure;
      const values = seq.success;
      if (!values.length) return error("#NUM!");
      let reciprocalSum = 0;
      for (const value of values) {
        if (value <= 0) return error("#NUM!");
        reciprocalSum += 1 / value;
      }
      return number(values.length / reciprocalSum);
    }

    case "SLOPE":
    case "INTERCEPT": {
      if (args.length !== 2) return error("#VALUE!");
      const reg = linearRegression(args[0]!, args[1]!);
      if (Result.isFailure(reg)) return reg.failure;
      return number(name === "SLOPE" ? reg.success.slope : reg.success.intercept);
    }

    case "CORREL": {
      if (args.length !== 2) return error("#VALUE!");
      const paired = extractPairedNumbers(args[0]!, args[1]!);
      if (Result.isFailure(paired)) return paired.failure;
      const { xs, ys } = paired.success;
      if (xs.length < 2) return error("#DIV/0!");
      const mx = average(xs);
      const my = average(ys);
      let sxx = 0;
      let syy = 0;
      let sxy = 0;
      for (let i = 0; i < xs.length; i++) {
        const dx = xs[i]! - mx;
        const dy = ys[i]! - my;
        sxx += dx * dx;
        syy += dy * dy;
        sxy += dx * dy;
      }
      if (sxx === 0 || syy === 0) return error("#DIV/0!");
      return number(Math.max(-1, Math.min(1, sxy / Math.sqrt(sxx * syy))));
    }

    case "COVAR": {
      if (args.length !== 2) return error("#VALUE!");
      const paired = extractPairedNumbers(args[0]!, args[1]!);
      if (Result.isFailure(paired)) return paired.failure;
      const { xs, ys } = paired.success;
      if (!xs.length) return error("#DIV/0!");
      const mx = average(xs);
      const my = average(ys);
      let sxy = 0;
      for (let i = 0; i < xs.length; i++) {
        sxy += (xs[i]! - mx) * (ys[i]! - my);
      }
      return number(sxy / xs.length);
    }

    case "FORECAST": {
      if (args.length !== 3) return error("#VALUE!");
      const x = toNumber(scalar(args[0]!));
      if (isError(x)) return x;
      const reg = linearRegression(args[1]!, args[2]!);
      if (Result.isFailure(reg)) return reg.failure;
      return number(reg.success.intercept + reg.success.slope * x.value);
    }

    case "SUMIFS":
    case "COUNTIFS":
    case "AVERAGEIFS":
    case "MAXIFS":
    case "MINIFS":
      return evaluateCriteriaIfs(name, args);

    default:
      return error("#NAME?");
  }
}
