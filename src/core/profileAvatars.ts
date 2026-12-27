/**
 * Profile pictures (Android's ProfileAvatarSupport and AvatarCatalog). A profile's `avatar` is a
 * reference: `preset:farm-cow`, `upload:…` or an emoji. Its `avatar_url` is where the server
 * serves it, usually as a path on the server. Newer servers serve farm pictures through signed
 * links that expire (`avatar_url`, and the catalog's `image_url`), as they do uploads, so the
 * links are kept here, in memory only, by the reference they were sent for (#524).
 */

export type AvatarPreset = { id: string; label: string };
export type AvatarCategory = { id: string; label: string; presets: AvatarPreset[] };

const FARM_ID = /^farm-[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Where any Silo server that has farm avatars serves one, or null for an ID that isn't one. */
export function farmAvatarPath(id: string): string | null {
  return FARM_ID.test(id) ? `/profile-avatars/${id}.png` : null;
}

/** Whether `value` is a server's signed link to the farm picture `id`: always a path on that server. */
function isSignedFarmLink(id: string, value: string) {
  return FARM_ID.test(id) && value.startsWith(`/api/v2/profile-avatars/${id}.`);
}

const presetId = (ref: string) => /^preset:/i.test(ref) ? ref.slice("preset:".length) : "";

/** A link is used for at least this long after it arrives, so a TV with a wrong clock still uses it. */
const MIN_LINK_MS = 5 * 60_000;
/** How long an upload's link lasts when it doesn't say (the server signs them for 15 minutes). */
const DEFAULT_LINK_MS = 15 * 60_000;

const links = new Map<string, { url: string; until: number }>();
const asked = new Map<string, { until: number; read?: Promise<void> }>();

const linkKey = (serverUrl: string, ref: string) => `${serverUrl.replace(/\/+$/, "")}|${ref}`;

/** When a signed link stops working: its `exp`, or an S3 link's date and life, else 0. */
export function linkExpiry(url: string): number {
  const query = new URLSearchParams(url.slice(url.indexOf("?") + 1));
  const exp = Number(query.get("exp"));
  if (exp > 0) return exp * 1000;
  const date = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/.exec(query.get("X-Amz-Date") ?? "");
  const life = Number(query.get("X-Amz-Expires"));
  if (!date || !(life > 0)) return 0;
  const [, year, month, day, hour, minute, second] = date.map(Number);
  return Date.UTC(year, month - 1, day, hour, minute, second) + life * 1000;
}

/** Keeps the signed link a profile or the catalog came with. Anything else is ignored. */
export function rememberAvatarLink(serverUrl: string, avatar?: string | null, url?: string | null, now = Date.now()) {
  const ref = avatar?.trim() ?? "";
  const sent = url?.trim() ?? "";
  const farm = presetId(ref);
  if (!sent || !(farm ? isSignedFarmLink(farm, sent) : /^upload:/i.test(ref))) return;
  const expires = linkExpiry(sent) || now + DEFAULT_LINK_MS;
  links.set(linkKey(serverUrl, ref), { url: sent, until: Math.max(expires, now + MIN_LINK_MS) });
}

/** The kept link for a reference, while it still works. */
export function avatarLink(serverUrl: string, ref: string, now = Date.now()): string {
  const link = links.get(linkKey(serverUrl, ref));
  return link && link.until > now ? link.url : "";
}

/**
 * Whether the profiles are worth reading for a reference's link before its picture is loaded: a
 * farm or uploaded picture with no working link, not asked about just now (an older server sends
 * a farm picture none).
 */
export function needsAvatarLink(serverUrl: string, ref: string, now = Date.now()): boolean {
  if (!/^upload:/i.test(ref) && !farmAvatarPath(presetId(ref))) return false;
  if (avatarLink(serverUrl, ref, now)) return false;
  const last = asked.get(linkKey(serverUrl, ref));
  return !last || Boolean(last.read) || last.until <= now;
}

/** Reads for a reference's link with `read`, once for everyone asking at the same time. */
export function askAvatarLink(serverUrl: string, ref: string, read: () => Promise<unknown>): Promise<void> {
  const key = linkKey(serverUrl, ref);
  const current = asked.get(key)?.read;
  if (current) return current;
  const entry: { until: number; read?: Promise<void> } = { until: 0 };
  entry.read = read().then(() => undefined, () => undefined).then(() => {
    entry.until = Date.now() + MIN_LINK_MS;
    entry.read = undefined;
  });
  asked.set(key, entry);
  return entry.read;
}

/**
 * The signed-in profile's picture as it was last drawn, so it stays up while a new link is read,
 * on the next screen's top bar too. One is kept; a blob address is released when it is replaced.
 */
let shown = { key: "", src: "" };

export function shownAvatar(serverUrl: string, ref: string): string {
  return shown.key === linkKey(serverUrl, ref) ? shown.src : "";
}

export function keepShownAvatar(serverUrl: string, ref: string, src: string) {
  if (shown.src !== src && shown.src.startsWith("blob:")) URL.revokeObjectURL(shown.src);
  shown = { key: linkKey(serverUrl, ref), src };
}

export function presetRef(id: string): string {
  return `preset:${id}`;
}

function isImageRef(value: string) {
  return /^(preset:|upload:|https?:|data:image\/)/i.test(value) || value.includes("/") || /\.(png|jpe?g|webp|gif|avif|svg)(\?|$)/i.test(value);
}

/**
 * The picture to load for a profile, or "" for its emoji or initial. A preset comes from its
 * signed link, or on an older server from its public path; an upload only from the signed address
 * the server sent with it. The generated avatars Silo retired (`preset:dicebear:…`) have no
 * picture any more.
 */
export function profileAvatarUrl(serverUrl: string, avatar?: string | null, avatarUrl?: string | null): string {
  const ref = avatar?.trim() ?? "";
  const sent = avatarUrl?.trim() ?? "";
  if (/^preset:/i.test(ref)) {
    const id = presetId(ref);
    const publicPath = farmAvatarPath(id);
    if (!publicPath) return "";
    return onServer(serverUrl, (isSignedFarmLink(id, sent) ? sent : avatarLink(serverUrl, ref)) || publicPath);
  }
  if (sent) return onServer(serverUrl, sent);
  if (/^upload:/i.test(ref)) {
    const link = avatarLink(serverUrl, ref);
    return link ? onServer(serverUrl, link) : "";
  }
  if (!isImageRef(ref)) return "";
  return onServer(serverUrl, ref);
}

/**
 * What the sign-in keeps to draw its profile's picture. A farm preset or an upload keeps its
 * reference, never its signed link, which expires: the link is read again when it is needed.
 * Anything else keeps the address the server sent, else the avatar itself.
 */
export function savedProfileAvatar(avatar?: string | null, avatarUrl?: string | null): string | undefined {
  const ref = avatar?.trim() ?? "";
  if (farmAvatarPath(presetId(ref)) || /^upload:/i.test(ref)) return ref;
  return avatarUrl ?? avatar ?? undefined;
}

/** An address the server sent, which is usually a path on it. */
export function onServer(serverUrl: string, value: string) {
  if (/^(https?:|data:image\/)/i.test(value)) return value;
  return `${serverUrl.replace(/\/+$/, "")}/${value.replace(/^\/+/, "")}`;
}

/** What shows where there is no picture: an emoji avatar, else the name's first letter. */
export function profileAvatarText(avatar: string | null | undefined, name: string): string {
  const ref = avatar?.trim() ?? "";
  return ref && !isImageRef(ref) ? ref : (Array.from(name.trim())[0] ?? "?").toUpperCase();
}

/**
 * The catalog as the picker shows it, in the server's order. An entry with no label, an ID that
 * isn't a farm avatar's, no address of that picture or a repeat is left out, and so is a category
 * left empty. A newer server's signed `image_url` is kept for `serverUrl`'s pictures.
 */
export function pickerCategories(raw: unknown, serverUrl = ""): AvatarCategory[] {
  const categories = (raw as { categories?: unknown } | null)?.categories;
  if (!Array.isArray(categories)) return [];
  const seen = new Set<string>();
  return categories.flatMap(category => {
    if (!category?.id || !category.label || !Array.isArray(category.presets)) return [];
    const presets: AvatarPreset[] = [];
    for (const preset of category.presets) {
      if (typeof preset?.id !== "string" || typeof preset.label !== "string" || !preset.label.trim()) continue;
      const signed = typeof preset.image_url === "string" && isSignedFarmLink(preset.id, preset.image_url);
      if (!farmAvatarPath(preset.id) || (!signed && preset.url !== farmAvatarPath(preset.id)) || seen.has(preset.id)) continue;
      if (signed) rememberAvatarLink(serverUrl, presetRef(preset.id), preset.image_url);
      seen.add(preset.id);
      presets.push({ id: preset.id, label: preset.label });
    }
    return presets.length ? [{ id: String(category.id), label: String(category.label), presets }] : [];
  });
}

const bundled = (id: string, label: string, names: string[]): AvatarCategory => ({
  id,
  label,
  presets: names.map(name => ({ id: `farm-${name.toLowerCase()}`, label: name }))
});

/** The first farm avatars, for a server that has them but whose catalog can't be read (Android's bundled list). */
export const BUNDLED_CATEGORIES: AvatarCategory[] = [
  bundled("animals", "Animals", ["Cow", "Hen", "Pig", "Sheep", "Horse", "Sheepdog", "Cat", "Duck", "Goat", "Donkey", "Rabbit", "Alpaca"]),
  bundled("farmers", "Farmers", ["Bea", "Otis", "June", "Kit", "Dev", "Rosa", "Max", "Malik", "Hana", "Samir", "Lou", "Amina", "Tala", "Luis", "Mei", "Arun"]),
  bundled("harvest", "Harvest", ["Corn", "Pumpkin", "Apple", "Carrot"]),
  bundled("buildings", "Buildings", ["Barn", "Silo", "Windmill", "Farmhouse"]),
  bundled("machines", "Machines", ["Tractor", "Harvester", "Pickup", "Loader"])
];

/** The category shown: the one opened, else the one holding the profile's avatar, else the first. */
export function shownCategory(categories: AvatarCategory[], browsedId: string | null, initialAvatar: string | null): AvatarCategory | undefined {
  return categories.find(category => category.id === browsedId)
    ?? categories.find(category => category.presets.some(preset => presetRef(preset.id) === initialAvatar))
    ?? categories[0];
}
