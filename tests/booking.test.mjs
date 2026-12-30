import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createBrowserOrigin } from './helpers/dom-env.mjs';

const require = createRequire(import.meta.url);
const {
  validateReservationCandidate,
  tryAddReservation,
  removeReservationById,
} = require('../layout.js');

const STORAGE_KEY = 'roomlane_reservations_v1';

test('same-room overlapping reservations (partial, identical, contained, enclosing) are rejected and storage stays unchanged', async () => {
  const cases = [
    { name: 'partial later overlap', startTime: '10:30', endTime: '11:30' },
    { name: 'partial earlier overlap', startTime: '09:30', endTime: '10:30' },
    { name: 'identical time range', startTime: '10:00', endTime: '11:00' },
    { name: 'contained within existing', startTime: '10:00', endTime: '10:30' },
    { name: 'enclosing existing', startTime: '09:30', endTime: '11:30' },
  ];

  for (const tc of cases) {
    const origin = createBrowserOrigin();
    try {
      const tab = origin.openTab();
      const rawBefore = origin.getRawStorage(STORAGE_KEY);

      await tab.submitBooking({
        roomId: 'A',
        title: `충돌 테스트 (${tc.name})`,
        startTime: tc.startTime,
        endTime: tc.endTime,
        booker: '테스터',
      });

      assert.equal(
        origin.getRawStorage(STORAGE_KEY),
        rawBefore,
        `${tc.name}: localStorage must remain unchanged on rejection`
      );
      assert.equal(
        tab.getRenderedIds('A').length,
        1,
        `${tc.name}: Room A must still have only the original seed-1 booking`
      );
      assert.match(
        tab.getNotice().className,
        /form-notice--error/,
        `${tc.name}: error notice must be shown`
      );
      assert.equal(tab.getNotice().hidden, false, `${tc.name}: error notice must be visible`);
    } finally {
      origin.cleanup();
    }
  }
});

test('touching boundaries, different rooms, and rebooking after deletion are allowed', async () => {
  const origin = createBrowserOrigin();
  try {
    const tab = origin.openTab();

    // Touching before seed-1 (A 10:00-11:00)
    await tab.submitBooking({
      roomId: 'A',
      title: '경계 앞 회의',
      startTime: '09:00',
      endTime: '10:00',
      booker: '김하나',
    });

    // Touching after seed-1 (A 10:00-11:00)
    await tab.submitBooking({
      roomId: 'A',
      title: '경계 뒤 회의',
      startTime: '11:00',
      endTime: '12:00',
      booker: '이둘',
    });

    // Different room at exact same time (C 10:00-11:00)
    await tab.submitBooking({
      roomId: 'C',
      title: '다른 방 회의',
      startTime: '10:00',
      endTime: '11:00',
      booker: '박셋',
    });

    let stored = origin.getStoredReservations(STORAGE_KEY);
    assert.equal(stored.length, 8);
    assert.equal(tab.getRenderedIds('A').length, 3);
    assert.equal(tab.getRenderedIds('C').length, 3);

    // Delete seed-1 (A 10:00-11:00), then rebook A 10:00-11:00
    await tab.deleteById('seed-1');
    stored = origin.getStoredReservations(STORAGE_KEY);
    assert.equal(stored.some((r) => r.id === 'seed-1'), false);

    await tab.submitBooking({
      roomId: 'A',
      title: '삭제 후 재예약',
      startTime: '10:00',
      endTime: '11:00',
      booker: '최넷',
    });

    stored = origin.getStoredReservations(STORAGE_KEY);
    assert.equal(stored.length, 8);
    assert.equal(
      stored.some((r) => r.roomId === 'A' && r.startTime === '10:00' && r.endTime === '11:00' && r.title === '삭제 후 재예약'),
      true
    );
  } finally {
    origin.cleanup();
  }
});

