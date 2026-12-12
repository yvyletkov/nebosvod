// Адаптер хранения для «НЕБОСВОД»:
//   - Supabase (Postgres + Storage) при наличии SUPABASE_URL и SUPABASE_SERVICE_ROLE_KEY
//   - Локальная папка data/skies/ по умолчанию
'use strict';

const fs = require('fs');
const path = require('path');

const ANSWER_KEYS = ['game', 'movie', 'music', 'hobby', 'dream', 'talent'];

function sanitizeAnswers(raw) {
  const out = {};
  const src = raw && typeof raw === 'object' ? raw : {};
  for (const k of ANSWER_KEYS) out[k] = String(src[k] || '').trim().slice(0, 400);
  return out;
}

function parseDataUrl(dataUrl, maxBytes) {
  const m = /^data:(image\/(png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=]+)$/i.exec(String(dataUrl || ''));
  if (!m) return null;
  const ext = m[2].toLowerCase() === 'jpeg' ? 'jpg' : m[2].toLowerCase();
  const buf = Buffer.from(m[3], 'base64');
  if (!buf.length || buf.length > maxBytes) return null;
  return { ext, buf, mime: 'image/' + (ext === 'jpg' ? 'jpeg' : ext) };
}

function formatPublicStar(skyId, m, exts) {
  const base = `/api/s/${skyId}/stars/${m.id}/img`;
  const v = encodeURIComponent(m.updated || m.created);
  return {
    id: m.id,
    name: m.name,
    template: m.template || 'classic5',
    schoolYear: m.schoolYear,
    archived: Boolean(m.archived),
    created: Number(m.created),
    updated: Number(m.updated || m.created),
    answers: sanitizeAnswers(m.answers),
    trail: Array.isArray(m.trail) ? m.trail : [],
    ocrMeta: m.ocrMeta || null,
    frontCutoutUrl: exts.cut ? `${base}/front-cutout.${exts.cut}?v=${v}` : null,
    frontOriginalUrl: exts.front ? `${base}/front-original.${exts.front}?v=${v}` : null,
    backOriginalUrl: exts.back ? `${base}/back-original.${exts.back}?v=${v}` : null,
    backCutoutUrl: m.ocrMeta?.backCutoutExt ? `${base}/back-cutout.${m.ocrMeta.backCutoutExt}?v=${v}` : null
  };
}

