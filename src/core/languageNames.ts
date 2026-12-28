const TWO_LETTER: Record<string, string> = {
  en: "English", es: "Spanish", fr: "French", de: "German", it: "Italian", pt: "Portuguese", nl: "Dutch", pl: "Polish",
  ru: "Russian", zh: "Chinese", ja: "Japanese", ko: "Korean", ar: "Arabic", tr: "Turkish", sv: "Swedish", da: "Danish",
  no: "Norwegian", fi: "Finnish", hu: "Hungarian", cs: "Czech", ro: "Romanian", he: "Hebrew", th: "Thai", vi: "Vietnamese",
  el: "Greek", bg: "Bulgarian", hr: "Croatian", sk: "Slovak", sl: "Slovenian", uk: "Ukrainian", id: "Indonesian", ms: "Malay",
  hi: "Hindi", ta: "Tamil", te: "Telugu", bn: "Bengali", fa: "Persian"
};
const THREE_LETTER: Record<string, string> = {
  eng: "English", spa: "Spanish", fre: "French", fra: "French", ger: "German", deu: "German", ita: "Italian", por: "Portuguese",
  dut: "Dutch", nld: "Dutch", pol: "Polish", rus: "Russian", chi: "Chinese", zho: "Chinese", jpn: "Japanese", kor: "Korean",
  ara: "Arabic", tur: "Turkish", swe: "Swedish", dan: "Danish", nor: "Norwegian", fin: "Finnish", hun: "Hungarian", cze: "Czech",
  ces: "Czech", rum: "Romanian", ron: "Romanian", heb: "Hebrew", tha: "Thai", vie: "Vietnamese", gre: "Greek", ell: "Greek",
  bul: "Bulgarian", hrv: "Croatian", slo: "Slovak", slk: "Slovak", slv: "Slovenian", ukr: "Ukrainian", ind: "Indonesian", may: "Malay",
  msa: "Malay", hin: "Hindi", tam: "Tamil", tel: "Telugu", ben: "Bengali", per: "Persian", fas: "Persian"
};

/** Regions and scripts Silo's language tags carry. `Intl.DisplayNames` needs Chrome 81, newer than webOS 6. */
const REGIONS: Record<string, string> = {
  "419": "Latin America", ar: "Argentina", at: "Austria", au: "Australia", be: "Belgium", br: "Brazil", ca: "Canada",
  ch: "Switzerland", cl: "Chile", cn: "China", co: "Colombia", de: "Germany", es: "Spain", fr: "France", gb: "United Kingdom",
  hk: "Hong Kong", ie: "Ireland", in: "India", it: "Italy", mx: "Mexico", nl: "Netherlands", nz: "New Zealand", pe: "Peru",
  pt: "Portugal", tw: "Taiwan", us: "United States", za: "South Africa", hans: "Simplified", hant: "Traditional"
};

/** "pt-BR" or "zh_Hant" as its language and what follows it, lower case. */
function tagParts(code?: string | null) {
  const [primary, ...rest] = (code?.trim().toLowerCase() ?? "").split(/[-_]/);
  return { primary, rest };
}

/** The two-letter language of a code or tag, without its region; null for one not in the list. */
export function languageBase(code?: string | null): string | null {
  const { primary } = tagParts(code);
  if (primary in TWO_LETTER) return primary;
  const name = THREE_LETTER[primary];
  return name ? Object.entries(TWO_LETTER).find(([, value]) => value === name)?.[0] ?? null : null;
}

/** The names of a tag's region and script: ["Brazil"] for "pt-BR". A region not in the list keeps its code. */
export function languageRegionNames(code?: string | null) {
  return tagParts(code).rest.map(part => REGIONS[part] ?? (part.length === 2 || /^\d{3}$/.test(part) ? part.toUpperCase() : "")).filter(Boolean);
}

