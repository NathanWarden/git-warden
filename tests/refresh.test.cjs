const test = require('node:test');
const assert = require('node:assert/strict');
const { coordinateRefresh, RecentViews, sameDiff } = require('../dist/refresh.cjs');

test('refreshes coalesce per repository and retain a trailing change', async () => {
  const calls = [];
  const refresh = coordinateRefresh(async id => { calls.push(id); });
  const first = refresh('a');
  assert.equal(refresh('a'), first);
  await Promise.resolve();
  assert.equal(refresh('a'), first);
  assert.equal(refresh('a'), first);
  await Promise.all([first, refresh('b')]);
  assert.deepEqual(calls.sort(), ['a', 'a', 'b']);
});

test('recent views bound retained state and keep updated positions', () => {
  const views = new RecentViews();
  for (let i = 0; i < 512; i++) views.set(String(i), i);
  views.set('0', 123);
  views.set('new', 1);
  assert.equal(views.size, 512);
  assert.equal(views.get('0'), 123);
  assert.equal(views.has('1'), false);
});

test('a refreshed diff counts as unchanged only when it shows the same contents', () => {
  const image = hash => ({ kind: 'image', size: 4, hash, bytes: new Uint8Array(4) });
  const images = (before, after) => ({ kind: 'image', before: image(before), after: image(after), hunks: [] });
  assert.equal(sameDiff(images('a', 'b'), images('a', 'b')), true);
  assert.equal(sameDiff(images('a', 'b'), images('a', 'c')), false);
  assert.equal(sameDiff(images('a', 'b'), { ...images('a', 'b'), before: { kind: 'missing', size: 0 } }), false);
  const text = (line, token) => ({ kind: 'text', before: { kind: 'text', size: 2 }, after: { kind: 'text', size: 2 },
    hunks: [{ header: '@@ -1 +1 @@', lines: ['-a', line] }], token });
  assert.equal(sameDiff(text('+b', 'one'), text('+b', 'one')), true);
  assert.equal(sameDiff(text('+b'), text('+c')), false);
  // The token covers text outside the hunks, and staging a hunk needs the latest one.
  assert.equal(sameDiff(text('+b', 'one'), text('+b', 'two')), false);
  const audio = mime => ({ kind: 'audio', before: { kind: 'missing', size: 0 }, after: { kind: 'audio', size: 1, hash: 'a', mime }, hunks: [] });
  assert.equal(sameDiff(audio('audio/wav'), audio('audio/ogg')), false);
});
