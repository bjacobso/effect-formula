import { Effect, Option } from "effect";
import { describe, expect, it } from "vitest";
import { type CriterionOptions, matchesCriterion } from "../src/Criterion.js";
import { spreadsheet } from "../src/index.js";
import { smallDatabase } from "../src/SmallDatabase.js";
import { blank, bool, error, number, range, type Scalar, text } from "../src/Value.js";

describe("ODF 1.4 §4.11.11 syntax.criteria — comparison operators & scalar edge cases", () => {
  const cases: readonly [string, Scalar, Scalar, boolean][] = [
    // Direct scalar criteria
    ["number equals same number", number(42), number(42), true],
    ["negative zero equals positive zero", number(-0), number(0), true],
    ["number does not match numeric text", text("42"), number(42), false],
    ["number does not match boolean", bool(true), number(1), false],
    ["boolean TRUE matches TRUE", bool(true), bool(true), true],
    ["boolean FALSE matches FALSE", bool(false), bool(false), true],
    ["boolean FALSE does not match 0", number(0), bool(false), false],
    ["boolean TRUE does not match text TRUE", text("TRUE"), bool(true), false],
    ["blank criterion acts as numeric 0", number(0), blank, true],
    ["blank criterion does not match blank cell", blank, blank, false],
    ["blank criterion does not match empty text", text(""), blank, false],

    // Error cells & criteria
    ["error cell never matches =", error("#VALUE!"), text("=1"), false],
    ["error cell never matches <>", error("#DIV/0!"), text("<>1"), false],
    ["error cell never matches empty <>", error("#REF!"), text("<>"), false],
    ["error cell never matches empty string", error("#N/A"), text(""), false],
    ["error criterion never matches number", number(0), error("#NUM!"), false],
    ["error criterion never matches error", error("#N/A"), error("#N/A"), false],

    // Empty string vs blank vs operator-only
    ["empty string matches blank", blank, text(""), true],
    ["empty string matches empty text", text(""), text(""), true],
    ["empty string does not match whitespace", text(" "), text(""), false],
    ["empty string does not match 0", number(0), text(""), false],
    ["= matches blank", blank, text("="), true],
    ["= does not match empty text", text(""), text("="), false],
    ["= does not match 0", number(0), text("="), false],
    ["<> does not match blank", blank, text("<>"), false],
    ["<> matches empty text", text(""), text("<>"), true],
    ["<> matches 0", number(0), text("<>"), true],
    ["<> matches false", bool(false), text("<>"), true],
    ["< with empty RHS matches nothing", number(-1), text("<"), false],
    ["<= with empty RHS matches nothing", text(""), text("<="), false],
    ["> with empty RHS matches nothing", text("z"), text(">"), false],
    [">= with empty RHS matches nothing", blank, text(">="), false],

    // Numeric comparisons
    ["=5 matches 5", number(5), text("=5"), true],
    ["= 5.0  with spaces matches 5", number(5), text("= 5.0 "), true],
    ["=1e3 matches 1000", number(1000), text("=1e3"), true],
    ["<>5 matches 4", number(4), text("<>5"), true],
    ["<>5 does not match 5", number(5), text("<>5"), false],
    ["<>5 matches blank", blank, text("<>5"), true],
    ["<>5 matches text '5'", text("5"), text("<>5"), true],
    ["<>5 matches boolean true", bool(true), text("<>5"), true],
    ["<5 matches 4.99", number(4.99), text("<5"), true],
    ["<5 does not match 5", number(5), text("<5"), false],
    ["<=5 matches 5", number(5), text("<=5"), true],
    [">5 matches 5.01", number(5.01), text(">5"), true],
    [">=5 matches 5", number(5), text(">=5"), true],
    ["<5 does not match blank", blank, text("<5"), false],
    ["<5 does not match text '1'", text("1"), text("<5"), false],
    [">0 does not match boolean true", bool(true), text(">0"), false],

    // Boolean comparisons
    ["=TRUE matches true", bool(true), text("=TRUE"), true],
    ["=false matches false", bool(false), text("=false"), true],
    ["= false  with spaces matches false", bool(false), text("= false "), true],
    ["<>FALSE matches true", bool(true), text("<>FALSE"), true],
    ["<>FALSE matches blank", blank, text("<>FALSE"), true],
    ["<>FALSE matches 0", number(0), text("<>FALSE"), true],
    ["<>FALSE does not match false", bool(false), text("<>FALSE"), false],
    [">FALSE matches true", bool(true), text(">FALSE"), true],
    ["<TRUE matches false", bool(false), text("<TRUE"), true],
    [">=TRUE matches true", bool(true), text(">=TRUE"), true],
    ["<=FALSE matches false", bool(false), text("<=FALSE"), true],
    ["=TRUE does not match text 'TRUE'", text("TRUE"), text("=TRUE"), false],

    // Text comparisons & escaped leading comparators
    ["default exact is case-insensitive", text("Hello"), text("hello"), true],
    ["default exact is whole-cell", text("Hello World"), text("hello"), false],
    ["default exact treats * literally", text("a*b"), text("a*b"), true],
    ["default exact does not expand *", text("axxb"), text("a*b"), false],
    ["default exact treats ? literally", text("a?b"), text("a?b"), true],
    ["default exact does not expand ?", text("axb"), text("a?b"), false],
    ["escaped leading = via ==", text("=foo"), text("==foo"), true],
    ["escaped leading <> via =<>", text("<>foo"), text("=<>foo"), true],
    ["escaped leading > via =>", text(">5"), text("=>5"), true],
    ["<> with literal =", text("="), text("<>="), false],
    ["<> with literal = matches other text", text("x"), text("<>="), true],
    ["text < comparison is case-insensitive by default", text("apple"), text("<BANANA"), true],
    ["text >= comparison", text("Cherry"), text(">=cherry"), true],
    ["text > does not match number", number(999), text(">a"), false],
    ["whitespace-only RHS stays text", text("  "), text("=  "), true],
    ["whitespace-only RHS does not match blank", blank, text("=  "), false],
  ];

  it.each(cases)("%s", (_label, cell, input, expected) => {
    expect(matchesCriterion(cell, input)).toBe(expected);
  });
});