// ── Локальное файловое хранилище ────────────────────────────────────────────
function createLocalStore(opts) {
  const { dataDir, maxDataMB, imgBytes } = opts;
  const skiesDir = path.join(dataDir, 'skies');
  fs.mkdirSync(skiesDir, { recursive: true });

  let sizeCache = { bytes: 0, at: 0 };
  function dataBytes() {
    if (Date.now() - sizeCache.at < 60 * 1000) return sizeCache.bytes;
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
    walk(dataDir);
    sizeCache = { bytes: total, at: Date.now() };
    return total;
  }

  function readJson(p) {
    try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
  }
  function writeJson(p, obj) {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const tmp = p + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
    fs.renameSync(tmp, p);
  }
  function findExt(dir, baseName) {
    for (const ext of ['png', 'jpg', 'webp']) {
      if (fs.existsSync(path.join(dir, `${baseName}.${ext}`))) return ext;
    }
    return null;
  }
  function saveImg(dir, baseName, parsed) {
    for (const ext of ['png', 'jpg', 'webp']) {
      const p = path.join(dir, `${baseName}.${ext}`);
      if (fs.existsSync(p)) fs.unlinkSync(p);
    }
    fs.writeFileSync(path.join(dir, `${baseName}.${parsed.ext}`), parsed.buf);
    sizeCache.at = 0;
  }

  return {
    mode: 'local',
    async isDiskFull() { return dataBytes() > maxDataMB * 1024 * 1024; },
    async countSkies() { return fs.readdirSync(skiesDir).length; },
    async getSky(skyId) { return readJson(path.join(skiesDir, skyId, 'meta.json')); },
    async createSky(meta) {
      fs.mkdirSync(path.join(skiesDir, meta.id, 'stars'), { recursive: true });
      writeJson(path.join(skiesDir, meta.id, 'meta.json'), meta);
    },
    async updateSky(skyId, patch) {
      const p = path.join(skiesDir, skyId, 'meta.json');
      const cur = readJson(p);
      if (!cur) return null;
      const next = Object.assign({}, cur, patch);
      if (cur.ocrMeta?.backCutoutExt && patch.ocrMeta) next.ocrMeta = { ...patch.ocrMeta, backCutoutExt: cur.ocrMeta.backCutoutExt };
      if (imgs.backOriginal && parseDataUrl(imgs.backOriginal, imgBytes) && cur.ocrMeta?.backCutoutExt) {
        next.ocrMeta = { ...next.ocrMeta, provider: 'photo' };
        delete next.ocrMeta.backCutoutExt;
      }
      writeJson(p, next);
      if (cur.ocrMeta?.backCutoutExt && !next.ocrMeta?.backCutoutExt) {
        const old = path.join(stDir, `back-cutout.${cur.ocrMeta.backCutoutExt}`);
        if (fs.existsSync(old)) fs.unlinkSync(old);
      }
      return next;
    },
    async deleteSky(skyId) {
      fs.rmSync(path.join(skiesDir, skyId), { recursive: true, force: true });
      sizeCache.at = 0;
    },
    async listStars(skyId) {
      const dir = path.join(skiesDir, skyId, 'stars');
      if (!fs.existsSync(dir)) return [];
      const out = [];
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const stDir = path.join(dir, ent.name);
        const m = readJson(path.join(stDir, 'meta.json'));
        if (!m) continue;
        out.push(formatPublicStar(skyId, m, {
          cut: findExt(stDir, 'front-cutout'),
          front: findExt(stDir, 'front-original'),
          back: findExt(stDir, 'back-original')
        }));
      }
      out.sort((a, b) => a.created - b.created);
      return out;
    },
    async getStar(skyId, starId) {
      return readJson(path.join(skiesDir, skyId, 'stars', starId, 'meta.json'));
    },
    async createStar(skyId, starMeta, imgs) {
      const cut = parseDataUrl(imgs.frontCutout, imgBytes);
      const front = parseDataUrl(imgs.frontOriginal, imgBytes);
      const back = parseDataUrl(imgs.backOriginal, imgBytes);
      const backCut = imgs.backCutout ? parseDataUrl(imgs.backCutout, imgBytes) : null;
      if (!cut || !front || !back || (imgs.backCutout && !backCut)) return null;
      if (backCut) starMeta.ocrMeta = { provider: 'photo', model: '', backCutoutExt: backCut.ext };

      const stDir = path.join(skiesDir, skyId, 'stars', starMeta.id);
      fs.mkdirSync(stDir, { recursive: true });
      saveImg(stDir, 'front-cutout', cut);
      saveImg(stDir, 'front-original', front);
      saveImg(stDir, 'back-original', back);
      if (backCut) saveImg(stDir, 'back-cutout', backCut);
      writeJson(path.join(stDir, 'meta.json'), starMeta);
      return formatPublicStar(skyId, starMeta, { cut: cut.ext, front: front.ext, back: back.ext });
    },
    async updateStar(skyId, starId, patch, imgs = {}) {
      const stDir = path.join(skiesDir, skyId, 'stars', starId);
      const p = path.join(stDir, 'meta.json');
      const cur = readJson(p);
      if (!cur) return null;

      if (imgs.frontCutout) {
        const parsed = parseDataUrl(imgs.frontCutout, imgBytes);
        if (parsed) saveImg(stDir, 'front-cutout', parsed);
      }
      if (imgs.frontOriginal) {
        const parsed = parseDataUrl(imgs.frontOriginal, imgBytes);
        if (parsed) saveImg(stDir, 'front-original', parsed);
      }
      if (imgs.backOriginal) {
        const parsed = parseDataUrl(imgs.backOriginal, imgBytes);
        if (parsed) saveImg(stDir, 'back-original', parsed);
      }
      const next = Object.assign({}, cur, patch);
      if (cur.ocrMeta?.backCutoutExt && patch.ocrMeta) next.ocrMeta = { ...patch.ocrMeta, backCutoutExt: cur.ocrMeta.backCutoutExt };
      if (imgs.backOriginal && parseDataUrl(imgs.backOriginal, imgBytes) && cur.ocrMeta?.backCutoutExt) {
        next.ocrMeta = { ...next.ocrMeta, provider: 'photo' };
        delete next.ocrMeta.backCutoutExt;
      }
      writeJson(p, next);
      if (cur.ocrMeta?.backCutoutExt && !next.ocrMeta?.backCutoutExt) {
        const old = path.join(stDir, `back-cutout.${cur.ocrMeta.backCutoutExt}`);
        if (fs.existsSync(old)) fs.unlinkSync(old);
      }
      return formatPublicStar(skyId, next, {
        cut: findExt(stDir, 'front-cutout'),
        front: findExt(stDir, 'front-original'),
        back: findExt(stDir, 'back-original')
      });
    },
    async deleteStar(skyId, starId) {
      fs.rmSync(path.join(skiesDir, skyId, 'stars', starId), { recursive: true, force: true });
      sizeCache.at = 0;
    },
    async archiveYear(skyId, archiveLabel, nextYear) {
      const sky = readJson(path.join(skiesDir, skyId, 'meta.json'));
      const dir = path.join(skiesDir, skyId, 'stars');
      let archivedCount = 0;
      if (fs.existsSync(dir)) {
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
          if (!ent.isDirectory()) continue;
          const p = path.join(dir, ent.name, 'meta.json');
          const sm = readJson(p);
          if (!sm || sm.archived) continue;
          sm.archived = true;
          sm.schoolYear = sm.schoolYear || archiveLabel;
          sm.updated = Date.now();
          writeJson(p, sm);
          archivedCount++;
        }
      }
      const years = new Set(Array.isArray(sky.archivedYears) ? sky.archivedYears : []);
      if (archivedCount > 0) years.add(archiveLabel);
      sky.archivedYears = Array.from(years).sort().reverse();
      sky.schoolYear = nextYear;
      sky.starOfWeek = null;
      writeJson(path.join(skiesDir, skyId, 'meta.json'), sky);
      return { archivedCount, schoolYear: sky.schoolYear, archivedYears: sky.archivedYears };
    },
    async getStarImage(skyId, starId, baseName, ext) {
      const filePath = path.join(skiesDir, skyId, 'stars', starId, `${baseName}.${ext}`);
      if (!fs.existsSync(filePath)) return null;
      const buf = fs.readFileSync(filePath);
      const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
      return { buf, contentType: mime };
    }
  };
}