test('stale tab cannot double-book or overwrite another tab booking', async () => {
  // Disable automatic storage event delivery to guarantee tab2 stays stale before submit
  const origin = createBrowserOrigin({ deliverStorageEvents: false });
  try {
    const tab1 = origin.openTab();
    const tab2 = origin.openTab();

    await tab1.submitBooking({
      roomId: 'A',
      title: '팀1 예약',
      startTime: '13:00',
      endTime: '14:00',
      booker: '팀1',
    });

    const afterTab1 = origin.getRawStorage(STORAGE_KEY);
    assert.equal(JSON.parse(afterTab1).length, 6);

    // Stale tab2 attempts to book the exact same room and time
    await tab2.submitBooking({
      roomId: 'A',
      title: '팀2 예약',
      startTime: '13:00',
      endTime: '14:00',
      booker: '팀2',
    });

    // Storage must still have Team 1's booking untouched and NOT Team 2's
    assert.equal(origin.getRawStorage(STORAGE_KEY), afterTab1);
    const stored = origin.getStoredReservations(STORAGE_KEY);
    assert.equal(stored.length, 6);
    assert.equal(stored.some((r) => r.title === '팀1 예약'), true);
    assert.equal(stored.some((r) => r.title === '팀2 예약'), false);
    assert.match(tab2.getNotice().className, /form-notice--error/);
    // Tab 2 should also have refreshed its view to include Team 1's booking
    assert.equal(tab2.getRenderedIds('A').length, 2);
  } finally {
    origin.cleanup();
  }
});

test('stale tab booking a different room preserves both tabs bookings without overwrite', async () => {
  const origin = createBrowserOrigin({ deliverStorageEvents: false });
  try {
    const tab1 = origin.openTab();
    const tab2 = origin.openTab();

    await tab1.submitBooking({
      roomId: 'A',
      title: '팀1 A실 예약',
      startTime: '13:00',
      endTime: '14:00',
      booker: '팀1',
    });

    await tab2.submitBooking({
      roomId: 'B',
      title: '팀2 B실 예약',
      startTime: '13:00',
      endTime: '14:00',
      booker: '팀2',
    });

    const stored = origin.getStoredReservations(STORAGE_KEY);
    assert.equal(stored.length, 7);
    assert.equal(stored.some((r) => r.roomId === 'A' && r.title === '팀1 A실 예약'), true);
    assert.equal(stored.some((r) => r.roomId === 'B' && r.title === '팀2 B실 예약'), true);
  } finally {
    origin.cleanup();
  }
});

test('concurrent submissions across two tabs for the same slot allow exactly one and preserve data', async () => {
  const origin = createBrowserOrigin({ deliverStorageEvents: false, lockDelayMs: 10 });
  try {
    const tab1 = origin.openTab();
    const tab2 = origin.openTab();

    tab1.fillForm({
      roomId: 'A',
      title: '동시 요청 팀1',
      startTime: '13:00',
      endTime: '14:00',
      booker: '팀1',
    });
    tab2.fillForm({
      roomId: 'A',
      title: '동시 요청 팀2',
      startTime: '13:00',
      endTime: '14:00',
      booker: '팀2',
    });

    await Promise.all([tab1.submitBooking(), tab2.submitBooking()]);

    const stored = origin.getStoredReservations(STORAGE_KEY);
    const matching = stored.filter(
      (r) => r.roomId === 'A' && r.startTime === '13:00' && r.endTime === '14:00'
    );
    assert.equal(matching.length, 1, 'Exactly one concurrent booking must succeed');
    assert.equal(stored.length, 6, 'All 5 seed bookings plus 1 winner must be preserved');

    const notices = [tab1.getNotice(), tab2.getNotice()];
    const errorCount = notices.filter((n) => !n.hidden && /form-notice--error/.test(n.className)).length;
    assert.ok(errorCount >= 1, 'Rejected tab must display an error notice');
  } finally {
    origin.cleanup();
  }
});

test('stale tab delete does not wipe a booking created in another tab', async () => {
  const origin = createBrowserOrigin({ deliverStorageEvents: false });
  try {
    const tab1 = origin.openTab();
    const tab2 = origin.openTab();

    await tab1.submitBooking({
      roomId: 'A',
      title: '유지되어야 할 예약',
      startTime: '13:00',
      endTime: '14:00',
      booker: '팀1',
    });

    await tab2.deleteById('seed-1');

    const stored = origin.getStoredReservations(STORAGE_KEY);
    assert.equal(stored.some((r) => r.id === 'seed-1'), false);
    assert.equal(stored.some((r) => r.title === '유지되어야 할 예약'), true);
    assert.equal(stored.length, 5);
  } finally {
    origin.cleanup();
  }
});

