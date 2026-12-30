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

test('M-N1: DB deletion and recreation does not freeze open tabs (BroadcastChannel & visibilitychange sync)', async () => {
  const origin = createBrowserOrigin({ deliverBroadcastEvents: true });
  try {
    const tab1 = origin.openTab();
    const tab2 = origin.openTab();
    await origin.waitForLocks();

    // Advance DB version to 3 in Tab 1
    await tab1.submitBooking({ roomId: 'A', title: 'B1', startTime: '11:00', endTime: '12:00', booker: '김' });
    await tab1.submitBooking({ roomId: 'A', title: 'B2', startTime: '12:00', endTime: '13:00', booker: '김' });
    await tab1.submitBooking({ roomId: 'A', title: 'B3', startTime: '13:00', endTime: '14:00', booker: '김' });
    assert.equal(origin.getIdbRecord().version, 3);
    assert.equal(tab1.getRenderedIds('A').length, 4);

    // Delete and recreate DB (simulating browser storage clear / eviction / deleteDatabase)
    await origin.deleteIdbDatabase();

    // Tab 2 writes to recreated DB -> new version starts at 1 (< Tab 1's previous 3)
    await tab2.submitBooking({
      roomId: 'A',
      title: 'FreshAfterDelete',
      startTime: '14:00',
      endTime: '15:00',
      booker: '이',
    });

    assert.equal(origin.getIdbRecord().version, 1);

    // Tab 1 must unfreeze immediately via BroadcastChannel and reflect recreated DB state
    const tab1Titles = Array.from(tab1.document.querySelector('[data-events-for="A"]').children).map(
      (c) => c.querySelector('.event-title').textContent
    );
    assert.deepEqual(tab1Titles, ['제품 리뷰', 'FreshAfterDelete']);

    // Also verify visibilitychange unfreezes when BroadcastChannel is disabled
    const originNoBc = createBrowserOrigin({ deliverBroadcastEvents: false });
    try {
      const tA = originNoBc.openTab({ disableBroadcastChannel: true });
      const tB = originNoBc.openTab({ disableBroadcastChannel: true });
      await originNoBc.waitForLocks();

      await tA.submitBooking({ roomId: 'A', title: 'V1', startTime: '11:00', endTime: '12:00', booker: '김' });
      await tA.submitBooking({ roomId: 'A', title: 'V2', startTime: '12:00', endTime: '13:00', booker: '김' });
      await originNoBc.deleteIdbDatabase();

      await tB.submitBooking({ roomId: 'A', title: 'AfterWipeNoBC', startTime: '15:00', endTime: '16:00', booker: '박' });
      await tA.setVisibility('visible');

      const titlesA = Array.from(tA.document.querySelector('[data-events-for="A"]').children).map(
        (c) => c.querySelector('.event-title').textContent
      );
      assert.deepEqual(titlesA, ['제품 리뷰', 'AfterWipeNoBC']);
    } finally {
      originNoBc.cleanup();
    }
  } finally {
    origin.cleanup();
  }
});

test('M-N1: boot hydration resolving after a fast local mutation must not overwrite the newer booking', async () => {
  const origin = createBrowserOrigin({ idbReadDelayMs: 40 });
  try {
    const tab = origin.openTab();
    // Immediately submit before slow boot read completes
    tab.fillForm({
      roomId: 'A',
      title: '빠른부팅직후예약',
      startTime: '13:00',
      endTime: '14:00',
      booker: '테스터',
    });
    tab.triggerSubmitOnly();
    await origin.waitForLocks();

    const stored = origin.getStoredReservations();
    assert.equal(stored.some((r) => r.title === '빠른부팅직후예약'), true);
    const renderedTitles = Array.from(tab.document.querySelector('[data-events-for="A"]').children).map(
      (c) => c.querySelector('.event-title').textContent
    );
    assert.equal(
      renderedTitles.includes('빠른부팅직후예약'),
      true,
      'Delayed boot refresh must not clobber a freshly committed local mutation'
    );
  } finally {
    origin.cleanup();
  }
});

