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

const LEGACY_STORAGE_KEY = 'roomlane_reservations_v1';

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
      await tab.waitForReady();
      const idbBefore = JSON.stringify(origin.getIdbRecord() ?? null);
      const rawBefore = origin.getRawStorage(LEGACY_STORAGE_KEY);

      await tab.submitBooking({
        roomId: 'A',
        title: `충돌 테스트 (${tc.name})`,
        startTime: tc.startTime,
        endTime: tc.endTime,
        booker: '테스터',
      });

      assert.equal(
        JSON.stringify(origin.getIdbRecord() ?? null),
        idbBefore,
        `${tc.name}: IndexedDB record must remain unchanged on rejection`
      );
      assert.equal(
        origin.getRawStorage(LEGACY_STORAGE_KEY),
        rawBefore,
        `${tc.name}: localStorage must remain untouched`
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

test('touching boundaries, different rooms, and rebooking after card/modal deletion are allowed', async () => {
  const origin = createBrowserOrigin();
  try {
    const tab = origin.openTab();
    await tab.waitForReady();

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

    let stored = origin.getStoredReservations();
    assert.equal(stored.length, 8);
    assert.equal(tab.getRenderedIds('A').length, 3);
    assert.equal(tab.getRenderedIds('C').length, 3);

    // Delete seed-1 via card delete button, then rebook A 10:00-11:00
    await tab.deleteById('seed-1');
    stored = origin.getStoredReservations();
    assert.equal(stored.some((r) => r.id === 'seed-1'), false);

    await tab.submitBooking({
      roomId: 'A',
      title: '삭제 후 재예약',
      startTime: '10:00',
      endTime: '11:00',
      booker: '최넷',
    });

    stored = origin.getStoredReservations();
    const rebooked = stored.find(
      (r) => r.roomId === 'A' && r.startTime === '10:00' && r.endTime === '11:00' && r.title === '삭제 후 재예약'
    );
    assert.ok(rebooked);

    // Delete via detail modal #modalDeleteBtn, then rebook again
    await tab.deleteViaModal(rebooked.id);
    assert.equal(tab.document.getElementById('detailModalBackdrop').hidden, true);
    stored = origin.getStoredReservations();
    assert.equal(stored.some((r) => r.id === rebooked.id), false);

    await tab.submitBooking({
      roomId: 'A',
      title: '모달 삭제 후 재예약',
      startTime: '10:00',
      endTime: '11:00',
      booker: '최넷',
    });
    stored = origin.getStoredReservations();
    assert.equal(stored.some((r) => r.title === '모달 삭제 후 재예약'), true);
  } finally {
    origin.cleanup();
  }
});

test('stale tab cannot double-book or overwrite another tab booking', async () => {
  const origin = createBrowserOrigin({ deliverStorageEvents: false, deliverBroadcastEvents: false });
  try {
    const tab1 = origin.openTab();
    const tab2 = origin.openTab();
    await origin.waitForLocks();

    await tab1.submitBooking({
      roomId: 'A',
      title: '팀1 예약',
      startTime: '13:00',
      endTime: '14:00',
      booker: '팀1',
    });

    const afterTab1 = JSON.stringify(origin.getStoredReservations());
    assert.equal(JSON.parse(afterTab1).length, 6);

    await tab2.submitBooking({
      roomId: 'A',
      title: '팀2 예약',
      startTime: '13:00',
      endTime: '14:00',
      booker: '팀2',
    });

    assert.equal(JSON.stringify(origin.getStoredReservations()), afterTab1);
    const stored = origin.getStoredReservations();
    assert.equal(stored.length, 6);
    assert.equal(stored.some((r) => r.title === '팀1 예약'), true);
    assert.equal(stored.some((r) => r.title === '팀2 예약'), false);
    assert.match(tab2.getNotice().className, /form-notice--error/);
    assert.equal(tab2.getRenderedIds('A').length, 2);
  } finally {
    origin.cleanup();
  }
});

test('stale tab booking a different room preserves both tabs bookings without overwrite', async () => {
  const origin = createBrowserOrigin({ deliverStorageEvents: false, deliverBroadcastEvents: false });
  try {
    const tab1 = origin.openTab();
    const tab2 = origin.openTab();
    await origin.waitForLocks();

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

    const stored = origin.getStoredReservations();
    assert.equal(stored.length, 7);
    assert.equal(stored.some((r) => r.roomId === 'A' && r.title === '팀1 A실 예약'), true);
    assert.equal(stored.some((r) => r.roomId === 'B' && r.title === '팀2 B실 예약'), true);
  } finally {
    origin.cleanup();
  }
});

test('concurrent submissions across two tabs for the same slot allow exactly one and preserve data', async () => {
  const origin = createBrowserOrigin({ deliverBroadcastEvents: false, idbTxDelayMs: 10 });
  try {
    const tab1 = origin.openTab();
    const tab2 = origin.openTab();
    await origin.waitForLocks();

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

    const stored = origin.getStoredReservations();
    const matching = stored.filter(
      (r) => r.roomId === 'A' && r.startTime === '13:00' && r.endTime === '14:00'
    );
    assert.equal(matching.length, 1, 'Exactly one concurrent booking must succeed');
    assert.equal(stored.length, 6, 'All 5 seed bookings plus 1 winner must be preserved');

    const toasts = [tab1.getToast().text, tab2.getToast().text];
    const successCount = toasts.filter((t) => t.includes('예약이 등록되었습니다')).length;
    assert.equal(successCount, 1, 'Exactly one tab may display a success toast');
  } finally {
    origin.cleanup();
  }
});

test('concurrent submissions without navigator.locks (non-secure HTTP) remain atomic via IndexedDB', async () => {
  const origin = createBrowserOrigin({ deliverBroadcastEvents: false, idbTxDelayMs: 8 });
  try {
    // 3 tabs without navigator.locks competing for the exact same slot
    const tabsSame = [
      origin.openTab({ useWebLocks: false }),
      origin.openTab({ useWebLocks: false }),
      origin.openTab({ useWebLocks: false }),
    ];
    await origin.waitForLocks();

    tabsSame.forEach((tab, idx) => {
      tab.fillForm({
        roomId: 'A',
        title: `비보안동시-${idx + 1}`,
        startTime: '13:00',
        endTime: '14:00',
        booker: `팀${idx + 1}`,
      });
    });

    await Promise.all(tabsSame.map((t) => t.submitBooking()));

    let stored = origin.getStoredReservations();
    assert.equal(
      stored.filter((r) => r.roomId === 'A' && r.startTime === '13:00').length,
      1,
      'Same slot without Web Locks must still yield exactly 1 winner'
    );
    const sameSuccessToasts = tabsSame.filter((t) => t.getToast().text.includes('예약이 등록되었습니다')).length;
    assert.equal(sameSuccessToasts, 1, 'No false success toast allowed on rejected tabs');

    // 3 tabs without navigator.locks booking different rooms simultaneously (all free slots)
    tabsSame[0].fillForm({ roomId: 'A', title: '비보안A', startTime: '15:00', endTime: '16:00', booker: 'A' });
    tabsSame[1].fillForm({ roomId: 'B', title: '비보안B', startTime: '16:00', endTime: '17:00', booker: 'B' });
    tabsSame[2].fillForm({ roomId: 'C', title: '비보안C', startTime: '16:00', endTime: '17:00', booker: 'C' });

    await Promise.all(tabsSame.map((t) => t.submitBooking()));

    stored = origin.getStoredReservations();
    assert.equal(stored.some((r) => r.title === '비보안A'), true);
    assert.equal(stored.some((r) => r.title === '비보안B'), true);
    assert.equal(stored.some((r) => r.title === '비보안C'), true);
    assert.equal(stored.length, 9);
  } finally {
    origin.cleanup();
  }
});

test('rejected navigator.locks.request does not break booking/delete/reset or cause unhandled rejections', async () => {
  const origin = createBrowserOrigin();
  const unhandled = [];
  const onUnhandled = (err) => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);
  try {
    const securityErr = Object.assign(
      new Error('Access to the Locks API is denied in this context.'),
      { name: 'SecurityError' }
    );
    const tab = origin.openTab({ locksRejectError: securityErr });
    await tab.waitForReady();

    await tab.submitBooking({
      roomId: 'A',
      title: '락거부환경예약',
      startTime: '13:00',
      endTime: '14:00',
      booker: '테스터',
    });

    let stored = origin.getStoredReservations();
    const created = stored.find((r) => r.title === '락거부환경예약');
    assert.ok(created, 'Booking must succeed via IndexedDB even when navigator.locks rejects');
    assert.match(tab.getToast().text, /예약이 등록되었습니다/);

    await tab.deleteById(created.id);
    stored = origin.getStoredReservations();
    assert.equal(stored.some((r) => r.id === created.id), false);

    await tab.reset();
    stored = origin.getStoredReservations();
    assert.equal(stored.length, 5);
    assert.equal(unhandled.length, 0, 'Must not emit any unhandled promise rejection');
  } finally {
    process.off('unhandledRejection', onUnhandled);
    origin.cleanup();
  }
});

