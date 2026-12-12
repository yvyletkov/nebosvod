'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLocalStore } = require('../storage');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nebosvod-photo-'));
  try {
    const store = createLocalStore({ dataDir: dir, maxDataMB: 100, imgBytes: 6e6 });
    const img = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=';
    await store.createSky({ id: 'testsky', name: 'test' });
    const star = await store.createStar('testsky', { id: 'star1234', name: 'Аня', created: Date.now(), answers: {} }, { frontCutout: img, frontOriginal: img, backOriginal: img, backCutout: img });
    assert.match(star.backCutoutUrl, /back-cutout\.png/);
    assert((await store.getStarImage('testsky', 'star1234', 'back-cutout', 'png')).buf.length);
    const changed = await store.updateStar('testsky', 'star1234', { ocrMeta: { provider: 'manual', model: '' } });
    assert.match(changed.backCutoutUrl, /back-cutout\.png/);
    const replaced = await store.updateStar('testsky', 'star1234', {}, { backOriginal: img });
    assert.equal(replaced.backCutoutUrl, null);
    assert.equal(replaced.ocrMeta.provider, 'photo');
    assert.equal(await store.getStarImage('testsky', 'star1234', 'back-cutout', 'png'), null);
    console.log('Photo storage tests passed');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
})().catch(err => { console.error(err); process.exitCode = 1; });
