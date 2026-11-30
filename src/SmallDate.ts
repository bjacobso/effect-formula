import { Option } from "effect";
import type { Scalar, Value } from "./Value.js";
import { error, isError, number, scalar, toNumber } from "./Value.js";

const dayMilliseconds = 86_400_000;
const defaultEpoch = Date.UTC(1899, 11, 30);

export interface DateOptions {
  readonly dateEpoch?: string;
  readonly clock?: () => Date;
}

function parseIsoDateUtc(input: string): Option.Option<number> {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input);
  if (!match) return Option.none();
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(year, month - 1, day);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() + 1 !== month ||
    date.getUTCDate() !== day
  )
    return Option.none();
  return Option.some(date.getTime());
}

function epoch(options: DateOptions): Option.Option<number> {
  return options.dateEpoch === undefined
    ? Option.some(defaultEpoch)
    : parseIsoDateUtc(options.dateEpoch);
}

function numericFallback(value: Scalar): Option.Option<number> {
  const converted = toNumber(value);
  return isError(converted) ? Option.none() : Option.some(converted.value);
}

function dateSerial(value: Scalar, origin: number): Option.Option<number> {
  if (value._tag === "Blank") return Option.some(0);
  if (value._tag === "Number") return Option.some(value.value);
  if (value._tag === "Boolean") return Option.some(value.value ? 1 : 0);
  if (value._tag !== "Text") return Option.none();
  const trimmed = value.value.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?$/.exec(
    trimmed,
  );
  if (!match) return numericFallback(value);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4] ?? 0);
  const minute = Number(match[5] ?? 0);
  const second = Number(match[6] ?? 0);
  const fracSecond = match[7] ? Number(`0.${match[7]}`) : 0;
  if (hour >= 24 || minute >= 60 || second >= 60) return Option.none();
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(year, month - 1, day);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() + 1 !== month ||
    date.getUTCDate() !== day
  )
    return Option.none();
  return Option.some(
    (date.getTime() - origin) / dayMilliseconds +
      (hour * 3600 + minute * 60 + second + fracSecond) / 86400,
  );
}

function timeSerial(value: Scalar): Option.Option<number> {
  if (value._tag === "Blank") return Option.some(0);
  if (value._tag === "Number") return Option.some(value.value);
  if (value._tag === "Boolean") return Option.some(value.value ? 1 : 0);
  if (value._tag !== "Text") return Option.none();
  const trimmed = value.value.trim();
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?$/.exec(trimmed);
  if (!match) return Option.none();
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = Number(match[3] ?? 0);
  const fracSecond = match[4] ? Number(`0.${match[4]}`) : 0;
  return hour < 24 && minute < 60 && second < 60
    ? Option.some((hour * 3600 + minute * 60 + second + fracSecond) / 86400)
    : Option.none();
}

const names = new Set([
  "DATE",
  "DAY",
  "HOUR",
  "MINUTE",
  "MONTH",
  "NOW",
  "SECOND",
  "TIME",
  "TODAY",
  "WEEKDAY",
  "YEAR",
]);

export function smallDate(
  name: string,
  args: readonly Value[],
  options: DateOptions,
): Option.Option<Scalar> {
  return names.has(name) ? Option.some(evaluateDate(name, args, options)) : Option.none();
}

function evaluateDate(name: string, args: readonly Value[], options: DateOptions): Scalar {
  const originOption = epoch(options);
  if (Option.isNone(originOption)) return error("#VALUE!");
  const origin = originOption.value;
  if (name === "NOW" || name === "TODAY") {
    if (args.length) return error("#VALUE!");
    const current = (options.clock ?? (() => new Date()))();
    const serial = (current.getTime() - origin) / dayMilliseconds;
    return number(name === "TODAY" ? Math.floor(serial) : serial);
  }
  if (name === "DATE" || name === "TIME") {
    if (args.length !== 3) return error("#VALUE!");
    const parts = args.map((arg) => toNumber(scalar(arg)));
    const failure = parts.find(isError);
    if (failure) return failure;
    const [a, b, c] = parts.map((part) =>
      (name === "TIME" ? Math.floor : Math.trunc)((part as { value: number }).value),
    );
    if (name === "TIME") return number((a! * 3600 + b! * 60 + c!) / 86400);
    if (a! < 1904 || a! > 9956) return error("#VALUE!");
    return number((Date.UTC(a!, b! - 1, c!) - origin) / dayMilliseconds);
  }
  if (args.length < 1 || args.length > (name === "WEEKDAY" ? 2 : 1)) return error("#VALUE!");
  const value = scalar(args[0]!);
  if (isError(value)) return value;
  const time = timeSerial(value);
  const serial =
    ["HOUR", "MINUTE", "SECOND"].includes(name) && Option.isSome(time)
      ? time
      : dateSerial(value, origin);
  if (Option.isNone(serial)) return error("#VALUE!");
  const day = serial.value;
  if (name === "HOUR" || name === "MINUTE" || name === "SECOND") {
    const frac = day - Math.floor(day);
    const totalSeconds = Math.floor(frac * 86400 + 0.5);
    if (name === "HOUR") return number(Math.floor(totalSeconds / 3600) % 24);
    if (name === "MINUTE") return number(Math.floor(totalSeconds / 60) % 60);
    return number(totalSeconds % 60);
  }
  const date = new Date(origin + Math.floor(day) * dayMilliseconds);
  if (!Number.isFinite(date.getTime())) return error("#NUM!");
  if (name === "YEAR") return number(date.getUTCFullYear());
  if (name === "MONTH") return number(date.getUTCMonth() + 1);
  if (name === "DAY") return number(date.getUTCDate());
  const type = args[1] ? toNumber(scalar(args[1])) : number(1);
  if (isError(type)) return type;
  const mode = Math.trunc(type.value);
  const sunday = date.getUTCDay();
  if (mode === 1 || mode === 17) return number(sunday + 1);
  if (mode === 2 || mode === 11) return number(((sunday + 6) % 7) + 1);
  if (mode === 3) return number((sunday + 6) % 7);
  if (mode >= 12 && mode <= 16) return number(((sunday - (mode - 10) + 7) % 7) + 1);
  return error("#VALUE!");
}
