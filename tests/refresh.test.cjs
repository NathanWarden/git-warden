const test = require('node:test');
const assert = require('node:assert/strict');
const { coordinateRefresh, RecentViews } = require('../dist/refresh.cjs');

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