test('unavailable or denied IndexedDB fails closed without false success fallback or unhandled rejections', async () => {
  const unhandled = [];
  const onUnhandled = (err) => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);

  for (const mode of ['unavailable', 'throw', 'error']) {
    const origin = createBrowserOrigin();
    try {
      const securityErr = Object.assign(new Error('SecurityError: Storage denied'), {
        name: 'SecurityError',
      });
      const tab = origin.openTab({
        indexedDBMode: mode,
        indexedDBOpenError: securityErr,
        locksRejectError: securityErr,
      });
      await tab.waitForReady();

      await tab.submitBooking({
        roomId: 'A',
        title: '폴백금지테스트',
        startTime: '13:00',
        endTime: '14:00',
        booker: '테스터',
      });

      // Must fail closed: no localStorage fallback write, no success toast, explicit error notice
      assert.equal(origin.getRawStorage(LEGACY_STORAGE_KEY), null);
      assert.equal(tab.getToast().hidden, false, `mode=${mode}: error toast must be visible`);
      assert.equal(
        tab.getToast().text.includes('예약이 등록되었습니다'),
        false,
        `mode=${mode}: must never show false success toast`
      );
      assert.equal(tab.getNotice().hidden, false, `mode=${mode}: error notice must be visible`);
      assert.match(tab.getNotice().className, /form-notice--error/);

      // Reset must also fail closed without false success toast
      await tab.reset();
      assert.equal(
        tab.getToast().text.includes('초기 더미 데이터로 복원되었습니다'),
        false,
        `mode=${mode}: reset must never report false success`
      );
      assert.equal(unhandled.length, 0, `mode=${mode}: no unhandled rejections`);
    } finally {
      origin.cleanup();
    }
  }
  process.off('unhandledRejection', onUnhandled);
});

