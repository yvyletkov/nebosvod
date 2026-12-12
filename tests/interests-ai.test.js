'use strict';
const assert = require('node:assert/strict');
const { findSemanticConstellations, MODELS } = require('../interests-ai');
const stars = [
  { id: 'a', name: 'Имя 1', answers: { game: 'Человек-паук', hobby: 'футбол' } },
  { id: 'b', name: 'Имя 2', answers: { game: 'Spider-Man', hobby: 'играю в футбол' } },
  { id: 'c', name: 'Имя 3', answers: { hobby: 'теннис' } }
];
(async () => {
  const calls = [];
  const fetcher = async (_url, req) => {
    const body = JSON.parse(req.body);
    calls.push(body);
    if (calls.length < 3) return { ok: false };
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ groups: [
      { category: 'game', label: 'Человек-паук', members: [0, 1, 1] },
      { category: 'hobby', label: 'Футбол', members: [0, 1] },
      { category: 'game', label: 'Несуществующий ответ', members: [0, 2, 999] },
      { category: 'other', label: 'Ошибка', members: [0, 1] }
    ] }) } }] }) };
  };
  const result = await findSemanticConstellations(stars, { apiBase: 'https://example.test', apiKey: 'secret' }, fetcher);
  assert.equal(result.ok, true);
  assert.deepEqual(calls.map(x => x.model), MODELS);
  assert.equal(result.groups.length, 2);
  assert.deepEqual(result.groups[0].starIds, ['a', 'b']);
  assert(!calls[0].messages[0].content.includes('Имя 1'));
  const failed = await findSemanticConstellations(stars, { apiBase: 'https://example.test', apiKey: 'secret' }, async () => ({ ok: false }));
  assert.equal(failed.ok, false);
  const invalid = await findSemanticConstellations(stars, { apiBase: 'https://example.test', apiKey: 'secret' }, async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: 'not json' } }] }) }));
  assert.equal(invalid.ok, false);
  console.log('Semantic constellation tests passed');
})().catch(err => { console.error(err); process.exitCode = 1; });
