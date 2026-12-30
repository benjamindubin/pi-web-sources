import assert from "node:assert/strict";
import { test } from "node:test";
import { findPassage, findText, hasRefused } from "../../lib/text.ts";

/** How a quotation is found: "exact", "differs", "joined", "joined differs", or "missing". */
function outcome(page, quote, options = {}) {
  const found = findPassage(page, quote, options);
  if (!found) return "missing";
  return [found.joined && "joined", found.differs && "differs"].filter(Boolean).join(" ") || "exact";
}

test("a cut around a quotation never lies inside a word or a number", () => {
  // Each page, the quotations that are found in it, and the ones that are not.
  const cases = [
    // Separators inside a number.
    [
      "The fine is $1.5 million.",
      ["The fine is $1.5 million", "$1.5"],
      ["The fine is $1.", "The fine is $1", "1.5 million", "5 million", ".5 million"],
    ],
    [
      "The fine is $1,500.",
      ["The fine is $1,500.", "$1,500"],
      ["1,500", "The fine is $1,", "The fine is $1", "500", ",500"],
    ],
    ["\u00a7 2.1 Appeal", ["\u00a7 2.1", "2.1 Appeal"], ["\u00a7 2.", "\u00a7 2", "1 Appeal"]],
    ["\u00a7 2. Appeal", ["\u00a7 2.", "\u00a7 2", "Appeal"], []],
    ["It passed by 1/2 at 12:30 today.", ["1/2 at 12:30", "today"], ["2 at", "It passed by 1", "at 12", "30 today"]],
    ["He served 5\u00bd years.", ["5\u00bd years"], ["He served 5", "\u00bd years"]],
    [
      "\u7f5a\u91d1\u306f\u4e09\u5341\u4e94\u4e07\u5186\u300215\u4e07\u5186\u3002",
      ["\u4e09\u5341\u4e94\u4e07\u5186", "15\u4e07\u5186"],
      ["\u4e94\u4e07\u5186", "5\u4e07\u5186", "\u300215"],
    ],
    // White space and apostrophes that group thousands.
    ["1\u202f500 persons", ["1 500 persons", "1\u202f500"], ["500 persons", "1"]],
    ["The award was 1 200 francs.", ["1 200 francs"], ["200 francs.", "The award was 1"]],
    ["CHF 1\u2019500 in total", ["CHF 1\u2019500", "1\u2019500 in total"], ["500 in total", "CHF 1", "CHF 1\u2019"]],
    ["In 2019 500 persons died.", ["500 persons died", "In 2019"], []],
    // Signs.
    ["\u00a3\u22125 million", ["\u00a3\u22125 million"], ["\u22125 million", "5 million"]],
    ["a loss of \u2212$5 here", ["\u2212$5 here"], ["$5 here", "5 here"]],
    ["at -7 degrees and .8 bar", ["-7 degrees", ".8 bar"], ["7 degrees", "8 bar"]],
    // A hyphen or a dash between numbers, as in a case number or a range.
    ["3\u20135 days, or 3-5 weeks", ["3\u20135 days", "3-5 weeks"], ["5 days", "5 weeks", "3"]],
    [
      "See No. 19-1392, and No. 19\u20131392.",
      ["No. 19-1392", "No. 19\u20131392"],
      ["See No. 19", "1392", "No. 19\u2013"],
    ],
    ["No. 19- 1392 was argued", ["No. 19- 1392"], ["No. 19", "1392 was argued"]],
    // What belongs to a number: a currency sign, a percent sign, and a sign before a currency code or a space.
    ["The fine was MX$5 million.", ["MX$5 million"], ["$5 million", "5 million"]],
    ["It paid $5 million, or \u20ac 3 million.", ["$5 million", "\u20ac 3 million"], ["5 million", "3 million"]],
    ["Revenue grew by 5% in Q4, and 7 % in May.", ["grew by 5%", "7 % in May"], ["Revenue grew by 5", "and 7"]],
    ["a loss of -USD 5 million", ["-USD 5 million"], ["USD 5 million"]],
    ["a change of \u2212 5 million", ["\u2212 5 million"], ["5 million"]],
    // Accounts write a loss in parentheses, so the opening one belongs to the number.
    ["Net income was ($5.2 million) in 2024.", ["($5.2 million)", "was ($5.2 million"], ["$5.2 million"]],
    ["The award was $3\u2013$5 million.", ["$3\u2013$5 million"], ["$5 million", "The award was $3"]],
    ["Revenue grew by 10%\u201315% in 2023.", ["grew by 10%\u201315%"], ["Revenue grew by 10%", "15% in 2023"]],
    [
      "Net income was \u2212US$5 million, not (US$6 million).",
      ["\u2212US$5 million"],
      ["US$5 million", "US$6 million"],
    ],
    [
      "It was $3 \u2013 $5 million, then 7\u20149.",
      ["$3 \u2013 $5 million", "7\u20149"],
      ["$5 million", "It was $3", "then 7"],
    ],
    [
      "The total was 5 \u20ac. In 2019 $3 1/2 million went.",
      ["was 5 \u20ac", "In 2019", "$3 1/2 million"],
      ["The total was 5", "In 2019 $3"],
    ],
    [
      "It was 10% \u2013 15% in 2024, for 3 \u00bd years.",
      ["10% \u2013 15% in 2024", "3 \u00bd years"],
      ["It was 10%", "15% in 2024", "for 3", "\u00bd years"],
    ],
    ["Change:\u2212 $5 million, or US$\u2212 6 million.", ["Change:\u2212 $5 million"], ["$5 million", "6 million"]],
    ["He wrote \u201c\u2212 $5 million\u201d there.", ["\u2212 $5 million"], ["$5 million"]],
    ["See CPLR 3101[d][1][i].", ["CPLR 3101[d][1][i]"], ["CPLR 3101[d][1]"]],
    ["\u00b9The motion is denied. \u00b2\u00b3It is so ordered.", ["The motion is denied.", "It is so ordered."], []],
    ["\u00b9\u2074C emissions fell.", ["\u00b9\u2074C emissions fell."], ["C emissions fell."]],
    ["CPLR 3211[a][7][ii][A] applies.", ["CPLR 3211[a][7][ii][A]"], ["CPLR 3211[a][7]", "CPLR 3211[a][7][ii]"]],
    ["Net change: - $5 million, or ( 5.2% ).", ["- $5 million", "( 5.2% )"], ["$5 million", "5.2%"]],
    // Citations and abbreviations.
    [
      "CPLR 3211[a][7] and 26 U.S.C. \u00a7 501(c) (3) apply.",
      ["CPLR 3211[a][7]", "\u00a7 501(c) (3) apply"],
      ["CPLR 3211", "CPLR 3211[a]", "26 U.S.C. \u00a7 501(c)"],
    ],
    ["See \u00a7 1983 (a)(1), and No.3 of it.4 Then", ["\u00a7 1983 (a)(1)", "of it."], ["See \u00a7 1983", "and No"]],
    ["See 124 F.3d 100, and Section B.2 there.", ["124 F.3d 100", "Section B.2"], ["124 F.", "124 F", "Section B"]],
    // Ordinary whole quotations.
    [
      "The court said: \u201cHe (the clerk) was \u2018guilty\u2019,\u201d but\u2026 he left\u2014at last.[12] Roe v. Wade, 410 U.S. 113 (1973), held so.*",
      [
        "He (the clerk) was \u2018guilty\u2019",
        "guilty",
        "the clerk",
        "he left",
        "at last.",
        "at last",
        "Roe v. Wade",
        "410 U.S. 113 (1973)",
        "held so",
        "but",
      ],
      ["court said: \u201cH", "lerk", "10 U.S."],
    ],
    [
      "Under 42 U.S.C. \u00a7 1983(a)(1), it",
      ["42 U.S.C. \u00a7 1983(a)(1)", "42 U.S.C."],
      ["42 U.S.", "42 U.S.C. \u00a7 1983", "\u00a7 1983(a)"],
    ],
    ["598 U.S. 471 (2023)", ["598 U.S. 471", "598 U.S.", "471 (2023)"], ["598 U."]],
    // A dash inside a compound, and one between two clauses.
    [
      "Reported non\u2013GAAP earnings rose \u2013 again.",
      ["non\u2013GAAP earnings rose", "earnings rose", "again."],
      ["GAAP earnings rose", "Reported non"],
    ],
    // Apostrophes and hyphens inside a word.
    [
      "O\u2019Connor was liable",
      ["O\u2019Connor was liable", "was liable"],
      ["Connor was liable", "\u2019Connor was", "O"],
    ],
    ["D'Angelo testified", ["D'Angelo testified"], ["Angelo testified"]],
    ["Ann-Marie signed", ["Ann-Marie signed", "signed"], ["Marie signed", "-Marie signed", "Ann", "Ann-"]],
    [
      "A finding of non-binding effect",
      ["A finding of non-binding", "non-binding effect"],
      ["binding", "A finding of non", "A finding of non-"],
    ],
    [
      "a non\u2011binding or non\u2010binding act",
      ["non\u2011binding", "non\u2010binding act"],
      ["binding", "binding act"],
    ],
    ["They can't appeal.", ["They can't", "appeal"], ["They can", "t appeal", "They can'"]],
    [
      "Rule 10b-5 and COVID-19 in a 5-year term",
      ["Rule 10b-5", "COVID-19 in"],
      ["Rule 10b", "5 and", "19 in", "in a 5", "year term"],
    ],
    ["Il cite l\u2019homme (\u00e9tat).", ["l\u2019homme", "\u00e9tat"], ["homme", "tat"]],
    // Marks beside white space or punctuation end a word.
    [
      "He said 'guilty' and \u2018liable\u2019. The dogs' owner--a clerk--left - at last.",
      ["guilty", "liable", "dogs", "The dogs'", "owner", "a clerk", "left", "at last"],
      [],
    ],
    // A footnote number after a word, or before the first one.
    ["He was guilty2 of it.3 Then", ["He was guilty", "He was guilty2", "of it.", "of it"], ["2 of it"]],
    [
      "1Password for Windows, Web3 and Office365.",
      ["1Password for Windows", "Web3"],
      ["Password for Windows", "Web", "Office"],
    ],
    [
      "It was so held\u00b2 on 5 km2 with B12, COVID19 and H2O.",
      ["so held", "5 km2"],
      ["on 5 km", "with B", "COVID", "and H", "O"],
    ],
    ["He paid 152 francs in 20193 or so.", ["152 francs"], ["He paid 15", "2 francs", "in 2019", "3 or so"]],
    ["He was guilty[2]. It held: \u201cThe rule applies.\u201d\u00b9 Then", ["He was guilty", "The rule applies."], []],
    ["He may appeal.[12, 13] The error was \u00b1 3 points.", ["He may appeal.", "\u00b1 3 points"], ["3 points"]],
    ["The contract was non\u00ad\nbinding.", [], ["binding."]],
    ["A pH of 7 \u00b1 0.5 was required.", ["A pH of 7 \u00b1 0.5"], ["A pH of 7", "0.5 was required"]],
    // Whole characters and scripts without spaces.
    ["Ma\u0301laga", ["M\u00e1laga"], ["Ma", "M", "laga"]],
    [
      "\u6cd5\u9662\u8ba4\u4e3a\u88ab\u544a\u6709\u7f6a\u5e76\u5224\u5904\u7f5a\u91d1\u3002",
      ["\u88ab\u544a\u6709\u7f6a"],
      [],
    ],
  ];
  for (const [page, found, missing] of cases) {
    for (const quote of found) assert.equal(outcome(page, quote), "exact", `"${quote}" in "${page}"`);
    for (const quote of missing) assert.equal(outcome(page, quote), "missing", `"${quote}" in "${page}"`);
  }
});

