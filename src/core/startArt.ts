import { useEffect } from "react";
import { thumbhashToDataURL } from "./artwork";
import type { SiloItem } from "../types";

/**
 * The picture and logo a title's page has on screen, for the player to show while its film starts
 * (#445). The player asks for nothing new: it takes what the page had loaded, and where that is
 * nothing, the item's ThumbHash or plain black with the title's name.
 */
export type StartArt = { backdrop: string; logo: string; wash: string };

type Offer = { id: string; hash?: string; backdrop?: HTMLImageElement; logo?: HTMLImageElement };
let offer: Offer | null = null;

/** How long a page's backdrop is still held after the page has gone: the player's code may load in between. */
const HOLD_MS = 2000;

/** The same address as the picture on the page, so the browser hands over its copy instead of asking again. */
function hold(url: string | undefined): HTMLImageElement | undefined {
  if (!url) return undefined;
  const image = new Image();
  image.src = url;
  return image;
}

/** Lets go of an image. One still loading is dropped, so a page left early doesn't keep it coming. */
function release(image: HTMLImageElement | undefined) {
  if (image && !image.complete) image.removeAttribute("src");
}

const loaded = (image: HTMLImageElement | undefined) => image && image.complete && image.naturalWidth > 0 ? image.src : "";

/** Called by the page of title `id`. Returns the function to call when the page goes. */
export function offerStartArt(id: string, art: { backdrop?: string; logo?: string; hash?: string }): () => void {
  const mine: Offer = { id, hash: art.hash, backdrop: hold(art.backdrop), logo: hold(art.logo) };
  offer = mine;
  return () => {
    window.setTimeout(() => {
      // The logo is small, and the next episode shows it again. The backdrop is a whole screen of memory.
      release(mine.backdrop);
      mine.backdrop = undefined;
      if (offer !== mine || !loaded(mine.logo)) { release(mine.logo); mine.logo = undefined; }
    }, HOLD_MS);
  };
}

export function useStartArt(id: string, art: { backdrop?: string; logo?: string; hash?: string }) {
  const { backdrop, logo, hash } = art;
  useEffect(() => offerStartArt(id, { backdrop, logo, hash }), [id, backdrop, logo, hash]);
}

/**
 * What to show while `item` starts. An episode uses its series' page. Its own picture may be a still
 * the profile hides, and the setting isn't known yet at the press, so a still is never used.
 */
export function startArtFor(item: SiloItem): StartArt {
  const mine = offer && (offer.id === item.Id || offer.id === item.SeriesId) ? offer : null;
  const own = item.Type !== "Episode" || item.BackdropIsEpisodeStill === false ? item.BackdropThumbhash : undefined;
  return { backdrop: loaded(mine?.backdrop) || "", logo: loaded(mine?.logo) || "", wash: thumbhashToDataURL(mine?.hash ?? own) ?? "" };
}

/** For tests. */
export function resetStartArt() { offer = null; }