describe("CriterionOptions — exact mode with caseSensitive and wholeCell", () => {
  it("supports caseSensitive: true for equality, inequality, and ordering", () => {
    const cs: CriterionOptions = { mode: "exact", caseSensitive: true };
    expect(matchesCriterion(text("Alpha"), text("Alpha"), cs)).toBe(true);
    expect(matchesCriterion(text("Alpha"), text("alpha"), cs)).toBe(false);
    expect(matchesCriterion(text("Alpha"), text("=alpha"), cs)).toBe(false);
    expect(matchesCriterion(text("Alpha"), text("<>alpha"), cs)).toBe(true);
    expect(matchesCriterion(text("Alpha"), text("<>Alpha"), cs)).toBe(false);
    // ASCII/UTF-16 ordering: 'B' (66) < 'a' (97), 'A' (65) < 'a' (97)
    expect(matchesCriterion(text("apple"), text("<BANANA"), cs)).toBe(false);
    expect(matchesCriterion(text("Apple"), text("<apple"), cs)).toBe(true);
    expect(matchesCriterion(text("apple"), text(">BANANA"), cs)).toBe(true);
  });

  it("supports wholeCell: false substring matching", () => {
    const sub: CriterionOptions = { mode: "exact", wholeCell: false };
    expect(matchesCriterion(text("Alphabet"), text("alpha"), sub)).toBe(true);
    expect(matchesCriterion(text("Alphabet"), text("phab"), sub)).toBe(true);
    expect(matchesCriterion(text("Alphabet"), text("bet"), sub)).toBe(true);
    expect(matchesCriterion(text("Alphabet"), text("gamma"), sub)).toBe(false);
    expect(matchesCriterion(text("Alphabet"), text("<>phab"), sub)).toBe(false);
    expect(matchesCriterion(text("Alphabet"), text("<>gamma"), sub)).toBe(true);
    // Empty string still only matches blank or empty text
    expect(matchesCriterion(text("Alphabet"), text(""), sub)).toBe(false);
    expect(matchesCriterion(text(""), text(""), sub)).toBe(true);
    expect(matchesCriterion(blank, text(""), sub)).toBe(true);
    // Non-text cells still do not match text substrings
    expect(matchesCriterion(number(123), text("12"), sub)).toBe(false);
  });

  it("combines caseSensitive: true and wholeCell: false", () => {
    const opts: CriterionOptions = { mode: "exact", caseSensitive: true, wholeCell: false };
    expect(matchesCriterion(text("Alphabet"), text("Alpha"), opts)).toBe(true);
    expect(matchesCriterion(text("Alphabet"), text("alpha"), opts)).toBe(false);
    expect(matchesCriterion(text("Alphabet"), text("<>alpha"), opts)).toBe(true);
    expect(matchesCriterion(text("Alphabet"), text("<>Alpha"), opts)).toBe(false);
  });
});

