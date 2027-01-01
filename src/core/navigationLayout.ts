import { profileScope, type ProfileOwner } from "./profileScope";

export type NavigationLayout = "top" | "side";

export const navigationLayoutPrefix = (serverUrl: string, userId: string) =>
  `hopper-navigation-layout:${profileScope({ serverUrl, userId })}`;

const key = (owner: ProfileOwner) => `hopper-navigation-layout:${profileScope(owner)}`;

export function readNavigationLayout(owner: ProfileOwner): NavigationLayout {
  try { return localStorage.getItem(key(owner)) === "side" ? "side" : "top"; }
  catch { return "top"; }
}

export function saveNavigationLayout(owner: ProfileOwner, layout: NavigationLayout) {
  try { localStorage.setItem(key(owner), layout); }
  catch { /* Storage may be unavailable on the TV. */ }
}
