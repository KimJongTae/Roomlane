(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.RoomLaneLayout = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DAY_START_MIN = 9 * 60;  // 09:00
  const DAY_END_MIN = 17 * 60;   // 17:00
  const SLOT_STEP_MIN = 30;
  const ROOMS = ['A', 'B', 'C'];

  function timeToMinutes(timeStr) {
    if (typeof timeStr !== 'string') return NaN;
    const match = /^(\d{1,2}):(\d{2})$/.exec(timeStr.trim());
    if (!match) return NaN;
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    if (hours < 0 || hours > 24 || minutes < 0 || minutes >= 60) return NaN;
    return hours * 60 + minutes;
  }

  function minutesToTime(totalMinutes) {
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
  }

  function intervalsOverlap(startA, endA, startB, endB) {
    return startA < endB && startB < endA;
  }

  function findOverlappingReservations(reservations, roomId, startTime, endTime, excludeId) {
    const startMin = timeToMinutes(startTime);
    const endMin = timeToMinutes(endTime);
    if (!Number.isFinite(startMin) || !Number.isFinite(endMin) || endMin <= startMin) {
      return [];
    }
    return reservations.filter((item) => {
      if (item.roomId !== roomId) return false;
      if (excludeId && item.id === excludeId) return false;
      const itemStart = timeToMinutes(item.startTime);
      const itemEnd = timeToMinutes(item.endTime);
      return intervalsOverlap(startMin, endMin, itemStart, itemEnd);
    });
  }

  /**
   * Computes non-colliding parallel lanes for reservations within a single room.
   * Supports arbitrary overlapping (duplicate) reservations cleanly.
   */
  function computeRoomLanes(roomReservations) {
    if (!Array.isArray(roomReservations) || roomReservations.length === 0) {
      return [];
    }

    const enriched = roomReservations
      .map((item, originalIndex) => ({
        item,
        originalIndex,
        startMin: timeToMinutes(item.startTime),
        endMin: timeToMinutes(item.endTime),
      }))
      .filter((entry) => Number.isFinite(entry.startMin) && Number.isFinite(entry.endMin) && entry.endMin > entry.startMin)
      .sort((a, b) => {
        if (a.startMin !== b.startMin) return a.startMin - b.startMin;
        if (a.endMin !== b.endMin) return b.endMin - a.endMin;
        const createdA = a.item.createdAt || 0;
        const createdB = b.item.createdAt || 0;
        if (createdA !== createdB) return createdA - createdB;
        return a.originalIndex - b.originalIndex;
      });

    // 1. Group into connected overlapping clusters
    const clusters = [];
    let currentCluster = [];
    let clusterEnd = -Infinity;

    for (const entry of enriched) {
      if (currentCluster.length === 0 || entry.startMin < clusterEnd) {
        currentCluster.push(entry);
        clusterEnd = Math.max(clusterEnd, entry.endMin);
      } else {
        clusters.push(currentCluster);
        currentCluster = [entry];
        clusterEnd = entry.endMin;
      }
    }
    if (currentCluster.length > 0) {
      clusters.push(currentCluster);
    }

    // 2. Assign lanes within each cluster and expand into empty adjacent right lanes
    const positioned = [];

    for (const cluster of clusters) {
      const laneEnds = [];
      const placed = cluster.map((entry) => {
        let lane = laneEnds.findIndex((endMin) => endMin <= entry.startMin);
        if (lane === -1) {
          lane = laneEnds.length;
          laneEnds.push(entry.endMin);
        } else {
          laneEnds[lane] = entry.endMin;
        }
        return { ...entry, lane };
      });

      const laneCount = laneEnds.length;

      for (const entry of placed) {
        let span = 1;
        while (entry.lane + span < laneCount) {
          const targetLane = entry.lane + span;
          const blocked = placed.some(
            (other) =>
              other.lane === targetLane &&
              intervalsOverlap(entry.startMin, entry.endMin, other.startMin, other.endMin)
          );
          if (blocked) break;
          span += 1;
        }

        const directOverlaps = placed.filter(
          (other) =>
            other.item.id !== entry.item.id &&
            intervalsOverlap(entry.startMin, entry.endMin, other.startMin, other.endMin)
        ).length;

        const clampedStart = Math.max(DAY_START_MIN, Math.min(DAY_END_MIN, entry.startMin));
        const clampedEnd = Math.max(clampedStart, Math.min(DAY_END_MIN, entry.endMin));
        const totalDayMinutes = DAY_END_MIN - DAY_START_MIN;

        positioned.push({
          ...entry.item,
          startMin: entry.startMin,
          endMin: entry.endMin,
          lane: entry.lane,
          laneCount,
          span,
          overlapCount: directOverlaps,
          isOverlapping: directOverlaps > 0,
          leftPct: (entry.lane / laneCount) * 100,
          widthPct: (span / laneCount) * 100,
          topPct: ((clampedStart - DAY_START_MIN) / totalDayMinutes) * 100,
          heightPct: ((clampedEnd - clampedStart) / totalDayMinutes) * 100,
        });
      }
    }

    return positioned;
  }

  function countOverlappingItems(reservations) {
    const byRoom = new Map();
    for (const item of reservations) {
      if (!byRoom.has(item.roomId)) byRoom.set(item.roomId, []);
      byRoom.get(item.roomId).push(item);
    }
    let count = 0;
    for (const roomItems of byRoom.values()) {
      const laidOut = computeRoomLanes(roomItems);
      count += laidOut.filter((entry) => entry.isOverlapping).length;
    }
    return count;
  }

  function formatOverlapMessage(roomId, overlaps) {
    if (!Array.isArray(overlaps) || overlaps.length === 0) {
      return `회의실 ${roomId}의 선택한 시간은 이미 예약되어 있습니다.`;
    }
    const first = overlaps[0];
    const extra = overlaps.length > 1 ? ` 외 ${overlaps.length - 1}건` : '';
    return `이미 예약된 시간과 겹칩니다 (회의실 ${roomId} · ${first.startTime}–${first.endTime} ${first.title}${extra}).`;
  }

  function validateReservationCandidate(candidate, validRooms = ROOMS) {
    if (!candidate || typeof candidate !== 'object') {
      return { ok: false, code: 'invalid_input', message: '예약 정보가 올바르지 않습니다.' };
    }
    const roomId = typeof candidate.roomId === 'string' ? candidate.roomId.trim() : '';
    if (!validRooms.includes(roomId)) {
      return { ok: false, code: 'invalid_room', message: '유효한 회의실을 선택해 주세요.' };
    }
    const title = typeof candidate.title === 'string' ? candidate.title.trim() : '';
    if (!title) {
      return { ok: false, code: 'missing_title', message: '회의명을 입력해 주세요.' };
    }
    const booker = typeof candidate.booker === 'string' ? candidate.booker.trim() : '';
    if (!booker) {
      return { ok: false, code: 'missing_booker', message: '예약자 이름을 입력해 주세요.' };
    }
    const startTime = typeof candidate.startTime === 'string' ? candidate.startTime.trim() : '';
    const endTime = typeof candidate.endTime === 'string' ? candidate.endTime.trim() : '';
    const startMin = timeToMinutes(startTime);
    const endMin = timeToMinutes(endTime);
    if (!Number.isFinite(startMin) || !Number.isFinite(endMin) || endMin <= startMin) {
      return { ok: false, code: 'invalid_time_range', message: '종료 시각은 시작 시각보다 늦어야 합니다.' };
    }
    if (startMin < DAY_START_MIN || endMin > DAY_END_MIN) {
      return {
        ok: false,
        code: 'out_of_hours',
        message: `예약 가능 시간은 ${minutesToTime(DAY_START_MIN)}–${minutesToTime(DAY_END_MIN)}입니다.`,
      };
    }

    return {
      ok: true,
      normalized: {
        roomId,
        title,
        startTime: minutesToTime(startMin),
        endTime: minutesToTime(endMin),
        booker,
      },
    };
  }

  function tryAddReservation(reservations, candidate, options = {}) {
    const current = Array.isArray(reservations) ? reservations : [];
    const validation = validateReservationCandidate(candidate, options.validRooms || ROOMS);
    if (!validation.ok) {
      return {
        ok: false,
        code: validation.code,
        message: validation.message,
        overlaps: [],
        reservations: current,
      };
    }

    const { roomId, title, startTime, endTime, booker } = validation.normalized;
    const overlaps = findOverlappingReservations(current, roomId, startTime, endTime);
    if (overlaps.length > 0) {
      return {
        ok: false,
        code: 'overlap',
        message: formatOverlapMessage(roomId, overlaps),
        overlaps,
        reservations: current,
      };
    }

    const createdAt = typeof options.createdAt === 'number' ? options.createdAt : Date.now();
    const id =
      typeof options.id === 'string' && options.id
        ? options.id
        : `res-${createdAt}-${Math.random().toString(36).slice(2, 7)}`;

    const reservation = {
      id,
      roomId,
      title,
      startTime,
      endTime,
      booker,
      createdAt,
    };

    return {
      ok: true,
      reservation,
      overlaps: [],
      reservations: [...current, reservation],
    };
  }

  function removeReservationById(reservations, id) {
    const current = Array.isArray(reservations) ? reservations : [];
    const target = current.find((item) => item.id === id);
    if (!target) {
      return { ok: false, code: 'not_found', reservations: current };
    }
    return {
      ok: true,
      removed: target,
      reservations: current.filter((item) => item.id !== id),
    };
  }

  return {
    DAY_START_MIN,
    DAY_END_MIN,
    SLOT_STEP_MIN,
    ROOMS,
    timeToMinutes,
    minutesToTime,
    intervalsOverlap,
    findOverlappingReservations,
    computeRoomLanes,
    countOverlappingItems,
    formatOverlapMessage,
    validateReservationCandidate,
    tryAddReservation,
    removeReservationById,
  };
});