test('L-N1: suppressConflictSlotKey clears on remote replacement and on title/booker input changes', async () => {
  const origin = createBrowserOrigin({ deliverBroadcastEvents: true });
  try {
    const tab1 = origin.openTab();
    const tab2 = origin.openTab();
    await origin.waitForLocks();

    // Tab 1 books A 11:00-12:00 -> notice suppressed for just-booked slot
    await tab1.submitBooking({
      roomId: 'A',
      title: '원본회의',
      startTime: '11:00',
      endTime: '12:00',
      booker: '김철수',
    });
    assert.equal(tab1.getNotice().hidden, true);

    // 1) User changes title in Tab 1 -> conflict notice must reappear
    const titleSel = tab1.document.getElementById('titleSelect');
    titleSel.value = '제품 리뷰';
    titleSel.dispatchEvent({ type: 'change' });
    assert.equal(tab1.getNotice().hidden, false, 'Changing title must clear suppression and show overlap warning');

    // Re-book another slot in Tab 1 to test remote replacement
    await tab1.submitBooking({
      roomId: 'A',
      title: '교체될회의',
      startTime: '13:00',
      endTime: '14:00',
      booker: '김철수',
    });
    assert.equal(tab1.getNotice().hidden, true);

    const created = origin.getStoredReservations().find((r) => r.title === '교체될회의');
    assert.ok(created);

    // 2) Tab 2 deletes it and books a different meeting in the exact same slot
    await tab2.deleteById(created.id);
    await tab2.submitBooking({
      roomId: 'A',
      title: '임원 긴급회의',
      startTime: '13:00',
      endTime: '14:00',
      booker: '박지민',
    });

    assert.equal(
      tab1.getNotice().hidden,
      false,
      'Remote replacement in the same slot must clear suppression and display conflict notice'
    );
    assert.match(tab1.getNotice().text, /임원 긴급회의/);

    // 3) Re-book another slot and test booker change clears suppression
    await tab1.submitBooking({
      roomId: 'B',
      title: '예약자변경테스트',
      startTime: '12:00',
      endTime: '13:00',
      booker: '이영희',
    });
    assert.equal(tab1.getNotice().hidden, true);
    const bookerSel = tab1.document.getElementById('bookerSelect');
    bookerSel.value = '박지민';
    bookerSel.dispatchEvent({ type: 'change' });
    assert.equal(tab1.getNotice().hidden, false, 'Changing booker must clear suppression and show overlap warning');
  } finally {
    origin.cleanup();
  }
});

test('H-N1 non-destructive read-only UX: legacy localStorage (including []) disables write controls, shows read-only badge, and supports non-destructive JSON backup', async () => {
  for (const payload of [
    [],
    [{ id: 'leg-1', roomId: 'A', title: '기존회의', startTime: '10:00', endTime: '11:00', booker: '김철수', createdAt: 1 }],
  ]) {
    const origin = createBrowserOrigin();
    try {
      origin.setRawStorage(payload, LEGACY_STORAGE_KEY);
      const rawBefore = origin.getRawStorage(LEGACY_STORAGE_KEY);

      const tab = origin.openTab();
      await tab.waitForReady();

      const readOnlyBadge = tab.document.getElementById('readOnlyBadge');
      assert.ok(readOnlyBadge, 'readOnlyBadge must exist in DOM');
      assert.equal(readOnlyBadge.hidden, false, 'readOnlyBadge must be visible when legacy storage blocks writes');

      assert.equal(tab.document.getElementById('submitBtn').disabled, true, 'submitBtn must be disabled in read-only mode');
      assert.equal(tab.document.getElementById('resetBtn').disabled, true, 'resetBtn must be disabled in read-only mode');
      assert.equal(tab.document.getElementById('modalDeleteBtn').disabled, true, 'modalDeleteBtn must be disabled in read-only mode');

      const cardDeleteBtns = tab.document.querySelectorAll('.event-delete-btn');
      for (const btn of cardDeleteBtns) {
        assert.equal(btn.disabled, true, 'card delete buttons must be disabled in read-only mode');
      }

      const actionsEl = tab.document.getElementById('storageBlockActions');
      const backupBtn = tab.document.getElementById('backupDataBtn');
      assert.ok(actionsEl && backupBtn, 'non-destructive backup button must exist');
      assert.equal(actionsEl.hidden, false, 'backup actions must be visible for legacy data');

      // Clicking backup exports JSON without altering localStorage or writing to IndexedDB
      backupBtn.click();
      const exports = tab.getExports();
      assert.equal(exports.length, 1);
      const parsedExport = JSON.parse(exports[0].content);
      assert.equal(parsedExport.source, 'localStorage');
      assert.equal(parsedExport.raw, rawBefore);
      assert.deepEqual(parsedExport.reservations, payload);
      assert.equal(origin.getRawStorage(LEGACY_STORAGE_KEY), rawBefore, 'Backup must never modify or delete localStorage');
      assert.equal(origin.getIdbRecord(), undefined, 'Backup must never write to IndexedDB');
    } finally {
      origin.cleanup();
    }
  }
});

