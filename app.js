(function () {
  'use strict';

  const {
    DAY_START_MIN,
    DAY_END_MIN,
    SLOT_STEP_MIN,
    timeToMinutes,
    minutesToTime,
    findOverlappingReservations,
    computeRoomLanes,
    countOverlappingItems,
  } = window.RoomLaneLayout;

  const STORAGE_KEY = 'roomlane_reservations_v1';
  const ROOMS = ['A', 'B', 'C'];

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
  const modalDuplicateBtn = document.getElementById('modalDuplicateBtn');
  const modalDeleteBtn = document.getElementById('modalDeleteBtn');

  // Toast reference
  const toastEl = document.getElementById('toast');

  // App state
  let reservations = loadReservations();
  let selectedRoom = 'A';
  let activeModalId = null;
  let toastTimer = null;

  function cloneInitialData() {
    return INITIAL_RESERVATIONS.map((item) => ({ ...item }));
  }

  function loadReservations() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return cloneInitialData();
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return cloneInitialData();
      return parsed;
    } catch {
      return cloneInitialData();
    }
  }

  function saveReservations() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(reservations));
    } catch {
      // Ignore storage quota errors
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
    setSelectedRoom('A');
    titleSelect.value = '기획 회의';
    titleCustomInput.hidden = true;
    titleCustomInput.value = '';
    startTimeSelect.value = '10:30';
    endTimeSelect.value = '11:30';
    bookerSelect.value = '이영희';
    bookerCustomInput.hidden = true;
    bookerCustomInput.value = '';
    updateFormNotice();
  }

  function setSelectedRoom(roomId) {
    selectedRoom = roomId;
    roomButtons.forEach((btn) => {
      const isSelected = btn.dataset.roomSelect === roomId;
      btn.classList.toggle('is-selected', isSelected);
      btn.setAttribute('aria-checked', String(isSelected));
    });
    updateFormNotice();
  }

  function handleSlotClick(roomId, slotStartMin) {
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

    const startMin = timeToMinutes(startTimeSelect.value);
    const endMin = timeToMinutes(endTimeSelect.value);
    if (endMin <= startMin) {
      formNoticeEl.textContent = '종료 시각은 시작 시각보다 늦어야 합니다.';
      formNoticeEl.className = 'form-notice form-notice--error';
      formNoticeEl.hidden = false;
      return;
    }

    const overlaps = findOverlappingReservations(
      reservations,
      selectedRoom,
      startTimeSelect.value,
      endTimeSelect.value
    );

    if (overlaps.length > 0) {
      formNoticeEl.textContent = `중복 예약 가능 · 기존 예약 ${overlaps.length}건과 나란히 배치`;
      formNoticeEl.className = 'form-notice form-notice--overlap';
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
      const roomItems = reservations.filter((item) => item.roomId === roomId);
      const laidOut = computeRoomLanes(roomItems);
      const activeIds = new Set(laidOut.map((item) => item.id));

      // Remove deleted cards
      Array.from(container.children).forEach((el) => {
        if (!activeIds.has(el.dataset.id)) {
          el.remove();
        }
      });

      // Upsert cards
      laidOut.forEach((entry) => {
        let card = container.querySelector(`[data-id="${CSS.escape(entry.id)}"]`);
        if (!card) {
          card = createEventCardElement(entry);
          container.appendChild(card);
        }
        updateEventCardElement(card, entry);
      });
    });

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
      deleteReservation(entry.id);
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

  function addReservation(roomId, title, startTime, endTime, booker) {
    const overlaps = findOverlappingReservations(reservations, roomId, startTime, endTime);
    const newItem = {
      id: `res-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      roomId,
      title,
      startTime,
      endTime,
      booker,
      createdAt: Date.now(),
    };
    reservations.push(newItem);
    saveReservations();
    renderSchedule();

    if (overlaps.length > 0) {
      showToast(`회의실 ${roomId} 중복 예약이 등록되었습니다 (${startTime}–${endTime})`);
    } else {
      showToast(`회의실 ${roomId} 예약이 등록되었습니다 (${startTime}–${endTime})`);
    }
  }

  function deleteReservation(id) {
    const target = reservations.find((item) => item.id === id);
    if (!target) return;
    reservations = reservations.filter((item) => item.id !== id);
    saveReservations();
    if (activeModalId === id) closeDetailModal();
    renderSchedule();
    showToast(`'${target.title}' 예약이 삭제되었습니다.`);
  }

  // Modal handlers
  function openDetailModal(id) {
    const item = reservations.find((r) => r.id === id);
    if (!item) return;
    activeModalId = id;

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
    }

    modalBackdrop.hidden = false;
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
    const startMin = timeToMinutes(startTimeSelect.value);
    const endMin = timeToMinutes(endTimeSelect.value);
    if (endMin <= startMin) {
      const adjustedEnd = Math.min(DAY_END_MIN, startMin + 60);
      endTimeSelect.value = minutesToTime(adjustedEnd);
    }
    updateFormNotice();
  });

  endTimeSelect.addEventListener('change', () => {
    updateFormNotice();
  });

  bookingForm.addEventListener('submit', (e) => {
    e.preventDefault();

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

    if (timeToMinutes(endTime) <= timeToMinutes(startTime)) {
      updateFormNotice('종료 시각은 시작 시각보다 늦어야 합니다.');
      return;
    }

    addReservation(selectedRoom, title, startTime, endTime, booker);
  });

  resetBtn.addEventListener('click', () => {
    reservations = cloneInitialData();
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
    setDefaultFormValues();
    renderSchedule();
    showToast('초기 더미 데이터로 복원되었습니다.');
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
    if (activeModalId) deleteReservation(activeModalId);
  });

  modalDuplicateBtn.addEventListener('click', () => {
    const item = reservations.find((r) => r.id === activeModalId);
    if (!item) return;
    setSelectedRoom(item.roomId);
    startTimeSelect.value = item.startTime;
    endTimeSelect.value = item.endTime;
    updateFormNotice();
    closeDetailModal();
    showToast(`회의실 ${item.roomId} ${item.startTime}–${item.endTime} 중복 예약 조건이 채워졌습니다.`);
  });

  // Initialize
  buildTimetableChrome();
  populateTimeOptions();
  setDefaultFormValues();
  renderSchedule();
})();