test('existing valid localStorage data triggers fail-closed read-only protection without auto-migration or deletion', async () => {
  const origin = createBrowserOrigin();
  try {
    const legacy = [
      { id: 'leg-1', roomId: 'A', title: '기존1', startTime: '10:00', endTime: '11:00', booker: '김철수', createdAt: 1 },
      { id: 'leg-2', roomId: 'A', title: '기존2', startTime: '10:30', endTime: '11:30', booker: '이영희', createdAt: 2 },
    ];
    origin.setRawStorage(legacy, LEGACY_STORAGE_KEY);
    const rawBefore = origin.getRawStorage(LEGACY_STORAGE_KEY);

    const tab = origin.openTab();
    await tab.waitForReady();

    // Displays existing valid bookings read-only and shows explicit notice
    assert.equal(tab.getRenderedIds('A').length, 2);
    assert.equal(tab.getNotice().hidden, false);
    assert.match(tab.getNotice().className, /form-notice--error/);

    // Must not auto-migrate to IndexedDB
    assert.equal(origin.getIdbRecord(), undefined);

    // Add, delete, and reset must all fail closed and leave localStorage untouched
    await tab.submitBooking({
      roomId: 'B',
      title: '신규 예약',
      startTime: '13:00',
      endTime: '14:00',
      booker: '박지민',
    });
    assert.equal(origin.getRawStorage(LEGACY_STORAGE_KEY), rawBefore);
    assert.equal(origin.getIdbRecord(), undefined);
    assert.equal(tab.getToast().text.includes('예약이 등록되었습니다'), false);

    await tab.deleteById('leg-1');
    assert.equal(origin.getRawStorage(LEGACY_STORAGE_KEY), rawBefore);
    assert.equal(tab.getRenderedIds('A').length, 2);

    await tab.reset();
    assert.equal(origin.getRawStorage(LEGACY_STORAGE_KEY), rawBefore);
    assert.equal(tab.getToast().text.includes('초기 더미 데이터로 복원되었습니다'), false);
  } finally {
    origin.cleanup();
  }
});

