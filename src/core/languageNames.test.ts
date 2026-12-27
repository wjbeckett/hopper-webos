import { describe, expect, it } from "vitest";
import { languageSearchCode, languageTranslationCode, searchLanguages, translationLanguages } from "./languageNames";

const codes = (list: Array<{ code: string }>) => list.map(option => option.code);

describe("subtitle language pickers", () => {
  it("names the regional variants", () => {
    const names = translationLanguages.map(option => option.name);
    expect(names).toContain("Portuguese (Brazil)");
    expect(names).toContain("Spanish (Latin America)");
    expect(names).toContain("Chinese (Traditional)");
  });
  it("leaves the variants providers file under the base language out of search", () => {
    expect(codes(searchLanguages)).toEqual(expect.arrayContaining(["pt-BR", "pt-PT", "zh-Hans", "zh-Hant"]));
    for (const code of ["es-419", "es-ES", "en-US", "en-GB", "fr-CA"]) expect(codes(searchLanguages)).not.toContain(code);
  });
  it("opens on the variant where listed, else the base language", () => {
    expect(languageSearchCode("es-419")).toBe("es");
    expect(languageTranslationCode("es-419")).toBe("es-419");
    expect(languageSearchCode("por_br")).toBe("pt-BR");
    expect(languageSearchCode("zh-TW")).toBe("zh-Hant");
    expect(languageTranslationCode("de-CH")).toBe("de");
    expect(languageSearchCode("nob")).toBe("no");
    expect(languageSearchCode("")).toBe("en");
    expect(languageSearchCode("xx")).toBe("en");
  });
});
