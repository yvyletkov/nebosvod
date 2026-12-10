// Сервер проекта «НЕБОСВОД»: статика + API классов, звёзд, архива и OCR (Polza.AI + fallback).
// Без внешних npm-зависимостей: node server.js → http://localhost:8000
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
const PORT = Number(process.env.PORT) || 8000;
const MAX_BODY = 20 * 1024 * 1024; // 20 МБ (2 оригинала + вырезанная звезда)

// Загрузка .env вручную (без зависимости dotenv), если файл лежит рядом
(function loadDotEnv() {
  const envPath = path.join(ROOT, '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = val;
  }
})();

const LIMITS = {
  skies: Number(process.env.SKY_MAX_ROOMS) || 300,
  skiesPerHour: Number(process.env.SKY_ROOMS_PER_HOUR) || 10,
  starsPerSky: Number(process.env.SKY_MAX_STARS) || 120,
  ocrPerHour: Number(process.env.SKY_OCR_PER_HOUR) || 80,
  imgBytes: 6 * 1024 * 1024,
  dataMB: Number(process.env.SKY_MAX_DATA_MB) || 4096
};

const OCR_CONFIG = {
  apiBase: (process.env.OCR_API_BASE || process.env.POLZA_API_BASE || 'https://polza.ai/api/v1').replace(/\/+$/, ''),
  apiKey: process.env.POLZA_API_KEY || process.env.OCR_API_KEY || '',
  model: process.env.POLZA_OCR_MODEL || process.env.OCR_MODEL || 'openai/gpt-4o-mini',
  timeoutMs: Number(process.env.OCR_TIMEOUT_MS) || 30000
};

const DATA_DIR = path.join(ROOT, 'data');
const SKIES_DIR = path.join(DATA_DIR, 'skies');
fs.mkdirSync(SKIES_DIR, { recursive: true });

const ID_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const SKY_ID_RE = /^[abcdefghjkmnpqrstuvwxyz23456789]{10}$/;
const STAR_ID_RE = /^[a-z0-9_-]{4,32}$/;

function newSkyId() {
  const bytes = crypto.randomBytes(10);
  let s = '';
  for (let i = 0; i < 10; i++) s += ID_ALPHABET[bytes[i] % ID_ALPHABET.length];
  return SKY_ID_RE.test(s) ? s : newSkyId();
}

function newStarId() {
  return 's_' + Date.now().toString(36) + '_' + crypto.randomBytes(3).toString('hex');
}

function currentSchoolYear() {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth() + 1; // 1..12
  return m >= 8 ? `${y}/${y + 1}` : `${y - 1}/${y}`;
}

function clientKey(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || req.socket.remoteAddress || '?';
}

// ── простейшие счётчики частоты запросов ────────────────────────────────────
function makeRateLimiter(windowMs, maxCount) {
  const hits = new Map();
  return (key) => {
    const now = Date.now();
    const list = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (list.length >= maxCount) return false;
    list.push(now);
    hits.set(key, list);
    return true;
  };
}
const allowCreateSky = makeRateLimiter(3600 * 1000, LIMITS.skiesPerHour);
const allowOcr = makeRateLimiter(3600 * 1000, LIMITS.ocrPerHour);

// ── учёт размера data/ ──────────────────────────────────────────────────────
let dataSizeCache = { bytes: 0, at: 0 };
function dataBytes() {
  if (Date.now() - dataSizeCache.at < 60 * 1000) return dataSizeCache.bytes;
  let total = 0;
  const walk = (dir) => {
    let items = [];
    try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const it of items) {
      const full = path.join(dir, it.name);
      if (it.isDirectory()) walk(full);
      else { try { total += fs.statSync(full).size; } catch {} }
    }
  };
  walk(DATA_DIR);
  dataSizeCache = { bytes: total, at: Date.now() };
  return total;
}
function diskFull() {
  return dataBytes() > LIMITS.dataMB * 1024 * 1024;
}

