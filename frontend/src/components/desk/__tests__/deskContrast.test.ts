import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const css = readFileSync(resolve("src/index.css"), "utf8");

function hslToRgb(value: string) {
  const [hue, saturation, lightness] = value.trim().split(/\s+/).map(parseFloat);
  const s = saturation / 100;
  const l = lightness / 100;
  const a = s * Math.min(l, 1 - l);
  return [0, 8, 4].map((position) => {
    const k = (position + hue / 30) % 12;
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  });
}

function contrast(a: number[], b: number[]) {
  const luminance = (rgb: number[]) => rgb.reduce((sum, srgb, index) => {
    const linear = srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
    return sum + linear * [0.2126, 0.7152, 0.0722][index];
  }, 0);
  const [lower, higher] = [luminance(a), luminance(b)].sort((first, second) => first - second);
  return (higher + 0.05) / (lower + 0.05);
}

function block(selector: string) {
  const needle = selector === ":root" ? "  :root,\n  .dark {" : `  ${selector} {`;
  const start = css.indexOf(needle);
  if (start === -1) throw new Error(`missing ${selector} block`);
  return css.slice(start).split("}")[0];
}

function declarations(selector: string) {
  const vars = new Map<string, string>();
  for (const match of block(selector).matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) {
    vars.set(match[1], match[2].trim());
  }
  return vars;
}

const rootVars = declarations(":root");

function resolveValue(value: string): string {
  const ref = value.match(/^var\(--([a-z0-9-]+)\)$/);
  if (!ref) return value;
  const next = rootVars.get(ref[1]);
  if (!next) throw new Error(`missing --${ref[1]}`);
  return resolveValue(next);
}

describe.each([":root", ":root:not(.dark)"])("%s Desk contrast", (selector) => {
  const vars = declarations(selector);

  function token(name: string) {
    const raw = vars.get(name) ?? rootVars.get(name);
    if (!raw) throw new Error(`missing --${name}`);
    return hslToRgb(resolveValue(raw));
  }

  it.each(["background", "card", "muted"])("keeps error and secondary text at 4.5:1 on %s", (surface) => {
    expect(contrast(token("danger"), token(surface)), "error").toBeGreaterThanOrEqual(4.5);
    expect(contrast(token("muted-foreground"), token(surface)), "secondary").toBeGreaterThanOrEqual(4.5);
  });

  it("keeps the primary button label and its focus indicator legible", () => {
    expect(contrast(token("primary-foreground"), token("primary"))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token("primary"), token("card"))).toBeGreaterThanOrEqual(3);
  });

  it("keeps the destructive button label legible on its red surface", () => {
    expect(contrast(token("destructive-foreground"), token("destructive"))).toBeGreaterThanOrEqual(4.5);
  });
});