test('L-N2: submitting empty custom title/booker during storageBlock keeps storageBlock banner and HTML does not hardcode 5 bookings', async () => {
  const origin = createBrowserOrigin();
  try {
    origin.setRawStorage('[]', LEGACY_STORAGE_KEY);
    const tab = origin.openTab();
    await tab.waitForReady();

    const blockText = tab.getNotice().text;
    assert.ok(blockText.length > 0);

    // Select custom title with empty string and submit programmatically
    const titleSel = tab.document.getElementById('titleSelect');
    const titleInput = tab.document.getElementById('titleCustomInput');
    titleSel.value = '__custom__';
    titleSel.dispatchEvent({ type: 'change' });
    titleInput.value = '   ';

    await tab.submitBooking();

    assert.equal(
      tab.getNotice().text,
      blockText,
      'Empty custom input validation must not overwrite the active storageBlock banner'
    );
    assert.equal(tab.getNotice().hidden, false);
  } finally {
    origin.cleanup();
  }

  // Verify initial HTML #reservationCount does not hardcode "예약 5건" before hydration
  const origin2 = createBrowserOrigin({ idbReadDelayMs: 50 });
  try {
    const tab2 = origin2.openTab();
    const initialCountText = tab2.document.getElementById('reservationCount').textContent;
    assert.notEqual(
      initialCountText,
      '예약 5건',
      'index.html should not hardcode 예약 5건 before async IndexedDB load completes'
    );
    await tab2.waitForReady();
    assert.equal(tab2.document.getElementById('reservationCount').textContent, '예약 5건');
  } finally {
    origin2.cleanup();
  }
});

test('L-N3: openDatabase closes leaked handle if onsuccess fires after onblocked, and out-of-hours IDB records fail closed', async () => {
  const origin = createBrowserOrigin();
  try {
    const tab = origin.openTab({ indexedDBMode: 'blocked-then-success' });
    await tab.waitForReady();

    const lateHandles = origin.getBlockedLateHandles();
    assert.equal(lateHandles.length > 0, true);
    assert.equal(
      lateHandles.every((h) => h._closed === true),
      true,
      'Delayed onsuccess DB handle after onblocked must be closed to avoid connection leaks'
    );
  } finally {
    origin.cleanup();
  }

  // Out-of-hours stored IDB record fails closed and preserves original record verbatim
  const origin2 = createBrowserOrigin();
  try {
    const outOfHoursRecord = {
      version: 1,
      items: [
        { id: 'ooh-1', roomId: 'A', title: '새벽회의', startTime: '07:00', endTime: '08:00', booker: '김', createdAt: 1 },
      ],
    };
    origin2.setIdbRecord(outOfHoursRecord);
    const before = JSON.stringify(origin2.getIdbRecord());

    const tab2 = origin2.openTab();
    await tab2.waitForReady();

    assert.equal(tab2.getRenderedIds('A').length, 0, 'Must not render invisible 0px ghost cards');
    assert.equal(tab2.getNotice().hidden, false);
    assert.match(tab2.getNotice().className, /form-notice--error/);

    await tab2.submitBooking({ roomId: 'A', title: '정상시도', startTime: '10:00', endTime: '11:00', booker: '이' });
    assert.equal(JSON.stringify(origin2.getIdbRecord()), before, 'Out-of-hours record must be preserved untouched');
  } finally {
    origin2.cleanup();
  }
});

test('harness enforces TransactionInactiveError when put() is called asynchronously outside active request turn', async () => {
  const origin = createBrowserOrigin();
  try {
    const tab = origin.openTab();
    await tab.waitForReady();

    const idb = tab.window.indexedDB;
    const db = await new Promise((resolve, reject) => {
      const req = idb.open('roomlane_db_v1', 1);
      req.onsuccess = (e) => resolve(e.target.result);
      req.onerror = (e) => reject(e.target.error);
    });

    const tx = db.transaction(['reservations_state'], 'readwrite');
    const store = tx.objectStore('reservations_state');
    await Promise.resolve(); // Yield microtask so creation turn ends

    assert.throws(
      () => store.put({ version: 99, items: [] }, 'current'),
      (err) => err && err.name === 'TransactionInactiveError',
      'Fake IndexedDB must enforce TransactionInactiveError on inactive transactions'
    );
  } finally {
    origin.cleanup();
  }
});