test('corrupted JSON or [null] in localStorage does not crash or silently overwrite with seed data', async () => {
  for (const corruptPayload of ['{"broken": [1,2', '[null]', '[{"id":"x","roomId":"A","startTime":"bad","endTime":"11:00"}]']) {
    const origin = createBrowserOrigin();
    try {
      origin.setRawStorage(corruptPayload, LEGACY_STORAGE_KEY);

      const tab = origin.openTab();
      await tab.waitForReady();

      assert.equal(tab.getNotice().hidden, false);
      assert.match(tab.getNotice().className, /form-notice--error/);

      await tab.submitBooking({
        roomId: 'A',
        title: '덮어쓰기시도',
        startTime: '13:00',
        endTime: '14:00',
        booker: '테스터',
      });

      assert.equal(
        origin.getRawStorage(LEGACY_STORAGE_KEY),
        corruptPayload,
        `Corrupt localStorage payload (${corruptPayload}) must never be overwritten`
      );
      assert.equal(origin.getIdbRecord(), undefined);
      assert.equal(tab.getToast().text.includes('예약이 등록되었습니다'), false);
    } finally {
      origin.cleanup();
    }
  }
});

test('corrupted IndexedDB record ([null], non-array, invalid time) does not crash or overwrite', async () => {
  for (const corruptRecord of [{ version: 1, items: [null] }, { version: 1, items: 'not-array' }, { version: 1, items: [{ id: 'bad', roomId: 'A', title: 'X', booker: 'Y', startTime: '24:30', endTime: '24:59' }] }]) {
    const origin = createBrowserOrigin();
    try {
      origin.setIdbRecord(corruptRecord);
      const before = JSON.stringify(origin.getIdbRecord());

      const tab = origin.openTab();
      await tab.waitForReady();

      assert.equal(tab.getNotice().hidden, false);
      assert.match(tab.getNotice().className, /form-notice--error/);

      await tab.submitBooking({
        roomId: 'A',
        title: '덮어쓰기시도',
        startTime: '13:00',
        endTime: '14:00',
        booker: '테스터',
      });

      assert.equal(JSON.stringify(origin.getIdbRecord()), before, 'Corrupted IndexedDB data must remain untouched');
      assert.equal(tab.getToast().text.includes('예약이 등록되었습니다'), false);
    } finally {
      origin.cleanup();
    }
  }
});

test('pre-existing overlapping records in IndexedDB are preserved while new overlaps are blocked', async () => {
  const origin = createBrowserOrigin();
  try {
    const legacy = [
      { id: 'leg-1', roomId: 'A', title: '기존1', startTime: '10:00', endTime: '11:00', booker: '김철수', createdAt: 1 },
      { id: 'leg-2', roomId: 'A', title: '기존2', startTime: '10:30', endTime: '11:30', booker: '이영희', createdAt: 2 },
    ];
    origin.setIdbRecord({ version: 1, items: legacy, updatedAt: 1 });
    const before = JSON.stringify(origin.getIdbRecord());

    const tab = origin.openTab();
    await tab.waitForReady();
    assert.equal(tab.getRenderedIds('A').length, 2, 'Legacy overlapping items must still be displayed');

    await tab.submitBooking({
      roomId: 'A',
      title: '신규 충돌 예약',
      startTime: '10:30',
      endTime: '11:00',
      booker: '박지민',
    });

    assert.equal(JSON.stringify(origin.getIdbRecord()), before, 'Legacy overlapping data must remain untouched');
    assert.match(tab.getNotice().className, /form-notice--error/);
  } finally {
    origin.cleanup();
  }
});

