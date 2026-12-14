/* Генератор PDF-комплектов шаблонов звёзд «НЕБОСВОД»:
 *   - assets/templates/zvezdy.pdf   (Вариант 1: листы А4 с угловыми метками)
 *   - assets/templates/fat-star.pdf (Вариант 2: двусторонняя толстая звезда для вырезания)
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFile } = require('child_process');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'assets', 'templates');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml'
};

function findChrome() {
  const candidates = [
    process.env.CHROME,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser'
  ].filter(Boolean);
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) {
    console.error('Chrome/Chromium не найден. Укажи путь в переменной CHROME.');
    process.exit(1);
  }
  return found;
}

function serve() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = decodeURIComponent(req.url.split('?')[0]);
      const file = path.normalize(path.join(ROOT, url === '/' ? '/print.html' : url));
      if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        res.writeHead(404);
        return res.end();
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function renderPdf(chrome, url, outPath, profile) {
  return new Promise((resolve, reject) => {
    execFile(chrome, [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      `--user-data-dir=${profile}`,
      '--virtual-time-budget=5000',
      '--no-pdf-header-footer',
      '--print-to-pdf-no-header',
      `--print-to-pdf=${outPath}`,
      url
    ], { timeout: 30000 }, (err, _stdout, stderr) => {
      if (err) reject(new Error(stderr || err.message));
      else resolve();
    });
  });
}

(async function main() {
  const chrome = findChrome();
  const server = await serve();
  const port = server.address().port;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nebosvod-pdf-'));

  try {
    await renderPdf(chrome, `http://127.0.0.1:${port}/print.html?pdf=1&variant=2&mode=form`, path.join(OUT, 'fat-star.pdf'), profile);
    console.log('PDF готов:', path.join(OUT, 'fat-star.pdf'));
    await renderPdf(chrome, `http://127.0.0.1:${port}/print.html?pdf=1&variant=2&mode=blank`, path.join(OUT, 'fat-star-blank.pdf'), profile);
    console.log('PDF готов:', path.join(OUT, 'fat-star-blank.pdf'));
  } finally {
    server.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
})();