// ── Supabase (Postgres REST + Storage REST) ─────────────────────────────────
function createSupabaseStore(opts) {
  const { url, serviceKey, bucket, imgBytes } = opts;
  const base = url.replace(/\/+$/, '');

  function authHeaders(extra = {}) {
    return Object.assign({
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`
    }, extra);
  }

  async function pg(pathAndQuery, init = {}) {
    const resp = await fetch(`${base}/rest/v1/${pathAndQuery}`, {
      method: init.method || 'GET',
      headers: authHeaders(Object.assign({ 'Content-Type': 'application/json' }, init.headers || {})),
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined
    });
    if (!resp.ok) {
      const txt = await resp.text().catch(() => '');
      throw new Error(`Supabase DB ${resp.status}: ${txt.slice(0, 180)}`);
    }
    const text = await resp.text();
    return text ? JSON.parse(text) : null;
  }

  async function uploadObj(objectPath, parsed) {
    const resp = await fetch(`${base}/storage/v1/object/${bucket}/${objectPath}`, {
      method: 'POST',
      headers: authHeaders({
        'Content-Type': parsed.mime,
        'x-upsert': 'true'
      }),
      body: parsed.buf
    });
    if (!resp.ok) {
      const txt = await resp.text().catch(() => '');
      throw new Error(`Supabase Storage ${resp.status}: ${txt.slice(0, 180)}`);
    }
  }

  async function removeObjs(paths) {
    const clean = paths.filter(Boolean);
    if (!clean.length) return;
    await fetch(`${base}/storage/v1/object/${bucket}`, {
      method: 'DELETE',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ prefixes: clean })
    }).catch(() => {});
  }

  function rowToSky(r) {
    if (!r) return null;
    return {
      id: r.id,
      name: r.name,
      schoolYear: r.school_year,
      archivedYears: Array.isArray(r.archived_years) ? r.archived_years : [],
      created: Number(r.created),
      passHash: r.pass_hash || null,
      starOfWeek: r.star_of_week || null
    };
  }

  function extFromPath(p) {
    if (!p) return null;
    const m = /\.([a-z0-9]+)$/i.exec(p);
    return m ? m[1].toLowerCase() : 'png';
  }

  function rowToRawStar(r) {
    if (!r) return null;
    return {
      id: r.id,
      name: r.name,
      template: r.template || 'classic5',
      schoolYear: r.school_year,
      archived: Boolean(r.archived),
      created: Number(r.created),
      updated: Number(r.updated || r.created),
      answers: r.answers || {},
      trail: Array.isArray(r.trail) ? r.trail : [],
      ocrMeta: r.ocr_meta || null,
      _paths: {
        cut: r.front_cutout_path,
        front: r.front_original_path,
        back: r.back_original_path
      }
    };
  }

  return {
    mode: 'supabase',
    async isDiskFull() { return false; },
    async countSkies() {
      const rows = await pg('skies?select=id');
      return Array.isArray(rows) ? rows.length : 0;
    },
    async getSky(skyId) {
      const rows = await pg(`skies?id=eq.${encodeURIComponent(skyId)}&select=*`);
      return rows && rows[0] ? rowToSky(rows[0]) : null;
    },
    async createSky(meta) {
      await pg('skies', {
        method: 'POST',
        body: {
          id: meta.id,
          name: meta.name,
          school_year: meta.schoolYear,
          archived_years: meta.archivedYears || [],
          created: meta.created,
          pass_hash: meta.passHash || null,
          star_of_week: meta.starOfWeek || null
        }
      });
    },
    async updateSky(skyId, patch) {
      const body = {};
      if ('name' in patch) body.name = patch.name;
      if ('schoolYear' in patch) body.school_year = patch.schoolYear;
      if ('archivedYears' in patch) body.archived_years = patch.archivedYears;
      if ('passHash' in patch) body.pass_hash = patch.passHash;
      if ('starOfWeek' in patch) body.star_of_week = patch.starOfWeek;
      const rows = await pg(`skies?id=eq.${encodeURIComponent(skyId)}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body
      });
      return rows && rows[0] ? rowToSky(rows[0]) : null;
    },
    async deleteSky(skyId) {
      const stars = await pg(`stars?sky_id=eq.${encodeURIComponent(skyId)}&select=id,front_cutout_path,front_original_path,back_original_path,ocr_meta`);
      const paths = [];
      (stars || []).forEach((s) => { paths.push(s.front_cutout_path, s.front_original_path, s.back_original_path); if (s.ocr_meta?.backCutoutExt) paths.push(`${skyId}/${s.id}/back-cutout.${s.ocr_meta.backCutoutExt}`); });
      await removeObjs(paths);
      await pg(`skies?id=eq.${encodeURIComponent(skyId)}`, { method: 'DELETE' });
    },
    async listStars(skyId) {
      const rows = await pg(`stars?sky_id=eq.${encodeURIComponent(skyId)}&order=created.asc&select=*`);
      return (rows || []).map((r) => {
        const raw = rowToRawStar(r);
        return formatPublicStar(skyId, raw, {
          cut: extFromPath(r.front_cutout_path),
          front: extFromPath(r.front_original_path),
          back: extFromPath(r.back_original_path)
        });
      });
    },
    async getStar(skyId, starId) {
      const rows = await pg(`stars?id=eq.${encodeURIComponent(starId)}&sky_id=eq.${encodeURIComponent(skyId)}&select=*`);
      return rows && rows[0] ? rowToRawStar(rows[0]) : null;
    },
    async createStar(skyId, starMeta, imgs) {
      const cut = parseDataUrl(imgs.frontCutout, imgBytes);
      const front = parseDataUrl(imgs.frontOriginal, imgBytes);
      const back = parseDataUrl(imgs.backOriginal, imgBytes);
      const backCut = imgs.backCutout ? parseDataUrl(imgs.backCutout, imgBytes) : null;
      if (!cut || !front || !back || (imgs.backCutout && !backCut)) return null;
      if (backCut) starMeta.ocrMeta = { provider: 'photo', model: '', backCutoutExt: backCut.ext };

      const prefix = `${skyId}/${starMeta.id}`;
      const cutPath = `${prefix}/front-cutout.${cut.ext}`;
      const frontPath = `${prefix}/front-original.${front.ext}`;
      const backPath = `${prefix}/back-original.${back.ext}`;
      const backCutPath = backCut ? `${prefix}/back-cutout.${backCut.ext}` : null;

      const uploads = await Promise.allSettled([
        uploadObj(cutPath, cut),
        uploadObj(frontPath, front),
        uploadObj(backPath, back),
        ...(backCut ? [uploadObj(backCutPath, backCut)] : [])
      ]);
      const failedUpload = uploads.find((result) => result.status === 'rejected');
      if (failedUpload) {
        await removeObjs([cutPath, frontPath, backPath, backCutPath]);
        throw failedUpload.reason;
      }

      try {
        await pg('stars', {
          method: 'POST',
          body: {
            id: starMeta.id,
            sky_id: skyId,
            name: starMeta.name,
            template: starMeta.template,
            school_year: starMeta.schoolYear,
            archived: Boolean(starMeta.archived),
            created: starMeta.created,
            updated: starMeta.updated,
            answers: starMeta.answers,
            trail: starMeta.trail || [],
            ocr_meta: starMeta.ocrMeta || null,
            front_cutout_path: cutPath,
            front_original_path: frontPath,
            back_original_path: backPath
          }
        });
      } catch (err) {
        await removeObjs([cutPath, frontPath, backPath, backCutPath]);
        throw err;
      }

      return formatPublicStar(skyId, starMeta, { cut: cut.ext, front: front.ext, back: back.ext });
    },
    async updateStar(skyId, starId, patch, imgs = {}) {
      const cur = await this.getStar(skyId, starId);
      if (!cur) return null;
      const body = {};
      if ('name' in patch) body.name = patch.name;
      if ('answers' in patch) body.answers = patch.answers;
      if ('template' in patch) body.template = patch.template;
      if ('archived' in patch) body.archived = patch.archived;
      if ('schoolYear' in patch) body.school_year = patch.schoolYear;
      if ('trail' in patch) body.trail = patch.trail;
      if ('ocrMeta' in patch) body.ocr_meta = cur.ocrMeta?.backCutoutExt ? { ...patch.ocrMeta, backCutoutExt: cur.ocrMeta.backCutoutExt } : patch.ocrMeta;
      if ('updated' in patch) body.updated = patch.updated;

      const prefix = `${skyId}/${starId}`;
      if (imgs.frontCutout) {
        const parsed = parseDataUrl(imgs.frontCutout, imgBytes);
        if (parsed) {
          body.front_cutout_path = `${prefix}/front-cutout.${parsed.ext}`;
          await uploadObj(body.front_cutout_path, parsed);
        }
      }
      if (imgs.frontOriginal) {
        const parsed = parseDataUrl(imgs.frontOriginal, imgBytes);
        if (parsed) {
          body.front_original_path = `${prefix}/front-original.${parsed.ext}`;
          await uploadObj(body.front_original_path, parsed);
        }
      }
      if (imgs.backOriginal) {
        const parsed = parseDataUrl(imgs.backOriginal, imgBytes);
        if (parsed) {
          body.back_original_path = `${prefix}/back-original.${parsed.ext}`;
          await uploadObj(body.back_original_path, parsed);
          if (cur.ocrMeta?.backCutoutExt) {
            body.ocr_meta = { ...(body.ocr_meta || cur.ocrMeta), provider: 'photo' };
            delete body.ocr_meta.backCutoutExt;
          }
        }
      }

      const rows = await pg(`stars?id=eq.${encodeURIComponent(starId)}&sky_id=eq.${encodeURIComponent(skyId)}`, {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body
      });
      const updated = rows && rows[0];
      if (!updated) return null;
      if (cur.ocrMeta?.backCutoutExt && body.ocr_meta && !body.ocr_meta.backCutoutExt) await removeObjs([`${prefix}/back-cutout.${cur.ocrMeta.backCutoutExt}`]);
      const raw = rowToRawStar(updated);
      return formatPublicStar(skyId, raw, {
        cut: extFromPath(updated.front_cutout_path),
        front: extFromPath(updated.front_original_path),
        back: extFromPath(updated.back_original_path)
      });
    },
    async deleteStar(skyId, starId) {
      const cur = await this.getStar(skyId, starId);
      await pg(`stars?id=eq.${encodeURIComponent(starId)}&sky_id=eq.${encodeURIComponent(skyId)}`, { method: 'DELETE' });
      if (cur && cur._paths) {
        await removeObjs([cur._paths.cut, cur._paths.front, cur._paths.back, cur.ocrMeta?.backCutoutExt ? `${skyId}/${starId}/back-cutout.${cur.ocrMeta.backCutoutExt}` : null]);
      }
    },
    async archiveYear(skyId, archiveLabel, nextYear) {
      const sky = await this.getSky(skyId);
      const active = await pg(`stars?sky_id=eq.${encodeURIComponent(skyId)}&archived=eq.false&select=id,school_year`);
      const count = (active || []).length;
      if (count > 0) {
        await pg(`stars?sky_id=eq.${encodeURIComponent(skyId)}&archived=eq.false`, {
          method: 'PATCH',
          body: { archived: true, updated: Date.now() }
        });
      }
      const years = new Set(sky.archivedYears || []);
      if (count > 0) years.add(archiveLabel);
      const archivedYears = Array.from(years).sort().reverse();
      await this.updateSky(skyId, { archivedYears, schoolYear: nextYear, starOfWeek: null });
      return { archivedCount: count, schoolYear: nextYear, archivedYears };
    },
    async getStarImage(skyId, starId, baseName, ext) {
      const objectPath = `${skyId}/${starId}/${baseName}.${ext}`;
      const resp = await fetch(`${base}/storage/v1/object/${bucket}/${objectPath}`, {
        headers: authHeaders()
      });
      if (!resp.ok) return null;
      const ab = await resp.arrayBuffer();
      const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
      return { buf: Buffer.from(ab), contentType: mime };
    }
  };
}

module.exports = {
  createLocalStore,
  createSupabaseStore,
  parseDataUrl,
  sanitizeAnswers,
  ANSWER_KEYS
};
