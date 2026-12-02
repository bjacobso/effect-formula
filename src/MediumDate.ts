import { Option, Result } from "effect";
import type { DateOptions } from "./SmallDate.js";
import type { Scalar, Value } from "./Value.js";
import {
  bool,
  entries,
  error,
  isError,
  number,
  scalar,
  toBoolean,
  toNumber,
  toText,
} from "./Value.js";

export const mediumDateNames: ReadonlySet<string> = new Set([
  "EDATE",
  "EOMONTH",
  "DATEDIF",
  "DAYS",
  "DAYS360",
  "NETWORKDAYS",
  "WORKDAY",
  "WEEKNUM",
  "ISOWEEKNUM",
  "YEARFRAC",
  "DATEVALUE",
  "TIMEVALUE",
]);

const dayMilliseconds = 86_400_000;
const defaultEpoch = Date.UTC(1899, 11, 30);

const monthMap: Readonly<Record<string, number>> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function makeValidUtcMs(year: number, month: number, day: number): Option.Option<number> {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day))
    return Option.none();
  if (month < 1 || month > 12 || day < 1 || day > 31) return Option.none();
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

function resolveEpoch(options: DateOptions): Option.Option<number> {
  if (options.dateEpoch === undefined) return Option.some(defaultEpoch);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(options.dateEpoch);
  if (!match) return Option.none();
  return makeValidUtcMs(Number(match[1]), Number(match[2]), Number(match[3]));
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function parseDateStringToMs(input: string): Option.Option<number> {
  const trimmed = input.trim();
  if (!trimmed) return Option.none();

  // YYYY-MM-DD or YYYY/MM/DD (with optional time)
  const iso =
    /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:\s*(?:AM|PM))?)?$/i.exec(
      trimmed,
    );
  if (iso) {
    return makeValidUtcMs(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  }

  // MM/DD/YYYY or MM-DD-YYYY (with optional time)
  const us =
    /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})(?:[ T]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:\s*(?:AM|PM))?)?$/i.exec(
      trimmed,
    );
  if (us) {
    return makeValidUtcMs(Number(us[3]), Number(us[1]), Number(us[2]));
  }

  // Month DD, YYYY (e.g., "January 15, 2024" or "Jan 15 2024")
  const namedFirst = /^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})$/.exec(trimmed);
  if (namedFirst) {
    const month = monthMap[namedFirst[1]!.toLowerCase()];
    if (month !== undefined) {
      return makeValidUtcMs(Number(namedFirst[3]), month, Number(namedFirst[2]));
    }
  }

  // DD-Mon-YYYY or DD Mon YYYY (e.g., "15-Jan-2024" or "15 Jan 2024")
  const dayFirst = /^(\d{1,2})[-\s]([A-Za-z]+)[-\s](\d{4})$/.exec(trimmed);
  if (dayFirst) {
    const month = monthMap[dayFirst[2]!.toLowerCase()];
    if (month !== undefined) {
      return makeValidUtcMs(Number(dayFirst[3]), month, Number(dayFirst[1]));
    }
  }

  return Option.none();
}

function parseTimeStringToFraction(input: string): Option.Option<number> {
  const trimmed = input.trim();
  if (!trimmed) return Option.none();

  // Extract time part if preceded by an ISO/US date
  let timePart = trimmed;
  const dateTimeMatch =
    /^(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{4})[ T]+(.+)$/.exec(trimmed);
  if (dateTimeMatch) {
    timePart = dateTimeMatch[1]!.trim();
  }

  const match = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(?:\s*(AM|PM))?$/i.exec(timePart);
  if (!match) return Option.none();

  let hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = Number(match[3] ?? 0);
  const fracSecond = match[4] ? Number(`0.${match[4]}`) : 0;
  const meridiem = match[5]?.toUpperCase();

  if (minute >= 60 || second >= 60) return Option.none();
  if (meridiem) {
    if (hour < 1 || hour > 12) return Option.none();
    if (meridiem === "AM") hour = hour === 12 ? 0 : hour;
    else hour = hour === 12 ? 12 : hour + 12;
  } else if (hour >= 24) {
    return Option.none();
  }

  return Option.some((hour * 3600 + minute * 60 + second + fracSecond) / 86400);
}