test("no part of a text cut at arbitrary places is found when a cut divides a word or a number", () => {
  // Every piece is one word or one number. What stands between two of them belongs to neither.
  const pieces =
    "a guilty O\u2019Connor D'Angelo non-binding non\u2011binding Ann-Marie can't \u00e9tat 5 15 2019 1,500 1.5 1\u202f500 1\u2019500 2.1 \u22125 -7 1/2 12:30 10b-5 5\u00bd 30km".split(
      " ",
    );
  const between = [" ", "  ", ", ", ". ", "\n", " \u2013 ", " (", ") ", "; ", "\u2014"];
  let seed = 7;
  const random = (below) => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed % below;
  };
  const collapse = (value) => value.replace(/\s+/g, " ").trim();
  let count = 0;
  for (let round = 0; round < 300; round++) {
    let page = "";
    // The places inside a piece, where no cut may lie.
    const inside = new Set();
    for (let i = 0; i < 8; i++) {
      const piece = pieces[random(pieces.length)];
      for (let at = 1; at < piece.length; at++) inside.add(page.length + at);
      page += piece + between[random(between.length)];
    }
    for (let i = 0; i < 60; i++) {
      const start = random(page.length);
      const quote = collapse(page.slice(start, start + 1 + random(page.length - start)));
      if (!quote || !findPassage(page, quote, {})) continue;
      count++;
      // The part can stand in the text more than once. One place without a divided piece is enough.
      const isWhole = [...page].some((_, from) => {
        if (inside.has(from) || /\s/.test(page[from])) return false;
        for (let end = from + 1; end <= page.length; end++) {
          if (!inside.has(end) && collapse(page.slice(from, end)) === quote) return true;
        }
        return false;
      });
      assert.ok(isWhole, `"${quote}" in "${page}"`);
    }
  }
  assert.ok(count > 1_000, `${count} parts were found`);
});

