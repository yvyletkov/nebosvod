// Сервер проекта «НЕБОСВОД»: статика + API классов, звёзд, архива и OCR (Polza.AI + fallback).
// Хранилище: Supabase (Postgres + Storage) при наличии SUPABASE_URL и SUPABASE_SERVICE_ROLE_KEY,
// либо локальная папка data/skies/ по умолчанию.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createLocalStore, createSupabaseStore, parseDataUrl, sanitizeAnswers, ANSWER_KEYS } = require('./storage');
const { findSemanticConstellations } = require('./interests-ai');

const ROOT = __dirname;
const PORT = Number(process.env.PORT) || 8000;
const MAX_BODY = 20 * 1024 * 1024;

// Загрузка .env вручную (без dotenv)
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

const SUPA_URL = (process.env.SUPABASE_URL || '').trim();
const SUPA_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY || '').trim();
const SUPA_BUCKET = (process.env.SUPABASE_BUCKET || 'nebosvod').trim();

const store = (SUPA_URL && SUPA_KEY)
  ? createSupabaseStore({ url: SUPA_URL, serviceKey: SUPA_KEY, bucket: SUPA_BUCKET, imgBytes: LIMITS.imgBytes })
  : createLocalStore({ dataDir: path.join(ROOT, 'data'), maxDataMB: LIMITS.dataMB, imgBytes: LIMITS.imgBytes });

const ID_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const SKY_ID_RE = /^[abcdefghjkmnpqrstuvwxyz23456789]{10}$/;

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
  const m = now.getMonth() + 1;
  return m >= 8 ? `${y}/${y + 1}` : `${y - 1}/${y}`;
}