/** "Portuguese (Brazil)" for "pt-BR". An unknown language keeps its code. */
export function languageDisplayName(code?: string | null) {
  const { primary } = tagParts(code);
  if (!primary) return "Unknown";
  const name = TWO_LETTER[primary] ?? THREE_LETTER[primary];
  if (!name) return code!.trim().toUpperCase();
  const regions = languageRegionNames(code);
  return regions.length ? `${name} (${regions.join(", ")})` : name;
}

/**
 * A language's English name from the browser, which knows every language, where it has
 * `Intl.DisplayNames` (Chrome 81). webOS 6 (Chrome 79) hasn't, so there, and for a code the browser
 * doesn't know, the name comes from the list above (#705). A language in neither keeps its code.
 */
export function browserLanguageName(code: string) {
  try {
    const name = new Intl.DisplayNames(["en"], { type: "language" }).of(code);
    if (name && name !== code) return name;
  } catch { /* No Intl.DisplayNames, or a code it refuses. */ }
  return languageDisplayName(code);
}

export type LanguageOption = { code: string; name: string };

/**
 * The regional and written variants of the settings contract's subtitle languages (revision 8).
 * AI subtitles can write all of them. Subtitle providers file some under the base language, which
 * the server passes to them unchanged, so search leaves those out (silo-android#1431).
 */
const VARIANTS = ["en-US", "en-GB", "es-419", "es-ES", "fr-CA", "pt-BR", "pt-PT", "zh-Hans", "zh-Hant"];
const NOT_SEARCHABLE = ["en-US", "en-GB", "es-419", "es-ES", "fr-CA"];

const options = (codes: string[]): LanguageOption[] => codes
  .map(code => ({ code, name: languageDisplayName(code) }))
  .sort((a, b) => a.name.localeCompare(b.name));

/** The languages AI can write subtitles in. */
export const translationLanguages = options([...Object.keys(TWO_LETTER), ...VARIANTS]);
/** The languages to search subtitles in. */
export const searchLanguages = options([...Object.keys(TWO_LETTER), ...VARIANTS.filter(code => !NOT_SEARCHABLE.includes(code))]);

const CHINESE_SCRIPTS: Record<string, string> = { hans: "hans", cn: "hans", sg: "hans", hant: "hant", tw: "hant", hk: "hant", mo: "hant" };

/**
 * A tag's regional or written variant, however it is spelled: "pt-BR", "pt_br" and "por-BR" are one.
 * A Chinese region counts as the script it writes, since the pickers offer the script and files
 * often name the region. `primary` is the caller's two-letter code for the language.
 */
export function languageVariant(primary: string, code: string) {
  const { rest } = tagParts(code);
  const script = primary === "zh" ? rest.map(part => CHINESE_SCRIPTS[part]).find(Boolean) : undefined;
  return [primary, ...(script ? [script] : rest)].join("-");
}

/** The entry of `list` for a tag: its variant if listed, else its base language, else English. */
function listedCode(list: LanguageOption[], code?: string | null) {
  // Bokmål and Nynorsk are Norwegian here.
  const base = languageBase(code?.replace(/^\s*(nb|nn|nob|nno)\b/i, "no"));
  if (!base) return "en";
  const variant = languageVariant(base, code!);
  return list.find(option => languageVariant(base, option.code) === variant && languageBase(option.code) === base)?.code ?? base;
}

/**
 * Variants the server's SubSource provider can't search: it maps only `pt`, `pt-BR` and `zh`, so
 * these are sent as the base language.
 */
const SENT_AS_BASE: Record<string, string> = { "pt-PT": "pt", "zh-Hans": "zh", "zh-Hant": "zh" };
/** The code a search sends for a picker's language. */
export const providerSearchCode = (code: string) => SENT_AS_BASE[code] ?? code;

export const languageSearchCode = (code?: string | null) => listedCode(searchLanguages, code);
export const languageTranslationCode = (code?: string | null) => listedCode(translationLanguages, code);
