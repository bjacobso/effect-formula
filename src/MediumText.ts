import { Option } from "effect";
import type { DateOptions } from "./SmallDate.js";
import type { Scalar, Value } from "./Value.js";
import {
  bool,
  error,
  isError,
  number,
  scalar,
  text,
  toBoolean,
  toNumber,
  toText,
} from "./Value.js";

export const mediumTextNames: ReadonlySet<string> = new Set([
  "CONCATENATE",
  "SEARCH",
  "CHAR",
  "CODE",
  "CLEAN",
  "TEXT",
  "DOLLAR",
  "FIXED",
  "UNICHAR",
  "UNICODE",
  "NUMBERVALUE",
]);

const dayMilliseconds = 86_400_000;
const defaultEpoch = Date.UTC(1899, 11, 30);

const monthShort = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const monthFull = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const dayShort = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const dayFull = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

function resolveEpoch(options: DateOptions): Option.Option<number> {
  if (options.dateEpoch === undefined) return Option.some(defaultEpoch);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(options.dateEpoch);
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

function escapeRegExpChar(ch: string): string {
  return ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function compileWildcardPattern(pattern: string): RegExp {
  const chars = Array.from(pattern);
  let regex = "";
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    const next = chars[i + 1];
    if (ch === "~" && (next === "?" || next === "*" || next === "~")) {
      regex += escapeRegExpChar(next);
      i++;
    } else if (ch === "*") {
      regex += ".*?";
    } else if (ch === "?") {
      regex += ".";
    } else {
      regex += escapeRegExpChar(ch);
    }
  }
  return new RegExp(regex, "isu");
}

function roundHalfAwayFromZero(value: number, decimals: number): number {
  if (value === 0) return 0;
  const factor = 10 ** Math.abs(decimals);
  if (!Number.isFinite(factor)) return decimals >= 0 ? value : 0;
  const abs = Math.abs(value);
  const scaled = decimals >= 0 ? abs * factor : abs / factor;
  const rounded = Math.floor(scaled + 0.5 + 1e-12);
  const result = decimals >= 0 ? rounded / factor : rounded * factor;
  return result === 0 ? 0 : Math.sign(value) * result;
}

function addGrouping(integerPart: string): string {
  return integerPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function formatFixedNumber(value: number, decimals: number, useCommas: boolean): string {
  const d = Math.trunc(decimals);
  const rounded = roundHalfAwayFromZero(value, d);
  const negative = rounded < 0;
  const abs = Math.abs(rounded);
  const fractionDigits = Math.max(0, d);
  const formatted = abs.toFixed(fractionDigits);
  const [intPart = "0", fracPart] = formatted.split(".");
  const grouped = useCommas ? addGrouping(intPart) : intPart;
  const body = fracPart !== undefined ? `${grouped}.${fracPart}` : grouped;
  return negative ? `-${body}` : body;
}

function splitFormatSections(format: string): string[] {
  const sections: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < format.length; i++) {
    const ch = format[i]!;
    if (ch === "\\" && !inQuotes && i + 1 < format.length) {
      current += ch + format[i + 1]!;
      i++;
      continue;
    }
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
      continue;
    }
    if (ch === ";" && !inQuotes) {
      sections.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  sections.push(current);
  return sections;
}

function stripQuotedLiterals(section: string): string {
  let out = "";
  let inQuotes = false;
  for (let i = 0; i < section.length; i++) {
    const ch = section[i]!;
    if (ch === "\\" && !inQuotes && i + 1 < section.length) {
      i++;
      continue;
    }
    if (ch === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes) out += ch;
  }
  return out;
}

function isDateTimeFormat(section: string): boolean {
  const unquoted = stripQuotedLiterals(section);
  return (
    /(?:am\/pm|a\/p|[ymdh]|s)/i.test(unquoted) && !/[#0]/.test(unquoted.replace(/\.[0]+/g, ""))
  );
}

type DateToken =
  | { readonly kind: "literal"; readonly text: string }
  | { readonly kind: "token"; readonly raw: string; readonly lower: string };

function parseIsoDateTimeSerial(input: string, origin: number): Option.Option<number> {
  const trimmed = input.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?$/.exec(
    trimmed,
  );
  if (!match) return Option.none();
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

function tokenizeDateFormat(section: string): DateToken[] {
  const tokens: DateToken[] = [];
  let i = 0;
  while (i < section.length) {
    const ch = section[i]!;
    if (ch === '"') {
      const end = section.indexOf('"', i + 1);
      if (end === -1) {
        tokens.push({ kind: "literal", text: section.slice(i + 1) });
        break;
      }
      tokens.push({ kind: "literal", text: section.slice(i + 1, end) });
      i = end + 1;
      continue;
    }
    if (ch === "\\" && i + 1 < section.length) {
      tokens.push({ kind: "literal", text: section[i + 1]! });
      i += 2;
      continue;
    }
    const rest = section.slice(i);
    const elapsed = /^\[([hms])\1*\]/i.exec(rest);
    if (elapsed) {
      tokens.push({ kind: "token", raw: elapsed[0], lower: elapsed[0].toLowerCase() });
      i += elapsed[0].length;
      continue;
    }
    const ampm = /^(am\/pm|a\/p)/i.exec(rest);
    if (ampm) {
      tokens.push({ kind: "token", raw: ampm[1]!, lower: ampm[1]!.toLowerCase() });
      i += ampm[1]!.length;
      continue;
    }
    const run = /^([ymdhs])\1*/i.exec(rest);
    if (run) {
      tokens.push({ kind: "token", raw: run[0], lower: run[0].toLowerCase() });
      i += run[0].length;
      continue;
    }
    const fracSec = /^\.(0+)/.exec(rest);
    if (fracSec) {
      tokens.push({ kind: "token", raw: fracSec[0], lower: fracSec[0] });
      i += fracSec[0].length;
      continue;
    }
    tokens.push({ kind: "literal", text: ch });
    i++;
  }
  return tokens;
}

function formatDateSection(serial: number, section: string, origin: number): Scalar {
  if (serial < 0) return error("#VALUE!");
  const tokens = tokenizeDateFormat(section);
  const has12Hour = tokens.some(
    (t) => t.kind === "token" && (t.lower === "am/pm" || t.lower === "a/p"),
  );
  const dayPart = Math.floor(serial);
  const fracPart = serial - dayPart;
  const maxFracDigits = tokens.reduce((max, t) => {
    if (t.kind === "token" && t.lower.startsWith(".")) return Math.max(max, t.lower.length - 1);
    return max;
  }, 0);
  const scale = 10 ** maxFracDigits;
  let totalScaledSeconds = Math.round(fracPart * 86400 * scale);
  let carryDays = 0;
  if (totalScaledSeconds >= 86400 * scale) {
    carryDays = Math.floor(totalScaledSeconds / (86400 * scale));
    totalScaledSeconds %= 86400 * scale;
  }
  const totalWholeSeconds = Math.floor(totalScaledSeconds / scale);
  const subSecond = totalScaledSeconds % scale;
  const effectiveDays = dayPart + carryDays;
  const date = new Date(origin + effectiveDays * dayMilliseconds);
  if (!Number.isFinite(date.getTime())) return error("#VALUE!");
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const day = date.getUTCDate();
  const dow = date.getUTCDay();
  const hour24 = Math.floor(totalWholeSeconds / 3600) % 24;
  const minute = Math.floor(totalWholeSeconds / 60) % 60;
  const second = totalWholeSeconds % 60;
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  const isPm = hour24 >= 12;

  const tokenIndices: number[] = [];
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i]!.kind === "token") tokenIndices.push(i);
  }

  let output = "";
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.kind === "literal") {
      output += token.text;
      continue;
    }
    const lower = token.lower;
    if (lower.startsWith("[h")) {
      const totalHours = effectiveDays * 24 + hour24;
      const width = lower.length - 2;
      output += width >= 2 ? String(totalHours).padStart(width, "0") : String(totalHours);
    } else if (lower.startsWith("[m")) {
      const totalMinutes = (effectiveDays * 24 + hour24) * 60 + minute;
      const width = lower.length - 2;
      output += width >= 2 ? String(totalMinutes).padStart(width, "0") : String(totalMinutes);
    } else if (lower.startsWith("[s")) {
      const totalSeconds = effectiveDays * 86400 + totalWholeSeconds;
      const width = lower.length - 2;
      output += width >= 2 ? String(totalSeconds).padStart(width, "0") : String(totalSeconds);
    } else if (lower.startsWith("y")) {
      output +=
        lower.length <= 2 ? String(year % 100).padStart(2, "0") : String(year).padStart(4, "0");
    } else if (lower.startsWith("d")) {
      if (lower.length === 1) output += String(day);
      else if (lower.length === 2) output += String(day).padStart(2, "0");
      else if (lower.length === 3) output += dayShort[dow]!;
      else output += dayFull[dow]!;
    } else if (lower.startsWith("h")) {
      const h = has12Hour ? hour12 : hour24;
      output += lower.length >= 2 ? String(h).padStart(2, "0") : String(h);
    } else if (lower.startsWith("s")) {
      output += lower.length >= 2 ? String(second).padStart(2, "0") : String(second);
    } else if (lower.startsWith("m")) {
      const pos = tokenIndices.indexOf(i);
      const prevToken = pos > 0 ? tokens[tokenIndices[pos - 1]!] : undefined;
      const nextToken = pos + 1 < tokenIndices.length ? tokens[tokenIndices[pos + 1]!] : undefined;
      const isMinute =
        lower.length <= 2 &&
        ((prevToken?.kind === "token" &&
          (prevToken.lower.startsWith("h") || prevToken.lower.startsWith("[h"))) ||
          (nextToken?.kind === "token" &&
            (nextToken.lower.startsWith("s") || nextToken.lower.startsWith("[s"))));
      if (isMinute) {
        output += lower.length >= 2 ? String(minute).padStart(2, "0") : String(minute);
      } else if (lower.length === 1) {
        output += String(month + 1);
      } else if (lower.length === 2) {
        output += String(month + 1).padStart(2, "0");
      } else if (lower.length === 3) {
        output += monthShort[month]!;
      } else if (lower.length === 5) {
        output += monthFull[month]![0]!;
      } else {
        output += monthFull[month]!;
      }
    } else if (lower === "am/pm") {
      const upper = token.raw[0] === "A";
      output += isPm ? (upper ? "PM" : "pm") : upper ? "AM" : "am";
    } else if (lower === "a/p") {
      const upper = token.raw[0] === "A";
      output += isPm ? (upper ? "P" : "p") : upper ? "A" : "a";
    } else if (lower.startsWith(".")) {
      const digits = lower.length - 1;
      const scaled = Math.floor(subSecond / 10 ** (maxFracDigits - digits));
      output += `.${String(scaled).padStart(digits, "0")}`;
    }
  }
  return text(output);
}