test('resetReservations fails closed on storage error instead of showing false success toast', async () => {
  const origin = createBrowserOrigin();
  try {
    const tab = origin.openTab();
    await tab.waitForReady();

    await tab.submitBooking({
      roomId: 'A',
      title: '삭제되면 안되는 예약',
      startTime: '13:00',
      endTime: '14:00',
      booker: '테스터',
    });
    assert.equal(origin.getStoredReservations().length, 6);

    origin.setIndexedDBWriteError(new Error('QuotaExceededError'));
    await tab.reset();

    assert.equal(origin.getStoredReservations().length, 6, 'Persisted data must remain unchanged on reset error');
    assert.equal(tab.getRenderedIds('A').length, 2, 'Rendered UI must not desync to seed data on reset error');
    assert.equal(
      tab.getToast().text.includes('초기 더미 데이터로 복원되었습니다'),
      false,
      'Must never display false reset success toast'
    );
    assert.match(tab.getNotice().className, /form-notice--error/);
  } finally {
    origin.cleanup();
  }
});

test('deleteReservation fails closed on storage write error without desyncing UI', async () => {
  const origin = createBrowserOrigin();
  try {
    const tab = origin.openTab();
    await tab.waitForReady();

    origin.setIndexedDBWriteError(new Error('QuotaExceededError'));
    await tab.deleteById('seed-1');

    assert.equal(tab.getRenderedIds('A').includes('seed-1'), true);
    assert.equal(tab.getToast().text.includes('삭제되었습니다'), false);
    assert.match(tab.getNotice().className, /form-notice--error/);
  } finally {
    origin.cleanup();
  }
});

test('stale tab delete does not wipe a booking created in another tab', async () => {
  const origin = createBrowserOrigin({ deliverStorageEvents: false, deliverBroadcastEvents: false });
  try {
    const tab1 = origin.openTab();
    const tab2 = origin.openTab();
    await origin.waitForLocks();

    await tab1.submitBooking({
      roomId: 'A',
      title: '유지되어야 할 예약',
      startTime: '13:00',
      endTime: '14:00',
      booker: '팀1',
    });

    await tab2.deleteById('seed-1');

    const stored = origin.getStoredReservations();
    assert.equal(stored.some((r) => r.id === 'seed-1'), false);
    assert.equal(stored.some((r) => r.title === '유지되어야 할 예약'), true);
    assert.equal(stored.length, 5);
  } finally {
    origin.cleanup();
  }
});

test('detail modal does not offer duplicate-booking shortcut button', async () => {
  const origin = createBrowserOrigin();
  try {
    const tab = origin.openTab();
    await tab.waitForReady();
    assert.equal(tab.document.getElementById('modalDuplicateBtn'), null);
  } finally {
    origin.cleanup();
  }
});