// ── пути класса и звёзд ─────────────────────────────────────────────────────
function skyPaths(id) {
  const dir = path.join(SKIES_DIR, id);
  return {
    id,
    dir,
    meta: path.join(dir, 'meta.json'),
    starsDir: path.join(dir, 'stars')
  };
}

function starPaths(skyId, starId) {
  const dir = path.join(SKIES_DIR, skyId, 'stars', starId);
  return {
    id: starId,
    dir,
    meta: path.join(dir, 'meta.json')
  };
}

function readJson(filePath, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = filePath + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

// ── пароли (scrypt) ─────────────────────────────────────────────────────────
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt:${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  if (!stored) return true;
  const parts = String(stored).split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hex] = parts;
  const derived = crypto.scryptSync(String(password || ''), salt, 64);
  const expected = Buffer.from(hex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function checkTeacherAuth(req, meta) {
  if (!meta.passHash) return true;
  const pass = req.headers['x-sky-pass'] || '';
  return verifyPassword(pass, meta.passHash);
}

// ── изображения (dataURL → файл на диске) ─────────────────────────────────────
function parseDataUrl(dataUrl) {
  const m = /^data:(image\/(png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=]+)$/i.exec(String(dataUrl || ''));
  if (!m) return null;
  const ext = m[2].toLowerCase() === 'jpeg' ? 'jpg' : m[2].toLowerCase();
  const buf = Buffer.from(m[3], 'base64');
  if (!buf.length || buf.length > LIMITS.imgBytes) return null;
  return { ext, buf, mime: 'image/' + (ext === 'jpg' ? 'jpeg' : ext) };
}

function saveImageFile(dir, baseName, dataUrl) {
  const parsed = parseDataUrl(dataUrl);
  if (!parsed) return null;
  for (const oldExt of ['png', 'jpg', 'webp']) {
    const oldPath = path.join(dir, `${baseName}.${oldExt}`);
    if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
  }
  const fileName = `${baseName}.${parsed.ext}`;
  fs.writeFileSync(path.join(dir, fileName), parsed.buf);
  dataSizeCache.at = 0;
  return fileName;
}

function findImageFile(dir, baseName) {
  for (const ext of ['png', 'jpg', 'webp']) {
    const p = path.join(dir, `${baseName}.${ext}`);
    if (fs.existsSync(p)) return { path: p, fileName: `${baseName}.${ext}`, ext };
  }
  return null;
}

// ── HTTP helpers ────────────────────────────────────────────────────────────
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf'
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex, nofollow'
  });
  res.end(body);
}

function sendFile(res, filePath, cacheControl = 'no-cache') {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    res.writeHead(404);
    return res.end('Not found');
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': cacheControl,
    'X-Robots-Tag': 'noindex, nofollow'
  });
  fs.createReadStream(filePath).pipe(res);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('Слишком большой запрос (лимит 20 МБ)'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Некорректный JSON'), { status: 400 }));
      }
    });
    req.on('error', (err) => reject(err));
  });
}

// ── Нормализация ответов звезды ─────────────────────────────────────────────
const ANSWER_KEYS = ['game', 'movie', 'music', 'hobby', 'dream', 'talent'];

function sanitizeAnswers(raw) {
  const out = {};
  const src = raw && typeof raw === 'object' ? raw : {};
  for (const k of ANSWER_KEYS) {
    out[k] = String(src[k] || '').trim().slice(0, 400);
  }
  return out;
}

function sanitizeName(raw) {
  return String(raw || '').trim().slice(0, 80);
}

