/**
 * The licences of the third-party code built into Hopper (#388). The build writes them to
 * licenses.txt, which ships in the IPK, and the app shows the same text from Settings → Support &
 * About → Acknowledgements. The build fails when a package in the bundle isn't on this list.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** Every npm package with code in the built app. SystemJS and Vite's loader are put in by the build. */
export const BUNDLED_PACKAGES = ["react", "react-dom", "scheduler", "hls.js", "fflate", "qrcode", "dijkstrajs", "systemjs", "vite"];

/** The npm package a bundled module came from, or null for Hopper's own code and the build's empty shims. */
export function packageOfModule(id) {
  const path = id.replace(/^\0/, "").replace(/\\/g, "/");
  if (path.startsWith("vite/")) return "vite";
  const at = path.lastIndexOf("node_modules/");
  if (at < 0) return null;
  const [scope, name] = path.slice(at + "node_modules/".length).split(/[/?]/);
  return scope.startsWith("@") ? `${scope}/${name}` : scope;
}

/** Packages in `moduleIds` that the list lacks. */
export function unlistedPackages(moduleIds, listed = BUNDLED_PACKAGES) {
  return [...new Set(moduleIds.map(packageOfModule))].filter(name => name && !listed.includes(name)).sort();
}

/** A package's licence text as it shows on screen: no code fences, and only Vite's own part of its file. */
export function cleanLicense(name, text) {
  const own = name === "vite" ? text.split(/^# Licenses of bundled dependencies/m)[0].replace(/^# .*\n/, "") : text;
  return own.replace(/^```\w*$/gm, "").replace(/\r/g, "").replace(/\n{3,}/g, "\n\n").trim();
}

/** @returns {{ title: string, text: string }[]} one entry per licence text, naming every package under it. */
export function readLicenses(root) {
  const entries = [];
  for (const name of BUNDLED_PACKAGES) {
    const folder = join(root, "node_modules", name);
    const { version, license } = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
    const file = readdirSync(folder).find(entry => /^licen[sc]e(\.\w+)?$/i.test(entry));
    if (!file) throw new Error(`${name} has no licence file`);
    const text = cleanLicense(name, readFileSync(join(folder, file), "utf8"));
    const label = `${name} ${version} (${license})`;
    const same = entries.find(entry => entry.text === text);
    if (same) same.title += `, ${label}`;
    else entries.push({ title: label, text });
    if (name === "hls.js") entries.push({ title: "Inside hls.js", text: readFileSync(join(root, "licenses/inside-hls.js.txt"), "utf8").trim() });
  }
  const font = join(root, "public/fonts/OFL.txt");
  if (!existsSync(font)) throw new Error("public/fonts/OFL.txt is missing");
  entries.push({ title: "Inter (SIL Open Font License 1.1)", text: readFileSync(font, "utf8").replace(/\r/g, "").trim() });
  entries.push({ title: "Apache License, Version 2.0", text: readFileSync(join(root, "licenses/Apache-2.0.txt"), "utf8").trim() });
  return entries;
}

export function licensesText(entries) {
  const line = "=".repeat(78);
  return `Third-party code and fonts built into Hopper, and their licences.\n\n${entries.map(entry => `${line}\n${entry.title}\n${line}\n\n${entry.text}\n`).join("\n")}`;
}