function formatNumericSection(value: number, section: string, includeMinus: boolean): string {
  const unquoted = stripQuotedLiterals(section);
  if (unquoted.trim().toLowerCase() === "general" || section === "") {
    const signed = includeMinus ? -Math.abs(value) : Math.abs(value);
    return String(signed === 0 ? 0 : signed);
  }

  let percentCount = 0;
  for (const ch of unquoted) if (ch === "%") percentCount++;
  let scaled = Math.abs(value) * 100 ** percentCount;

  // Locate numeric placeholder region (0, #, ?, ., ,)
  let firstPlaceholder = -1;
  let lastPlaceholder = -1;
  let inQuotes = false;
  for (let i = 0; i < section.length; i++) {
    const ch = section[i]!;
    if (ch === "\\" && !inQuotes && i + 1 < section.length) {
      i++;
      continue;
    }
    if (ch === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes && /[0#?.,]/.test(ch)) {
      if (firstPlaceholder === -1) firstPlaceholder = i;
      lastPlaceholder = i;
    }
  }

  const renderLiteral = (part: string): string => {
    let out = "";
    let quoted = false;
    for (let i = 0; i < part.length; i++) {
      const ch = part[i]!;
      if (ch === "\\" && !quoted && i + 1 < part.length) {
        out += part[i + 1]!;
        i++;
        continue;
      }
      if (ch === '"') {
        quoted = !quoted;
        continue;
      }
      out += ch;
    }
    return out;
  };

  if (firstPlaceholder === -1) {
    return (includeMinus ? "-" : "") + renderLiteral(section);
  }

  const prefix = renderLiteral(section.slice(0, firstPlaceholder));
  const core = section.slice(firstPlaceholder, lastPlaceholder + 1);
  const suffix = renderLiteral(section.slice(lastPlaceholder + 1));

  // Trailing commas in integer core scale by 1000 each
  const [rawIntCore = "", rawFracCore] = core.split(".");
  let trailingCommas = 0;
  let intCore = rawIntCore;
  while (intCore.endsWith(",")) {
    trailingCommas++;
    intCore = intCore.slice(0, -1);
  }
  if (trailingCommas > 0) scaled /= 1000 ** trailingCommas;

  const useCommas = intCore.includes(",");
  const minIntDigits = (intCore.match(/0/g) ?? []).length;
  const fracCore = rawFracCore ?? "";
  const totalFracDigits = (fracCore.match(/[0#?]/g) ?? []).length;
  const minFracDigits = (fracCore.match(/0/g) ?? []).length;

  const rounded = roundHalfAwayFromZero(scaled, totalFracDigits);
  const fixed = Math.abs(rounded).toFixed(totalFracDigits);
  let [intStr = "0", fracStr = ""] = fixed.split(".");

  if (intStr === "0" && minIntDigits === 0) {
    intStr = "";
  } else if (intStr.length < minIntDigits) {
    intStr = intStr.padStart(minIntDigits, "0");
  }
  if (useCommas && intStr.length > 0) intStr = addGrouping(intStr);

  if (rawFracCore !== undefined) {
    let trimmedFrac = fracStr;
    while (trimmedFrac.length > minFracDigits && trimmedFrac.endsWith("0")) {
      trimmedFrac = trimmedFrac.slice(0, -1);
    }
    fracStr = trimmedFrac;
  }

  const numberText =
    rawFracCore !== undefined && (fracStr.length > 0 || fracCore.includes("0"))
      ? `${intStr}.${fracStr}`
      : intStr;

  const sign = includeMinus && rounded !== 0 ? "-" : "";
  return `${sign}${prefix}${numberText}${suffix}`;
}

function evaluateTextFormat(rawValue: Scalar, formatText: string, options: DateOptions): Scalar {
  if (isError(rawValue)) return rawValue;
  const sections = splitFormatSections(formatText);

  if (rawValue._tag === "Text") {
    const parsed = toNumber(rawValue);
    if (isError(parsed)) {
      if (isDateTimeFormat(sections[0] ?? "")) {
        const originOption = resolveEpoch(options);
        if (Option.isSome(originOption)) {
          const isoSerial = parseIsoDateTimeSerial(rawValue.value, originOption.value);
          if (Option.isSome(isoSerial)) {
            return evaluateTextFormat(number(isoSerial.value), formatText, options);
          }
        }
      }
      if (sections.length >= 4) {
        return text(sections[3]!.replace(/@/g, rawValue.value));
      }
      return rawValue;
    }
    return evaluateTextFormat(parsed, formatText, options);
  }

  const numeric = toNumber(rawValue);
  if (isError(numeric)) return numeric;
  const value = numeric.value;

  let section: string;
  let includeMinus = false;
  if (value > 0) {
    section = sections[0] ?? "";
  } else if (value < 0) {
    if (sections.length >= 2) {
      section = sections[1]!;
    } else {
      section = sections[0] ?? "";
      includeMinus = true;
    }
  } else {
    section = sections.length >= 3 ? sections[2]! : (sections[0] ?? "");
  }

  if (isDateTimeFormat(section)) {
    const originOption = resolveEpoch(options);
    if (Option.isNone(originOption)) return error("#VALUE!");
    return formatDateSection(value, section, originOption.value);
  }

  return text(formatNumericSection(value, section, includeMinus));
}

export function evaluateMediumText(
  name: string,
  args: readonly Value[],
  options: DateOptions = {},
): Option.Option<Scalar> {
  return mediumTextNames.has(name)
    ? Option.some(dispatchMediumText(name, args, options))
    : Option.none();
}

function dispatchMediumText(name: string, args: readonly Value[], options: DateOptions): Scalar {
  switch (name) {
    case "CONCATENATE": {
      if (!args.length) return error("#VALUE!");
      let result = "";
      for (const arg of args) {
        const piece = toText(scalar(arg));
        if (isError(piece)) return piece;
        result += piece.value;
      }
      return text(result);
    }

    case "SEARCH": {
      if (args.length < 2 || args.length > 3) return error("#VALUE!");
      const findText = toText(scalar(args[0]!));
      const withinText = toText(scalar(args[1]!));
      const start = args[2] !== undefined ? toNumber(scalar(args[2])) : number(1);
      if (isError(findText)) return findText;
      if (isError(withinText)) return withinText;
      if (isError(start)) return start;
      const chars = Array.from(withinText.value);
      const startIdx = Math.trunc(start.value) - 1;
      if (startIdx < 0 || startIdx > chars.length) return error("#VALUE!");
      if (findText.value === "") return number(startIdx + 1);
      const slice = chars.slice(startIdx).join("");
      const regex = compileWildcardPattern(findText.value);
      const match = regex.exec(slice);
      if (!match) return error("#VALUE!");
      const codePointOffset = Array.from(slice.slice(0, match.index)).length;
      return number(startIdx + codePointOffset + 1);
    }

    case "CHAR": {
      if (args.length !== 1) return error("#VALUE!");
      const code = toNumber(scalar(args[0]!));
      if (isError(code)) return code;
      const n = Math.trunc(code.value);
      if (n < 1 || n > 255) return error("#VALUE!");
      return text(String.fromCharCode(n));
    }

    case "CODE": {
      if (args.length !== 1) return error("#VALUE!");
      const value = toText(scalar(args[0]!));
      if (isError(value)) return value;
      if (value.value.length === 0) return error("#VALUE!");
      return number(value.value.charCodeAt(0));
    }

    case "CLEAN": {
      if (args.length !== 1) return error("#VALUE!");
      const value = toText(scalar(args[0]!));
      if (isError(value)) return value;
      let cleaned = "";
      for (const ch of value.value) {
        if (ch.charCodeAt(0) >= 32) cleaned += ch;
      }
      return text(cleaned);
    }

    case "TEXT": {
      if (args.length !== 2) return error("#VALUE!");
      const rawValue = scalar(args[0]!);
      if (isError(rawValue)) return rawValue;
      const format = toText(scalar(args[1]!));
      if (isError(format)) return format;
      return evaluateTextFormat(rawValue, format.value, options);
    }

    case "DOLLAR": {
      if (args.length < 1 || args.length > 2) return error("#VALUE!");
      const value = toNumber(scalar(args[0]!));
      const decimals = args[1] !== undefined ? toNumber(scalar(args[1])) : number(2);
      if (isError(value)) return value;
      if (isError(decimals)) return decimals;
      const d = Math.trunc(decimals.value);
      const rounded = roundHalfAwayFromZero(value.value, d);
      const formatted = formatFixedNumber(Math.abs(rounded), d, true);
      return text(rounded < 0 ? `($${formatted})` : `$${formatted}`);
    }

    case "FIXED": {
      if (args.length < 1 || args.length > 3) return error("#VALUE!");
      const value = toNumber(scalar(args[0]!));
      const decimals = args[1] !== undefined ? toNumber(scalar(args[1])) : number(2);
      const noCommas = args[2] !== undefined ? toBoolean(scalar(args[2])) : bool(false);
      if (isError(value)) return value;
      if (isError(decimals)) return decimals;
      if (isError(noCommas)) return noCommas;
      return text(formatFixedNumber(value.value, Math.trunc(decimals.value), !noCommas.value));
    }

    case "UNICHAR": {
      if (args.length !== 1) return error("#VALUE!");
      const code = toNumber(scalar(args[0]!));
      if (isError(code)) return code;
      const n = Math.trunc(code.value);
      if (n < 1 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return error("#VALUE!");
      return text(String.fromCodePoint(n));
    }

    case "UNICODE": {
      if (args.length !== 1) return error("#VALUE!");
      const value = toText(scalar(args[0]!));
      if (isError(value)) return value;
      if (value.value.length === 0) return error("#VALUE!");
      return number(value.value.codePointAt(0)!);
    }

    case "NUMBERVALUE": {
      if (args.length < 1 || args.length > 3) return error("#VALUE!");
      const first = scalar(args[0]!);
      if (isError(first)) return first;
      if (first._tag === "Blank") return number(0);
      if (first._tag === "Number") return first;
      const rawText = toText(first);
      if (isError(rawText)) return rawText;
      const decArg = args[1] !== undefined ? toText(scalar(args[1])) : text(".");
      if (isError(decArg)) return decArg;
      const grpArg = args[2] !== undefined ? toText(scalar(args[2])) : text(",");
      if (isError(grpArg)) return grpArg;
      if (decArg.value.length === 0 || grpArg.value.length === 0) return error("#VALUE!");
      const decSep = decArg.value[0]!;
      const grpSep = grpArg.value[0]!;
      if (decSep === grpSep) return error("#VALUE!");

      let cleaned = rawText.value.replace(/[\s\u00A0]/g, "");
      if (cleaned === "") return number(0);

      let percentCount = 0;
      while (cleaned.endsWith("%")) {
        percentCount++;
        cleaned = cleaned.slice(0, -1);
      }
      if (cleaned === "") return error("#VALUE!");

      const parts = cleaned.split(decSep);
      if (parts.length > 2) return error("#VALUE!");
      const intPart = parts[0]!.split(grpSep).join("");
      const fracPart = parts[1];
      if (fracPart?.includes(grpSep)) return error("#VALUE!");

      const normalized = fracPart !== undefined ? `${intPart}.${fracPart}` : intPart;
      if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(normalized)) {
        return error("#VALUE!");
      }
      const parsed = Number(normalized);
      if (!Number.isFinite(parsed)) return error("#VALUE!");
      return number(parsed / 100 ** percentCount);
    }

    default:
      return error("#NAME?");
  }
}
