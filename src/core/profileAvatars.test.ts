import { describe, expect, it } from "vitest";
import { askAvatarLink, avatarLink, BUNDLED_CATEGORIES, farmAvatarPath, linkExpiry, needsAvatarLink, rememberAvatarLink, pickerCategories, profileAvatarText, profileAvatarUrl, savedProfileAvatar, shownCategory } from "./profileAvatars";

const SERVER = "https://silo.example/";

describe("profileAvatarUrl", () => {
  it("loads a preset from its public path on an older server, whatever address came with it", () => {
    expect(profileAvatarUrl(SERVER, "preset:farm-cow", "/old.png")).toBe("https://silo.example/profile-avatars/farm-cow.png");
  });

  it("puts a server path on the server, keeping its signature", () => {
    expect(profileAvatarUrl(SERVER, "upload:profile-avatars/1/a", "/api/v2/artwork/a?exp=1&sig=b")).toBe("https://silo.example/api/v2/artwork/a?exp=1&sig=b");
    expect(profileAvatarUrl(SERVER, "upload:x", "https://cdn.example/a.webp")).toBe("https://cdn.example/a.webp");
  });

  it("has no picture for an upload without an address, a retired avatar or an emoji", () => {
    expect(profileAvatarUrl(SERVER, "upload:profile-avatars/1/a")).toBe("");
    expect(profileAvatarUrl(SERVER, "preset:dicebear:fun-emoji:cosmic-otter")).toBe("");
    expect(profileAvatarUrl(SERVER, "🦊")).toBe("");
    expect(profileAvatarUrl(SERVER, null)).toBe("");
  });
});

describe("savedProfileAvatar", () => {
  const signed = "/api/v2/profile-avatars/farm-cow.5d41402abc4b2a76b9719d911017c592.png?exp=1767225600&sig=abc";

  it("keeps a farm preset's or an upload's reference, never a link that expires", () => {
    expect(savedProfileAvatar("preset:farm-cow", signed)).toBe("preset:farm-cow");
    expect(savedProfileAvatar("upload:a/b", "/api/v2/artwork/a?sig=b")).toBe("upload:a/b");
  });

  it("keeps what the server sent for anything else", () => {
    expect(savedProfileAvatar("preset:dicebear:fun-emoji:x", "/old.png")).toBe("/old.png");
    expect(savedProfileAvatar("🦊")).toBe("🦊");
    expect(savedProfileAvatar(undefined)).toBeUndefined();
  });
});

describe("signed picture links", () => {
  const NOW = Date.UTC(2026, 11, 27);
  const link = (id: string, exp: number) => `/api/v2/profile-avatars/farm-${id}.abc.png?exp=${exp / 1000}&sig=s`;

  it("uses a preset's signed link, sent with it or kept from an earlier read", () => {
    const sent = link("pig", Date.now() + 86_400_000);
    expect(profileAvatarUrl(SERVER, "preset:farm-pig", sent)).toBe(`https://silo.example${sent}`);
    rememberAvatarLink(SERVER, "preset:farm-pig", sent);
    expect(profileAvatarUrl(SERVER, "preset:farm-pig")).toBe(`https://silo.example${sent}`);
    expect(profileAvatarUrl("https://other.example", "preset:farm-pig")).toBe("https://other.example/profile-avatars/farm-pig.png");
  });

  it("ignores a link to another picture or another origin", () => {
    rememberAvatarLink(SERVER, "preset:farm-hen", link("pig", NOW + 86_400_000), NOW);
    rememberAvatarLink(SERVER, "preset:farm-hen", "https://elsewhere/api/v2/profile-avatars/farm-hen.a.png", NOW);
    expect(avatarLink(SERVER, "preset:farm-hen", NOW)).toBe("");
  });

  it("drops a link once it has expired, but not for a few minutes after it arrives", () => {
    rememberAvatarLink(SERVER, "preset:farm-goat", link("goat", NOW + 3_600_000), NOW);
    expect(avatarLink(SERVER, "preset:farm-goat", NOW + 3_599_000)).not.toBe("");
    expect(avatarLink(SERVER, "preset:farm-goat", NOW + 3_601_000)).toBe("");
    rememberAvatarLink(SERVER, "preset:farm-duck", link("duck", NOW - 86_400_000), NOW);
    expect(avatarLink(SERVER, "preset:farm-duck", NOW + 60_000)).not.toBe("");
  });

  it("keeps an upload's link for as long as it says", () => {
    expect(linkExpiry("/a?exp=100&sig=b")).toBe(100_000);
    expect(linkExpiry("https://s3/a?X-Amz-Date=20261227T000000Z&X-Amz-Expires=900")).toBe(NOW + 900_000);
    expect(linkExpiry("/a")).toBe(0);
    rememberAvatarLink(SERVER, "upload:u/1", "/api/v2/artwork/u?sig=b", NOW);
    expect(avatarLink(SERVER, "upload:u/1", NOW + 14 * 60_000)).not.toBe("");
    expect(avatarLink(SERVER, "upload:u/1", NOW + 16 * 60_000)).toBe("");
  });

  it("asks once for a missing link, and not again straight away", async () => {
    expect(needsAvatarLink(SERVER, "preset:farm-sheep")).toBe(true);
    expect(needsAvatarLink(SERVER, "🦊")).toBe(false);
    expect(needsAvatarLink(SERVER, "/old.png")).toBe(false);
    let reads = 0;
    const read = async () => { reads += 1; throw new Error("offline"); };
    await Promise.all([askAvatarLink(SERVER, "preset:farm-sheep", read), askAvatarLink(SERVER, "preset:farm-sheep", read)]);
    expect(reads).toBe(1);
    expect(needsAvatarLink(SERVER, "preset:farm-sheep")).toBe(false);
    expect(needsAvatarLink(SERVER, "preset:farm-sheep", Date.now() + 6 * 60_000)).toBe(true);
  });
});