describe("ODF 1.4 §4.11.8 CriterionOptions — wildcard mode", () => {
  const wild: CriterionOptions = { mode: "wildcard" };

  it("matches * (zero or more characters) and ? (single character)", () => {
    expect(matchesCriterion(text("apple"), text("a*"), wild)).toBe(true);
    expect(matchesCriterion(text("a"), text("a*"), wild)).toBe(true);
    expect(matchesCriterion(text("pineapple"), text("*apple"), wild)).toBe(true);
    expect(matchesCriterion(text("pineapple"), text("*app*"), wild)).toBe(true);
    expect(matchesCriterion(text("Apple"), text("a*e"), wild)).toBe(true);
    expect(matchesCriterion(text(""), text("*"), wild)).toBe(true);
    expect(matchesCriterion(text("anything"), text("***"), wild)).toBe(true);
    expect(matchesCriterion(text("a\nb"), text("a*b"), wild)).toBe(true);

    expect(matchesCriterion(text("cat"), text("c?t"), wild)).toBe(true);
    expect(matchesCriterion(text("ct"), text("c?t"), wild)).toBe(false);
    expect(matchesCriterion(text("cart"), text("c?t"), wild)).toBe(false);
    expect(matchesCriterion(text("a\nb"), text("a?b"), wild)).toBe(true);
    expect(matchesCriterion(text("a😀b"), text("a?b"), wild)).toBe(true);
    expect(matchesCriterion(text(""), text("?"), wild)).toBe(false);
  });

  it("supports ~*, ~?, and ~~ escape sequences", () => {
    expect(matchesCriterion(text("a*b"), text("a~*b"), wild)).toBe(true);
    expect(matchesCriterion(text("axxb"), text("a~*b"), wild)).toBe(false);
    expect(matchesCriterion(text("a?b"), text("a~?b"), wild)).toBe(true);
    expect(matchesCriterion(text("axb"), text("a~?b"), wild)).toBe(false);
    expect(matchesCriterion(text("a~b"), text("a~~b"), wild)).toBe(true);
    expect(matchesCriterion(text("ab"), text("a~~b"), wild)).toBe(false);
    // Escaped tilde followed by wildcard
    expect(matchesCriterion(text("~hello"), text("~~*"), wild)).toBe(true);
    expect(matchesCriterion(text("~"), text("~~*"), wild)).toBe(true);
    expect(matchesCriterion(text("hello"), text("~~*"), wild)).toBe(false);
    // Escaped tilde followed by escaped asterisk
    expect(matchesCriterion(text("~*"), text("~~~*"), wild)).toBe(true);
    expect(matchesCriterion(text("~x"), text("~~~*"), wild)).toBe(false);
    // Trailing tilde or tilde before non-special char stays literal
    expect(matchesCriterion(text("foo~"), text("foo~"), wild)).toBe(true);
    expect(matchesCriterion(text("foo~a"), text("foo~a"), wild)).toBe(true);
  });

  it("treats regex metacharacters as literals in wildcard mode", () => {
    expect(matchesCriterion(text("a.b+c[1](x)^$"), text("a.b+c[1](x)^$"), wild)).toBe(true);
    expect(matchesCriterion(text("axb"), text("a.b"), wild)).toBe(false);
    expect(matchesCriterion(text("price ($5.00)"), text("price ($*.00)"), wild)).toBe(true);
    expect(matchesCriterion(text("a\\b"), text("a\\b"), wild)).toBe(true);
  });

  it("works with = and <> operators and non-text cells", () => {
    expect(matchesCriterion(text("apple"), text("=a*"), wild)).toBe(true);
    expect(matchesCriterion(text("apple"), text("<>a*"), wild)).toBe(false);
    expect(matchesCriterion(text("banana"), text("<>a*"), wild)).toBe(true);
    expect(matchesCriterion(text(""), text("<>*"), wild)).toBe(false);
    // Blank, number, and boolean cells are not text: * does not match, <>* matches
    expect(matchesCriterion(blank, text("*"), wild)).toBe(false);
    expect(matchesCriterion(blank, text("<>*"), wild)).toBe(true);
    expect(matchesCriterion(number(123), text("1*"), wild)).toBe(false);
    expect(matchesCriterion(number(123), text("<>1*"), wild)).toBe(true);
    expect(matchesCriterion(bool(true), text("T*"), wild)).toBe(false);
    expect(matchesCriterion(bool(true), text("<>T*"), wild)).toBe(true);
    // Escaped leading = combined with wildcard
    expect(matchesCriterion(text("=abc"), text("==a*"), wild)).toBe(true);
  });

  it("respects caseSensitive and wholeCell in wildcard mode", () => {
    expect(
      matchesCriterion(text("Apple"), text("a*"), { mode: "wildcard", caseSensitive: true }),
    ).toBe(false);
    expect(
      matchesCriterion(text("Apple"), text("A*"), { mode: "wildcard", caseSensitive: true }),
    ).toBe(true);
    expect(
      matchesCriterion(text("xxabcyy"), text("a?c"), { mode: "wildcard", wholeCell: true }),
    ).toBe(false);
    expect(
      matchesCriterion(text("xxabcyy"), text("a?c"), { mode: "wildcard", wholeCell: false }),
    ).toBe(true);
    expect(
      matchesCriterion(text("xxABCyy"), text("a?c"), {
        mode: "wildcard",
        wholeCell: false,
        caseSensitive: true,
      }),
    ).toBe(false);
  });

  it("does not expand wildcards for ordering operators (<, <=, >, >=)", () => {
    expect(matchesCriterion(text("abc"), text("<b*"), wild)).toBe(true);
    expect(matchesCriterion(text("b*"), text(">=b*"), wild)).toBe(true);
    expect(matchesCriterion(text("ba"), text(">=b*"), wild)).toBe(true);
  });
});