function publicStar(skyId, starMeta, dir) {
  const cutout = findImageFile(dir, 'front-cutout');
  const frontOrig = findImageFile(dir, 'front-original');
  const backOrig = findImageFile(dir, 'back-original');
  const base = `/api/s/${skyId}/stars/${starMeta.id}/img`;
  return {
    id: starMeta.id,
    name: starMeta.name,
    template: starMeta.template || 'classic5',
    schoolYear: starMeta.schoolYear || currentSchoolYear(),
    archived: Boolean(starMeta.archived),
    created: starMeta.created,
    updated: starMeta.updated || starMeta.created,
    answers: sanitizeAnswers(starMeta.answers),
    trail: Array.isArray(starMeta.trail) ? starMeta.trail : [],
    ocrMeta: starMeta.ocrMeta || null,
    frontCutoutUrl: cutout ? `${base}/${cutout.fileName}?v=${encodeURIComponent(starMeta.updated || starMeta.created)}` : null,
    frontOriginalUrl: frontOrig ? `${base}/${frontOrig.fileName}?v=${encodeURIComponent(starMeta.updated || starMeta.created)}` : null,
    backOriginalUrl: backOrig ? `${base}/${backOrig.fileName}?v=${encodeURIComponent(starMeta.updated || starMeta.created)}` : null
  };
}

function listStars(skyId) {
  const sp = skyPaths(skyId);
  if (!fs.existsSync(sp.starsDir)) return [];
  const entries = fs.readdirSync(sp.starsDir, { withFileTypes: true });
  const result = [];
  for (const ent of entries) {
    if (!ent.isDirectory() || !STAR_ID_RE.test(ent.name)) continue;
    const stDir = path.join(sp.starsDir, ent.name);
    const meta = readJson(path.join(stDir, 'meta.json'));
    if (!meta) continue;
    result.push(publicStar(skyId, meta, stDir));
  }
  result.sort((a, b) => a.created - b.created);
  return result;
}

