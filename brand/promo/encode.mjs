// Encode captured frames (f00000.png, f00040.png, ...) into a looping GIF, for brand/promo/make-teaser.sh.
// node encode.mjs <framesDir> <out.gif> [delayMs]
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PNG } from "pngjs";
import gifenc from "gifenc";
const { GIFEncoder, quantize, applyPalette } = gifenc;
const [dir, out, delay = "40"] = process.argv.slice(2);
const files = readdirSync(dir).filter(f => /^f\d+\.png$/.test(f)).sort();
const frames = files.map(f => PNG.sync.read(readFileSync(join(dir, f))));
// The same light grain on every frame breaks up banding in the dark gradient without shimmering.
const grain = new Float32Array(frames[0].width * frames[0].height);
for (let p = 0; p < grain.length; p += 1) { const x = p % frames[0].width, y = (p / frames[0].width) | 0; grain[p] = ((Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1 + 1) % 1 * 5 - 2.5; }
for (const png of frames) for (let p = 0; p < grain.length; p += 1) for (let c = 0; c < 3; c += 1) { const k = p * 4 + c; png.data[k] = Math.max(0, Math.min(255, Math.round(png.data[k] + grain[p]))); }
const { width, height } = frames[0];
// One palette for every frame, so the backdrop doesn't flicker between frames.
const sample = [];
for (let i = 0; i < frames.length; i += 8) sample.push(frames[i].data);
const all = new Uint8Array(sample.reduce((n, d) => n + d.length, 0));
let o = 0; for (const d of sample) { all.set(d, o); o += d.length; }
const palette = quantize(all, 255, { format: "rgb565" });
const clear = palette.length;
const fullPalette = [...palette, [0, 0, 0]];
while (fullPalette.length < 256) fullPalette.push([0, 0, 0]);
const gif = GIFEncoder();
// After the first frame, a pixel whose colour is unchanged is written as transparent, so the
// previous frame shows through and the still background compresses to almost nothing.
let previous;
frames.forEach((png, i) => {
  const index = applyPalette(png.data, palette, "rgb565");
  if (!previous) {
    gif.writeFrame(index, width, height, { palette: fullPalette, delay: Number(delay), repeat: 0 });
  } else {
    const delta = new Uint8Array(index.length);
    for (let p = 0; p < index.length; p += 1) delta[p] = index[p] === previous[p] ? clear : index[p];
    gif.writeFrame(delta, width, height, { delay: Number(delay), transparent: true, transparentIndex: clear, dispose: 1 });
  }
  previous = index;
});
gif.finish();
writeFileSync(out, gif.bytes());
console.log(`${frames.length} frames ${width}x${height}, ${(gif.bytes().length / 1e6).toFixed(2)} MB`);