describe("ODF 1.4 §4.11.8 CriterionOptions — regex mode", () => {
  const re: CriterionOptions = { mode: "regex" };

  it("matches full cell by default (wholeCell: true) and case-insensitively", () => {
    expect(matchesCriterion(text("abc123"), text("[a-z]+\\d+"), re)).toBe(true);
    expect(matchesCriterion(text("ABC123"), text("[a-z]+\\d+"), re)).toBe(true);
    expect(matchesCriterion(text("xxabc123yy"), text("[a-z]+\\d+"), re)).toBe(false);
    // Alternation is properly grouped when whole-cell anchored
    expect(matchesCriterion(text("foo"), text("foo|bar"), re)).toBe(true);
    expect(matchesCriterion(text("bar"), text("foo|bar"), re)).toBe(true);
    expect(matchesCriterion(text("foobar"), text("foo|bar"), re)).toBe(false);
    expect(matchesCriterion(text("xbar"), text("foo|bar"), re)).toBe(false);
    // Backreferences work inside non-capturing whole-cell wrapper
    expect(matchesCriterion(text("aa"), text("(a)\\1"), re)).toBe(true);
    expect(matchesCriterion(text("ab"), text("(a)\\1"), re)).toBe(false);
    // Empty text matches .*
    expect(matchesCriterion(text(""), text(".*"), re)).toBe(true);
    // Blank and numbers do not match .*
    expect(matchesCriterion(blank, text(".*"), re)).toBe(false);
    expect(matchesCriterion(number(42), text("\\d+"), re)).toBe(false);
  });

  it("supports = and <> operators in regex mode", () => {
    expect(matchesCriterion(text("item-42"), text("=item-\\d+"), re)).toBe(true);
    expect(matchesCriterion(text("item-42"), text("<>item-\\d+"), re)).toBe(false);
    expect(matchesCriterion(text("item-xx"), text("<>item-\\d+"), re)).toBe(true);
    expect(matchesCriterion(blank, text("<>item-\\d+"), re)).toBe(true);
    expect(matchesCriterion(number(42), text("<>item-\\d+"), re)).toBe(true);
  });

  it("respects caseSensitive and wholeCell in regex mode", () => {
    expect(
      matchesCriterion(text("ABC123"), text("[a-z]+\\d+"), { mode: "regex", caseSensitive: true }),
    ).toBe(false);
    expect(
      matchesCriterion(text("abc123"), text("[a-z]+\\d+"), { mode: "regex", caseSensitive: true }),
    ).toBe(true);
    expect(
      matchesCriterion(text("xxabc123yy"), text("[a-z]+\\d+"), { mode: "regex", wholeCell: false }),
    ).toBe(true);
    expect(
      matchesCriterion(text("xxABC123yy"), text("[a-z]+\\d+"), {
        mode: "regex",
        wholeCell: false,
        caseSensitive: true,
      }),
    ).toBe(false);
    expect(
      matchesCriterion(text("xxabc123yy"), text("<>\\d+"), { mode: "regex", wholeCell: false }),
    ).toBe(false);
  });

  it("catches invalid regexes cleanly without throwing and returns false", () => {
    const invalidPatterns = ["[unclosed", "(abc", "a)(b", "*invalid", "\\", "(?P<bad>x)"];
    for (const pattern of invalidPatterns) {
      expect(() => matchesCriterion(text("abc"), text(pattern), re)).not.toThrow();
      expect(matchesCriterion(text("abc"), text(pattern), re)).toBe(false);
      expect(matchesCriterion(text("abc"), text(`=${pattern}`), re)).toBe(false);
      expect(matchesCriterion(text("abc"), text(`<>${pattern}`), re)).toBe(false);
      expect(matchesCriterion(blank, text(`<>${pattern}`), re)).toBe(false);
      expect(matchesCriterion(number(1), text(`<>${pattern}`), re)).toBe(false);
    }
  });
});