test('pre-existing legacy overlapping records in localStorage are preserved while new overlaps are blocked', async () => {
  const origin = createBrowserOrigin();
  try {
    const legacy = [
      { id: 'leg-1', roomId: 'A', title: '기존1', startTime: '10:00', endTime: '11:00', booker: '김철수', createdAt: 1 },
      { id: 'leg-2', roomId: 'A', title: '기존2', startTime: '10:30', endTime: '11:30', booker: '이영희', createdAt: 2 },
    ];
    origin.setRawStorage(legacy, STORAGE_KEY);
    const rawBefore = origin.getRawStorage(STORAGE_KEY);

    const tab = origin.openTab();
    assert.equal(tab.getRenderedIds('A').length, 2, 'Legacy overlapping items must still be displayed');

    await tab.submitBooking({
      roomId: 'A',
      title: '신규 충돌 예약',
      startTime: '10:15',
      endTime: '10:45',
      booker: '박지민',
    });

    assert.equal(origin.getRawStorage(STORAGE_KEY), rawBefore, 'Legacy data must remain untouched');
  } finally {
    origin.cleanup();
  }
});

test('detail modal does not offer duplicate-booking shortcut button', () => {
  const origin = createBrowserOrigin();
  try {
    const tab = origin.openTab();
    assert.equal(tab.document.getElementById('modalDuplicateBtn'), null);
  } finally {
    origin.cleanup();
  }
});

test('cross-tab storage event keeps open tabs synchronized and closes modal for deleted item', async () => {
  const origin = createBrowserOrigin({ deliverStorageEvents: true });
  try {
    const tab1 = origin.openTab();
    const tab2 = origin.openTab();

    // Tab 2 selects A 13:00-14:00 (initially free)
    tab2.fillForm({
      roomId: 'A',
      title: '팀2 회의',
      startTime: '13:00',
      endTime: '14:00',
      booker: '팀2',
    });
    assert.equal(tab2.getNotice().hidden, true);

    // Tab 1 books A 13:00-14:00
    await tab1.submitBooking({
      roomId: 'A',
      title: '팀1 회의',
      startTime: '13:00',
      endTime: '14:00',
      booker: '팀1',
    });

    // Tab 2 should immediately see the new item and conflict warning via storage event
    assert.equal(tab2.getRenderedIds('A').length, 2);
    assert.equal(tab2.getNotice().hidden, false);
    assert.match(tab2.getNotice().className, /form-notice--error/);

    // Open seed-1 modal in Tab 2, delete seed-1 from Tab 1 -> modal closes in Tab 2
    const seedCard = tab2.document.querySelector('[data-id="seed-1"]');
    seedCard.click();
    assert.equal(tab2.document.getElementById('detailModalBackdrop').hidden, false);

    await tab1.deleteById('seed-1');
    assert.equal(tab2.document.getElementById('detailModalBackdrop').hidden, true);
  } finally {
    origin.cleanup();
  }
});

test('5 concurrent tabs competing for the same slot yield exactly 1 winner and preserve all seed data', async () => {
  const origin = createBrowserOrigin({ deliverStorageEvents: false, lockDelayMs: 5 });
  try {
    const tabs = Array.from({ length: 5 }, () => origin.openTab());
    tabs.forEach((tab, idx) => {
      tab.fillForm({
        roomId: 'B',
        title: `경쟁 예약 ${idx + 1}`,
        startTime: '11:00',
        endTime: '12:00',
        booker: `사용자${idx + 1}`,
      });
    });

    await Promise.all(tabs.map((tab) => tab.submitBooking()));

    const stored = origin.getStoredReservations(STORAGE_KEY);
    const winners = stored.filter(
      (r) => r.roomId === 'B' && r.startTime === '11:00' && r.endTime === '12:00'
    );
    assert.equal(winners.length, 1);
    assert.equal(stored.length, 6);
  } finally {
    origin.cleanup();
  }
});