test("a refused passage is known to be in the text, also where a line end divides a word", () => {
  assert.equal(hasRefused("The fine was MX$5 million.", "$5 million", false), true);
  assert.equal(hasRefused("The appeals were unconstitu-\ntional.", "constitutional.", true), true);
  assert.equal(hasRefused("The appeals were unconstitu-\ntional.", "constitutional.", false), false);
  assert.equal(hasRefused("The fine was MX$5 million.", "$6 million", true), false);
});

test("a passage that touches a missing edge does not count", () => {
  const missing = { start: true, end: true };
  const page = "5 people died in the fire. The fine is $1.";
  assert.equal(findPassage(page, "people died in the fire.", { missing })?.excerpt, page);
  for (const quote of ["5 people died", "The fine is $1.", page])
    assert.equal(findPassage(page, quote, { missing }), undefined, quote);
});

test("other forms of quotation marks and hyphens match, and the result tells", () => {
  const page =
    "\u201cIt\u2019s over,\u201d said the same\u2011day clerk \u2010 at \u22125 \u2013 or 3\u20135 \u2014 degrees.";
  for (const [quote, expected] of [
    ["It\u2019s over", "exact"],
    ["It's over", "differs"],
    ['"It\u2019s over," said', "differs"],
    ["same-day clerk", "differs"],
    ["same\u2010day clerk", "differs"],
    ["day clerk", "missing"],
    // A dash and a minus sign are no hyphen.
    ["at -5", "missing"],
    ["3-5", "missing"],
    ["3\u20115", "missing"],
  ]) {
    assert.equal(outcome(page, quote), expected, quote);
  }
  assert.ok(
    findPassage(page, '"It\'s over," said', {}).excerpt.startsWith(
      "\u201cIt\u2019s over,\u201d said the same\u2011day",
    ),
  );
});