describe("SmallDatabase — threading CriterionOptions", () => {
  const db = range([
    [text("Name"), text("Score")],
    [text("Alice"), number(10)],
    [text("alice"), number(20)],
    [text("Alicia"), number(30)],
    [text("Bob"), number(40)],
    [text("a*b"), number(50)],
  ]);

  it("preserves exact, case-insensitive, whole-cell defaults when options are omitted", () => {
    const crit = range([[text("Name")], [text("alice")]]);
    expect(smallDatabase("DSUM", [db, text("Score"), crit])).toEqual(Option.some(number(30)));
    expect(smallDatabase("DCOUNT", [db, text("Score"), crit])).toEqual(Option.some(number(2)));

    const starCrit = range([[text("Name")], [text("a*b")]]);
    expect(smallDatabase("DSUM", [db, text("Score"), starCrit])).toEqual(Option.some(number(50)));
  });

  it("threads wildcard mode through database functions", () => {
    const crit = range([[text("Name")], [text("ali*")]]);
    expect(smallDatabase("DSUM", [db, text("Score"), crit], { mode: "wildcard" })).toEqual(
      Option.some(number(60)),
    );
    expect(smallDatabase("DCOUNT", [db, text("Score"), crit], { mode: "wildcard" })).toEqual(
      Option.some(number(3)),
    );

    // Escaped literal asterisk in wildcard mode
    const escapedCrit = range([[text("Name")], [text("a~*b")]]);
    expect(smallDatabase("DSUM", [db, text("Score"), escapedCrit], { mode: "wildcard" })).toEqual(
      Option.some(number(50)),
    );
  });

  it("threads regex mode through database functions", () => {
    const crit = range([[text("Name")], [text("ali(ce|cia)")]]);
    expect(smallDatabase("DSUM", [db, text("Score"), crit], { mode: "regex" })).toEqual(
      Option.some(number(60)),
    );

    // Invalid regex matches 0 rows cleanly (DSUM -> 0, DGET -> #VALUE!)
    const badCrit = range([[text("Name")], [text("[bad")]]);
    expect(smallDatabase("DSUM", [db, text("Score"), badCrit], { mode: "regex" })).toEqual(
      Option.some(number(0)),
    );
    expect(smallDatabase("DGET", [db, text("Score"), badCrit], { mode: "regex" })).toEqual(
      Option.some(error("#VALUE!")),
    );
  });

  it("threads caseSensitive and wholeCell through database functions", () => {
    const crit = range([[text("Name")], [text("Alice")]]);
    expect(smallDatabase("DSUM", [db, text("Score"), crit], { caseSensitive: true })).toEqual(
      Option.some(number(10)),
    );
    expect(smallDatabase("DGET", [db, text("Score"), crit], { caseSensitive: true })).toEqual(
      Option.some(number(10)),
    );

    const subCrit = range([[text("Name")], [text("lic")]]);
    expect(smallDatabase("DSUM", [db, text("Score"), subCrit], { wholeCell: false })).toEqual(
      Option.some(number(60)),
    );
    expect(
      smallDatabase("DSUM", [db, text("Score"), subCrit], {
        wholeCell: false,
        caseSensitive: true,
      }),
    ).toEqual(Option.some(number(60)));
  });

  it("supports blank criterion cells as unconstrained with custom CriterionOptions", () => {
    const multiCrit = range([
      [text("Name"), text("Score")],
      [text("ali*"), blank],
      [blank, text(">=40")],
    ]);
    // Matches Alice(10), alice(20), Alicia(30) via row 1, plus Bob(40) and a*b(50) via row 2
    expect(smallDatabase("DSUM", [db, text("Score"), multiCrit], { mode: "wildcard" })).toEqual(
      Option.some(number(150)),
    );
  });

  it("wires EvalOptions.criteria into COUNTIF, SUMIF, AVERAGEIF, and DSUM", async () => {
    const wildSheet = await Effect.runPromise(spreadsheet({ criteria: { mode: "wildcard" } }));
    await Effect.runPromise(
      wildSheet.set({
        A1: text("Name"),
        B1: text("Score"),
        A2: text("Alice"),
        B2: number(10),
        A3: text("Alicia"),
        B3: number(30),
        A4: text("Bob"),
        B4: number(40),
        D1: text("Name"),
        D2: text("Ali*"),
        E1: { formula: '=COUNTIF(A2:A4; "ali*")' },
        E2: { formula: '=SUMIF(A2:A4; "ali*"; B2:B4)' },
        E3: { formula: '=AVERAGEIF(A2:A4; "ali*"; B2:B4)' },
        E4: { formula: '=DSUM(A1:B4; "Score"; D1:D2)' },
      }),
    );
    expect(await Effect.runPromise(wildSheet.get("E1"))).toEqual(number(2));
    expect(await Effect.runPromise(wildSheet.get("E2"))).toEqual(number(40));
    expect(await Effect.runPromise(wildSheet.get("E3"))).toEqual(number(20));
    expect(await Effect.runPromise(wildSheet.get("E4"))).toEqual(number(40));

    const regexSheet = await Effect.runPromise(
      spreadsheet({ criteria: { mode: "regex", caseSensitive: true } }),
    );
    await Effect.runPromise(
      regexSheet.set({
        A1: text("Alice"),
        A2: text("alice"),
        A3: text("Alicia"),
        B1: { formula: '=COUNTIF(A1:A3; "Ali.*")' },
      }),
    );
    expect(await Effect.runPromise(regexSheet.get("B1"))).toEqual(number(2));
  });
});