test('cross-tab BroadcastChannel keeps open tabs synchronized, closes modal for deleted item, and refreshes modal overlap info', async () => {
  const origin = createBrowserOrigin({ deliverBroadcastEvents: true });
  try {
    const legacy = [
      { id: 'leg-1', roomId: 'A', title: '기존1', startTime: '10:00', endTime: '11:00', booker: '김철수', createdAt: 1 },
      { id: 'leg-2', roomId: 'A', title: '기존2', startTime: '10:30', endTime: '11:30', booker: '이영희', createdAt: 2 },
    ];
    origin.setIdbRecord({ version: 1, items: legacy, updatedAt: 1 });

    const tab1 = origin.openTab();
    const tab2 = origin.openTab();
    await origin.waitForLocks();

    // Tab 2 selects A 13:00-14:00 (initially free)
    tab2.fillForm({
      roomId: 'A',
      title: '팀2 회의',
      startTime: '13:00',
      endTime: '14:00',
      booker: '팀2',
    });
    assert.equal(tab2.getNotice().hidden, true);

    // Tab 1 books A 13:00-14:00 -> Tab 2 sees new booking and conflict notice
    await tab1.submitBooking({
      roomId: 'A',
      title: '팀1 회의',
      startTime: '13:00',
      endTime: '14:00',
      booker: '팀1',
    });

    assert.equal(tab2.getRenderedIds('A').length, 3);
    assert.equal(tab2.getNotice().hidden, false);
    assert.match(tab2.getNotice().className, /form-notice--error/);

    // Open leg-1 modal in Tab 2 -> shows overlap with leg-2
    tab2.document.querySelector('[data-id="leg-1"]').click();
    assert.equal(tab2.document.getElementById('detailModalBackdrop').hidden, false);
    assert.equal(tab2.document.getElementById('modalOverlapRow').hidden, false);

    // Delete leg-2 in Tab 1 -> Tab 2's open leg-1 modal must update overlap row to hidden (no stale info)
    await tab1.deleteById('leg-2');
    assert.equal(tab2.document.getElementById('detailModalBackdrop').hidden, false);
    assert.equal(
      tab2.document.getElementById('modalOverlapRow').hidden,
      true,
      'Open detail modal must clear stale overlap info after conflicting booking is deleted in another tab'
    );

    // Delete leg-1 in Tab 1 -> Tab 2's modal must close automatically
    await tab1.deleteById('leg-1');
    assert.equal(tab2.document.getElementById('detailModalBackdrop').hidden, true);
  } finally {
    origin.cleanup();
  }
});

test('UX: successful booking does not immediately show red conflict banner, and double-click does not overwrite success toast', async () => {
  const origin = createBrowserOrigin({ idbTxDelayMs: 10 });
  try {
    const tab = origin.openTab();
    await tab.waitForReady();

    tab.fillForm({
      roomId: 'A',
      title: '더블클릭테스트',
      startTime: '11:00',
      endTime: '12:00',
      booker: '테스터',
    });

    // Fire two rapid submits (simulating double-click) before first finishes
    tab.triggerSubmitOnly();
    tab.triggerSubmitOnly();
    await origin.waitForLocks();

    const stored = origin.getStoredReservations();
    assert.equal(
      stored.filter((r) => r.title === '더블클릭테스트').length,
      1,
      'Double-click must create exactly 1 reservation'
    );
    assert.match(
      tab.getToast().text,
      /예약이 등록되었습니다/,
      'Double-click must not overwrite success toast with overlap error toast'
    );
    assert.equal(
      tab.getNotice().hidden,
      true,
      'Successful booking must not immediately show a red error banner for the just-booked slot'
    );

    // Explicitly re-submitting the same slot AFTER completion must be rejected with error notice
    await tab.submitBooking();
    assert.equal(tab.getNotice().hidden, false);
    assert.match(tab.getNotice().className, /form-notice--error/);
  } finally {
    origin.cleanup();
  }
});

