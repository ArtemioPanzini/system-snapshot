// Сборка страницы: node render.mjs <page.src.html> <index.html>
// Каждый <pre class="mermaid"> заменяется готовым SVG, чтобы файл открывался без интернета.
// Сломанная схема или внешний ресурс — ошибка и код 1; итоговый файл тогда не пишется.
// Нужны только Node и любой Chromium/Chrome; другой путь к браузеру — в CHROME_PATH.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [src, out] = process.argv.slice(2);
if (!src || !out || src === out) {
  console.error('Нужно: node render.mjs <page.src.html> <index.html> (разные файлы)');
  process.exit(2);
}

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const roots = [process.env.PLAYWRIGHT_BROWSERS_PATH, join(homedir(), '.cache/ms-playwright'), '/opt/pw-browsers'];
  for (const root of roots) {
    if (!root || !existsSync(root)) continue;
    const dirs = readdirSync(root).filter((d) => /^chromium-\d+$/.test(d))
      .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
    for (const d of dirs) for (const sub of ['chrome-linux64', 'chrome-linux']) {
      const p = join(root, d, sub, 'chrome');
      if (existsSync(p)) return p;
    }
  }
  for (const dir of (process.env.PATH ?? '').split(':')) {
    for (const name of ['google-chrome', 'chromium', 'chromium-browser']) {
      if (dir && existsSync(join(dir, name))) return join(dir, name);
    }
  }
  for (const p of ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium']) if (existsSync(p)) return p;
  console.error('Не найден Chromium: укажи путь в CHROME_PATH');
  process.exit(2);
}

function renderAll(sources) {
  const tmp = mkdtempSync(join(tmpdir(), 'mermaid-render-'));
  try {
    const lib = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), 'vendor/mermaid.min.js'));
    const input = Buffer.from(JSON.stringify(sources)).toString('base64');
    writeFileSync(join(tmp, 'page.html'), `<!doctype html><meta charset="utf-8"><body>
<script src="${lib}"></script><script>
const utf8 = (b) => new TextDecoder().decode(Uint8Array.from(atob(b), (c) => c.charCodeAt(0)));
const b64 = (s) => { let r = ''; for (const c of new TextEncoder().encode(s)) r += String.fromCharCode(c); return btoa(r); };
(async () => {
  const wide = { useMaxWidth: false };
  mermaid.initialize({ startOnLoad: false, theme: 'neutral', securityLevel: 'strict',
    flowchart: wide, sequence: wide, state: wide, er: wide });
  const res = [];
  for (const [i, raw] of JSON.parse(utf8('${input}')).entries()) {
    const t = document.createElement('textarea');
    t.innerHTML = raw;
    try { res.push({ svg: (await mermaid.render('d' + (i + 1), t.value.trim())).svg }); }
    catch (e) { res.push({ error: String(e?.message ?? e) }); }
  }
  document.body.innerHTML = '<i id="result">' + b64(JSON.stringify(res)) + '</i>';
})();
</script></body>`);
    const dom = execFileSync(findChrome(), ['--headless', '--no-sandbox', '--disable-gpu',
      `--user-data-dir=${join(tmp, 'profile')}`, '--virtual-time-budget=60000', '--dump-dom',
      pathToFileURL(join(tmp, 'page.html')).href],
    { encoding: 'utf8', maxBuffer: 1 << 28, timeout: 120000, stdio: ['ignore', 'pipe', 'ignore'] });
    const m = dom.match(/<i id="result">([^<]*)<\/i>/);
    if (!m) throw new Error('Chromium не вернул схемы');
    return JSON.parse(Buffer.from(m[1], 'base64').toString('utf8'));
  } finally { rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); }
}

const html = readFileSync(src, 'utf8');
const errors = [];
const external = /<(?:script|img|iframe|source|video|audio)\b[^>]*\bsrc\s*=\s*["']?(?:https?:)?\/\/[^"'\s>]+|<link\b[^>]*\bhref\s*=\s*["']?(?:https?:)?\/\/[^"'\s>]+|@import[^;]*\/\/[^;]+|url\(\s*["']?(?:https?:)?\/\/[^)]+/gi;
for (const m of html.matchAll(external)) errors.push(`внешний ресурс: ${m[0].slice(0, 120)}`);

const block = /<pre\b[^>]*\bclass\s*=\s*["'][^"']*\bmermaid\b[^"']*["'][^>]*>([\s\S]*?)<\/pre>/gi;
const sources = [...html.matchAll(block)].map((m) => m[1]);
const rendered = sources.length ? renderAll(sources) : [];
rendered.forEach((r, i) => {
  if (r.error) errors.push(`схема ${i + 1} («${sources[i].trim().split('\n')[0]}»): ${r.error}`);
});

if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
let n = 0;
const result = html.replace(block, () => `<div class="diagram">${rendered[n++].svg}</div>`);
writeFileSync(out, result);
console.log(`${out}: схем ${n}, ${Math.round(Buffer.byteLength(result) / 1024)} КБ`);