test('3 concurrent stale tabs booking different rooms simultaneously preserve all 3 bookings', async () => {
  const origin = createBrowserOrigin({ deliverStorageEvents: false, lockDelayMs: 5 });
  try {
    const tabA = origin.openTab();
    const tabB = origin.openTab();
    const tabC = origin.openTab();

    tabA.fillForm({ roomId: 'A', title: '동시 A', startTime: '13:00', endTime: '14:00', booker: '사용자A' });
    tabB.fillForm({ roomId: 'B', title: '동시 B', startTime: '13:00', endTime: '14:00', booker: '사용자B' });
    tabC.fillForm({ roomId: 'C', title: '동시 C', startTime: '13:00', endTime: '14:00', booker: '사용자C' });

    await Promise.all([tabA.submitBooking(), tabB.submitBooking(), tabC.submitBooking()]);

    const stored = origin.getStoredReservations(STORAGE_KEY);
    assert.equal(stored.length, 8);
    assert.equal(stored.some((r) => r.roomId === 'A' && r.title === '동시 A'), true);
    assert.equal(stored.some((r) => r.roomId === 'B' && r.title === '동시 B'), true);
    assert.equal(stored.some((r) => r.roomId === 'C' && r.title === '동시 C'), true);
  } finally {
    origin.cleanup();
  }
});

test('fallback mode without navigator.locks still blocks overlaps and re-reads latest storage', async () => {
  const origin = createBrowserOrigin({ deliverStorageEvents: false });
  try {
    const tab1 = origin.openTab({ useWebLocks: false });
    const tab2 = origin.openTab({ useWebLocks: false });

    await tab1.submitBooking({
      roomId: 'A',
      title: '락 없는 탭1',
      startTime: '13:00',
      endTime: '14:00',
      booker: '팀1',
    });

    const rawAfterTab1 = origin.getRawStorage(STORAGE_KEY);

    await tab2.submitBooking({
      roomId: 'A',
      title: '락 없는 탭2 충돌',
      startTime: '13:30',
      endTime: '14:30',
      booker: '팀2',
    });

    assert.equal(origin.getRawStorage(STORAGE_KEY), rawAfterTab1);
    assert.equal(tab2.getRenderedIds('A').length, 2);
  } finally {
    origin.cleanup();
  }
});

test('storage write error does not mutate in-memory rendered reservations', async () => {
  const origin = createBrowserOrigin();
  try {
    const tab = origin.openTab();
    origin.setStorageWriteError(new Error('QuotaExceededError'));

    await tab.submitBooking({
      roomId: 'A',
      title: '저장 실패 테스트',
      startTime: '13:00',
      endTime: '14:00',
      booker: '테스터',
    });

    assert.equal(origin.getRawStorage(STORAGE_KEY), null);
    assert.equal(tab.getRenderedIds('A').length, 1);
    assert.match(tab.getNotice().className, /form-notice--error/);
  } finally {
    origin.cleanup();
  }
});

test('domain validation rejects invalid room, empty fields, reversed times, and out-of-hours slots', () => {
  assert.equal(
    validateReservationCandidate({ roomId: 'Z', title: '회의', startTime: '10:00', endTime: '11:00', booker: '김' }).code,
    'invalid_room'
  );
  assert.equal(
    validateReservationCandidate({ roomId: 'A', title: '   ', startTime: '10:00', endTime: '11:00', booker: '김' }).code,
    'missing_title'
  );
  assert.equal(
    validateReservationCandidate({ roomId: 'A', title: '회의', startTime: '10:00', endTime: '11:00', booker: '' }).code,
    'missing_booker'
  );
  assert.equal(
    validateReservationCandidate({ roomId: 'A', title: '회의', startTime: '11:00', endTime: '11:00', booker: '김' }).code,
    'invalid_time_range'
  );
  assert.equal(
    validateReservationCandidate({ roomId: 'A', title: '회의', startTime: '08:30', endTime: '09:30', booker: '김' }).code,
    'out_of_hours'
  );
  assert.equal(
    validateReservationCandidate({ roomId: 'A', title: '회의', startTime: '16:30', endTime: '17:30', booker: '김' }).code,
    'out_of_hours'
  );

  const initial = [
    { id: '1', roomId: 'A', title: '기존', startTime: '10:00', endTime: '11:00', booker: '김', createdAt: 1 },
  ];
  const rejected = tryAddReservation(initial, {
    roomId: 'A',
    title: '중복',
    startTime: '10:30',
    endTime: '11:30',
    booker: '이',
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.code, 'overlap');
  assert.equal(rejected.reservations, initial);

  const notFound = removeReservationById(initial, 'missing');
  assert.equal(notFound.ok, false);
  assert.equal(notFound.code, 'not_found');
});
