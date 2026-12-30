/** The place itself, or the one before it when the place lies inside a character of two code units. */
export function wholeCut(text: string, at: number): number {
  const divides = (text.charCodeAt(at - 1) & 0xfc00) === 0xd800 && (text.charCodeAt(at) & 0xfc00) === 0xdc00;
  return divides ? at - 1 : at;
}
/** The first `most` code units of a text, without half a character at the end. */
export const clip = (text: string, most: number) => text.slice(0, wholeCut(text, Math.min(most, text.length)));

/**
 * White space counts as one space, and a soft hyphen as nothing. Normalizing a long run of combining marks takes
 * quadratic time, so a joiner breaks each run after 30, as Unicode's stream-safe text format does (UAX #15). No
 * language has such runs.
 */
export const normalize = (text: string) =>
  text
    .replace(/\p{M}{30}(?=\p{M})/gu, "$&\u034f")
    .normalize("NFC")
    .replaceAll("\u00ad", "")
    .replace(/\s+/g, " ")
    .trim();

// The parts of the rule below, as patterns: a letter, a digit, and either.
// A script without spaces between words names no place where a word begins, so its letters are in `U`, not in `L`.
const U = `[${["Han", "Hiragana", "Katakana", "Bopomofo", "Thai", "Lao", "Khmer", "Myanmar"]
  .map((script) => `\\p{Script_Extensions=${script}}`)
  .join("")}]`;
// The invisible characters here can stand inside a word.
const L = `[[\\p{L}\\p{M}\\u200b-\\u200d\\u2060]--${U}]`;
const D = "[\\p{N}〇零一二两兩三四五六七八九十百千万萬亿億兆]";
const C = `(?:${L}|${D})`;
const hyphen = "[\\-\\u2010\\u2011]";
const dash = "[\\-\\u2010-\\u2013]";
const sign = "[\\-\\u2010-\\u2013\\u2212+±]";

// Where the text itself has a gap: white space, a dash between clauses, an ellipsis, a table line, or the punctuation
// of a script without spaces.
const gap = "(?:[\\s—…\\|。、，；：！？（）「」『』【】〔〕]|--|\\.\\.\\.)";
// What can stand between a gap and a passage. Eight are enough, and keep the time for each cut constant.
const opening = "[\\(\\[\\{\"'“”„‘’‚«»‹›¿¡•*]{0,8}";
const closing =
  "[.,;:!?\\)\\]\\}\"'“”‘’«»‹›*†‡™®©]{0,8}(?:\\[(?:[^\\]\\s]{1,8}|\\d{1,3}(?:, ?\\d{1,3}){1,5})\\]){0,4}[.,;:!?\\)\"'”’]{0,3}";
// The number of a footnote has one or two digits and follows a word of four letters or more that does not end in a
// capital: "guilty2", but not "km2", "Web3", "COVID19" or "Office365".
const note = `${D}{1,3}[.,;:!?\\)"'”’]{0,3}(?:$|${gap})`;
const noted = `(?<=${L}{4})(?<!\\p{Lu})(?!${D}{3})`;
// After punctuation two letters are enough, "of it.3", but "No.3" is one number.
const sentence = `(?<=${L}{2})(?<!\\p{Lu}|[Nn][or])`;

/**
 * The rule for a quotation: each of its two ends is a cut in the page's text. A cut is allowed only at a gap in the
 * text, where nothing but opening punctuation stands between the gap and the passage, or nothing but closing
 * punctuation and the mark of a footnote between the passage and the gap. So whatever touches belongs together:
 * "O'Connor", "non–GAAP", "$3–$5", "10%", "12(b)(6)", "F.3d". Only the page's text around the cut counts, so a cut is
 * judged in constant time.
 */
const starts = [
  `(?<=(?:^|${gap}|${U})${opening})`,
  `(?=${U}|[—…])`,
  // A raised number before a word with a capital is a footnote's, but not before a single letter: "¹⁴C".
  `(?<=(?:^|${gap})${opening}[¹²³⁰⁴-⁹]{1,3})(?=\\p{Lu}\\p{Ll})`,
];
const ends = [
  `(?=${closing}(?:$|${gap}|${U}))`,
  `(?<=${U}|[—…])`,
  `${noted}(?=${note})`,
  `${sentence}(?=[.,;:!?\\)"'”’]{1,3}${note})`,
  `(?<=${L}{2}(?<![Nn][or])[.,;:!?\\)"'”’]{1,3})(?=[.,;:!?\\)"'”’]{0,3}${note})`,
];