describe("profileAvatarText", () => {
  it("shows an emoji, and an initial in place of a reference", () => {
    expect(profileAvatarText("🦊", "Will")).toBe("🦊");
    expect(profileAvatarText("preset:dicebear:fun-emoji:x", "will")).toBe("W");
    expect(profileAvatarText("upload:a/b", "")).toBe("?");
    expect(profileAvatarText(null, "🦊 Fox")).toBe("🦊");
  });
});

describe("pickerCategories", () => {
  const cow = { id: "farm-cow", label: "Cow", url: "/profile-avatars/farm-cow.png" };

  it("keeps the server's order and drops repeats, unknown IDs, foreign addresses and empty categories", () => {
    expect(pickerCategories({ categories: [
      { id: "b", label: "B", presets: [cow, { ...cow }, { id: "../x", label: "X", url: "/x" }, { id: "farm-hen", label: "Hen", url: "https://elsewhere/hen.png" }] },
      { id: "a", label: "A", presets: [cow] }
    ] })).toEqual([{ id: "b", label: "B", presets: [{ id: "farm-cow", label: "Cow" }] }]);
    expect(pickerCategories(null)).toEqual([]);
  });

  it("takes a signed image_url, which also stands without the public path", () => {
    const image_url = "/api/v2/profile-avatars/farm-donkey.abc.png?exp=9999999999&sig=s";
    const presets = [{ id: "farm-donkey", label: "Donkey", image_url }, { id: "farm-cat", label: "Cat", image_url }];
    expect(pickerCategories({ categories: [{ id: "a", label: "A", presets }] }, SERVER)[0].presets.map(preset => preset.id)).toEqual(["farm-donkey"]);
    expect(profileAvatarUrl(SERVER, "preset:farm-donkey")).toBe(`https://silo.example${image_url}`);
  });

  it("bundles only valid farm avatars", () => {
    const ids = BUNDLED_CATEGORIES.flatMap(category => category.presets.map(preset => preset.id));
    expect(ids).toHaveLength(40);
    expect(ids.every(id => farmAvatarPath(id))).toBe(true);
  });
});

describe("shownCategory", () => {
  it("prefers the one opened, then the profile's own, then the first", () => {
    expect(shownCategory(BUNDLED_CATEGORIES, "harvest", "preset:farm-barn")?.id).toBe("harvest");
    expect(shownCategory(BUNDLED_CATEGORIES, null, "preset:farm-barn")?.id).toBe("buildings");
    expect(shownCategory(BUNDLED_CATEGORIES, null, "upload:x")?.id).toBe("animals");
  });
});
