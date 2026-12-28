import postcss, { type AtRule, type Declaration, type Rule } from "postcss";

/**
 * Build-time only (vite.config.ts), for webOS 5 (LG's 2020 TVs, #710).
 *
 * CSS `min()`, `max()` and `clamp()` arrived in Chrome 79. Chrome 68 drops every declaration that
 * uses one, and the stylesheet has dozens: Home's rows lose their side padding, the backdrop its
 * height, the cards and the top bar their sizes.
 *
 * So each such declaration gets a plain one just before it, worked out for the TV's 1920x1080 page
 * (appinfo.json `resolution`):
 *
 *     width: 880px;               <- added: Chrome 68 uses this
 *     width: min(46vw, 880px);    <- unchanged: Chrome 79 and later use this, as before
 *
 * The plain value is the argument the function picks at 1920x1080 and the default text size, in
 * its own unit (`5.4rem` stays `5.4rem`, so the text-size setting still scales it). Arguments that
 * can't be worked out here (`%`, `em`, `var()`) are left out of the comparison.
 *
 * A declaration that also uses `var()`, or a custom property, needs more: the browser accepts any
 * such value when it reads the stylesheet and finds it unusable only when it computes the style,
 * by which time the plain line before it has been thrown away. For those the plain value takes the
 * original's place, and the original moves into an `@supports` block straight after the rule, which
 * only browsers with the functions read:
 *
 *     .a { font-size: 1.25rem }
 *     @supports (width: min(1px, 2px)) { .a { font-size: max(1.25rem, calc(var(--u) * 10)) } }
 */
const VIEWPORT = { width: 1920, height: 1080, rem: 16 };

const MATH_FN = /(?<![\w-])(min|max|clamp)\(/;

export const SUPPORTS_MATH = "(width: min(1px, 2px))";

/** Index of the `)` that closes the `(` at `open`, or -1. */
function closing(text: string, open: number): number {
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    if (text[index] === "(") depth += 1;
    else if (text[index] === ")" && --depth === 0) return index;
  }
  return -1;
}

function splitArgs(text: string): string[] {
  const args: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === "(") depth += 1;
    else if (text[index] === ")") depth -= 1;
    else if (text[index] === "," && depth === 0) { args.push(text.slice(start, index).trim()); start = index + 1; }
  }
  args.push(text.slice(start).trim());
  return args;
}

/** Replaces each min/max/clamp in `text` with what `replace` gives for it, or null if one can't be. */
function replaceMath(text: string, replace: (name: string, args: string[]) => string | null): string | null {
  for (let match = MATH_FN.exec(text); match; match = MATH_FN.exec(text)) {
    const open = match.index + match[1].length;
    const close = closing(text, open);
    if (close < 0) return null;
    const replaced = replace(match[1], splitArgs(text.slice(open + 1, close)));
    if (replaced === null) return null;
    text = `${text.slice(0, match.index)}${replaced}${text.slice(close + 1)}`;
  }
  return text;
}

/** Evaluates + - * / and brackets over plain numbers, or null. No eval. */
function arithmetic(text: string): number | null {
  const tokens = text.match(/\d*\.?\d+(?:e[+-]?\d+)?|[()+\-*/]/gi);
  if (!tokens || tokens.join("") !== text.replace(/\s+/g, "")) return null;
  let at = 0;
  const factor = (): number | null => {
    const token = tokens[at++];
    if (token === "(") {
      const value = sum();
      return tokens[at++] === ")" ? value : null;
    }
    if (token === "-") { const value = factor(); return value === null ? null : -value; }
    const value = Number(token);
    return Number.isFinite(value) ? value : null;
  };
  const product = (): number | null => {
    let value = factor();
    while (value !== null && (tokens[at] === "*" || tokens[at] === "/")) {
      const op = tokens[at++];
      const next = factor();
      value = next === null ? null : op === "*" ? value * next : value / next;
    }
    return value;
  };
  const sum = (): number | null => {
    let value = product();
    while (value !== null && (tokens[at] === "+" || tokens[at] === "-")) {
      const op = tokens[at++];
      const next = product();
      value = next === null ? null : op === "+" ? value + next : value - next;
    }
    return value;
  };
  const value = sum();
  return at === tokens.length && value !== null && Number.isFinite(value) ? value : null;
}