// What belongs together although punctuation or a space stands in it. No cut may divide a sequence between its parts.
const amount = `(?:[A-Z]{0,3}\\p{Sc} ?|[A-Z]{3} )?[.,]?`;
const undivided = [
  // Digits, also those of a script without spaces, and a separator inside a number, a time or a date: "1.5", "12:30".
  [D, D],
  [D, "[.,:\\/⁄·٫٬．，]", D],
  // A space that groups thousands: "1 500".
  [`(?<!${D})${D}{1,3}`, " ", `${D}{3}(?!${D})`],
  // A space before a fraction, and a range or a case number with a longer dash: "3 1/2", "3 ½", "10% – 15%", "19—1392".
  [D, " ", `(?:${D}{1,3}[\\/⁄]${D}|[¼-¾⅐-⅞])`],
  [`${D}(?: ?[%‰‱])?`, " ?[\\-\\u2010-\\u2014±] ?", amount, D],
  // A subsection after a space, or in square brackets: "§ 501(c) (3)", "3211[a][7]". After a word, those are a footnote.
  [`(?:${D}|\\))`, " ", "\\([a-z\\d]{1,3}\\)"],
  [D, "\\["],
  [`${D}(?:\\[[^\\]\\s]{1,8}\\]){1,8}`, "\\["],
  // A space at a currency sign or a percent sign: "€ 3", "5 €", "5 %".
  ["\\p{Sc}", " ", `${sign}?[.,]?`, D],
  [D, " ", `\\p{Sc}(?! ?[.,]?${D})`],
  [D, " ", "[%‰‱]"],
  // A sign before a currency code or a space: "-USD 5", "- $5". An opening parenthesis can be one, because accounts
  // write a loss as "($5)" or "( 5.2% )".
  [`(?<![${L}${D}])${sign}[A-Z]{3}`, " ", "[.,]?", D],
  [`(?<![${L}${D}])[\\-\\u2212+±]`, " ", amount, D],
  ["\\(", " ?", amount, D],
  // A word or a number that a line end divides at its hyphen: "exam- ple".
  [C, dash, " ", C],
];

const cuts = undivided.flatMap((parts) =>
  parts.slice(1).map((_, at) => `(?<=${parts.slice(0, at + 1).join("")})(?=${parts.slice(at + 1).join("")})`),
);
// Every pattern is built from the constants above. None comes from a page or a caller.
const allowing = (places: string[]) =>
  // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
  new RegExp(`(?!${cuts.join("|")})(?:${places.join("|")})`, "vy");
const [allowsStart, allowsEnd] = [allowing(starts), allowing(ends)];

function isAllowed(allowsAt: RegExp, page: string, cut: number): boolean {
  allowsAt.lastIndex = cut;
  return wholeCut(page, cut) === cut && allowsAt.test(page);
}
const isWhole = (page: string, start: number, end: number) =>
  isAllowed(allowsStart, page, start) && isAllowed(allowsEnd, page, end);

/** The first place of a text that `accept` takes, or -1. It takes linear time (Knuth, Morris and Pratt). */
function search(page: string, wanted: string, accept: (start: number, end: number) => boolean): number {
  // For each beginning of the wanted text, the length of the longest shorter beginning that it also ends with.
  const shorter = new Uint32Array(wanted.length);
  for (let at = 1, held = 0; at < wanted.length; at++) {
    while (held && wanted[at] !== wanted[held]) held = shorter[held - 1];
    if (wanted[at] === wanted[held]) held++;
    shorter[at] = held;
  }
  for (let at = 0, held = 0; at < page.length; at++) {
    while (held && page[at] !== wanted[held]) held = shorter[held - 1];
    if (page[at] === wanted[held]) held++;
    if (held < wanted.length) continue;
    if (accept(at + 1 - held, at + 1)) return at + 1 - held;
    held = shorter[held - 1];
  }
  return -1;
}

/** The same text with one form for each quotation mark, apostrophe and hyphen. Every place in it stays the same. */
const plainMarks = (text: string) =>
  text
    .replace(/[\u2018-\u201b]/g, "'")
    .replace(/[\u201c-\u201f]/g, '"')
    .replace(/[\u2010\u2011]/g, "-");

