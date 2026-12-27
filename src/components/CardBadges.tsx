import { memo, useState } from "react";
import { cardBadges, drawnPreset, OVERLAY_POSITIONS, readableTextOn, type Badge, type CardOverlayPrefs, type CustomOverlay, type OverlayData, type OverlayStyle } from "../core/cardOverlays";
import { useCardOverlays } from "../core/cardOverlayStore";
import { withoutScores } from "../core/childProfile";
import type { SiloItem } from "../types";

/** A `#RRGGBB` accent mixed over an rgba fill (Android OverlayColor.mix): `weight` of the accent. */
function mix(accent: string, weight: number, base: [number, number, number, number]) {
  const value = Number.parseInt(accent.slice(1), 16);
  const channel = (shift: number, b: number) => Math.round(((value >> shift) & 255) * weight + b * (1 - weight));
  return `rgba(${channel(16, base[0])}, ${channel(8, base[1])}, ${channel(0, base[2])}, ${(weight + base[3] * (1 - weight)).toFixed(3)})`;
}

/** `#RRGGBBAA` as CSS. */
const rgba = (value: string) => {
  const n = Number.parseInt(value.slice(1), 16);
  return `rgba(${(n >>> 24) & 255}, ${(n >> 16) & 255}, ${(n >> 8) & 255}, ${((n & 255) / 255).toFixed(3)})`;
};

/**
 * The text on a Vibrant badge (#588): black or white for the fill it is drawn on. That fill is the
 * style's own background (`#RRGGBBAA`) where it has one, and a see-through one leaves the text on
 * the artwork, where it is white, as on tvOS.
 */
function vibrantText(accent: string | undefined, background: string | undefined) {
  if (background) return Number.parseInt(background.slice(7), 16) >= 128 ? readableTextOn(background) : "#fff";
  return accent ? readableTextOn(accent) : "#000";
}

/** A badge's colours for the preset and its accent (Android OverlayPresets.basePaint), as CSS. */
function paint(preset: ReturnType<typeof drawnPreset>, accent: string | undefined, styleBackground: string | undefined) {
  switch (preset) {
    case "minimal": return { background: "transparent", color: accent ?? "rgba(255, 255, 255, .85)" };
    case "vibrant": return { background: accent ?? "rgba(220, 220, 220, .95)", color: vibrantText(accent, styleBackground) };
    case "pill": return { background: accent ? mix(accent, 0.2, [20, 20, 30, 0.7]) : "rgba(20, 20, 30, .7)", color: "#fff" };
    case "square": return { background: "rgba(0, 0, 0, .8)", color: accent ?? "#fff", borderLeftColor: accent };
    default: return { background: accent ? mix(accent, 0.28, [0, 0, 0, 0.6]) : "rgba(0, 0, 0, .6)", color: "#fff" };
  }
}

/** The data a poster's badges read (Android OverlayDataExtractor). */
export function overlayDataOf(item: SiloItem): OverlayData {
  return {
    ...item.Overlay,
    ratingImdb: item.ImdbRating,
    ratingTmdb: item.TmdbRating,
    contentRating: item.ContentRating,
    year: item.ProductionYear,
    runtime: item.RuntimeMinutes
  };
}

/**
 * The badges on one poster (#175), without external scores on a child's profile (#450). Static spans, no transitions, so a card costs no compositor
 * layer. The top-right corner stays the watched check's.
 */
export const CardBadges = memo(function CardBadges({ item, child }: { item: SiloItem; child: boolean }) {
  const { enabled, prefs, custom } = useCardOverlays();
  if (!enabled || !prefs) return null;
  return <BadgeLayer item={item} child={child} prefs={prefs} custom={custom} />;
});

/**
 * One badge. An uploaded image (#327) stands beside its words or in the badge's place, and one that
 * can't load gives way to the words.
 */
function BadgeView({ badge, preset, style }: { badge: Badge; preset: ReturnType<typeof drawnPreset>; style: OverlayStyle | undefined }) {
  const [failed, setFailed] = useState(false);
  if (badge.wholeImage && !failed) return <img className="card-badge-image" src={badge.wholeImage} alt="" decoding="async" onError={() => setFailed(true)} />;
  const colors = paint(preset, badge.accent, style?.background);
  return (
    <span className="card-badge" style={{
      background: style?.background ? rgba(style.background) : colors.background,
      color: style?.textColor ?? colors.color,
      borderColor: style?.borderColor ? rgba(style.borderColor) : undefined,
      borderLeftColor: colors.borderLeftColor
    }}>{badge.image && !failed ? <img src={badge.image} alt="" decoding="async" onError={() => setFailed(true)} /> : null}{badge.text}</span>
  );
}

function BadgeLayer({ item, child, prefs, custom }: { item: SiloItem; child: boolean; prefs: CardOverlayPrefs; custom: CustomOverlay[] }) {
  const data = overlayDataOf(item);
  const byPosition = cardBadges(child ? withoutScores(data) : data, prefs, custom);
  if (!OVERLAY_POSITIONS.some(position => byPosition[position]?.length)) return null;
  const preset = drawnPreset(prefs.preset);
  const style = prefs.style;
  const layerStyle: Record<string, string> = {};
  if (style?.size) layerStyle["--badge-size"] = String(style.size);
  return (
    <div className={`card-badges card-badges-${preset}${style?.shadow ? " card-badges-shadow" : ""}${style?.uppercase === false ? " card-badges-plain" : ""}${style?.shape ? ` card-badges-shape-${style.shape}` : ""}`} style={layerStyle} aria-hidden="true">
      {OVERLAY_POSITIONS.map(position => {
        const badges = byPosition[position];
        if (!badges?.length) return null;
        return (
          <div key={position} className={`card-badge-stack card-badge-${position}`}>
            {badges.map(badge => <BadgeView key={badge.id} badge={badge} preset={preset} style={style} />)}
          </div>
        );
      })}
    </div>
  );
}
