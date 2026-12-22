const assert = require('node:assert/strict');
const test = require('node:test');
const { compile, conflictSegments, diffSegments, findMatches, headerId, hunkRows, rowId, textColumns, textSize } = require('../dist/search.cjs');

const options = (query, extra = {}) => ({ query, caseSensitive: false, regex: false, ...extra });
const segments = [{ id: 'a', text: 'Foo foo FOO' }, { id: 'b', text: 'nothing' }, { id: 'c', text: 'food' }];

test('an empty query finds nothing', () => {
  const result = findMatches(segments, options(''));
  assert.equal(result.total, 0);
  assert.equal(result.segments.size, 0);
  assert.equal(result.error, undefined);
});

test('plain text matches ignore case and number matches in segment order', () => {
  const result = findMatches(segments, options('foo'));
  assert.equal(result.total, 4);
  assert.deepEqual(result.segments.get('a'), { first: 0, ranges: [[0, 3], [4, 7], [8, 11]] });
  assert.equal(result.segments.has('b'), false);
  assert.deepEqual(result.segments.get('c'), { first: 3, ranges: [[0, 3]] });
});

test('match case only finds exact case', () => {
  const result = findMatches(segments, options('foo', { caseSensitive: true }));
  assert.equal(result.total, 2);
  assert.deepEqual(result.segments.get('a').ranges, [[4, 7]]);
});

test('plain text escapes regular expression characters', () => {
  const result = findMatches([{ id: 'a', text: 'a.b axb (x)' }], options('a.b'));
  assert.deepEqual(result.segments.get('a').ranges, [[0, 3]]);
  assert.equal(findMatches([{ id: 'a', text: '(x)' }], options('(x)')).total, 1);
});

test('regular expressions match and report invalid patterns', () => {
  const result = findMatches(segments, options('fo+d?', { regex: true }));
  assert.equal(result.total, 4);
  assert.deepEqual(result.segments.get('c').ranges, [[0, 4]]);
  const invalid = findMatches(segments, options('(', { regex: true }));
  assert.equal(invalid.total, 0);
  assert.match(invalid.error, /unterminated group/i);
  assert.equal(compile(options('(')).error, undefined);
});

test('zero-length regular expression matches are skipped without looping', () => {
  const result = findMatches([{ id: 'a', text: 'abc' }], options('b*', { regex: true }));
  assert.deepEqual(result.segments.get('a').ranges, [[1, 2]]);
  assert.equal(findMatches([{ id: 'a', text: 'abc' }], options('^', { regex: true })).total, 0);
});

test('matches stop at the limit and report that they were capped', () => {
  const result = findMatches([{ id: 'a', text: 'aaaa' }, { id: 'b', text: 'aa' }], options('a'), 5);
  assert.equal(result.total, 5);
  assert.equal(result.capped, true);
  assert.deepEqual(result.segments.get('b'), { first: 4, ranges: [[0, 1]] });
  assert.equal(findMatches(segments, options('foo'), 4).capped, false);
});

test('diff segments cover hunk headers and every row once, in display order', () => {
  const hunks = [{ header: '@@ -1,2 +1,2 @@ start', lines: [' same', '-old value', '+new value', '\\ No newline at end of file'] }];
  const values = diffSegments(hunks);
  assert.deepEqual(values.map(value => value.id), [headerId(0), rowId(0, 0), rowId(0, 1), rowId(0, 2), rowId(0, 3)]);
  assert.deepEqual(values.map(value => value.text), ['@@ -1,2 +1,2 @@ start', 'same', 'old value', 'new value', '\\ No newline at end of file']);
  const result = findMatches(values, options('value'));
  assert.deepEqual([...result.segments.keys()], [rowId(0, 1), rowId(0, 2)]);
  const rows = hunkRows(hunks[0]);
  assert.deepEqual(rows.map(row => [row.index, row.side, row.before, row.after]),
    [[0, 'context', 1, 1], [1, 'removed', 2, undefined], [2, 'added', undefined, 2], [3, 'note', undefined, undefined]]);
});

test('conflict segments include text sides only', () => {
  const text = value => ({ kind: 'text', size: value.length, text: value });
  const values = conflictSegments({ base: text('base'), current: { kind: 'missing', size: 0 }, incoming: text('theirs'), result: text('result') });
  assert.deepEqual(values, [{ id: 'conflict:base', text: 'base' }, { id: 'conflict:incoming', text: 'theirs' }]);
});

test('multi-file patches split by file with quoted, renamed and deleted paths', () => {
  const { patchFiles, unquotePath } = require('../dist/git.cjs');
  assert.equal(unquotePath('"new \\303\\274 \\"q\\"\\ttab.txt"'), 'new ü "q"\ttab.txt');
  assert.equal(unquotePath('plain.txt'), 'plain.txt');
  const patch = [
    'diff --git a/a.txt b/a.txt', 'index 1..2 100644', '--- a/a.txt', '+++ b/a.txt', '@@ -1 +1 @@', '-old', '+--- new', '+++ odd',
    'diff --git a/gone.txt b/gone.txt', 'deleted file mode 100644', '--- a/gone.txt', '+++ /dev/null', '@@ -1 +0,0 @@', '-bye',
    'diff --git a/with space.txt b/with space.txt', '--- a/with space.txt\t', '+++ b/with space.txt\t', '@@ -1 +1 @@', ' same',
    'diff --git a/pic.png b/pic.png', 'Binary files a/pic.png and b/pic.png differ',
    'diff --git "a/\\303\\274.txt" "b/\\303\\274.txt"', '--- "a/\\303\\274.txt"', '+++ "b/\\303\\274.txt"', '@@ -1 +1 @@', '+x', '',
  ].join('\n');
  const files = patchFiles(patch);
  assert.deepEqual(files.map(file => file.path), ['a.txt', 'gone.txt', 'with space.txt', 'ü.txt']);
  assert.deepEqual(files[0].hunks[0].lines, ['-old', '+--- new', '+++ odd']);
});

test('line widths count tab stops and wide characters', () => {
  assert.equal(textColumns('plain text'), 10);
  assert.equal(textColumns('\tx'), 9);
  assert.equal(textColumns('ab\tx'), 9);
  assert.equal(textColumns('é─'), 2);
  assert.equal(textColumns('日本🗺'), 6);
  assert.deepEqual(textSize([{ index: 0, side: 'removed', before: 9, text: 'long line' }, { index: 1, side: 'added', after: 1200, text: 'x' }]),
    { columns: 9, digits: 4 });
  assert.deepEqual(textSize([]), { columns: 0, digits: 1 });
});