// The letters beside a hyphen, twenty at most, tell which word it stands in.
const dividedWord = (gap: string) =>
  // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
  new RegExp(`(?<=(${L}{1,20}))(${hyphen})${gap}(?=(${L}{1,20}))`, "gv");
const hyphened = dividedWord("");
const lineEnd = dividedWord(" ");

/** A PDF's text with the words joined that a line end divides. A hyphen stays where the quotation has it. */
function joinLines(page: string, quote: string): { text: string; original: (at: number) => number } {
  const kept = new Set([...quote.matchAll(hyphened)].map(([, before, , after]) => `${before}-${after}`));
  const dropped: { at: number; length: number }[] = [];
  let total = 0;
  const text = page.replace(lineEnd, (gap, before: string, mark: string, after: string, at: number) => {
    const rest = kept.has(`${before}-${after}`) ? mark : "";
    const length = gap.length - rest.length;
    dropped.push({ at: at + rest.length - total, length });
    total += length;
    return rest;
  });
  return { text, original: (at) => dropped.reduce((place, gap) => (gap.at < at ? place + gap.length : place), at) };
}

// A soft hyphen shows at a line end only, where it divides a word.
const prepare = (value: string) => normalize(value.replace(/\u00ad(?=\s)/g, "-"));

/** Whether a text has the words of a quotation that `findPassage` refused, because an end divides or touches something. */
export function hasRefused(text: string, quotation: string, pdf: boolean): boolean {
  const [page, quote] = [prepare(text), prepare(quotation)];
  const readings = pdf ? [page, joinLines(page, quote).text] : [page];
  return readings.some((reading) => search(plainMarks(reading), plainMarks(quote), () => true) >= 0);
}

/**
 * Find a quotation whose two ends divide no word and no number. Look for the exact text first, then with one form for
 * each quotation mark and hyphen (`differs`), and in a PDF then with the words joined that a line end divides
 * (`joined`). `excerpt` is the page's own text at that place, with the text around it. Where the start or the end of
 * the page is missing, nobody knows how the text's first or last word goes on, so no match may touch that word.
 */
export function findPassage(
  text: string,
  quotation: string,
  { pdf = false, missing = {} }: { pdf?: boolean; missing?: { start?: boolean; end?: boolean } },
): { excerpt: string; joined: boolean; differs: boolean } | undefined {
  const [page, quote] = [prepare(text), prepare(quotation)];
  const find = (from: string, wanted: string) => {
    const first = missing.start ? `${from} `.indexOf(" ") : 0;
    const last = missing.end ? from.lastIndexOf(" ") : from.length;
    return search(from, wanted, (start, end) => start >= first && end <= last && isWhole(from, start, end));
  };
  const asItStands = { text: page, original: (at: number) => at };
  for (const joined of pdf ? [false, true] : [false]) {
    const reading = joined ? joinLines(page, quote) : asItStands;
    let start = find(reading.text, quote);
    const differs = start < 0;
    if (differs) start = find(plainMarks(reading.text), plainMarks(quote));
    if (start < 0) continue;
    const [first, last] = [reading.original(start), reading.original(start + quote.length)];
    const excerpt = page.slice(wholeCut(page, Math.max(0, first - 200)), wholeCut(page, last + 200));
    return { excerpt, joined, differs };
  }
}

/** One case for all letters, without moving any place: a letter whose lower case is longer stays as it is. */
const oneCase = (text: string) =>
  text
    .replace(/[A-Z]+|[\u0080-\u{10ffff}]/gu, (part) => {
      const lower = part.toLowerCase();
      return lower.length === part.length ? lower : part;
    })
    .replaceAll("ς", "σ");

/** Find text without matching case. Any white space matches any other. */
export function findText(text: string, wanted: string): { index: number; length: number } | undefined {
  const prepare = (value: string) => oneCase(value.replace(/\s+/g, " "));
  const literal = prepare(wanted);
  const start = search(prepare(text), literal, () => true);
  if (start < 0) return undefined;
  const original = (offset: number) => {
    let removed = 0;
    for (const run of text.matchAll(/\s{2,}/g)) {
      if (run.index - removed >= offset) break;
      removed += run[0].length - 1;
    }
    return offset + removed;
  };
  const index = original(start);
  return { index, length: original(start + literal.length) - index };
}
