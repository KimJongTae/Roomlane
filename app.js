(function () {
  'use strict';

  const {
    DAY_START_MIN,
    DAY_END_MIN,
    SLOT_STEP_MIN,
    ROOMS,
    timeToMinutes,
    minutesToTime,
    findOverlappingReservations,
    computeRoomLanes,
    countOverlappingItems,
    formatOverlapMessage,
    validateStoredReservations,
    tryAddReservation,
    removeReservationById,
  } = window.RoomLaneLayout;

  const LEGACY_STORAGE_KEY = 'roomlane_reservations_v1';
  const IDB_DB_NAME = 'roomlane_db_v1';
  const IDB_DB_VERSION = 1;
  const IDB_STORE_NAME = 'reservations_state';
  const IDB_RECORD_KEY = 'current';
  const SYNC_CHANNEL_NAME = 'roomlane_sync_v1';

  const MSG_STORAGE_UNAVAILABLE =
    '원자적 브라우저 저장소(IndexedDB)를 사용할 수 없어 예약 변경이 차단되었습니다. 브라우저 저장소 권한이나 보안 환경을 확인해 주세요.';
  const MSG_STORAGE_WRITE_FAILED =
    '예약을 저장하지 못했습니다. 브라우저 저장소 상태를 확인해 주세요.';
  const MSG_DELETE_FAILED =
    '예약을 삭제하지 못했습니다. 브라우저 저장소 상태를 확인해 주세요.';
  const MSG_RESET_FAILED =
    '초기화에 실패했습니다. 브라우저 저장소 상태를 확인해 주세요.';
  const MSG_LEGACY_MIGRATION_BLOCKED =
    '기존 localStorage 예약 데이터가 감지되어 데이터 손실 방지를 위해 자동 이관 없이 읽기 전용으로 보호 중입니다. 이관 정책 확정 전까지 예약 변경·삭제·초기화가 차단됩니다.';
  const MSG_LEGACY_CORRUPTED =
    '기존 localStorage 예약 데이터가 손상되어 자동 덮어쓰기를 중단했습니다. 원본 보존을 위해 변경이 차단되었습니다.';
  const MSG_IDB_CORRUPTED =
    '저장된 예약 데이터(IndexedDB)가 손상되어 자동 덮어쓰기를 중단했습니다. 원본 보존을 위해 변경이 차단되었습니다.';

  const INITIAL_RESERVATIONS = [
    {
      id: 'seed-1',
      roomId: 'A',
      title: '제품 리뷰',
      startTime: '10:00',
      endTime: '11:00',
      booker: '김철수',
      createdAt: 1,
    },
    {
      id: 'seed-2',
      roomId: 'B',
      title: '팀 체크인',
      startTime: '09:30',
      endTime: '10:30',
      booker: '박지민',
      createdAt: 2,
    },
    {
      id: 'seed-3',
      roomId: 'B',
      title: '디자인 워크숍',
      startTime: '14:00',
      endTime: '15:30',
      booker: '최유진',
      createdAt: 3,
    },
    {
      id: 'seed-4',
      roomId: 'C',
      title: '콘텐츠 회의',
      startTime: '11:30',
      endTime: '12:30',
      booker: '오수진',
      createdAt: 4,
    },
    {
      id: 'seed-5',
      roomId: 'C',
      title: '주간 회고',
      startTime: '15:00',
      endTime: '16:00',
      booker: '정민호',
      createdAt: 5,
    },
  ];

  // DOM References
  const reservationCountEl = document.getElementById('reservationCount');
  const overlapBadgeEl = document.getElementById('overlapBadge');
  const timeAxisEl = document.getElementById('timeAxis');
  const bookingForm = document.getElementById('bookingForm');
  const roomButtons = Array.from(document.querySelectorAll('[data-room-select]'));
  const titleSelect = document.getElementById('titleSelect');
  const titleCustomInput = document.getElementById('titleCustomInput');
  const startTimeSelect = document.getElementById('startTimeSelect');
  const endTimeSelect = document.getElementById('endTimeSelect');
  const bookerSelect = document.getElementById('bookerSelect');
  const bookerCustomInput = document.getElementById('bookerCustomInput');
  const formNoticeEl = document.getElementById('formNotice');
  const submitBtn = document.getElementById('submitBtn');
  const resetBtn = document.getElementById('resetBtn');

  // Modal references
  const modalBackdrop = document.getElementById('detailModalBackdrop');
  const modalRoomPill = document.getElementById('modalRoomPill');
  const modalTitle = document.getElementById('modalTitle');
  const modalTime = document.getElementById('modalTime');
  const modalBooker = document.getElementById('modalBooker');
  const modalOverlapRow = document.getElementById('modalOverlapRow');
  const modalOverlapInfo = document.getElementById('modalOverlapInfo');
  const modalCloseBtn = document.getElementById('modalCloseBtn');
  const modalDeleteBtn = document.getElementById('modalDeleteBtn');

  // Toast reference
  const toastEl = document.getElementById('toast');

  // App state
  const TAB_ID = generateReservationId();
  let reservations = [];
  let appliedVersion = -1;
  let storageBlock = null; // { code, message } when fail-closed
  let selectedRoom = 'A';
  let activeModalId = null;
  let toastTimer = null;
  let suppressConflictSlotKey = null;
  let isSubmitting = false;
  let isResetting = false;
  const deletingIds = new Set();
  let dbPromise = null;
  let syncChannel = null;

  function cloneInitialData() {
    return INITIAL_RESERVATIONS.map((item) => ({ ...item }));
  }

  function generateReservationId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `res-${crypto.randomUUID()}`;
    }
    return `res-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  }

  function getCurrentSlotKey() {
    return `${selectedRoom}|${startTimeSelect.value}|${endTimeSelect.value}`;
  }

  function inspectLegacyLocalStorage() {
    let storageObj;
    try {
      storageObj = typeof localStorage !== 'undefined' ? localStorage : null;
    } catch (error) {
      return {
        status: 'access_error',
        code: 'storage_unavailable',
        error,
        message: MSG_STORAGE_UNAVAILABLE,
      };
    }

    if (storageObj === null) {
      return { status: 'absent' };
    }

    let raw;
    try {
      raw = storageObj.getItem(LEGACY_STORAGE_KEY);
    } catch (error) {
      return {
        status: 'access_error',
        code: 'storage_unavailable',
        error,
        message: MSG_STORAGE_UNAVAILABLE,
      };
    }

    if (raw === null) {
      return { status: 'absent' };
    }

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      return {
        status: 'legacy_corrupted',
        code: 'corrupted_data',
        error,
        message: MSG_LEGACY_CORRUPTED,
      };
    }

    const validation = validateStoredReservations(parsed, ROOMS);
    if (!validation.ok) {
      return {
        status: 'legacy_corrupted',
        code: 'corrupted_data',
        reason: validation.code,
        message: MSG_LEGACY_CORRUPTED,
      };
    }

    return {
      status: 'legacy_present',
      code: 'legacy_migration_required',
      items: validation.reservations,
      message: MSG_LEGACY_MIGRATION_BLOCKED,
    };
  }

  function getIndexedDBApi() {
    try {
      if (typeof indexedDB !== 'undefined' && indexedDB && typeof indexedDB.open === 'function') {
        return indexedDB;
      }
      if (
        typeof window !== 'undefined' &&
        window.indexedDB &&
        typeof window.indexedDB.open === 'function'
      ) {
        return window.indexedDB;
      }
    } catch {
      return null;
    }
    return null;
  }

  function openDatabase() {
    const idb = getIndexedDBApi();
    if (!idb) {
      return Promise.reject(
        Object.assign(new Error('IndexedDB is not available'), { code: 'storage_unavailable' })
      );
    }
    if (dbPromise) return dbPromise;

    dbPromise = new Promise((resolve, reject) => {
      let req;
      try {
        req = idb.open(IDB_DB_NAME, IDB_DB_VERSION);
      } catch (err) {
        dbPromise = null;
        reject(Object.assign(err || new Error('IndexedDB open threw'), { code: 'storage_unavailable' }));
        return;
      }

      req.onupgradeneeded = (event) => {
        const db = event.target.result;
        if (!db.objectStoreNames.contains(IDB_STORE_NAME)) {
          db.createObjectStore(IDB_STORE_NAME);
        }
      };

      req.onsuccess = (event) => {
        const db = event.target.result;
        db.onversionchange = () => {
          dbPromise = null;
          try {
            db.close();
          } catch {
            // Ignore close errors
          }
        };
        db.onclose = () => {
          dbPromise = null;
        };
        resolve(db);
      };

      req.onerror = (event) => {
        dbPromise = null;
        const err = (event && event.target && event.target.error) || new Error('IndexedDB open failed');
        reject(Object.assign(err, { code: 'storage_unavailable' }));
      };

      req.onblocked = () => {
        dbPromise = null;
        reject(Object.assign(new Error('IndexedDB open blocked'), { code: 'storage_unavailable' }));
      };
    });

    return dbPromise;
  }

  function parseIndexedDBRecord(record) {
    if (record === undefined) {
      return {
        ok: true,
        initialized: false,
        version: 0,
        reservations: cloneInitialData(),
      };
    }

    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      return {
        ok: false,
        code: 'corrupted_data',
        message: MSG_IDB_CORRUPTED,
      };
    }

    const validation = validateStoredReservations(record.items, ROOMS);
    if (!validation.ok) {
      return {
        ok: false,
        code: 'corrupted_data',
        message: MSG_IDB_CORRUPTED,
      };
    }

    const version =
      typeof record.version === 'number' && Number.isFinite(record.version) && record.version >= 0
        ? record.version
        : 1;

    return {
      ok: true,
      initialized: true,
      version,
      reservations: validation.reservations,
    };
  }

  async function readAuthoritativeState() {
    const legacy = inspectLegacyLocalStorage();
    if (legacy.status === 'legacy_present') {
      return {
        ok: false,
        code: legacy.code,
        message: legacy.message,
        reservations: legacy.items,
        version: -1,
      };
    }
    if (legacy.status === 'legacy_corrupted' || legacy.status === 'access_error') {
      return {
        ok: false,
        code: legacy.code,
        message: legacy.message,
        reservations: [],
        version: -1,
      };
    }

    let db;
    try {
      db = await openDatabase();
    } catch (error) {
      return {
        ok: false,
        code: 'storage_unavailable',
        message: MSG_STORAGE_UNAVAILABLE,
        reservations: [],
        version: -1,
        error,
      };
    }

    return new Promise((resolve) => {
      let settled = false;
      const finish = (res) => {
        if (settled) return;
        settled = true;
        resolve(res);
      };

      let tx;
      try {
        tx = db.transaction([IDB_STORE_NAME], 'readonly');
      } catch (error) {
        dbPromise = null;
        finish({
          ok: false,
          code: 'storage_unavailable',
          message: MSG_STORAGE_UNAVAILABLE,
          reservations: [],
          version: -1,
          error,
        });
        return;
      }

      const store = tx.objectStore(IDB_STORE_NAME);
      const getReq = store.get(IDB_RECORD_KEY);

      getReq.onsuccess = (event) => {
        const parsed = parseIndexedDBRecord(event.target.result);
        if (!parsed.ok) {
          finish({
            ok: false,
            code: parsed.code,
            message: parsed.message,
            reservations: [],
            version: -1,
          });
          return;
        }
        finish({
          ok: true,
          version: parsed.version,
          initialized: parsed.initialized,
          reservations: parsed.reservations,
        });
      };

      getReq.onerror = (event) => {
        finish({
          ok: false,
          code: 'storage_error',
          message: MSG_STORAGE_UNAVAILABLE,
          reservations: [],
          version: -1,
          error: event && event.target && event.target.error,
        });
      };

      tx.onerror = (event) => {
        finish({
          ok: false,
          code: 'storage_error',
          message: MSG_STORAGE_UNAVAILABLE,
          reservations: [],
          version: -1,
          error: event && event.target && event.target.error,
        });
      };

      tx.onabort = (event) => {
        finish({
          ok: false,
          code: 'storage_error',
          message: MSG_STORAGE_UNAVAILABLE,
          reservations: [],
          version: -1,
          error: event && event.target && event.target.error,
        });
      };
    });
  }

  /**
   * Executes a strictly atomic read-modify-write inside a single IndexedDB readwrite transaction.
   * No external awaits occur between get() and put(), so IndexedDB guarantees cross-tab and
   * cross-process serialization on the object store for the same browser profile/origin.
   */
  async function runAtomicMutation(mutator, writeFailMessage) {
    const legacy = inspectLegacyLocalStorage();
    if (legacy.status === 'legacy_present') {
      storageBlock = { code: legacy.code, message: legacy.message };
      reservations = legacy.items;
      renderSchedule();
      updateFormNotice(legacy.message);
      showToast(legacy.message);
      return { ok: false, code: legacy.code, message: legacy.message, reservations };
    }
    if (legacy.status === 'legacy_corrupted' || legacy.status === 'access_error') {
      storageBlock = { code: legacy.code, message: legacy.message };
      reservations = [];
      renderSchedule();
      updateFormNotice(legacy.message);
      showToast(legacy.message);
      return { ok: false, code: legacy.code, message: legacy.message, reservations };
    }

    let db;
    try {
      db = await openDatabase();
    } catch (error) {
      storageBlock = { code: 'storage_unavailable', message: MSG_STORAGE_UNAVAILABLE };
      renderSchedule();
      updateFormNotice(MSG_STORAGE_UNAVAILABLE);
      showToast(MSG_STORAGE_UNAVAILABLE);
      return {
        ok: false,
        code: 'storage_unavailable',
        message: MSG_STORAGE_UNAVAILABLE,
        reservations,
        error,
      };
    }

    const txResult = await new Promise((resolve) => {
      let settled = false;
      let outcome = null;

      const finish = (res) => {
        if (settled) return;
        settled = true;
        resolve(res);
      };

      let tx;
      try {
        tx = db.transaction([IDB_STORE_NAME], 'readwrite');
      } catch (error) {
        dbPromise = null;
        finish({
          ok: false,
          code: 'storage_unavailable',
          message: MSG_STORAGE_UNAVAILABLE,
          error,
        });
        return;
      }

      const store = tx.objectStore(IDB_STORE_NAME);
      const getReq = store.get(IDB_RECORD_KEY);

      getReq.onsuccess = (event) => {
        const parsed = parseIndexedDBRecord(event.target.result);
        if (!parsed.ok) {
          outcome = {
            ok: false,
            code: parsed.code,
            message: parsed.message,
            isStorageBlock: true,
            written: false,
          };
          return;
        }

        let mutation;
        try {
          mutation = mutator(parsed.reservations);
        } catch (err) {
          outcome = {
            ok: false,
            code: 'storage_error',
            message: writeFailMessage,
            error: err,
            written: false,
          };
          try {
            tx.abort();
          } catch {
            // Ignore abort errors
          }
          return;
        }

        if (!mutation || !mutation.ok) {
          outcome = {
            ...(mutation || { ok: false, code: 'rejected', message: writeFailMessage }),
            reservations: parsed.reservations,
            version: parsed.version,
            written: false,
          };
          return;
        }

        const nextVersion = parsed.version + 1;
        const nextRecord = {
          version: nextVersion,
          items: mutation.reservations,
          updatedAt: Date.now(),
        };

        try {
          store.put(nextRecord, IDB_RECORD_KEY);
          outcome = {
            ...mutation,
            version: nextVersion,
            written: true,
          };
        } catch (err) {
          outcome = {
            ok: false,
            code: 'storage_error',
            message: writeFailMessage,
            error: err,
            written: false,
          };
          try {
            tx.abort();
          } catch {
            // Ignore abort errors
          }
        }
      };

      getReq.onerror = (event) => {
        finish({
          ok: false,
          code: 'storage_error',
          message: writeFailMessage,
          error: event && event.target && event.target.error,
          written: false,
        });
      };

      tx.oncomplete = () => {
        if (outcome) {
          finish(outcome);
        } else {
          finish({
            ok: false,
            code: 'storage_error',
            message: writeFailMessage,
            written: false,
          });
        }
      };

      tx.onerror = (event) => {
        finish({
          ok: false,
          code: 'storage_error',
          message: writeFailMessage,
          error: (event && event.target && event.target.error) || tx.error,
          written: false,
        });
      };

      tx.onabort = (event) => {
        finish({
          ok: false,
          code: 'storage_error',
          message: writeFailMessage,
          error: (event && event.target && event.target.error) || tx.error,
          written: false,
        });
      };
    });

    if (txResult.isStorageBlock) {
      storageBlock = { code: txResult.code, message: txResult.message };
      reservations = [];
      renderSchedule();
      updateFormNotice(txResult.message);
      showToast(txResult.message);
      return txResult;
    }

    if (!txResult.ok) {
      if (txResult.code === 'storage_error' || txResult.code === 'storage_unavailable') {
        // Reload actual persisted state if readable, without pretending the write succeeded
        const latest = await readAuthoritativeState();
        if (latest.ok) {
          storageBlock = null;
          reservations = latest.reservations;
          appliedVersion = Math.max(appliedVersion, latest.version);
        } else {
          storageBlock = { code: latest.code, message: latest.message };
          reservations = latest.reservations;
        }
        renderSchedule();
        const errMsg = txResult.message || writeFailMessage;
        updateFormNotice(errMsg);
        showToast(errMsg);
        return { ...txResult, reservations };
      }

      // Domain rejection (overlap, invalid input, not_found) — sync UI with latest persisted snapshot
      storageBlock = null;
      if (Array.isArray(txResult.reservations)) {
        reservations = txResult.reservations;
      }
      if (typeof txResult.version === 'number') {
        appliedVersion = Math.max(appliedVersion, txResult.version);
      }
      return txResult;
    }

    // Transaction committed cleanly
    storageBlock = null;
    reservations = txResult.reservations;
    if (typeof txResult.version === 'number') {
      appliedVersion = Math.max(appliedVersion, txResult.version);
    }

    if (txResult.written) {
      notifyOtherTabs(txResult.version);
    }

    return txResult;
  }

  function setupSyncChannel() {
    if (typeof BroadcastChannel !== 'function') return;
    try {
      syncChannel = new BroadcastChannel(SYNC_CHANNEL_NAME);
      syncChannel.onmessage = (event) => {
        const data = event && event.data;
        if (!data || data.senderId === TAB_ID) return;
        if (data.type === 'reservations_changed') {
          void refreshFromStorage({ allowDowngrade: false });
        }
      };
    } catch {
      syncChannel = null;
    }
  }

  function notifyOtherTabs(version) {
    if (!syncChannel) return;
    try {
      syncChannel.postMessage({
        type: 'reservations_changed',
        version,
        senderId: TAB_ID,
      });
    } catch {
      // Broadcast is a UI refresh hint only; correctness is guaranteed by IndexedDB transactions.
    }
  }

  async function refreshFromStorage({ allowDowngrade = false } = {}) {
    try {
      const state = await readAuthoritativeState();
      if (!state.ok) {
        storageBlock = { code: state.code, message: state.message };
        reservations = state.reservations;
        renderSchedule();
        return state;
      }

      if (!allowDowngrade && state.version < appliedVersion) {
        return state;
      }

      storageBlock = null;
      reservations = state.reservations;
      appliedVersion = state.version;
      renderSchedule();
      return state;
    } catch {
      storageBlock = { code: 'storage_unavailable', message: MSG_STORAGE_UNAVAILABLE };
      reservations = [];
      renderSchedule();
      return { ok: false, code: 'storage_unavailable', message: MSG_STORAGE_UNAVAILABLE };
    }
  }

  function showToast(message) {
    toastEl.textContent = message;
    toastEl.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.hidden = true;
    }, 2400);
  }

  // Build static time axis and clickable 30-min grid slots
  function buildTimetableChrome() {
    timeAxisEl.innerHTML = '';
    const totalHours = (DAY_END_MIN - DAY_START_MIN) / 60;
    for (let h = 0; h < totalHours; h += 1) {
      const tick = document.createElement('div');
      tick.className = h === 0 ? 'time-tick time-tick--first' : 'time-tick';
      tick.textContent = minutesToTime(DAY_START_MIN + h * 60);
      tick.style.top = `${(h / totalHours) * 100}%`;
      timeAxisEl.appendChild(tick);
    }

    const totalSlots = (DAY_END_MIN - DAY_START_MIN) / SLOT_STEP_MIN;
    ROOMS.forEach((roomId) => {
      const slotsLayer = document.querySelector(`[data-slots-for="${roomId}"]`);
      slotsLayer.innerHTML = '';
      for (let i = 0; i < totalSlots; i += 1) {
        const slotStart = DAY_START_MIN + i * SLOT_STEP_MIN;
        const slotTimeStr = minutesToTime(slotStart);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = i % 2 === 1 ? 'time-slot-cell is-hour-end' : 'time-slot-cell';
        btn.title = `회의실 ${roomId} · ${slotTimeStr}부터 예약 설정`;
        btn.setAttribute('aria-label', `회의실 ${roomId} ${slotTimeStr} 선택`);
        btn.addEventListener('click', () => handleSlotClick(roomId, slotStart));
        slotsLayer.appendChild(btn);
      }
    });
  }

  function populateTimeOptions() {
    startTimeSelect.innerHTML = '';
    endTimeSelect.innerHTML = '';

    for (let m = DAY_START_MIN; m <= DAY_END_MIN - SLOT_STEP_MIN; m += SLOT_STEP_MIN) {
      const t = minutesToTime(m);
      const opt = document.createElement('option');
      opt.value = t;
      opt.textContent = t;
      startTimeSelect.appendChild(opt);
    }

    for (let m = DAY_START_MIN + SLOT_STEP_MIN; m <= DAY_END_MIN; m += SLOT_STEP_MIN) {
      const t = minutesToTime(m);
      const opt = document.createElement('option');
      opt.value = t;
      opt.textContent = t;
      endTimeSelect.appendChild(opt);
    }
  }

  function setDefaultFormValues() {
    suppressConflictSlotKey = null;
    setSelectedRoom('A');
    titleSelect.value = '기획 회의';
    titleCustomInput.hidden = true;
    titleCustomInput.value = '';
    startTimeSelect.value = '11:00';
    endTimeSelect.value = '12:00';
    bookerSelect.value = '이영희';
    bookerCustomInput.hidden = true;
    bookerCustomInput.value = '';
    updateFormNotice();
  }

  function setSelectedRoom(roomId) {
    suppressConflictSlotKey = null;
    selectedRoom = roomId;
    roomButtons.forEach((btn) => {
      const isSelected = btn.dataset.roomSelect === roomId;
      btn.classList.toggle('is-selected', isSelected);
      btn.setAttribute('aria-checked', String(isSelected));
    });
    updateFormNotice();
  }

  function handleSlotClick(roomId, slotStartMin) {
    suppressConflictSlotKey = null;
    setSelectedRoom(roomId);
    const defaultEndMin = Math.min(DAY_END_MIN, slotStartMin + 60);
    startTimeSelect.value = minutesToTime(slotStartMin);
    endTimeSelect.value = minutesToTime(defaultEndMin);
    updateFormNotice();
  }

  function getResolvedTitle() {
    if (titleSelect.value === '__custom__') {
      return titleCustomInput.value.trim();
    }
    return titleSelect.value;
  }

  function getResolvedBooker() {
    if (bookerSelect.value === '__custom__') {
      return bookerCustomInput.value.trim();
    }
    return bookerSelect.value;
  }

  function updateFormNotice(customError) {
    if (customError) {
      formNoticeEl.textContent = customError;
      formNoticeEl.className = 'form-notice form-notice--error';
      formNoticeEl.hidden = false;
      return;
    }

    if (storageBlock) {
      formNoticeEl.textContent = storageBlock.message;
      formNoticeEl.className = 'form-notice form-notice--error';
      formNoticeEl.hidden = false;
      return;
    }

    const startMin = timeToMinutes(startTimeSelect.value);
    const endMin = timeToMinutes(endTimeSelect.value);
    if (!Number.isFinite(startMin) || !Number.isFinite(endMin) || endMin <= startMin) {
      formNoticeEl.textContent = '종료 시각은 시작 시각보다 늦어야 합니다.';
      formNoticeEl.className = 'form-notice form-notice--error';
      formNoticeEl.hidden = false;
      return;
    }

    if (suppressConflictSlotKey && suppressConflictSlotKey === getCurrentSlotKey()) {
      formNoticeEl.hidden = true;
      return;
    }

    const overlaps = findOverlappingReservations(
      reservations,
      selectedRoom,
      startTimeSelect.value,
      endTimeSelect.value
    );

    if (overlaps.length > 0) {
      formNoticeEl.textContent = formatOverlapMessage(selectedRoom, overlaps);
      formNoticeEl.className = 'form-notice form-notice--error';
      formNoticeEl.hidden = false;
    } else {
      formNoticeEl.hidden = true;
    }
  }

  // Render reservations with in-place DOM reconciliation for smooth lane transitions
  function renderSchedule() {
    reservationCountEl.textContent = `예약 ${reservations.length}건`;

    const overlappingTotal = countOverlappingItems(reservations);
    if (overlappingTotal > 0) {
      overlapBadgeEl.textContent = `중복 ${overlappingTotal}건`;
      overlapBadgeEl.hidden = false;
    } else {
      overlapBadgeEl.hidden = true;
    }

    ROOMS.forEach((roomId) => {
      const container = document.querySelector(`[data-events-for="${roomId}"]`);
      const roomItems = reservations.filter((item) => item && item.roomId === roomId);
      const laidOut = computeRoomLanes(roomItems);
      const activeIds = new Set(laidOut.map((item) => item.id));

      // Remove deleted cards
      Array.from(container.children).forEach((el) => {
        if (!activeIds.has(el.dataset.id)) {
          el.remove();
        }
      });

      // Upsert cards using safe direct dataset matching
      laidOut.forEach((entry) => {
        let card = Array.from(container.children).find((el) => el.dataset.id === entry.id);
        if (!card) {
          card = createEventCardElement(entry);
          container.appendChild(card);
        }
        updateEventCardElement(card, entry);
      });
    });

    syncActiveModal();
    updateFormNotice();
  }

  function createEventCardElement(entry) {
    const card = document.createElement('div');
    card.dataset.id = entry.id;
    card.setAttribute('role', 'button');
    card.tabIndex = 0;

    card.innerHTML = `
      <button type="button" class="event-delete-btn" aria-label="예약 삭제" title="예약 삭제">&times;</button>
      <div class="event-card-top">
        <span class="event-time"></span>
        <span class="event-overlap-tag" hidden>중복</span>
      </div>
      <div class="event-title"></div>
      <div class="event-booker"></div>
    `;

    card.addEventListener('click', (e) => {
      if (e.target.closest('.event-delete-btn')) return;
      openDetailModal(entry.id);
    });

    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openDetailModal(entry.id);
      }
    });

    const deleteBtn = card.querySelector('.event-delete-btn');
    deleteBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      void deleteReservation(entry.id);
    });

    return card;
  }

  function updateEventCardElement(card, entry) {
    const isShort = entry.endMin - entry.startMin <= 30;
    const isNarrow = entry.laneCount >= 2;
    const isVeryNarrow = entry.laneCount >= 3;
    const horizontalGap = entry.laneCount >= 3 ? 4 : 6;
    const insetHalf = horizontalGap / 2;

    card.className = [
      'event-card',
      `event-card--${entry.roomId}`,
      isNarrow ? 'is-narrow' : '',
      isVeryNarrow ? 'is-very-narrow' : '',
      isShort ? 'is-short' : '',
      entry.isOverlapping ? 'is-overlapping' : '',
    ]
      .filter(Boolean)
      .join(' ');

    card.style.top = `calc(${entry.topPct}% + 2px)`;
    card.style.height = `calc(${entry.heightPct}% - 4px)`;
    card.style.left = `calc(${entry.leftPct}% + ${insetHalf}px)`;
    card.style.width = `calc(${entry.widthPct}% - ${horizontalGap}px)`;

    const timeRange = `${entry.startTime}–${entry.endTime}`;
    card.querySelector('.event-time').textContent = timeRange;
    card.querySelector('.event-title').textContent = entry.title;
    card.querySelector('.event-booker').textContent = entry.booker;

    const overlapTag = card.querySelector('.event-overlap-tag');
    overlapTag.hidden = !entry.isOverlapping;

    card.title = `회의실 ${entry.roomId} · ${timeRange} · ${entry.title} (${entry.booker})${
      entry.isOverlapping ? ` · 중복 ${entry.overlapCount}건` : ''
    }`;
  }

  async function addReservation(roomId, title, startTime, endTime, booker) {
    if (isSubmitting) return { ok: false, code: 'in_flight' };
    isSubmitting = true;
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.setAttribute('aria-busy', 'true');
    }

    try {
      const result = await runAtomicMutation(
        (currentItems) =>
          tryAddReservation(
            currentItems,
            { roomId, title, startTime, endTime, booker },
            { id: generateReservationId(), createdAt: Date.now(), validRooms: ROOMS }
          ),
        MSG_STORAGE_WRITE_FAILED
      );

      if (!result.ok) {
        suppressConflictSlotKey = null;
        if (
          result.code !== 'storage_error' &&
          result.code !== 'storage_unavailable' &&
          result.code !== 'legacy_migration_required' &&
          result.code !== 'corrupted_data'
        ) {
          renderSchedule();
          updateFormNotice(result.message);
          showToast(result.message);
        }
        return result;
      }

      suppressConflictSlotKey = `${roomId}|${startTime}|${endTime}`;
      renderSchedule();
      showToast(`회의실 ${roomId} 예약이 등록되었습니다 (${startTime}–${endTime})`);
      return result;
    } catch {
      suppressConflictSlotKey = null;
      updateFormNotice(MSG_STORAGE_WRITE_FAILED);
      showToast(MSG_STORAGE_WRITE_FAILED);
      return { ok: false, code: 'storage_error', message: MSG_STORAGE_WRITE_FAILED };
    } finally {
      isSubmitting = false;
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.removeAttribute('aria-busy');
      }
    }
  }

  async function deleteReservation(id) {
    if (!id || deletingIds.has(id)) return { ok: false, code: 'in_flight' };
    deletingIds.add(id);
    if (modalDeleteBtn && activeModalId === id) {
      modalDeleteBtn.disabled = true;
    }

    try {
      const result = await runAtomicMutation(
        (currentItems) => removeReservationById(currentItems, id),
        MSG_DELETE_FAILED
      );

      if (!result.ok) {
        if (result.code === 'not_found') {
          if (activeModalId === id) closeDetailModal();
          renderSchedule();
        }
        return result;
      }

      suppressConflictSlotKey = null;
      if (activeModalId === id) closeDetailModal();
      renderSchedule();
      showToast(`'${result.removed.title}' 예약이 삭제되었습니다.`);
      return result;
    } catch {
      updateFormNotice(MSG_DELETE_FAILED);
      showToast(MSG_DELETE_FAILED);
      return { ok: false, code: 'storage_error', message: MSG_DELETE_FAILED };
    } finally {
      deletingIds.delete(id);
      if (modalDeleteBtn) {
        modalDeleteBtn.disabled = false;
      }
    }
  }

  async function resetReservations() {
    if (isResetting) return { ok: false, code: 'in_flight' };
    isResetting = true;
    if (resetBtn) {
      resetBtn.disabled = true;
    }

    try {
      const result = await runAtomicMutation(
        () => ({ ok: true, reservations: cloneInitialData() }),
        MSG_RESET_FAILED
      );

      if (!result.ok) {
        return result;
      }

      suppressConflictSlotKey = null;
      if (activeModalId && !reservations.some((item) => item.id === activeModalId)) {
        closeDetailModal();
      }
      setDefaultFormValues();
      renderSchedule();
      showToast('초기 더미 데이터로 복원되었습니다.');
      return result;
    } catch {
      updateFormNotice(MSG_RESET_FAILED);
      showToast(MSG_RESET_FAILED);
      return { ok: false, code: 'storage_error', message: MSG_RESET_FAILED };
    } finally {
      isResetting = false;
      if (resetBtn) {
        resetBtn.disabled = false;
      }
    }
  }

  // Modal handlers
  function renderDetailModalContent(item) {
    modalRoomPill.className = `modal-room-pill modal-room-pill--${item.roomId}`;
    modalRoomPill.innerHTML = `<span class="room-dot room-dot--${item.roomId}"></span><span>회의실 ${item.roomId}</span>`;
    modalTitle.textContent = item.title;
    modalTime.textContent = `${item.startTime} — ${item.endTime}`;
    modalBooker.textContent = item.booker;

    const overlaps = findOverlappingReservations(
      reservations,
      item.roomId,
      item.startTime,
      item.endTime,
      item.id
    );

    if (overlaps.length > 0) {
      modalOverlapRow.hidden = false;
      modalOverlapInfo.textContent = `${overlaps.length}건 (${overlaps
        .map((o) => `${o.title}`)
        .join(', ')})`;
    } else {
      modalOverlapRow.hidden = true;
      modalOverlapInfo.textContent = '';
    }
  }

  function openDetailModal(id) {
    const item = reservations.find((r) => r && r.id === id);
    if (!item) return;
    activeModalId = id;
    renderDetailModalContent(item);
    modalBackdrop.hidden = false;
  }

  function syncActiveModal() {
    if (!activeModalId) return;
    const item = reservations.find((r) => r && r.id === activeModalId);
    if (!item) {
      closeDetailModal();
      return;
    }
    renderDetailModalContent(item);
  }

  function closeDetailModal() {
    activeModalId = null;
    modalBackdrop.hidden = true;
  }

  // Event bindings
  roomButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      setSelectedRoom(btn.dataset.roomSelect);
    });
  });

  titleSelect.addEventListener('change', () => {
    const isCustom = titleSelect.value === '__custom__';
    titleCustomInput.hidden = !isCustom;
    if (isCustom) titleCustomInput.focus();
  });

  bookerSelect.addEventListener('change', () => {
    const isCustom = bookerSelect.value === '__custom__';
    bookerCustomInput.hidden = !isCustom;
    if (isCustom) bookerCustomInput.focus();
  });

  startTimeSelect.addEventListener('change', () => {
    suppressConflictSlotKey = null;
    const startMin = timeToMinutes(startTimeSelect.value);
    const endMin = timeToMinutes(endTimeSelect.value);
    if (Number.isFinite(startMin) && (!Number.isFinite(endMin) || endMin <= startMin)) {
      const adjustedEnd = Math.min(DAY_END_MIN, startMin + 60);
      endTimeSelect.value = minutesToTime(adjustedEnd);
    }
    updateFormNotice();
  });

  endTimeSelect.addEventListener('change', () => {
    suppressConflictSlotKey = null;
    updateFormNotice();
  });

  bookingForm.addEventListener('submit', (e) => {
    e.preventDefault();
    if (isSubmitting) return;

    const title = getResolvedTitle();
    const booker = getResolvedBooker();
    const startTime = startTimeSelect.value;
    const endTime = endTimeSelect.value;

    if (!title) {
      updateFormNotice('회의명을 입력해 주세요.');
      titleCustomInput.focus();
      return;
    }

    if (!booker) {
      updateFormNotice('예약자 이름을 입력해 주세요.');
      bookerCustomInput.focus();
      return;
    }

    const startMin = timeToMinutes(startTime);
    const endMin = timeToMinutes(endTime);
    if (!Number.isFinite(startMin) || !Number.isFinite(endMin) || endMin <= startMin) {
      updateFormNotice('종료 시각은 시작 시각보다 늦어야 합니다.');
      return;
    }

    void addReservation(selectedRoom, title, startTime, endTime, booker);
  });

  resetBtn.addEventListener('click', () => {
    void resetReservations();
  });

  modalCloseBtn.addEventListener('click', closeDetailModal);
  modalBackdrop.addEventListener('click', (e) => {
    if (e.target === modalBackdrop) closeDetailModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modalBackdrop.hidden) {
      closeDetailModal();
    }
  });

  modalDeleteBtn.addEventListener('click', () => {
    if (activeModalId) void deleteReservation(activeModalId);
  });

  window.addEventListener('storage', (e) => {
    if (e.key !== null && e.key !== LEGACY_STORAGE_KEY) return;
    void refreshFromStorage({ allowDowngrade: true });
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      void refreshFromStorage({ allowDowngrade: false });
    }
  });

  // Initialize
  buildTimetableChrome();
  populateTimeOptions();
  setDefaultFormValues();
  setupSyncChannel();
  void refreshFromStorage({ allowDowngrade: true });
})();
