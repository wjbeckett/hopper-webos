import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import * as esbuild from "esbuild";
import postcss from "postcss";

const SKIP_DIRS = new Set(["node_modules", "dist"]);

/**
 * Checks CSS text for patterns that older webOS TVs (Chrome 68/79/87) drop or mis-handle.
 */
export function checkCss(text, file) {
  const findings = [];
  const root = postcss.parse(text);

  root.walkRules((rule) => {
    const line = rule.source?.start?.line ?? 1;
    if (rule.selector.includes(":has(")) {
      findings.push({ file, line, rule: "has" });
    }
    if (rule.selectors.length > 1 && rule.selectors.some((sel) => sel.includes(":focus-visible"))) {
      findings.push({ file, line, rule: "focus-visible-list" });
    }
  });

  root.walkDecls((decl) => {
    const line = decl.source?.start?.line ?? 1;
    const prop = decl.prop.toLowerCase();
    if (prop === "inset" && postcss.list.space(decl.value).length > 1) {
      findings.push({ file, line, rule: "inset-shorthand" });
    }
    if (prop.startsWith("padding-inline") || prop.startsWith("margin-inline")) {
      findings.push({ file, line, rule: "logical-inline" });
    }
  });

  return findings;
}

/**
 * Checks pairing-service JS for syntax newer than Node 12 by comparing esbuild output
 * for target "node12" vs "esnext".
 */
export function checkPairingJs(text, file) {
  let node12Code;
  let esnextCode;
  try {
    node12Code = esbuild.transformSync(text, { loader: "js", target: "node12" }).code;
    esnextCode = esbuild.transformSync(text, { loader: "js", target: "esnext" }).code;
  } catch (error) {
    const line = error?.errors?.[0]?.location?.line ?? 1;
    return [{ file, line, rule: "parse-error" }];
  }

  if (node12Code !== esnextCode) {
    return [{ file, line: 1, rule: "node12-syntax" }];
  }
  return [];
}

function findTagEnd(text, start) {
  let braceDepth = 0;
  let quote = null;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === "\\") {
        i++;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || (braceDepth > 0 && ch === "`")) {
      quote = ch;
      continue;
    }
    if (ch === "{") {
      braceDepth++;
      continue;
    }
    if (ch === "}") {
      if (braceDepth > 0) braceDepth--;
      continue;
    }
    if (braceDepth === 0 && ch === ">") {
      return i;
    }
  }
  return text.length - 1;
}

function lineAt(text, index) {
  let line = 1;
  for (let i = 0; i < index; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}

/**
 * Checks TSX source for lazy-loaded `<img>` elements missing `releaseWhenRemoved` ref cleanup.
 */
export function checkLazyImages(text, file) {
  const findings = [];
  const imgPattern = /<img(?=[\s/>])/g;
  const hasReleaseCall = text.includes("releaseWhenRemoved(");

  let match;
  while ((match = imgPattern.exec(text)) !== null) {
    const end = findTagEnd(text, match.index + 4);
    const tag = text.slice(match.index, end + 1);
    imgPattern.lastIndex = end + 1;

    if (!tag.includes('loading="lazy"')) {
      continue;
    }

    const line = lineAt(text, match.index);
    if (!/\bref\s*=/.test(tag)) {
      findings.push({ file, line, rule: "lazy-image-ref" });
    } else if (!/\bref\s*=\s*\{\s*releaseWhenRemoved\s*\}/.test(tag) && !hasReleaseCall) {
      findings.push({ file, line, rule: "lazy-image-release" });
    }
  }

  return findings;
}

function walkFiles(dir, onFile) {
  if (!existsSync(dir)) return;
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walkFiles(fullPath, onFile);
    } else if (entry.isFile()) {
      onFile(fullPath);
    }
  }
}

/**
 * Runs all webOS rule checks across the repository rooted at `root`.
 */
export function checkRepo(root) {
  const findings = [];
  const rel = (fullPath) => relative(root, fullPath).split(sep).join("/");

  walkFiles(join(root, "src"), (fullPath) => {
    const file = rel(fullPath);
    if (fullPath.endsWith(".css")) {
      findings.push(...checkCss(readFileSync(fullPath, "utf8"), file));
    } else if (fullPath.endsWith(".tsx") && !fullPath.endsWith(".test.tsx")) {
      findings.push(...checkLazyImages(readFileSync(fullPath, "utf8"), file));
    }
  });

  const pairingDir = join(root, "services", "pairing");
  if (existsSync(pairingDir)) {
    const entries = readdirSync(pairingDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith(".js")) {
        const fullPath = join(pairingDir, entry.name);
        findings.push(...checkPairingJs(readFileSync(fullPath, "utf8"), rel(fullPath)));
      }
    }
  }

  return findings;
}