/** A length expression in px at the TV's viewport, or null when it can't be known at build time. */
export function toPx(expression: string): number | null {
  const resolved = replaceMath(expression.trim(), (name, args) => {
    const picked = pick(name, args);
    const value = picked === null ? null : toPx(picked);
    return value === null ? null : `${value}px`;
  });
  if (resolved === null) return null;
  let unknown = false;
  const numbers = resolved.replace(/calc\(/g, "(").replace(/(\d*\.?\d+)([a-z%]*)/gi, (_all, number: string, unit: string) => {
    const value = Number(number);
    if (unit === "vw") return String(value * VIEWPORT.width / 100);
    if (unit === "vh") return String(value * VIEWPORT.height / 100);
    if (unit === "rem") return String(value * VIEWPORT.rem);
    if (unit === "px" || unit === "") return String(value);
    unknown = true; // %, em, and anything else
    return "0";
  });
  return unknown ? null : arithmetic(numbers);
}

/** The argument min(), max() or clamp() uses at the TV's viewport, as written. */
function pick(name: string, args: string[]): string | null {
  const sized = args.map(arg => ({ arg, px: toPx(arg) }));
  if (name === "clamp") {
    if (sized.length !== 3) return null;
    const [low, preferred, high] = sized;
    // A preferred value that can't be known here (a percentage) is the best plain stand-in itself.
    if (preferred.px === null) return preferred.arg;
    if (low.px !== null && preferred.px < low.px) return low.arg;
    if (high.px !== null && preferred.px > high.px) return high.arg;
    return preferred.arg;
  }
  const known = sized.filter((entry): entry is { arg: string; px: number } => entry.px !== null);
  if (!known.length) return null;
  return known.reduce((best, entry) => (name === "min" ? entry.px < best.px : entry.px > best.px) ? entry : best).arg;
}

/** `value` with every min/max/clamp replaced by a plain value, or null if one can't be. */
export function plainValue(value: string): string | null {
  return replaceMath(value, pick);
}

function insideOwnSupports(decl: Declaration) {
  for (let parent = decl.parent?.parent; parent; parent = parent.parent) {
    if (parent.type === "atrule" && (parent as AtRule).name === "supports" && (parent as AtRule).params === SUPPORTS_MATH) return true;
  }
  return false;
}

/** The stylesheet with a plain declaration ahead of each one that uses min/max/clamp. */
export function cssMathFallback(css: string): string {
  const root = postcss.parse(css);
  root.walkDecls(decl => {
    if (!MATH_FN.test(decl.value) || insideOwnSupports(decl)) return;
    const plain = plainValue(decl.value);
    if (plain === null || plain === decl.value) return;
    const rule = decl.parent;
    if (decl.prop.startsWith("--") || /var\(/.test(decl.value)) {
      if (rule?.type !== "rule") return;
      // An @supports block can't go inside @keyframes; such a frame keeps its value as written.
      if (rule.parent?.type === "atrule" && /keyframes$/i.test((rule.parent as AtRule).name)) return;
      // A later declaration of the same property in the rule wins on every browser anyway.
      const later: Declaration[] = [];
      for (let next = decl.next(); next; next = next.next()) if (next.type === "decl") later.push(next);
      if (later.some(other => other.prop === decl.prop)) return;
      // Every later declaration in the rule goes with it, so a longhand or shorthand after it
      // (row-gap after gap, top after inset, line-height after font) still wins.
      // One block per rule. A second declaration is already in the block made for the first, which
      // copied everything after it as written.
      const selector = (rule as Rule).selector;
      const next = rule.next();
      const made = next?.type === "atrule" && next.name === "supports" && next.params === SUPPORTS_MATH
        && next.first?.type === "rule" && next.first.selector === selector;
      if (!made) rule.after(postcss.atRule({ name: "supports", params: SUPPORTS_MATH }).append(postcss.rule({ selector }).append(...[decl, ...later].map(each => each.clone()))));
      decl.value = plain;
      return;
    }
    // Already has a plain declaration of its own just before it.
    const previous = decl.prev();
    if (previous?.type === "decl" && previous.prop === decl.prop && !MATH_FN.test(previous.value)) return;
    decl.cloneBefore({ value: plain });
  });
  return root.toString();
}