test('5 concurrent tabs competing for the same slot yield exactly 1 winner and preserve all seed data', async () => {
  const origin = createBrowserOrigin({ deliverBroadcastEvents: false, idbTxDelayMs: 5 });
  try {
    const tabs = Array.from({ length: 5 }, () => origin.openTab());
    await origin.waitForLocks();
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

    const stored = origin.getStoredReservations();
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
  const origin = createBrowserOrigin({ deliverBroadcastEvents: false, idbTxDelayMs: 5 });
  try {
    const tabA = origin.openTab();
    const tabB = origin.openTab();
    const tabC = origin.openTab();
    await origin.waitForLocks();

    tabA.fillForm({ roomId: 'A', title: '동시 A', startTime: '13:00', endTime: '14:00', booker: '사용자A' });
    tabB.fillForm({ roomId: 'B', title: '동시 B', startTime: '13:00', endTime: '14:00', booker: '사용자B' });
    tabC.fillForm({ roomId: 'C', title: '동시 C', startTime: '13:00', endTime: '14:00', booker: '사용자C' });

    await Promise.all([tabA.submitBooking(), tabB.submitBooking(), tabC.submitBooking()]);

    const stored = origin.getStoredReservations();
    assert.equal(stored.length, 8);
    assert.equal(stored.some((r) => r.roomId === 'A' && r.title === '동시 A'), true);
    assert.equal(stored.some((r) => r.roomId === 'B' && r.title === '동시 B'), true);
    assert.equal(stored.some((r) => r.roomId === 'C' && r.title === '동시 C'), true);
  } finally {
    origin.cleanup();
  }
});

test('storage write error does not mutate in-memory rendered reservations', async () => {
  const origin = createBrowserOrigin();
  try {
    const tab = origin.openTab();
    await tab.waitForReady();
    origin.setIndexedDBWriteError(new Error('QuotaExceededError'));

    await tab.submitBooking({
      roomId: 'A',
      title: '저장 실패 테스트',
      startTime: '13:00',
      endTime: '14:00',
      booker: '테스터',
    });

    assert.equal(origin.getIdbRecord(), undefined);
    assert.equal(tab.getRenderedIds('A').length, 1);
    assert.match(tab.getNotice().className, /form-notice--error/);
  } finally {
    origin.cleanup();
  }
});

test('time select elements enforce 30-min options like real browsers', async () => {
  const origin = createBrowserOrigin();
  try {
    const tab = origin.openTab();
    await tab.waitForReady();
    const startSel = tab.document.getElementById('startTimeSelect');
    startSel.value = '10:15';
    assert.equal(startSel.value, '');
    startSel.value = '10:30';
    assert.equal(startSel.value, '10:30');
  } finally {
    origin.cleanup();
  }
});

test('concurrent cross-tab delete and add preserve both operations without lost update', async () => {
  const origin = createBrowserOrigin({ deliverBroadcastEvents: false, idbTxDelayMs: 8 });
  try {
    const tab1 = origin.openTab();
    const tab2 = origin.openTab();
    await origin.waitForLocks();

    tab2.fillForm({
      roomId: 'B',
      title: '삭제동시추가',
      startTime: '12:00',
      endTime: '13:00',
      booker: '테스터',
    });

    await Promise.all([tab1.deleteById('seed-1'), tab2.submitBooking()]);

    const stored = origin.getStoredReservations();
    assert.equal(stored.some((r) => r.id === 'seed-1'), false, 'Deleted item must stay deleted');
    assert.equal(stored.some((r) => r.title === '삭제동시추가'), true, 'Added item must be preserved');
    assert.equal(stored.length, 5);
  } finally {
    origin.cleanup();
  }
});

test('resetReservations restores seed data atomically and synchronizes open tabs', async () => {
  const origin = createBrowserOrigin({ deliverBroadcastEvents: true });
  try {
    const tab1 = origin.openTab();
    const tab2 = origin.openTab();
    await origin.waitForLocks();

    await tab1.submitBooking({
      roomId: 'A',
      title: '초기화전예약',
      startTime: '13:00',
      endTime: '14:00',
      booker: '테스터',
    });
    assert.equal(tab2.getRenderedIds('A').length, 2);

    await tab1.reset();
    assert.equal(origin.getStoredReservations().length, 5);
    assert.equal(tab1.getRenderedIds('A').length, 1);
    assert.equal(tab2.getRenderedIds('A').length, 1);
    assert.match(tab1.getToast().text, /초기 더미 데이터로 복원되었습니다/);
  } finally {
    origin.cleanup();
  }
});

test('localStorage SecurityError triggers fail-closed without crash or false success', async () => {
  const origin = createBrowserOrigin();
  try {
    origin.setStorageReadError(Object.assign(new Error('Access denied'), { name: 'SecurityError' }));
    const tab = origin.openTab();
    await tab.waitForReady();

    assert.equal(tab.getNotice().hidden, false);
    assert.match(tab.getNotice().className, /form-notice--error/);

    await tab.submitBooking({
      roomId: 'A',
      title: '권한차단테스트',
      startTime: '13:00',
      endTime: '14:00',
      booker: '테스터',
    });
    assert.equal(tab.getToast().text.includes('예약이 등록되었습니다'), false);
    assert.equal(origin.getIdbRecord(), undefined);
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
