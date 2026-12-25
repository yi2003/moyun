// Regenerates the subset webfonts in src/assets from the characters used by the UI.
// Run `node scripts/fonts.mjs` after changing UI text. Both families are under the SIL Open Font License.
import { readdir, readFile, writeFile } from 'node:fs/promises';

const root = new URL('..', import.meta.url);
const dir = new URL('src/ui/', root);
let text = '';
for (const f of await readdir(dir)) text += await readFile(new URL(f, dir), 'utf8');
text += await readFile(new URL('src/engine/types.ts', root), 'utf8');
const ascii = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).join('');
const all = [...new Set((text.match(/[　-鿿＀-￯…×]/g) ?? []).concat([...ascii]))].sort().join('');

const fonts = [
  { family: 'Ma Shan Zheng', weight: 400, chars: '墨韵作品集', file: 'brush.woff2' },
  { family: 'Noto Serif SC', weight: 500, chars: all, file: 'serif.woff2' },
];
for (const { family, weight, chars, file } of fonts) {
  const css = await get(
    `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family)}:wght@${weight}&text=${encodeURIComponent(chars)}`,
  ).then((r) => r.text());
  const url = css.match(/url\((https:\/\/fonts\.gstatic\.com\/[^)]+)\) format\('woff2'\)/)?.[1];
  if (!url) throw new Error(`No woff2 for ${family}:\n${css}`);
  const data = Buffer.from(await (await get(url)).arrayBuffer());
  if (data.toString('latin1', 0, 4) !== 'wOF2') throw new Error(`${family}: not a woff2 file`);
  await writeFile(new URL(`src/assets/${file}`, root), data);
  console.log(`${file}: ${chars.length} characters, ${(data.length / 1024).toFixed(1)} kB`);
}

async function get(url) {
  // The API picks the format from the user agent.
  const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36' } });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r;
}