test('storage event toggling legacy localStorage key transitions cleanly between fail-closed read-only and normal writable state', async () => {
  const origin = createBrowserOrigin({ deliverStorageEvents: true });
  try {
    const tab = origin.openTab();
    await tab.waitForReady();

    assert.equal(tab.document.getElementById('submitBtn').disabled, false);

    // External tab writes legacy key -> immediately transitions to fail-closed read-only
    await origin.triggerExternalStorageChange(LEGACY_STORAGE_KEY, [
      { id: 'ext-1', roomId: 'A', title: '외부레거시', startTime: '10:00', endTime: '11:00', booker: '김', createdAt: 1 },
    ]);
    assert.equal(tab.document.getElementById('submitBtn').disabled, true);
    assert.equal(tab.document.getElementById('readOnlyBadge').hidden, false);
    assert.equal(tab.getRenderedIds('A').includes('ext-1'), true);

    // External tab removes legacy key -> recovers and re-enables controls
    await origin.triggerExternalStorageChange(LEGACY_STORAGE_KEY, null);
    assert.equal(tab.document.getElementById('submitBtn').disabled, false);
    assert.equal(tab.document.getElementById('readOnlyBadge').hidden, true);
    assert.equal(tab.getNotice().hidden, true);

    await tab.submitBooking({ roomId: 'A', title: '복구후예약', startTime: '13:00', endTime: '14:00', booker: '이' });
    assert.equal(origin.getStoredReservations().some((r) => r.title === '복구후예약'), true);
  } finally {
    origin.cleanup();
  }
});

test('IndexedDB openError, readError, corrupted root types (null/primitive/array), concurrent same-ID delete, and concurrent reset+add', async () => {
  // 1) setIndexedDBOpenError & setIndexedDBReadError fail closed
  const originErr = createBrowserOrigin();
  try {
    originErr.setIndexedDBOpenError(new Error('OpenFailed'));
    const tabOpenErr = originErr.openTab();
    await tabOpenErr.waitForReady();
    assert.equal(tabOpenErr.getNotice().hidden, false);
    assert.equal(tabOpenErr.document.getElementById('submitBtn').disabled, true);

    originErr.setIndexedDBOpenError(null);
    originErr.setIndexedDBReadError(new Error('ReadFailed'));
    const tabReadErr = originErr.openTab();
    await tabReadErr.waitForReady();
    assert.equal(tabReadErr.getNotice().hidden, false);
    assert.equal(tabReadErr.document.getElementById('submitBtn').disabled, true);
  } finally {
    originErr.cleanup();
  }

  // 2) Corrupted IDB root types fail closed on add, delete, reset and preserve original value + allow backup
  for (const corruptRoot of [null, 123, 'bad', []]) {
    const originCorrupt = createBrowserOrigin();
    try {
      originCorrupt.setIdbRecord(corruptRoot);
      const before = JSON.stringify(originCorrupt.getIdbRecord());
      const tab = originCorrupt.openTab();
      await tab.waitForReady();

      assert.equal(tab.getNotice().hidden, false);
      assert.equal(tab.document.getElementById('readOnlyBadge').hidden, false);
      assert.equal(tab.document.getElementById('storageBlockActions').hidden, false);

      // Backup preserves raw corrupted root
      tab.document.getElementById('backupDataBtn').click();
      const exported = JSON.parse(tab.getExports()[0].content);
      assert.equal(exported.source, 'indexedDB');
      assert.deepEqual(exported.raw, corruptRoot);

      await tab.submitBooking({ roomId: 'A', title: '시도', startTime: '13:00', endTime: '14:00', booker: '김' });
      assert.equal(JSON.stringify(originCorrupt.getIdbRecord()), before);
    } finally {
      originCorrupt.cleanup();
    }
  }

  // 3) Concurrent same-ID delete across 2 tabs + concurrent reset and add
  const originConc = createBrowserOrigin({ deliverBroadcastEvents: false, idbTxDelayMs: 6 });
  try {
    const t1 = originConc.openTab();
    const t2 = originConc.openTab();
    await originConc.waitForLocks();

    await Promise.all([t1.deleteById('seed-1'), t2.deleteById('seed-1')]);
    assert.equal(originConc.getStoredReservations().some((r) => r.id === 'seed-1'), false);
    const deleteToasts = [t1.getToast().text, t2.getToast().text].filter((s) => s.includes('삭제되었습니다')).length;
    assert.equal(deleteToasts, 1, 'Exactly one tab may display delete success toast for concurrent same-ID delete');

    // Concurrent reset + add: both serialize atomically with valid consistent end state
    t2.fillForm({ roomId: 'A', title: '리셋동시추가', startTime: '13:00', endTime: '14:00', booker: '박' });
    await Promise.all([t1.reset(), t2.submitBooking()]);
    const finalStored = originConc.getStoredReservations();
    assert.equal(Array.isArray(finalStored), true);
    assert.equal(finalStored.some((r) => r.id === 'seed-1'), true);
  } finally {
    originConc.cleanup();
  }
});
