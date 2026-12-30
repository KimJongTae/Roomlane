import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  timeToMinutes,
  minutesToTime,
  intervalsOverlap,
  findOverlappingReservations,
  computeRoomLanes,
  countOverlappingItems,
} = require('../layout.js');

test('time conversion round-trip', () => {
  assert.equal(timeToMinutes('09:00'), 540);
  assert.equal(timeToMinutes('10:30'), 630);
  assert.equal(timeToMinutes('17:00'), 1020);
  assert.equal(minutesToTime(540), '09:00');
  assert.equal(minutesToTime(630), '10:30');
});

test('touching boundaries do not overlap', () => {
  assert.equal(intervalsOverlap(600, 660, 660, 720), false);
  const res = computeRoomLanes([
    { id: '1', roomId: 'A', startTime: '10:00', endTime: '11:00', createdAt: 1 },
    { id: '2', roomId: 'A', startTime: '11:00', endTime: '12:00', createdAt: 2 },
  ]);
  assert.equal(res.length, 2);
  assert.equal(res[0].laneCount, 1);
  assert.equal(res[1].laneCount, 1);
  assert.equal(res[0].isOverlapping, false);
  assert.equal(res[1].isOverlapping, false);
  assert.equal(res[0].widthPct, 100);
  assert.equal(res[1].widthPct, 100);
});

test('two partially overlapping bookings split into 2 equal side-by-side lanes', () => {
  const res = computeRoomLanes([
    { id: '1', roomId: 'A', startTime: '10:00', endTime: '11:00', createdAt: 1 },
    { id: '2', roomId: 'A', startTime: '10:30', endTime: '11:30', createdAt: 2 },
  ]);
  const byId = Object.fromEntries(res.map((r) => [r.id, r]));
  assert.equal(byId['1'].lane, 0);
  assert.equal(byId['1'].laneCount, 2);
  assert.equal(byId['1'].leftPct, 0);
  assert.equal(byId['1'].widthPct, 50);
  assert.equal(byId['1'].isOverlapping, true);

  assert.equal(byId['2'].lane, 1);
  assert.equal(byId['2'].laneCount, 2);
  assert.equal(byId['2'].leftPct, 50);
  assert.equal(byId['2'].widthPct, 50);
  assert.equal(byId['2'].isOverlapping, true);
});

test('three identical-time duplicate bookings split into 3 lanes', () => {
  const res = computeRoomLanes([
    { id: '1', roomId: 'A', startTime: '10:00', endTime: '11:00', createdAt: 1 },
    { id: '2', roomId: 'A', startTime: '10:00', endTime: '11:00', createdAt: 2 },
    { id: '3', roomId: 'A', startTime: '10:00', endTime: '11:00', createdAt: 3 },
  ]);
  assert.equal(res.length, 3);
  res.forEach((item, idx) => {
    assert.equal(item.lane, idx);
    assert.equal(item.laneCount, 3);
    assert.equal(item.overlapCount, 2);
    assert.ok(Math.abs(item.widthPct - 100 / 3) < 0.001);
  });
});

test('chained staircase overlap reuses lane 0 without unnecessary 3rd lane', () => {
  const res = computeRoomLanes([
    { id: '1', roomId: 'A', startTime: '10:00', endTime: '11:00', createdAt: 1 },
    { id: '2', roomId: 'A', startTime: '10:30', endTime: '11:30', createdAt: 2 },
    { id: '3', roomId: 'A', startTime: '11:00', endTime: '12:00', createdAt: 3 },
  ]);
  const byId = Object.fromEntries(res.map((r) => [r.id, r]));
  assert.equal(byId['1'].lane, 0);
  assert.equal(byId['2'].lane, 1);
  assert.equal(byId['3'].lane, 0);
  assert.equal(byId['1'].laneCount, 2);
  assert.equal(byId['2'].overlapCount, 2);
  assert.equal(byId['3'].overlapCount, 1);
});

test('post-peak event expands into empty adjacent right lane', () => {
  const res = computeRoomLanes([
    { id: 'long', roomId: 'A', startTime: '10:00', endTime: '12:00', createdAt: 1 },
    { id: 'peak1', roomId: 'A', startTime: '10:00', endTime: '11:00', createdAt: 2 },
    { id: 'peak2', roomId: 'A', startTime: '10:00', endTime: '11:00', createdAt: 3 },
    { id: 'after', roomId: 'A', startTime: '11:00', endTime: '12:00', createdAt: 4 },
  ]);
  const byId = Object.fromEntries(res.map((r) => [r.id, r]));
  assert.equal(byId['after'].lane, 1);
  assert.equal(byId['after'].laneCount, 3);
  assert.equal(byId['after'].span, 2);
  assert.ok(Math.abs(byId['after'].widthPct - (200 / 3)) < 0.001);
});

test('findOverlappingReservations and countOverlappingItems isolate rooms', () => {
  const all = [
    { id: '1', roomId: 'A', startTime: '10:00', endTime: '11:00', createdAt: 1 },
    { id: '2', roomId: 'A', startTime: '10:30', endTime: '11:30', createdAt: 2 },
    { id: '3', roomId: 'B', startTime: '10:00', endTime: '11:00', createdAt: 3 },
  ];
  assert.equal(findOverlappingReservations(all, 'A', '10:30', '11:00').length, 2);
  assert.equal(findOverlappingReservations(all, 'B', '10:30', '11:00').length, 1);
  assert.equal(findOverlappingReservations(all, 'C', '10:30', '11:00').length, 0);
  assert.equal(countOverlappingItems(all), 2);
});