function toDateSerial(
  value: Scalar,
  origin: number,
): Extract<Scalar, { _tag: "Number" | "Error" }> {
  if (isError(value)) return value;
  if (value._tag === "Blank") return number(0);
  if (value._tag === "Number") return value;
  if (value._tag === "Boolean") return number(value.value ? 1 : 0);
  const parsed = parseDateStringToMs(value.value);
  if (Option.isSome(parsed)) return number((parsed.value - origin) / dayMilliseconds);
  const numeric = toNumber(value);
  return isError(numeric) ? error("#VALUE!") : numeric;
}

function serialToYmd(serial: number, origin: number): { year: number; month: number; day: number } {
  const date = new Date(origin + Math.floor(serial) * dayMilliseconds);
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
}

function ymdToSerial(year: number, month: number, day: number, origin: number): number {
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(year, month - 1, day);
  return (date.getTime() - origin) / dayMilliseconds;
}

function dayOfWeekFromSerial(serial: number, origin: number): number {
  return new Date(origin + Math.floor(serial) * dayMilliseconds).getUTCDay();
}

function isLastDayOfFeb(year: number, month: number, day: number): boolean {
  return month === 2 && day === (isLeapYear(year) ? 29 : 28);
}

function computeDays360(s1: number, s2: number, european: boolean, origin: number): number {
  const a = serialToYmd(s1, origin);
  const b = serialToYmd(s2, origin);
  let d1 = a.day;
  let d2 = b.day;
  if (european) {
    if (d1 === 31) d1 = 30;
    if (d2 === 31) d2 = 30;
  } else {
    if (d1 === 31 || isLastDayOfFeb(a.year, a.month, d1)) d1 = 30;
    if (d2 === 31 && d1 === 30) d2 = 30;
  }
  return (b.year - a.year) * 360 + (b.month - a.month) * 30 + (d2 - d1);
}

function collectHolidays(
  arg: Value | undefined,
  origin: number,
): Result.Result<ReadonlySet<number>, Extract<Scalar, { _tag: "Error" }>> {
  const holidays = new Set<number>();
  if (arg === undefined) return Result.succeed(holidays);
  for (const entry of entries(arg)) {
    if (isError(entry)) return Result.fail(entry);
    if (entry._tag === "Blank") continue;
    const serial = toDateSerial(entry, origin);
    if (isError(serial)) return Result.fail(serial);
    holidays.add(Math.floor(serial.value));
  }
  return Result.succeed(holidays);
}

function isoWeekNumber(serial: number, origin: number): number {
  const date = new Date(origin + Math.floor(serial) * dayMilliseconds);
  const dayNum = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - dayNum);
  const yearStart = Date.UTC(date.getUTCFullYear(), 0, 1);
  return Math.ceil(((date.getTime() - yearStart) / dayMilliseconds + 1) / 7);
}

function hasFeb29Between(startSerial: number, endSerial: number, origin: number): boolean {
  const a = serialToYmd(startSerial, origin);
  const b = serialToYmd(endSerial, origin);
  for (let y = a.year; y <= b.year; y++) {
    if (!isLeapYear(y)) continue;
    const feb29 = ymdToSerial(y, 2, 29, origin);
    if (feb29 >= startSerial && feb29 <= endSerial) return true;
  }
  return false;
}

export function evaluateMediumDate(
  name: string,
  args: readonly Value[],
  options: DateOptions = {},
): Option.Option<Scalar> {
  return mediumDateNames.has(name)
    ? Option.some(dispatchMediumDate(name, args, options))
    : Option.none();
}

