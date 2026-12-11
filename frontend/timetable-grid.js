// frontend/timetable-grid.js — Shared Visual Weekly Timetable Grid & Room Utilization Heatmap

(() => {
  const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const HOURS = Array.from({ length: 12 }, (_, idx) => 8 + idx); // 08:00 .. 19:00

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function minuteOfDay(hhmm) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
    if (!m) return null;
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (h < 0 || h > 24 || min < 0 || min > 59) return null;
    return h * 60 + min;
  }

  function formatHourLabel(hour) {
    const hh = String(hour).padStart(2, '0');
    return `${hh}:00`;
  }

  function hasPairOverlap(list) {
    for (let i = 0; i < list.length; i += 1) {
      const aS = minuteOfDay(list[i].startTime);
      const aE = minuteOfDay(list[i].endTime);
      if (aS === null || aE === null) continue;
      for (let j = i + 1; j < list.length; j += 1) {
        const bS = minuteOfDay(list[j].startTime);
        const bE = minuteOfDay(list[j].endTime);
        if (bS === null || bE === null) continue;
        if (aS < bE && aE > bS) return true;
      }
    }
    return false;
  }

  function heatLevel(count) {
    if (count <= 0) return { cls: 'tt-heat-0', text: 'Idle' };
    if (count <= 2) return { cls: 'tt-heat-1', text: `${count} active` };
    if (count <= 5) return { cls: 'tt-heat-2', text: `${count} active` };
    return { cls: 'tt-heat-3', text: `${count} peak` };
  }

  function getTimetableClassGroups(entry) {
    if (!entry) return [];
    const sem = String(entry.semester || '').trim();
    const sec = String(entry.section || '').trim();
    const branches = Array.isArray(entry.branches) && entry.branches.length
      ? entry.branches
      : (entry.branch ? [entry.branch] : []);
    if (branches.length && sem) {
      return branches.map((b) => {
        if (b === 'AI' && sem === 'III Sem' && /^Section\s+[12]\b/i.test(sec)) {
          const match = sec.match(/^(Section\s+[12])/i);
          return `${b} · ${sem} (${match[1]})`;
        }
        return `${b} · ${sem}`;
      });
    }
    return entry.classOrSemester ? [String(entry.classOrSemester).trim()] : [];
  }

  function sortTimetableClassGroups(list) {
    const semOrder = { 'III Sem': 1, 'V Sem': 2, 'VII Sem': 3 };
    return [...new Set((list || []).filter(Boolean))].sort((a, b) => {
      const aSem = Object.keys(semOrder).find((k) => a.includes(k)) || '';
      const bSem = Object.keys(semOrder).find((k) => b.includes(k)) || '';
      const diff = (semOrder[aSem] || 99) - (semOrder[bSem] || 99);
      return diff !== 0 ? diff : a.localeCompare(b);
    });
  }

  function entryMatchesTeacher(entry, teacherId) {
    if (!entry || !teacherId) return false;
    if (entry.teacherId === teacherId) return true;
    return Array.isArray(entry.coTeacherIds) && entry.coTeacherIds.includes(teacherId);
  }

  function renderTimetableGrid(container, options = {}) {
    if (!container) return;
    const {
      entries = [],
      teachers = [],
      mode = 'grid',
      filterTeacherId = '',
      filterClassroomId = '',
      filterClass = '',
      allowCreateSlot = false,
      onSelectEmptyCell = null,
      onSelectEntry = null,
    } = options;

    const teacherNameById = new Map((teachers || []).map((t) => [t.id, t.fullName || t.name || 'Faculty']));
    const visibleEntries = (entries || []).filter((e) => {
      if (!e || e.active === false) return false;
      if (filterTeacherId && !entryMatchesTeacher(e, filterTeacherId)) return false;
      if (filterClassroomId && e.classroomId !== filterClassroomId) return false;
      if (filterClass && !getTimetableClassGroups(e).includes(filterClass)) return false;
      return true;
    });

    const days = visibleEntries.some((e) => String(e.day || '').toLowerCase() === 'sunday')
      ? [...DAYS, 'Sunday']
      : DAYS;

    const isFocusedResource = Boolean(filterTeacherId || filterClassroomId);
    const totalSlots = visibleEntries.length;

    const headerCells = days.map((d) => `<th scope="col">${escapeHtml(d)}</th>`).join('');
    const rowsHtml = HOURS.map((hour) => {
      const hStart = hour * 60;
      const hEnd = (hour + 1) * 60;
      const startStr = formatHourLabel(hour);
      const endStr = formatHourLabel(hour + 1);

      const cellsHtml = days.map((day) => {
        const matches = visibleEntries.filter((e) => {
          if (String(e.day || '').toLowerCase() !== day.toLowerCase()) return false;
          const es = minuteOfDay(e.startTime);
          const ee = minuteOfDay(e.endTime);
          return es !== null && ee !== null && es < hEnd && ee > hStart;
        });

        if (mode === 'heatmap') {
          const heat = heatLevel(matches.length);
          const titleText = matches.length
            ? matches.map((m) => `${m.subjectName || 'Class'} (${m.classroomNumber || m.building || ''})`).join(', ')
            : 'No scheduled classes';
          return `<td class="tt-heat-cell ${heat.cls}" title="${escapeHtml(titleText)}">
            <span class="tt-heat-count">${matches.length}</span>
            <small>${escapeHtml(heat.text)}</small>
          </td>`;
        }

        if (!matches.length) {
          return allowCreateSlot
            ? `<td class="tt-grid-cell is-empty"><button type="button" class="tt-empty-slot-btn" data-tt-empty-day="${escapeHtml(day)}" data-tt-empty-start="${startStr}" data-tt-empty-end="${endStr}" title="Schedule class at ${escapeHtml(day)} ${startStr}">+ Free</button></td>`
            : '<td class="tt-grid-cell is-empty"><span class="tt-empty-dash">—</span></td>';
        }

        const conflictFlag = isFocusedResource && hasPairOverlap(matches);
        const cards = matches.map((entry) => {
          const teacherLabel = entry.teacherNames || entry.teacherName || teacherNameById.get(entry.teacherId) || '';
          const rawRoom = entry.classroomNumber || entry.classroomName || '';
          const roomLabel = rawRoom === 'Institutional Slot'
            ? ''
            : (rawRoom === 'Online' ? 'Online' : (rawRoom ? `Rm ${rawRoom}` : ''));
          const classLabel = !filterClass
            ? [entry.classOrSemester, entry.section].filter(Boolean).join(' · ')
            : entry.section || '';
          return `<div class="tt-slot-chip ${conflictFlag ? 'is-conflict' : ''}" data-tt-entry-id="${escapeHtml(entry.id)}" role="${onSelectEntry ? 'button' : 'note'}" tabindex="${onSelectEntry ? '0' : '-1'}">
            <strong>${escapeHtml(entry.subjectName || 'Class')}${entry.subjectCode && entry.subjectCode !== entry.subjectName ? ` (${escapeHtml(entry.subjectCode)})` : ''}</strong>
            <small>${escapeHtml([`${entry.startTime}–${entry.endTime}`, roomLabel, classLabel, teacherLabel].filter(Boolean).join(' · '))}</small>
          </div>`;
        }).join('');
        return `<td class="tt-grid-cell">${cards}</td>`;
      }).join('');

      return `<tr><th scope="row" class="tt-hour-col">${startStr}</th>${cellsHtml}</tr>`;
    }).join('');

    const legend = mode === 'heatmap'
      ? `<div class="tt-grid-legend">
          <span class="tt-heat-chip tt-heat-0">0 Idle</span>
          <span class="tt-heat-chip tt-heat-1">1–2 Low</span>
          <span class="tt-heat-chip tt-heat-2">3–5 Moderate</span>
          <span class="tt-heat-chip tt-heat-3">6+ Peak</span>
        </div>`
      : `<div class="tt-grid-legend">
          <span>Showing <strong>${totalSlots}</strong> scheduled class slot(s)</span>
          ${allowCreateSlot ? '<span class="muted">Click any "+ Free" cell to schedule a new class</span>' : ''}
        </div>`;

    container.innerHTML = `
      <div class="tt-visual-wrap">
        ${legend}
        <div class="table-scroll">
          <table class="tt-visual-table">
            <thead><tr><th>Hour</th>${headerCells}</tr></thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      </div>`;

    if (container._ttBound) {
      container.removeEventListener('click', container._ttBound);
    }
    container._ttBound = (event) => {
      const emptyBtn = event.target.closest('[data-tt-empty-day]');
      if (emptyBtn && typeof onSelectEmptyCell === 'function') {
        onSelectEmptyCell({
          day: emptyBtn.dataset.ttEmptyDay,
          startTime: emptyBtn.dataset.ttEmptyStart,
          endTime: emptyBtn.dataset.ttEmptyEnd,
        });
        return;
      }
      const entryCard = event.target.closest('[data-tt-entry-id]');
      if (entryCard && typeof onSelectEntry === 'function') {
        const found = entries.find((e) => e.id === entryCard.dataset.ttEntryId);
        if (found) onSelectEntry(found);
      }
    };
    container.addEventListener('click', container._ttBound);
  }

  window.getTimetableClassGroups = getTimetableClassGroups;
  window.sortTimetableClassGroups = sortTimetableClassGroups;
  window.entryMatchesTimetableTeacher = entryMatchesTeacher;
  window.renderTimetableGrid = renderTimetableGrid;
})();
