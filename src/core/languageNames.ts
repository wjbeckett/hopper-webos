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

/** More languages a file's tracks come in. Names only: subtitle search and AI translation offer the ones above. */
const TRACK_ONLY: Record<string, string> = {
  az: "Azerbaijani", aze: "Azerbaijani", be: "Belarusian", bel: "Belarusian", bs: "Bosnian", bos: "Bosnian", ca: "Catalan", cat: "Catalan",
  et: "Estonian", est: "Estonian", eu: "Basque", eus: "Basque", baq: "Basque", fil: "Filipino", tl: "Tagalog", tgl: "Tagalog",
  ga: "Irish", gle: "Irish", gl: "Galician", glg: "Galician", hy: "Armenian", hye: "Armenian", arm: "Armenian", is: "Icelandic",
  isl: "Icelandic", ice: "Icelandic", ka: "Georgian", kat: "Georgian", geo: "Georgian", kk: "Kazakh", kaz: "Kazakh", kn: "Kannada",
  kan: "Kannada", la: "Latin", lat: "Latin", lt: "Lithuanian", lit: "Lithuanian", lv: "Latvian", lav: "Latvian", mk: "Macedonian",
  mkd: "Macedonian", mac: "Macedonian", ml: "Malayalam", mal: "Malayalam", mn: "Mongolian", mon: "Mongolian", mr: "Marathi",
  mar: "Marathi", nb: "Norwegian Bokmål", nob: "Norwegian Bokmål", nn: "Norwegian Nynorsk", nno: "Norwegian Nynorsk", pa: "Punjabi",
  pan: "Punjabi", sq: "Albanian", sqi: "Albanian", alb: "Albanian", sr: "Serbian", srp: "Serbian", sw: "Swahili", swa: "Swahili",
  ur: "Urdu", urd: "Urdu", uz: "Uzbek", uzb: "Uzbek", cy: "Welsh", cym: "Welsh", wel: "Welsh"
};

export const languageOptions: Array<{ code: string; name: string }> = Object.entries(TWO_LETTER)
  .map(([code, name]) => ({ code, name }))
  .sort((a, b) => a.name.localeCompare(b.name));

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
  const name = TWO_LETTER[primary] ?? THREE_LETTER[primary] ?? TRACK_ONLY[primary];
  if (!name) return code!.trim().toUpperCase();
  const regions = languageRegionNames(code);
  return regions.length ? `${name} (${regions.join(", ")})` : name;
}

export function languageSearchCode(code?: string | null) {
  return languageBase(code) ?? "en";
}