function dispatchMediumDate(name: string, args: readonly Value[], options: DateOptions): Scalar {
  const originOption = resolveEpoch(options);
  if (Option.isNone(originOption)) return error("#VALUE!");
  const origin = originOption.value;

  switch (name) {
    case "EDATE":
    case "EOMONTH": {
      if (args.length !== 2) return error("#VALUE!");
      const start = toDateSerial(scalar(args[0]!), origin);
      const months = toNumber(scalar(args[1]!));
      if (isError(start)) return start;
      if (isError(months)) return months;
      const ymd = serialToYmd(start.value, origin);
      const delta = Math.trunc(months.value);
      const totalMonths = ymd.year * 12 + (ymd.month - 1) + delta;
      const targetYear = Math.floor(totalMonths / 12);
      const targetMonth = (((totalMonths % 12) + 12) % 12) + 1;
      const maxDay = daysInMonth(targetYear, targetMonth);
      const targetDay = name === "EOMONTH" ? maxDay : Math.min(ymd.day, maxDay);
      return number(ymdToSerial(targetYear, targetMonth, targetDay, origin));
    }

    case "DATEDIF": {
      if (args.length !== 3) return error("#VALUE!");
      const start = toDateSerial(scalar(args[0]!), origin);
      const end = toDateSerial(scalar(args[1]!), origin);
      const unitArg = toText(scalar(args[2]!));
      if (isError(start)) return start;
      if (isError(end)) return end;
      if (isError(unitArg)) return unitArg;
      const s = Math.floor(start.value);
      const e = Math.floor(end.value);
      if (s > e) return error("#NUM!");
      const a = serialToYmd(s, origin);
      const b = serialToYmd(e, origin);
      const unit = unitArg.value.trim().toUpperCase();
      switch (unit) {
        case "D":
          return number(e - s);
        case "Y": {
          let years = b.year - a.year;
          if (b.month < a.month || (b.month === a.month && b.day < a.day)) years--;
          return number(years);
        }
        case "M": {
          let months = (b.year - a.year) * 12 + (b.month - a.month);
          if (b.day < a.day) months--;
          return number(months);
        }
        case "YM": {
          let months = b.month - a.month;
          if (b.day < a.day) months--;
          return number(((months % 12) + 12) % 12);
        }
        case "MD": {
          if (b.day >= a.day) return number(b.day - a.day);
          const prevMonth = b.month === 1 ? 12 : b.month - 1;
          const prevYear = b.month === 1 ? b.year - 1 : b.year;
          const prevDays = daysInMonth(prevYear, prevMonth);
          return number(b.day + Math.max(0, prevDays - a.day));
        }
        case "YD": {
          const anchorYear =
            b.month > a.month || (b.month === a.month && b.day >= a.day) ? b.year : b.year - 1;
          const anchorDay = Math.min(a.day, daysInMonth(anchorYear, a.month));
          const anchorSerial = ymdToSerial(anchorYear, a.month, anchorDay, origin);
          return number(e - anchorSerial);
        }
        default:
          return error("#NUM!");
      }
    }

    case "DAYS": {
      if (args.length !== 2) return error("#VALUE!");
      const end = toDateSerial(scalar(args[0]!), origin);
      const start = toDateSerial(scalar(args[1]!), origin);
      if (isError(end)) return end;
      if (isError(start)) return start;
      return number(Math.floor(end.value) - Math.floor(start.value));
    }

    case "DAYS360": {
      if (args.length < 2 || args.length > 3) return error("#VALUE!");
      const start = toDateSerial(scalar(args[0]!), origin);
      const end = toDateSerial(scalar(args[1]!), origin);
      const method = args[2] !== undefined ? toBoolean(scalar(args[2])) : bool(false);
      if (isError(start)) return start;
      if (isError(end)) return end;
      if (isError(method)) return method;
      return number(computeDays360(start.value, end.value, method.value, origin));
    }

    case "NETWORKDAYS": {
      if (args.length < 2 || args.length > 3) return error("#VALUE!");
      const start = toDateSerial(scalar(args[0]!), origin);
      const end = toDateSerial(scalar(args[1]!), origin);
      if (isError(start)) return start;
      if (isError(end)) return end;
      const holidays = collectHolidays(args[2], origin);
      if (Result.isFailure(holidays)) return holidays.failure;
      const holidaySet = holidays.success;
      const s = Math.floor(start.value);
      const e = Math.floor(end.value);
      const sign = s <= e ? 1 : -1;
      const lo = Math.min(s, e);
      const hi = Math.max(s, e);
      const totalDays = hi - lo + 1;
      const fullWeeks = Math.floor(totalDays / 7);
      const remainder = totalDays % 7;
      let workdays = fullWeeks * 5;
      const startDow = dayOfWeekFromSerial(lo, origin);
      for (let i = 0; i < remainder; i++) {
        const dow = (startDow + i) % 7;
        if (dow !== 0 && dow !== 6) workdays++;
      }
      for (const h of holidaySet) {
        if (h >= lo && h <= hi) {
          const dow = dayOfWeekFromSerial(h, origin);
          if (dow !== 0 && dow !== 6) workdays--;
        }
      }
      return number(sign * workdays);
    }

    case "WORKDAY": {
      if (args.length < 2 || args.length > 3) return error("#VALUE!");
      const start = toDateSerial(scalar(args[0]!), origin);
      const days = toNumber(scalar(args[1]!));
      if (isError(start)) return start;
      if (isError(days)) return days;
      const holidays = collectHolidays(args[2], origin);
      if (Result.isFailure(holidays)) return holidays.failure;
      const holidaySet = holidays.success;
      let current = Math.floor(start.value);
      let remaining = Math.trunc(days.value);
      if (remaining === 0) return number(current);
      const step = remaining > 0 ? 1 : -1;
      remaining = Math.abs(remaining);
      while (remaining > 0) {
        current += step;
        const dow = dayOfWeekFromSerial(current, origin);
        if (dow !== 0 && dow !== 6 && !holidaySet.has(current)) {
          remaining--;
        }
      }
      return number(current);
    }

    case "WEEKNUM": {
      if (args.length < 1 || args.length > 2) return error("#VALUE!");
      const serial = toDateSerial(scalar(args[0]!), origin);
      const modeArg = args[1] !== undefined ? toNumber(scalar(args[1])) : number(1);
      if (isError(serial)) return serial;
      if (isError(modeArg)) return modeArg;
      const mode = Math.trunc(modeArg.value);
      if (mode === 21) return number(isoWeekNumber(serial.value, origin));
      let weekStart: number;
      if (mode === 1 || mode === 17) weekStart = 0;
      else if (mode === 2 || mode === 11) weekStart = 1;
      else if (mode >= 12 && mode <= 16) weekStart = mode - 10;
      else return error("#NUM!");
      const ymd = serialToYmd(serial.value, origin);
      const jan1Serial = ymdToSerial(ymd.year, 1, 1, origin);
      const jan1Dow = dayOfWeekFromSerial(jan1Serial, origin);
      const offset = (jan1Dow - weekStart + 7) % 7;
      const dayOfYear = Math.floor(serial.value) - jan1Serial;
      return number(Math.floor((dayOfYear + offset) / 7) + 1);
    }

    case "ISOWEEKNUM": {
      if (args.length !== 1) return error("#VALUE!");
      const serial = toDateSerial(scalar(args[0]!), origin);
      if (isError(serial)) return serial;
      return number(isoWeekNumber(serial.value, origin));
    }

    case "YEARFRAC": {
      if (args.length < 2 || args.length > 3) return error("#VALUE!");
      const start = toDateSerial(scalar(args[0]!), origin);
      const end = toDateSerial(scalar(args[1]!), origin);
      const basisArg = args[2] !== undefined ? toNumber(scalar(args[2])) : number(0);
      if (isError(start)) return start;
      if (isError(end)) return end;
      if (isError(basisArg)) return basisArg;
      const basis = Math.trunc(basisArg.value);
      if (basis < 0 || basis > 4) return error("#NUM!");
      let s = Math.floor(start.value);
      let e = Math.floor(end.value);
      if (s === e) return number(0);
      if (s > e) [s, e] = [e, s];

      if (basis === 0) return number(computeDays360(s, e, false, origin) / 360);
      if (basis === 2) return number((e - s) / 360);
      if (basis === 3) return number((e - s) / 365);
      if (basis === 4) return number(computeDays360(s, e, true, origin) / 360);

      // Basis 1: Actual/Actual
      const a = serialToYmd(s, origin);
      const b = serialToYmd(e, origin);
      const withinOneYear =
        a.year === b.year ||
        (b.year === a.year + 1 && (b.month < a.month || (b.month === a.month && b.day <= a.day)));
      let yearLength: number;
      if (withinOneYear) {
        if (a.year === b.year) {
          yearLength = isLeapYear(a.year) ? 366 : 365;
        } else {
          yearLength = hasFeb29Between(s, e, origin) ? 366 : 365;
        }
      } else {
        let totalYearDays = 0;
        for (let y = a.year; y <= b.year; y++) totalYearDays += isLeapYear(y) ? 366 : 365;
        yearLength = totalYearDays / (b.year - a.year + 1);
      }
      return number((e - s) / yearLength);
    }

    case "DATEVALUE": {
      if (args.length !== 1) return error("#VALUE!");
      const arg = scalar(args[0]!);
      if (isError(arg)) return arg;
      if (arg._tag !== "Text") return error("#VALUE!");
      const parsed = parseDateStringToMs(arg.value);
      if (Option.isNone(parsed)) return error("#VALUE!");
      return number((parsed.value - origin) / dayMilliseconds);
    }

    case "TIMEVALUE": {
      if (args.length !== 1) return error("#VALUE!");
      const arg = scalar(args[0]!);
      if (isError(arg)) return arg;
      if (arg._tag !== "Text") return error("#VALUE!");
      const parsed = parseTimeStringToFraction(arg.value);
      if (Option.isNone(parsed)) return error("#VALUE!");
      return number(parsed.value);
    }

    default:
      return error("#NAME?");
  }
}
