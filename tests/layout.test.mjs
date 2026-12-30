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
  validateStoredReservations,
  tryAddReservation,
} = require('../layout.js');

test('time conversion round-trip', () => {
  assert.equal(timeToMinutes('09:00'), 540);
  assert.equal(timeToMinutes('10:30'), 630);
  assert.equal(timeToMinutes('17:00'), 1020);
  assert.equal(minutesToTime(540), '09:00');
  assert.equal(minutesToTime(630), '10:30');
});

test('timeToMinutes enforces valid 00:00..24:00 boundaries and rejects 24:01..24:59', () => {
  assert.equal(timeToMinutes('00:00'), 0);
  assert.equal(timeToMinutes('23:59'), 1439);
  assert.equal(timeToMinutes('24:00'), 1440);
  assert.equal(Number.isNaN(timeToMinutes('24:01')), true);
  assert.equal(Number.isNaN(timeToMinutes('24:30')), true);
  assert.equal(Number.isNaN(timeToMinutes('24:59')), true);
  assert.equal(Number.isNaN(timeToMinutes('25:00')), true);
  assert.equal(Number.isNaN(timeToMinutes('-1:00')), true);
  assert.equal(Number.isNaN(timeToMinutes('10:60')), true);
  assert.equal(Number.isNaN(timeToMinutes(null)), true);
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

test('layout functions do not crash on null or non-object elements', () => {
  const malformed = [null, undefined, 42, 'bad', { id: '1', roomId: 'A', startTime: '10:00', endTime: '11:00', createdAt: 1 }];
  assert.equal(findOverlappingReservations(malformed, 'A', '10:30', '11:00').length, 1);
  assert.equal(computeRoomLanes(malformed).length, 1);
  assert.equal(countOverlappingItems(malformed), 0);
});

test('validateStoredReservations validates schema strictly and rejects malformed/corrupted arrays', () => {
  assert.equal(typeof validateStoredReservations, 'function');

  const valid = validateStoredReservations([
    { id: 'a1', roomId: 'A', title: '회의1', startTime: '10:00', endTime: '11:00', booker: '김', createdAt: 1 },
    { id: 'a2', roomId: 'A', title: '기존중복', startTime: '10:15', endTime: '10:45', booker: '이', createdAt: 2 },
  ]);
  assert.equal(valid.ok, true);
  assert.equal(valid.reservations.length, 2);

  assert.equal(validateStoredReservations(null).ok, false);
  assert.equal(validateStoredReservations({}).ok, false);
  assert.equal(validateStoredReservations([null]).ok, false);
  assert.equal(validateStoredReservations(['string']).ok, false);
  assert.equal(
    validateStoredReservations([
      { id: 'x', roomId: 'Z', title: '회의', startTime: '10:00', endTime: '11:00', booker: '김' },
    ]).ok,
    false
  );
  assert.equal(
    validateStoredReservations([
      { id: 'x', roomId: 'A', title: '회의', startTime: '24:30', endTime: '24:59', booker: '김' },
    ]).ok,
    false
  );
  assert.equal(
    validateStoredReservations([
      { id: 'x', roomId: 'A', title: '회의', startTime: 'bad', endTime: '11:00', booker: '김' },
    ]).ok,
    false
  );
  assert.equal(
    validateStoredReservations([
      { id: 'dup', roomId: 'A', title: '1', startTime: '10:00', endTime: '11:00', booker: '김' },
      { id: 'dup', roomId: 'B', title: '2', startTime: '10:00', endTime: '11:00', booker: '이' },
    ]).ok,
    false
  );
});

test('tryAddReservation rejects 15-min contained overlap at domain layer', () => {
  const existing = [
    { id: '1', roomId: 'A', title: '기존', startTime: '10:00', endTime: '11:00', booker: '김', createdAt: 1 },
  ];
  const res = tryAddReservation(existing, {
    roomId: 'A',
    title: '포함 충돌',
    startTime: '10:15',
    endTime: '10:45',
    booker: '이',
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'overlap');
});

test('validateStoredReservations rejects out-of-hours records (before 09:00 or after 17:00) to avoid 0px ghost cards', () => {
  const beforeHours = validateStoredReservations([
    { id: 'early', roomId: 'A', title: '이른 회의', startTime: '07:00', endTime: '08:00', booker: '김', createdAt: 1 },
  ]);
  assert.equal(beforeHours.ok, false);
  assert.equal(beforeHours.code, 'out_of_hours');

  const afterHours = validateStoredReservations([
    { id: 'late', roomId: 'B', title: '야간 회의', startTime: '17:30', endTime: '18:30', booker: '이', createdAt: 2 },
  ]);
  assert.equal(afterHours.ok, false);
  assert.equal(afterHours.code, 'out_of_hours');

  const exactBounds = validateStoredReservations([
    { id: 'full', roomId: 'C', title: '종일 회의', startTime: '09:00', endTime: '17:00', booker: '박', createdAt: 3 },
  ]);
  assert.equal(exactBounds.ok, true);
});