function clientKey(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || req.socket.remoteAddress || '?';
}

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
const allowConstellations = makeRateLimiter(3600 * 1000, 30);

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
  return verifyPassword(req.headers['x-sky-pass'] || '', meta.passHash);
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
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return Promise.resolve(req.body);
  }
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
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(Object.assign(new Error('Некорректный JSON'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

function sanitizeName(raw) {
  return String(raw || '').trim().slice(0, 80);
}

// ── OCR через Polza.AI ──────────────────────────────────────────────────────
async function runPolzaOcr(imageDataUrl, selectedModel) {
  const model = ['google/gemini-2.5-flash-lite', 'openai/gpt-4o-mini', 'qwen/qwen2.5-vl-72b-instruct'].includes(selectedModel) ? selectedModel : OCR_CONFIG.model;
  if (!OCR_CONFIG.apiKey) {
    return { ok: false, fallback: 'client', reason: 'API-ключ Polza.AI не настроен на сервере' };
  }

  const prompt = [
    'Ты распознаёшь детскую рукописную анкету на русском языке (обратная сторона бумажной звезды — может быть как на листе А4, так и вырезанной в форме звезды).',
    'Сверху может быть строка «Имя:» или «Имя и фамилия:», а ниже 6 пронумерованных вопросов:',
    '1. Какая моя любимая игра?',
    '2. Какой мой любимый фильм или мультфильм?',
    '3. Какую музыку я люблю слушать?',
    '4. Чем я люблю заниматься в свободное время?',
    '5. Куда я мечтаю отправиться?',
    '6. Что у меня получается особенно хорошо?',
    '',
    'Учитывай контекст детских интересов: названия игр, фильмов, персонажей и музыкальных исполнителей. Например, Росомаха — персонаж «Людей Икс». Сопоставляй возможные названия с видимыми буквами, но не добавляй слова и не угадывай, если букв недостаточно.',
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
        model: model,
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
      const reason = resp.status === 503 ? 'Polza.AI: провайдер модели временно недоступен. Попробуйте позже.'
        : resp.status === 429 ? 'Polza.AI: слишком много запросов. Попробуйте позже.'
        : resp.status === 401 || resp.status === 403 ? 'Polza.AI отклонил API-ключ. Проверьте настройки сервера.'
        : resp.status === 402 ? 'Polza.AI: недостаточно средств на балансе.'
        : `Polza.AI вернул ошибку ${resp.status}. Попробуйте позже.`;
      return { ok: false, fallback: 'client', reason };
    }

    const payload = await resp.json();
    const rawContent = payload?.choices?.[0]?.message?.content || '';
    const cleaned = String(rawContent).replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      return { ok: false, fallback: 'client', reason: 'Модель вернула ответ не в формате JSON' };
    }
    const parsed = JSON.parse(jsonMatch[0]);
    return {
      ok: true,
      provider: 'polza',
      model: model,
      name: sanitizeName(parsed.name),
      answers: sanitizeAnswers(parsed.answers)
    };
  } catch (err) {
    return {
      ok: false,
      fallback: 'client',
      reason: err.name === 'AbortError' ? 'Polza.AI не ответил вовремя. Попробуйте позже.' : 'Не удалось связаться с Polza.AI или обработать ответ. Попробуйте позже.'
    };
  } finally {
    clearTimeout(timer);
  }
}

// ── Маршрутизатор HTTP ──────────────────────────────────────────────────────
async function handleRequest(req, res) {
  try {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = decodeURIComponent(urlObj.pathname);
    const method = req.method.toUpperCase();
    if (method === 'GET') {
      if (pathname === '/' || pathname === '/index.html') return sendFile(res, path.join(ROOT, 'index.html'));
      if (pathname === '/sky.html') return sendFile(res, path.join(ROOT, 'sky.html'));
      if (pathname === '/capture.html') return sendFile(res, path.join(ROOT, 'capture.html'));
      if (pathname === '/admin.html') return sendFile(res, path.join(ROOT, 'admin.html'));
      if (pathname === '/print.html') return sendFile(res, path.join(ROOT, 'print.html'));
      if (pathname === '/zvezdy.pdf') return sendFile(res, path.join(ROOT, 'assets', 'templates', 'zvezdy.pdf'), 'public, max-age=3600');
      if (pathname === '/fat-star.pdf') return sendFile(res, path.join(ROOT, 'assets', 'templates', 'fat-star.pdf'), 'public, max-age=3600');
      if (pathname === '/fat-star-blank.pdf') return sendFile(res, path.join(ROOT, 'assets', 'templates', 'fat-star-blank.pdf'), 'public, max-age=3600');

      const mSkyPage = /^\/s\/([abcdefghjkmnpqrstuvwxyz23456789]{10})(?:\/(capture|admin))?\/?$/.exec(pathname);
      if (mSkyPage) {
        const skyId = mSkyPage[1];
        const sub = mSkyPage[2];
        const sky = await store.getSky(skyId);
        if (!sky) return sendFile(res, path.join(ROOT, 'index.html'));
        if (sub === 'capture') return sendFile(res, path.join(ROOT, 'capture.html'));
        if (sub === 'admin') return sendFile(res, path.join(ROOT, 'admin.html'));
        return sendFile(res, path.join(ROOT, 'sky.html'));
      }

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

    if (method === 'POST' && pathname === '/api/skies') {
      if (!allowCreateSky(clientKey(req))) {
        return sendJson(res, 429, { error: 'Слишком много новых небосводов с вашего адреса. Попробуйте чуть позже.' });
      }
      if (await store.isDiskFull()) {
        return sendJson(res, 507, { error: 'Хранилище сервера заполнено' });
      }
      if ((await store.countSkies()) >= LIMITS.skies) {
        return sendJson(res, 507, { error: 'Достигнут лимит классов на сервере' });
      }

      const body = await readJsonBody(req);
      const name = String(body.name || 'Наш класс').trim().slice(0, 80) || 'Наш класс';
      const password = String(body.password || '').trim();
      const schoolYear = String(body.schoolYear || currentSchoolYear()).trim().slice(0, 20) || currentSchoolYear();

      let id = newSkyId();
      while (await store.getSky(id)) id = newSkyId();

      const meta = {
        id,
        name,
        schoolYear,
        archivedYears: [],
        created: Date.now(),
        passHash: password ? hashPassword(password) : null,
        starOfWeek: null
      };
      await store.createSky(meta);

      return sendJson(res, 201, {
        id: meta.id,
        name: meta.name,
        schoolYear: meta.schoolYear,
        created: meta.created,
        locked: Boolean(meta.passHash)
      });
    }

    if (method === 'POST' && pathname === '/api/ocr') {
      const body = await readJsonBody(req);
      const skyId = String(body.skyId || '');
      if (!SKY_ID_RE.test(skyId) || !(await store.getSky(skyId))) {
        return sendJson(res, 404, { error: 'Небосвод не найден' });
      }
      if (!allowOcr(clientKey(req))) {
        return sendJson(res, 200, { ok: false, fallback: 'client', reason: 'Превышен часовой лимит OCR-запросов' });
      }
      if (!parseDataUrl(body.image, LIMITS.imgBytes)) {
        return sendJson(res, 400, { error: 'Некорректное изображение для распознавания' });
      }
      return sendJson(res, 200, await runPolzaOcr(body.image, body.model));
    }

    const mApi = /^\/api\/s\/([abcdefghjkmnpqrstuvwxyz23456789]{10})(\/.*)?$/.exec(pathname);
    if (!mApi) return sendJson(res, 404, { error: 'Маршрут не найден' });

    const skyId = mApi[1];
    const subPath = mApi[2] || '';
    const skyMeta = await store.getSky(skyId);
    if (!skyMeta) return sendJson(res, 404, { error: 'Небосвод не найден' });

    const mImg = /^\/stars\/([a-z0-9_-]{4,32})\/img\/(front-cutout|front-original|back-original|back-cutout)\.(png|jpg|webp)$/.exec(subPath);
    if (method === 'GET' && mImg) {
      const img = await store.getStarImage(skyId, mImg[1], mImg[2], mImg[3]);
      if (!img) { res.writeHead(404); return res.end('Not found'); }
      res.writeHead(200, {
        'Content-Type': img.contentType,
        'Cache-Control': 'public, max-age=31536000, immutable',
        'X-Robots-Tag': 'noindex, nofollow'
      });
      return res.end(img.buf);
    }

    if (method === 'GET' && subPath === '/meta') {
      const stars = await store.listStars(skyId);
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
        ocrConfigured: Boolean(OCR_CONFIG.apiKey),
        storageMode: store.mode
      });
    }

    if (method === 'POST' && subPath === '/auth') {
      const body = await readJsonBody(req);
      const ok = verifyPassword(body.password || '', skyMeta.passHash);
      return sendJson(res, ok ? 200 : 403, { ok });
    }

    if (method === 'POST' && subPath === '/password') {
      if (!checkTeacherAuth(req, skyMeta)) return sendJson(res, 403, { error: 'Неверный пароль учителя' });
      const body = await readJsonBody(req);
      const nextPass = String(body.password || '').trim();
      const passHash = nextPass ? hashPassword(nextPass) : null;
      await store.updateSky(skyId, { passHash });
      return sendJson(res, 200, { ok: true, locked: Boolean(passHash) });
    }

    if (method === 'PATCH' && subPath === '/meta') {
      if (!checkTeacherAuth(req, skyMeta)) return sendJson(res, 403, { error: 'Нужен пароль учителя' });
      const body = await readJsonBody(req);
      const patch = {};
      if (typeof body.name === 'string' && body.name.trim()) patch.name = body.name.trim().slice(0, 80);
      if (typeof body.schoolYear === 'string' && body.schoolYear.trim()) patch.schoolYear = body.schoolYear.trim().slice(0, 20);
      const updated = Object.keys(patch).length ? await store.updateSky(skyId, patch) : skyMeta;
      return sendJson(res, 200, { id: updated.id, name: updated.name, schoolYear: updated.schoolYear });
    }

    if (method === 'DELETE' && (subPath === '' || subPath === '/')) {
      if (!checkTeacherAuth(req, skyMeta)) return sendJson(res, 403, { error: 'Нужен пароль учителя' });
      await store.deleteSky(skyId);
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'GET' && subPath === '/stars') {
      const filter = urlObj.searchParams.get('year') || 'active';
      let stars = await store.listStars(skyId);
      if (filter === 'active') stars = stars.filter((s) => !s.archived);
      else if (filter === 'archived') stars = stars.filter((s) => s.archived);
      else if (filter !== 'all') stars = stars.filter((s) => s.schoolYear === filter);
      return sendJson(res, 200, { stars });
    }

    if (method === 'GET' && subPath === '/constellations') {
      if (!allowConstellations(clientKey(req))) return sendJson(res, 429, { ok: false });
      const filter = urlObj.searchParams.get('year') || 'active';
      let stars = await store.listStars(skyId);
      if (filter === 'active') stars = stars.filter((s) => !s.archived);
      else if (filter === 'archived') stars = stars.filter((s) => s.archived);
      else if (filter !== 'all') stars = stars.filter((s) => s.schoolYear === filter);
      return sendJson(res, 200, await findSemanticConstellations(stars, OCR_CONFIG));
    }

    if (method === 'POST' && subPath === '/stars') {
      if (await store.isDiskFull()) return sendJson(res, 507, { error: 'На сервере закончилось место' });
      const existing = await store.listStars(skyId);
      if (existing.length >= LIMITS.starsPerSky) {
        return sendJson(res, 507, { error: 'В этом классе достигнут лимит звёзд' });
      }

      const body = await readJsonBody(req);
      const name = sanitizeName(body.name);
      if (!name) return sendJson(res, 400, { error: 'Укажите имя ребёнка' });
      if (!body.frontCutout || !body.frontOriginal || !body.backOriginal) {
        return sendJson(res, 400, { error: 'Нужны фотографии обеих сторон звезды' });
      }

      const now = Date.now();
      const starMeta = {
        id: newStarId(),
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

      const created = await store.createStar(skyId, starMeta, {
        frontCutout: body.frontCutout,
        frontOriginal: body.frontOriginal,
        backOriginal: body.backOriginal,
        backCutout: body.backCutout
      });
      if (!created) return sendJson(res, 400, { error: 'Не удалось сохранить изображения (ожидаются PNG/JPEG до 6 МБ)' });
      return sendJson(res, 201, { star: created });
    }

    const mStar = /^\/stars\/([a-z0-9_-]{4,32})(\/trail(?:\/([a-z0-9_-]{4,32}))?)?$/.exec(subPath);
    if (mStar) {
      const starId = mStar[1];
      const isTrail = Boolean(mStar[2]);
      const trailId = mStar[3];
      const starMeta = await store.getStar(skyId, starId);
      if (!starMeta) return sendJson(res, 404, { error: 'Звезда не найдена' });
      if (!checkTeacherAuth(req, skyMeta)) return sendJson(res, 403, { error: 'Нужен пароль учителя' });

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
        const trail = [entry].concat(Array.isArray(starMeta.trail) ? starMeta.trail : []);
        const updated = await store.updateStar(skyId, starId, { trail, updated: Date.now() });
        return sendJson(res, 201, { star: updated });
      }

      if (method === 'DELETE' && isTrail && trailId) {
        const trail = (starMeta.trail || []).filter((t) => t.id !== trailId);
        const updated = await store.updateStar(skyId, starId, { trail, updated: Date.now() });
        return sendJson(res, 200, { star: updated });
      }

      if (method === 'PATCH' && !isTrail) {
        const body = await readJsonBody(req);
        const patch = { updated: Date.now() };
        if (typeof body.name === 'string' && body.name.trim()) patch.name = sanitizeName(body.name);
        if (body.answers && typeof body.answers === 'object') patch.answers = sanitizeAnswers(body.answers);
        if (typeof body.template === 'string' && body.template.trim()) patch.template = body.template.trim().slice(0, 30);
        if (typeof body.archived === 'boolean') patch.archived = body.archived;
        if (typeof body.schoolYear === 'string' && body.schoolYear.trim()) patch.schoolYear = body.schoolYear.trim().slice(0, 20);
        if (body.ocrMeta && typeof body.ocrMeta === 'object') {
          patch.ocrMeta = {
            provider: String(body.ocrMeta.provider || 'manual').slice(0, 30),
            model: String(body.ocrMeta.model || '').slice(0, 60)
          };
        }
        const updated = await store.updateStar(skyId, starId, patch, {
          frontCutout: body.frontCutout,
          frontOriginal: body.frontOriginal,
          backOriginal: body.backOriginal
        });
        if (body.archived === true) {
          const years = new Set(Array.isArray(skyMeta.archivedYears) ? skyMeta.archivedYears : []);
          const sy = patch.schoolYear || starMeta.schoolYear || skyMeta.schoolYear;
          if (sy && !years.has(sy)) {
            years.add(sy);
            await store.updateSky(skyId, { archivedYears: Array.from(years).sort().reverse() });
          }
        }
        return sendJson(res, 200, { star: updated });
      }

      if (method === 'DELETE' && !isTrail) {
        await store.deleteStar(skyId, starId);
        if (skyMeta.starOfWeek && skyMeta.starOfWeek.starId === starId) {
          await store.updateSky(skyId, { starOfWeek: null });
        }
        return sendJson(res, 200, { ok: true });
      }
    }

    if (method === 'POST' && subPath === '/archive-year') {
      if (!checkTeacherAuth(req, skyMeta)) return sendJson(res, 403, { error: 'Нужен пароль учителя' });
      const body = await readJsonBody(req);
      const archiveLabel = String(body.archiveYear || skyMeta.schoolYear || currentSchoolYear()).trim().slice(0, 20);
      const nextYear = String(body.nextYear || currentSchoolYear()).trim().slice(0, 20);
      const result = await store.archiveYear(skyId, archiveLabel, nextYear);
      return sendJson(res, 200, Object.assign({ ok: true }, result));
    }

    if (method === 'POST' && subPath === '/star-of-week') {
      if (!checkTeacherAuth(req, skyMeta)) return sendJson(res, 403, { error: 'Нужен пароль учителя' });
      const body = await readJsonBody(req);
      if (!body || body.clear) {
        await store.updateSky(skyId, { starOfWeek: null });
        return sendJson(res, 200, { starOfWeek: null });
      }
      const starId = String(body.starId || '');
      const starMeta = await store.getStar(skyId, starId);
      if (!starMeta) return sendJson(res, 404, { error: 'Выбранная звезда не найдена' });
      const qKey = ANSWER_KEYS.includes(body.questionKey) ? body.questionKey : 'hobby';
      const factText = String(body.factText || starMeta.answers?.[qKey] || '').trim().slice(0, 400);
      if (!factText) return sendJson(res, 400, { error: 'Текст факта для «Звезды недели» не может быть пустым' });
      const starOfWeek = {
        starId,
        starName: starMeta.name,
        questionKey: qKey,
        factText,
        revealed: Boolean(body.revealed),
        updatedAt: Date.now()
      };
      await store.updateSky(skyId, { starOfWeek });
      return sendJson(res, 200, { starOfWeek });
    }

    return sendJson(res, 404, { error: 'Неизвестный эндпоинт API' });
  } catch (err) {
    return sendJson(res, err.status || 500, { error: err.message || 'Внутренняя ошибка сервера' });
  }
}

if (require.main === module) {
  const server = http.createServer(handleRequest);
  server.listen(PORT, () => {
    console.log(`НЕБОСВОД запущен: http://localhost:${PORT}/`);
    console.log(`Хранилище: ${store.mode === 'supabase' ? `Supabase (${SUPA_BUCKET})` : 'локальная папка data/'}`);
    console.log(`OCR Polza.AI: ${OCR_CONFIG.apiKey ? `включён (${OCR_CONFIG.model})` : 'выключен (работает клиентский/ручной фолбэк)'}`);
  });
}

module.exports = handleRequest;
module.exports.handleRequest = handleRequest;
