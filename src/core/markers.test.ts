import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MARKERS_MAX, Markers, placeMarkers, type Marker } from './markers';

const row = (id: number, timestampMs?: number) => ({ id, timestampMs });
const marker = (id: number, at: number): Marker => ({ id, at, label: `m${id}` });
const shape = (items: readonly object[]) =>
  items.map((item) => ('marker' in item ? `m${(item.marker as Marker).id}` : (item as { id: number }).id));

test('a marker goes after the last row at or before its time', () => {
  const rows = [row(1, 100), row(2, 200), row(3, 300)];
  assert.deepEqual(shape(placeMarkers(rows, [marker(1, 250)], false, true)), [1, 2, 'm1', 3]);
  assert.deepEqual(shape(placeMarkers(rows, [marker(1, 200)], false, true)), [1, 2, 'm1', 3]);
  assert.deepEqual(shape(placeMarkers(rows, [marker(2, 150), marker(1, 160)], false, true)), [1, 'm2', 'm1', 2, 3]);
});

test('newest first puts the marker above the rows before it', () => {
  const rows = [row(3, 300), row(2, 200), row(1, 100)];
  assert.deepEqual(shape(placeMarkers(rows, [marker(1, 250)], true, true)), [3, 'm1', 2, 1]);
  assert.deepEqual(shape(placeMarkers(rows, [marker(1, 400)], true, true)), ['m1', 3, 2, 1]);
  assert.deepEqual(shape(placeMarkers(rows, [marker(1, 150), marker(2, 160)], true, true)), [3, 2, 'm2', 'm1', 1]);
});

test('a marker older than every row shows only on the oldest page, and one newer only on the newest', () => {
  const rows = [row(1, 100), row(2, 200)];
  assert.deepEqual(shape(placeMarkers(rows, [marker(1, 50)], false, true)), [1, 2]);
  assert.deepEqual(shape(placeMarkers(rows, [marker(1, 50)], false, true, true)), ['m1', 1, 2], 'added before any log');
  assert.deepEqual(shape(placeMarkers([...rows].reverse(), [marker(1, 50)], true, true, true)), [2, 1, 'm1']);
  assert.deepEqual(shape(placeMarkers(rows, [marker(1, 500)], false, true)), [1, 2, 'm1']);
  assert.deepEqual(shape(placeMarkers(rows, [marker(1, 500)], false, false)), [1, 2]);
});

test('no markers or no rows leave the rows as they are, and rows without a time sit with the one before', () => {
  const rows = [row(1, 100), row(2), row(3, 300)];
  assert.equal(placeMarkers(rows, [], false, true), rows);
  assert.deepEqual(placeMarkers([], [marker(1, 1)], false, true), []);
  assert.deepEqual(shape(placeMarkers(rows, [marker(1, 150)], false, true)), [1, 2, 'm1', 3]);
});

test('markers keep the newest fifty, skip an automatic kind within two seconds, and clear', () => {
  let now = 1000;
  let changes = 0;
  const markers = new Markers(
    () => changes++,
    () => now,
  );
  assert.ok(markers.add('Saved a.ts', 'save'));
  now += 1999;
  assert.equal(markers.add('Saved b.ts', 'save'), undefined);
  assert.ok(markers.add('Run restarted', 'restart'), 'another kind is not held back');
  assert.ok(markers.add('By hand'), 'a marker added by hand is never skipped');
  now += 1;
  assert.ok(markers.add('Saved c.ts', 'save'));
  assert.deepEqual(
    markers.list().map((item) => item.label),
    ['Saved a.ts', 'Run restarted', 'By hand', 'Saved c.ts'],
  );
  assert.equal(markers.remove(markers.list()[1].id), true);
  assert.equal(markers.remove(999), false);
  for (let i = 0; i < MARKERS_MAX + 5; i++) markers.add(`n${i}`);
  assert.equal(markers.list().length, MARKERS_MAX);
  assert.equal(markers.list().at(-1)!.label, `n${MARKERS_MAX + 4}`);
  const before = changes;
  markers.clear();
  assert.equal(markers.list().length, 0);
  assert.equal(changes, before + 1);
  markers.clear();
  assert.equal(changes, before + 1);
  now += 0;
  assert.ok(markers.add('Saved again', 'save'), 'clear forgets the rate limit');
});