test("a PDF word that a line end divides matches as it stands, and joined", () => {
  const page = "a non\u2010\nbinding exam\u00ad\nple of a well-\nknown mother-\nin-\nlaw. It\u2019s noti-\nfied.";
  for (const [quote, expected] of [
    ["non\u2010\nbinding", "exact"],
    ["non\u2010binding", "joined"],
    ["non-binding", "joined differs"],
    ["non- binding", "differs"],
    ["nonbinding", "joined"],
    ["binding", "missing"],
    ["a non", "missing"],
    ["example of a well-known mother-in-law", "joined"],
    ["It's notified", "joined differs"],
    ["ple of", "missing"],
    ["exam ple", "missing"],
    ["law", "missing"],
  ]) {
    assert.equal(outcome(page, quote, { pdf: true }), expected, quote);
  }
  assert.match(findPassage(page, "well-known", { pdf: true }).excerpt, /exam- ple of a well- known mother- in- law\./);
});

test("a long run of one letter does not hold up a search", () => {
  const size = 64_000;
  const run = "a".repeat(size);
  const start = performance.now();
  assert.equal(outcome(run + run, run), "missing");
  assert.equal(outcome(run + run, `${run}b`, { pdf: true }), "missing");
  assert.equal(outcome(`${"a-\n".repeat(size)}b`, `${"a-".repeat(size)}c`, { pdf: true }), "missing");
  assert.equal(outcome("a ".repeat(size), `${"a ".repeat(size / 2)}b`, { pdf: true }), "missing");
  const took = performance.now() - start;
  assert.ok(took < 1_000, `${Math.round(took)} ms`);
});

test("saved text is searched for a wanted text of any length, in any case", () => {
  const search = (text, wanted) => {
    try {
      return findText(text, wanted);
    } catch (error) {
      return error.message;
    }
  };
  assert.equal(search("a".repeat(100_000), `${"a".repeat(50_000)}b`), undefined);
  assert.deepEqual(search(`x${"a".repeat(50_000)}B`, `${"A".repeat(50_000)}b`), { index: 1, length: 50_001 });
  // A letter whose lower case is longer does not move the place.
  assert.deepEqual(search("\u0130\u0130 \u00c9TAT  \u039f\u03a3 (a.b)", "\u00e9tat \u03bf\u03c2 (A.B)"), {
    index: 3,
    length: 14,
  });
  assert.equal(search("axb", "a.b"), undefined);
});

test("a long run of combining marks does not hold up the search", () => {
  const page = "\u0315".repeat(50_000) + "\u0300".repeat(50_000);
  const started = performance.now();
  assert.equal(findPassage(page, "absent", { pdf: true }), undefined);
  assert.equal(hasRefused(page, "absent", true), false);
  assert.ok(performance.now() - started < 2_000, `${performance.now() - started} ms`);
  assert.ok(findPassage("Ma\u0301laga is a city.", "M\u00e1laga", {}));
});