// ── OCR через Polza.AI (OpenAI-совместимый Vision API) ──────────────────────
async function runPolzaOcr(imageDataUrl) {
  if (!OCR_CONFIG.apiKey) {
    return { ok: false, fallback: 'client', reason: 'API-ключ Polza.AI не настроен на сервере' };
  }

  const prompt = [
    'Ты распознаёшь детскую рукописную анкету на русском языке (обратная сторона бумажной звезды).',
    'Сверху листа может быть строка «Имя и фамилия:», а ниже 6 пронумерованных вопросов:',
    '1. Какая моя любимая игра?',
    '2. Какой мой любимый фильм или мультфильм?',
    '3. Какую музыку я люблю слушать?',
    '4. Чем я люблю заниматься в свободное время?',
    '5. Куда я мечтаю отправиться?',
    '6. Что у меня получается особенно хорошо?',
    '',
    'Распознай рукописный текст максимально бережно и точно. Не придумывай ответы, если поле пустое или нечитаемое — оставь пустую строку "".',
    'Верни СТРОГО валидный JSON-объект без markdown-блоков и лишнего текста:',
    '{"name":"","answers":{"game":"","movie":"","music":"","hobby":"","dream":"","talent":""}}'
  ].join('\n');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OCR_CONFIG.timeoutMs);

  try {
    const resp = await fetch(`${OCR_CONFIG.apiBase}/chat/completions`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${OCR_CONFIG.apiKey}`
      },
      body: JSON.stringify({
        model: OCR_CONFIG.model,
        temperature: 0.1,
        max_tokens: 900,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: prompt },
              { type: 'image_url', image_url: { url: imageDataUrl } }
            ]
          }
        ]
      })
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      return {
        ok: false,
        fallback: 'client',
        reason: `Polza.AI вернул ${resp.status}: ${errText.slice(0, 140)}`
      };
    }

    const payload = await resp.json();
    const rawContent = payload?.choices?.[0]?.message?.content || '';
    const cleaned = String(rawContent)
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();

    const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      return { ok: false, fallback: 'client', reason: 'Модель вернула ответ не в формате JSON' };
    }

    const parsed = JSON.parse(jsonMatch[0]);
    return {
      ok: true,
      provider: 'polza',
      model: OCR_CONFIG.model,
      name: sanitizeName(parsed.name),
      answers: sanitizeAnswers(parsed.answers)
    };
  } catch (err) {
    return {
      ok: false,
      fallback: 'client',
      reason: err.name === 'AbortError' ? 'Таймаут запроса к Polza.AI' : String(err.message || err)
    };
  } finally {
    clearTimeout(timer);
  }
}

// ── Маршрутизатор HTTP ──────────────────────────────────────────────────────
const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = decodeURIComponent(urlObj.pathname);
  const method = req.method.toUpperCase();

  try {
    // ── Страницы ──────────────────────────────────────────────────────────
    if (method === 'GET') {
      if (pathname === '/' || pathname === '/index.html') {
        return sendFile(res, path.join(ROOT, 'index.html'));
      }
      if (pathname === '/print.html') {
        return sendFile(res, path.join(ROOT, 'print.html'));
      }
      if (pathname === '/zvezdy.pdf') {
        return sendFile(res, path.join(ROOT, 'assets', 'templates', 'zvezdy.pdf'), 'public, max-age=3600');
      }

      const mSkyPage = /^\/s\/([abcdefghjkmnpqrstuvwxyz23456789]{10})(?:\/(capture|admin))?\/?$/.exec(pathname);
      if (mSkyPage) {
        const skyId = mSkyPage[1];
        const sub = mSkyPage[2];
        if (!fs.existsSync(skyPaths(skyId).meta)) {
          return sendFile(res, path.join(ROOT, 'index.html'));
        }
        if (sub === 'capture') return sendFile(res, path.join(ROOT, 'capture.html'));
        if (sub === 'admin') return sendFile(res, path.join(ROOT, 'admin.html'));
        return sendFile(res, path.join(ROOT, 'sky.html'));
      }

      // Статика: /assets/... и /vendor/...
      if (pathname.startsWith('/assets/') || pathname.startsWith('/vendor/')) {
        const safePath = path.normalize(path.join(ROOT, pathname));
        if (!safePath.startsWith(path.join(ROOT, 'assets') + path.sep) &&
            !safePath.startsWith(path.join(ROOT, 'vendor') + path.sep)) {
          res.writeHead(403);
          return res.end('Forbidden');
        }
        const cache = pathname.startsWith('/vendor/') ? 'public, max-age=86400' : 'public, max-age=300';
        return sendFile(res, safePath, cache);
      }
    }

    // ── API: Создание комнаты класса ──────────────────────────────────────
    if (method === 'POST' && pathname === '/api/skies') {
      if (!allowCreateSky(clientKey(req))) {
        return sendJson(res, 429, { error: 'Слишком много новых небосводов с вашего адреса. Попробуйте чуть позже.' });
      }
      if (diskFull()) {
        return sendJson(res, 507, { error: 'Хранилище сервера заполнено' });
      }
      const existingCount = fs.readdirSync(SKIES_DIR).length;
      if (existingCount >= LIMITS.skies) {
        return sendJson(res, 507, { error: 'Достигнут лимит классов на сервере' });
      }

      const body = await readJsonBody(req);
      const name = String(body.name || 'Наш класс').trim().slice(0, 80) || 'Наш класс';
      const password = String(body.password || '').trim();
      const schoolYear = String(body.schoolYear || currentSchoolYear()).trim().slice(0, 20) || currentSchoolYear();

      let id = newSkyId();
      while (fs.existsSync(skyPaths(id).dir)) id = newSkyId();

      const sp = skyPaths(id);
      fs.mkdirSync(sp.starsDir, { recursive: true });
      const meta = {
        id,
        name,
        schoolYear,
        archivedYears: [],
        created: Date.now(),
        passHash: password ? hashPassword(password) : null,
        starOfWeek: null
      };
      writeJson(sp.meta, meta);

      return sendJson(res, 201, {
        id: meta.id,
        name: meta.name,
        schoolYear: meta.schoolYear,
        created: meta.created,
        locked: Boolean(meta.passHash)
      });
    }

    // ── API: OCR рукописной обратной стороны ──────────────────────────────
    if (method === 'POST' && pathname === '/api/ocr') {
      const body = await readJsonBody(req);
      const skyId = String(body.skyId || '');
      if (!SKY_ID_RE.test(skyId) || !fs.existsSync(skyPaths(skyId).meta)) {
        return sendJson(res, 404, { error: 'Небосвод не найден' });
      }
      if (!allowOcr(clientKey(req))) {
        return sendJson(res, 200, { ok: false, fallback: 'client', reason: 'Превышен часовой лимит OCR-запросов' });
      }
      const parsed = parseDataUrl(body.image);
      if (!parsed) {
        return sendJson(res, 400, { error: 'Некорректное изображение для распознавания' });
      }
      const result = await runPolzaOcr(body.image);
      return sendJson(res, 200, result);
    }

    // ── API внутри конкретного класса: /api/s/<id>/... ───────────────────
    const mApi = /^\/api\/s\/([abcdefghjkmnpqrstuvwxyz23456789]{10})(\/.*)?$/.exec(pathname);
    if (!mApi) {
      return sendJson(res, 404, { error: 'Маршрут не найден' });
    }

    const skyId = mApi[1];
    const subPath = mApi[2] || '';
    const sp = skyPaths(skyId);
    const skyMeta = readJson(sp.meta);
    if (!skyMeta) {
      return sendJson(res, 404, { error: 'Небосвод не найден' });
    }

    // Картинки звезды: GET /api/s/<id>/stars/<sid>/img/<file>
    const mImg = /^\/stars\/([a-z0-9_-]{4,32})\/img\/(front-cutout|front-original|back-original)\.(png|jpg|webp)$/.exec(subPath);
    if (method === 'GET' && mImg) {
      const imgFile = path.join(sp.starsDir, mImg[1], `${mImg[2]}.${mImg[3]}`);
      return sendFile(res, imgFile, 'public, max-age=31536000, immutable');
    }

    // GET /meta
    if (method === 'GET' && subPath === '/meta') {
      const stars = listStars(skyId);
      const activeCount = stars.filter((s) => !s.archived).length;
      const archivedCount = stars.filter((s) => s.archived).length;
      return sendJson(res, 200, {
        id: skyMeta.id,
        name: skyMeta.name,
        schoolYear: skyMeta.schoolYear || currentSchoolYear(),
        archivedYears: Array.isArray(skyMeta.archivedYears) ? skyMeta.archivedYears : [],
        created: skyMeta.created,
        locked: Boolean(skyMeta.passHash),
        starCount: activeCount,
        archivedCount,
        starOfWeek: skyMeta.starOfWeek || null,
        ocrConfigured: Boolean(OCR_CONFIG.apiKey)
      });
    }

    // POST /auth
    if (method === 'POST' && subPath === '/auth') {
      const body = await readJsonBody(req);
      const ok = verifyPassword(body.password || '', skyMeta.passHash);
      return sendJson(res, ok ? 200 : 403, { ok });
    }

    // POST /password 🔒
    if (method === 'POST' && subPath === '/password') {
      if (!checkTeacherAuth(req, skyMeta)) {
        return sendJson(res, 403, { error: 'Неверный пароль учителя' });
      }
      const body = await readJsonBody(req);
      const nextPass = String(body.password || '').trim();
      skyMeta.passHash = nextPass ? hashPassword(nextPass) : null;
      writeJson(sp.meta, skyMeta);
      return sendJson(res, 200, { ok: true, locked: Boolean(skyMeta.passHash) });
    }

    // PATCH /meta 🔒
    if (method === 'PATCH' && subPath === '/meta') {
      if (!checkTeacherAuth(req, skyMeta)) {
        return sendJson(res, 403, { error: 'Нужен пароль учителя' });
      }
      const body = await readJsonBody(req);
      if (typeof body.name === 'string' && body.name.trim()) {
        skyMeta.name = body.name.trim().slice(0, 80);
      }
      if (typeof body.schoolYear === 'string' && body.schoolYear.trim()) {
        skyMeta.schoolYear = body.schoolYear.trim().slice(0, 20);
      }
      writeJson(sp.meta, skyMeta);
      return sendJson(res, 200, {
        id: skyMeta.id,
        name: skyMeta.name,
        schoolYear: skyMeta.schoolYear
      });
    }

    // DELETE /api/s/<id> 🔒
    if (method === 'DELETE' && (subPath === '' || subPath === '/')) {
      if (!checkTeacherAuth(req, skyMeta)) {
        return sendJson(res, 403, { error: 'Нужен пароль учителя' });
      }
      fs.rmSync(sp.dir, { recursive: true, force: true });
      dataSizeCache.at = 0;
      return sendJson(res, 200, { ok: true });
    }

    // GET /stars
    if (method === 'GET' && subPath === '/stars') {
      const filter = urlObj.searchParams.get('year') || 'active';
      let stars = listStars(skyId);
      if (filter === 'active') {
        stars = stars.filter((s) => !s.archived);
      } else if (filter === 'archived') {
        stars = stars.filter((s) => s.archived);
      } else if (filter !== 'all') {
        stars = stars.filter((s) => s.schoolYear === filter);
      }
      return sendJson(res, 200, { stars });
    }

    // POST /stars — добавление звезды учеником (или учителем)
    if (method === 'POST' && subPath === '/stars') {
      if (diskFull()) {
        return sendJson(res, 507, { error: 'На сервере закончилось место' });
      }
      const existing = listStars(skyId);
      if (existing.length >= LIMITS.starsPerSky) {
        return sendJson(res, 507, { error: 'В этом классе достигнут лимит звёзд' });
      }

      const body = await readJsonBody(req);
      const name = sanitizeName(body.name);
      if (!name) {
        return sendJson(res, 400, { error: 'Укажите имя ребёнка' });
      }
      if (!body.frontCutout || !body.frontOriginal || !body.backOriginal) {
        return sendJson(res, 400, { error: 'Нужны фотографии обеих сторон звезды' });
      }

      const starId = newStarId();
      const stp = starPaths(skyId, starId);
      fs.mkdirSync(stp.dir, { recursive: true });

      const fCut = saveImageFile(stp.dir, 'front-cutout', body.frontCutout);
      const fOrig = saveImageFile(stp.dir, 'front-original', body.frontOriginal);
      const bOrig = saveImageFile(stp.dir, 'back-original', body.backOriginal);

      if (!fCut || !fOrig || !bOrig) {
        fs.rmSync(stp.dir, { recursive: true, force: true });
        return sendJson(res, 400, { error: 'Не удалось сохранить изображения (ожидаются PNG/JPEG до 6 МБ)' });
      }

      const now = Date.now();
      const starMeta = {
        id: starId,
        name,
        template: String(body.template || 'classic5').slice(0, 30),
        schoolYear: String(body.schoolYear || skyMeta.schoolYear || currentSchoolYear()).slice(0, 20),
        archived: false,
        created: now,
        updated: now,
        answers: sanitizeAnswers(body.answers),
        trail: [],
        ocrMeta: body.ocrMeta && typeof body.ocrMeta === 'object' ? {
          provider: String(body.ocrMeta.provider || 'manual').slice(0, 30),
          model: String(body.ocrMeta.model || '').slice(0, 60)
        } : null
      };
      writeJson(stp.meta, starMeta);
      return sendJson(res, 201, { star: publicStar(skyId, starMeta, stp.dir) });
    }

    // Операции с конкретной звездой: /stars/<sid>...
    const mStar = /^\/stars\/([a-z0-9_-]{4,32})(\/trail(?:\/([a-z0-9_-]{4,32}))?)?$/.exec(subPath);
    if (mStar) {
      const starId = mStar[1];
      const isTrail = Boolean(mStar[2]);
      const trailId = mStar[3];
      const stp = starPaths(skyId, starId);
      const starMeta = readJson(stp.meta);
      if (!starMeta) {
        return sendJson(res, 404, { error: 'Звезда не найдена' });
      }

      if (!checkTeacherAuth(req, skyMeta)) {
        return sendJson(res, 403, { error: 'Нужен пароль учителя' });
      }

      // POST /stars/<sid>/trail — добавить запись в «Звёздный след»
      if (method === 'POST' && isTrail && !trailId) {
        const body = await readJsonBody(req);
        const text = String(body.text || '').trim().slice(0, 300);
        if (!text) return sendJson(res, 400, { error: 'Текст записи пустой' });
        const allowedTypes = ['hobby', 'achievement', 'event', 'skill'];
        const type = allowedTypes.includes(body.type) ? body.type : 'achievement';
        const entry = {
          id: 'tr_' + crypto.randomBytes(4).toString('hex'),
          type,
          text,
          date: String(body.date || new Date().toISOString().slice(0, 10)).slice(0, 20)
        };
        starMeta.trail = Array.isArray(starMeta.trail) ? starMeta.trail : [];
        starMeta.trail.unshift(entry);
        starMeta.updated = Date.now();
        writeJson(stp.meta, starMeta);
        return sendJson(res, 201, { star: publicStar(skyId, starMeta, stp.dir) });
      }

      // DELETE /stars/<sid>/trail/<tid>
      if (method === 'DELETE' && isTrail && trailId) {
        starMeta.trail = (starMeta.trail || []).filter((t) => t.id !== trailId);
        starMeta.updated = Date.now();
        writeJson(stp.meta, starMeta);
        return sendJson(res, 200, { star: publicStar(skyId, starMeta, stp.dir) });
      }

      // PATCH /stars/<sid> — обновить имя, ответы, архив, или повторно загрузить фото
      if (method === 'PATCH' && !isTrail) {
        const body = await readJsonBody(req);
        if (typeof body.name === 'string' && body.name.trim()) {
          starMeta.name = sanitizeName(body.name);
        }
        if (body.answers && typeof body.answers === 'object') {
          starMeta.answers = sanitizeAnswers(body.answers);
        }
        if (typeof body.template === 'string' && body.template.trim()) {
          starMeta.template = body.template.trim().slice(0, 30);
        }
        if (typeof body.archived === 'boolean') {
          starMeta.archived = body.archived;
        }
        if (typeof body.schoolYear === 'string' && body.schoolYear.trim()) {
          starMeta.schoolYear = body.schoolYear.trim().slice(0, 20);
        }
        if (body.frontCutout) saveImageFile(stp.dir, 'front-cutout', body.frontCutout);
        if (body.frontOriginal) saveImageFile(stp.dir, 'front-original', body.frontOriginal);
        if (body.backOriginal) saveImageFile(stp.dir, 'back-original', body.backOriginal);
        if (body.ocrMeta && typeof body.ocrMeta === 'object') {
          starMeta.ocrMeta = {
            provider: String(body.ocrMeta.provider || 'manual').slice(0, 30),
            model: String(body.ocrMeta.model || '').slice(0, 60)
          };
        }
        starMeta.updated = Date.now();
        writeJson(stp.meta, starMeta);
        return sendJson(res, 200, { star: publicStar(skyId, starMeta, stp.dir) });
      }

      // DELETE /stars/<sid>
      if (method === 'DELETE' && !isTrail) {
        fs.rmSync(stp.dir, { recursive: true, force: true });
        if (skyMeta.starOfWeek && skyMeta.starOfWeek.starId === starId) {
          skyMeta.starOfWeek = null;
          writeJson(sp.meta, skyMeta);
        }
        dataSizeCache.at = 0;
        return sendJson(res, 200, { ok: true });
      }
    }

    // POST /archive-year 🔒 — архивировать активные звёзды и перейти к следующему учебному году
    if (method === 'POST' && subPath === '/archive-year') {
      if (!checkTeacherAuth(req, skyMeta)) {
        return sendJson(res, 403, { error: 'Нужен пароль учителя' });
      }
      const body = await readJsonBody(req);
      const archiveLabel = String(body.archiveYear || skyMeta.schoolYear || currentSchoolYear()).trim().slice(0, 20);
      const nextYear = String(body.nextYear || currentSchoolYear()).trim().slice(0, 20);

      let archivedCount = 0;
      if (fs.existsSync(sp.starsDir)) {
        for (const ent of fs.readdirSync(sp.starsDir, { withFileTypes: true })) {
          if (!ent.isDirectory()) continue;
          const stp = starPaths(skyId, ent.name);
          const sm = readJson(stp.meta);
          if (!sm || sm.archived) continue;
          sm.archived = true;
          sm.schoolYear = sm.schoolYear || archiveLabel;
          sm.updated = Date.now();
          writeJson(stp.meta, sm);
          archivedCount++;
        }
      }

      const years = new Set(Array.isArray(skyMeta.archivedYears) ? skyMeta.archivedYears : []);
      if (archivedCount > 0) years.add(archiveLabel);
      skyMeta.archivedYears = Array.from(years).sort().reverse();
      skyMeta.schoolYear = nextYear;
      skyMeta.starOfWeek = null;
      writeJson(sp.meta, skyMeta);

      return sendJson(res, 200, {
        ok: true,
        archivedCount,
        schoolYear: skyMeta.schoolYear,
        archivedYears: skyMeta.archivedYears
      });
    }

    // POST /star-of-week 🔒 — задать, открыть или сбросить «Звезду недели»
    if (method === 'POST' && subPath === '/star-of-week') {
      if (!checkTeacherAuth(req, skyMeta)) {
        return sendJson(res, 403, { error: 'Нужен пароль учителя' });
      }
      const body = await readJsonBody(req);
      if (!body || body.clear) {
        skyMeta.starOfWeek = null;
        writeJson(sp.meta, skyMeta);
        return sendJson(res, 200, { starOfWeek: null });
      }
      const starId = String(body.starId || '');
      const stp = starPaths(skyId, starId);
      const starMeta = readJson(stp.meta);
      if (!starMeta) {
        return sendJson(res, 404, { error: 'Выбранная звезда не найдена' });
      }
      const qKey = ANSWER_KEYS.includes(body.questionKey) ? body.questionKey : 'hobby';
      const factText = String(body.factText || starMeta.answers?.[qKey] || '').trim().slice(0, 400);
      if (!factText) {
        return sendJson(res, 400, { error: 'Текст факта для «Звезды недели» не может быть пустым' });
      }
      skyMeta.starOfWeek = {
        starId,
        starName: starMeta.name,
        questionKey: qKey,
        factText,
        revealed: Boolean(body.revealed),
        updatedAt: Date.now()
      };
      writeJson(sp.meta, skyMeta);
      return sendJson(res, 200, { starOfWeek: skyMeta.starOfWeek });
    }

    return sendJson(res, 404, { error: 'Неизвестный эндпоинт API' });
  } catch (err) {
    const status = err.status || 500;
    return sendJson(res, status, { error: err.message || 'Внутренняя ошибка сервера' });
  }
});

server.listen(PORT, () => {
  console.log(`НЕБОСВОД запущен: http://localhost:${PORT}/`);
  console.log(`OCR Polza.AI: ${OCR_CONFIG.apiKey ? `включён (${OCR_CONFIG.model})` : 'выключен (работает клиентский/ручной фолбэк)'}`);
});
