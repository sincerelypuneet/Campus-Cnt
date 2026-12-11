document.addEventListener('DOMContentLoaded', () => {
  const form = document.getElementById('entry-form');
  const modal = document.getElementById('entry-modal');
  const tableBody = document.querySelector('#timetable-container tbody');
  const listWrap = document.getElementById('timetable-list-wrap');
  const visualRoot = document.getElementById('timetable-visual-root');
  const viewMode = document.getElementById('view-mode');
  const teacherSelect = document.getElementById('teacher-select');
  const gridClassFilter = document.getElementById('timetable-grid-class');
  const gridTeacherFilter = document.getElementById('timetable-grid-teacher');
  const gridRoomFilter = document.getElementById('timetable-grid-room');
  const departmentSelect = document.getElementById('timetable-dept-select');
  const classroomSelect = document.getElementById('classroom-select');
  const dayOrder = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  let entries = [];
  let teachers = [];

  async function fetchJSON(url, options = {}) {
    const response = await fetch(url, {
      credentials: 'same-origin',
      ...options,
      headers: { ...(options.headers || {}), ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.message || `Request failed (${response.status})`);
    return result;
  }

  function setStatus(message, isError = false) {
    let status = document.getElementById('timetable-status');
    if (!status) {
      status = document.createElement('p');
      status.id = 'timetable-status';
      status.setAttribute('role', 'status');
      const anchor = document.querySelector('#timetable-section .management-overview-grid')
        || document.getElementById('timetable-container');
      if (anchor) anchor.after(status);
    }
    status.className = isError ? 'form-error' : 'form-success';
    status.textContent = message;
  }

  function fillOptions(select, items, placeholder, labelFor) {
    select.replaceChildren(new Option(placeholder, ''));
    items.forEach(item => select.add(new Option(labelFor(item), item.id)));
  }

  function populateClassFilter() {
    if (!gridClassFilter) return;
    const current = gridClassFilter.value;
    const raw = entries
      .filter((e) => e && e.active !== false)
      .flatMap((e) => (typeof window.getTimetableClassGroups === 'function' ? window.getTimetableClassGroups(e) : [e.classOrSemester]));
    const options = typeof window.sortTimetableClassGroups === 'function' ? window.sortTimetableClassGroups(raw) : [...new Set(raw.filter(Boolean))];
    gridClassFilter.replaceChildren(new Option('All Classes', ''));
    options.forEach((label) => gridClassFilter.add(new Option(label, label)));
    if (current && options.includes(current)) gridClassFilter.value = current;
  }

  function renderEntries() {
    const filterClass = gridClassFilter ? gridClassFilter.value : '';
    const filterTeacherId = gridTeacherFilter ? gridTeacherFilter.value : '';
    const filterClassroomId = gridRoomFilter ? gridRoomFilter.value : '';
    const mode = viewMode.value;

    if ((mode === 'grid' || mode === 'heatmap') && visualRoot && typeof window.renderTimetableGrid === 'function') {
      if (listWrap) listWrap.hidden = true;
      visualRoot.hidden = false;
      window.renderTimetableGrid(visualRoot, {
        entries,
        teachers,
        classrooms,
        mode,
        filterClass,
        filterTeacherId,
        filterClassroomId,
        allowCreateSlot: mode === 'grid',
        onSelectEmptyCell: ({ day, startTime, endTime }) => {
          openModal();
          if (form.elements.day) form.elements.day.value = day;
          if (form.elements.startTime) form.elements.startTime.value = startTime;
          if (form.elements.endTime) form.elements.endTime.value = endTime;
          if (filterTeacherId && form.elements.teacherId) form.elements.teacherId.value = filterTeacherId;
          if (filterClassroomId && form.elements.classroomId) {
            form.elements.classroomId.value = filterClassroomId;
            form.elements.classroomId.dispatchEvent(new Event('change'));
          }
        },
        onSelectEntry: (entry) => openModal(entry),
      });
      return;
    }

    if (listWrap) listWrap.hidden = false;
    if (visualRoot) {
      visualRoot.hidden = true;
      visualRoot.innerHTML = '';
    }

    const today = new Intl.DateTimeFormat('en-US', { weekday: 'long' }).format(new Date());
    const visibleEntries = entries
      .filter(entry => entry.active !== false)
      .filter(entry => !filterClass || (typeof window.getTimetableClassGroups === 'function' && window.getTimetableClassGroups(entry).includes(filterClass)))
      .filter(entry => !filterTeacherId || (typeof window.entryMatchesTimetableTeacher === 'function' ? window.entryMatchesTimetableTeacher(entry, filterTeacherId) : entry.teacherId === filterTeacherId))
      .filter(entry => !filterClassroomId || entry.classroomId === filterClassroomId)
      .filter(entry => mode !== 'daily' || entry.day === today)
      .sort((a, b) => dayOrder.indexOf(a.day) - dayOrder.indexOf(b.day) || String(a.startTime).localeCompare(String(b.startTime)));
    tableBody.replaceChildren();

    if (!visibleEntries.length) {
      const row = tableBody.insertRow();
      const cell = row.insertCell();
      cell.colSpan = 7;
      cell.textContent = mode === 'daily' ? 'No entries scheduled for today.' : 'No matching timetable entries yet.';
      return;
    }

    visibleEntries.forEach(entry => {
      const row = tableBody.insertRow();
      const teacher = teachers.find(item => item.id === entry.teacherId);
      const roomLabel = entry.classroomNumber === 'Online' || entry.classroomNumber === 'Institutional Slot'
        ? entry.classroomNumber
        : (entry.classroomNumber && `Room ${entry.classroomNumber}`);
      const liveStatus = window.CampusLiveClock?.getClassStatus?.(entry);
      row.insertCell().textContent = entry.day || '';
      const timeCell = row.insertCell();
      timeCell.textContent = `${entry.startTime || ''}–${entry.endTime || ''}`;
      if (liveStatus && liveStatus.state !== 'other_day') {
        const badge = document.createElement('span');
        badge.className = `live-status-pill is-${liveStatus.state}`;
        badge.style.marginLeft = '8px';
        badge.textContent = `${liveStatus.state === 'live' ? '● ' : ''}${liveStatus.label}`;
        timeCell.append(badge);
      }
      [
        `${entry.subjectName || ''} (${entry.subjectCode || ''})`,
        entry.teacherNames || (teacher ? teacher.fullName : (entry.teacherId || 'Department / Unassigned')),
        [entry.classOrSemester, entry.section].filter(Boolean).join(' · '),
        [entry.building, roomLabel].filter(Boolean).join(' · '),
      ].forEach(value => {
        row.insertCell().textContent = value || '';
      });

      const actions = row.insertCell();
      actions.className = 'timetable-actions';
      const editButton = document.createElement('button');
      editButton.type = 'button';
      editButton.className = 'action-btn';
      editButton.dataset.action = 'edit';
      editButton.dataset.id = entry.id;
      editButton.textContent = 'Edit';
      const deleteButton = document.createElement('button');
      deleteButton.type = 'button';
      deleteButton.className = 'action-btn';
      deleteButton.dataset.action = 'delete';
      deleteButton.dataset.id = entry.id;
      deleteButton.textContent = 'Deactivate';
      actions.append(editButton, deleteButton);
    });
  }

  function openModal(entry) {
    form.reset();
    delete form.dataset.editId;
    document.getElementById('entry-modal-title').textContent = entry ? 'Edit Timetable Entry' : 'Add Timetable Entry';
    if (entry) {
      Object.keys(entry).forEach(key => {
        if (form.elements[key]) form.elements[key].value = entry[key] || '';
      });
      form.dataset.editId = entry.id;
    }
    modal.style.display = 'block';
    modal.setAttribute('aria-hidden', 'false');
  }

  function closeModal() {
    modal.style.display = 'none';
    modal.setAttribute('aria-hidden', 'true');
  }

  async function loadEntries() {
    entries = await fetchJSON('/api/admin/timetable');
    populateClassFilter();
    renderEntries();
  }

  document.getElementById('add-entry').addEventListener('click', () => openModal());
  document.getElementById('entry-modal-close').addEventListener('click', closeModal);
  modal.addEventListener('click', event => {
    if (event.target === modal) closeModal();
  });
  viewMode.addEventListener('change', renderEntries);
  if (gridClassFilter) gridClassFilter.addEventListener('change', renderEntries);
  if (gridTeacherFilter) gridTeacherFilter.addEventListener('change', renderEntries);
  if (gridRoomFilter) gridRoomFilter.addEventListener('change', renderEntries);
  classroomSelect.addEventListener('change', () => {
    const room = classrooms.find(item => item.id === classroomSelect.value);
    if (!room) return;
    form.elements.building.value = room.building || '';
    if (form.elements.floor) form.elements.floor.value = room.floor ?? '';
    form.elements.classroomNumber.value = room.roomNumber || room.name || '';
  });

  tableBody.addEventListener('click', async event => {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    const entry = entries.find(item => item.id === button.dataset.id);
    if (!entry) return;
    if (button.dataset.action === 'edit') {
      openModal(entry);
      return;
    }
    const confirmed = window.CampusAdminUI?.confirm
      ? await window.CampusAdminUI.confirm({
          title: 'Deactivate Timetable Entry',
          message: `Remove "${entry.subjectName || 'this entry'}" (${entry.day} ${entry.startTime}–${entry.endTime}) from active timetable?`,
          confirmLabel: 'Deactivate',
          danger: true,
        })
      : window.confirm('Deactivate this timetable entry?');
    if (!confirmed) return;
    try {
      await fetchJSON(`/api/admin/timetable/${encodeURIComponent(entry.id)}`, { method: 'DELETE' });
      setStatus('Timetable entry deactivated.');
      await loadEntries();
    } catch (error) {
      setStatus(error.message || 'Unable to deactivate timetable entry.', true);
    }
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const payload = Object.fromEntries(new FormData(form));
    const method = form.dataset.editId ? 'PUT' : 'POST';
    const url = form.dataset.editId
      ? `/api/admin/timetable/${encodeURIComponent(form.dataset.editId)}`
      : '/api/admin/timetable';
    try {
      await fetchJSON(url, { method, body: JSON.stringify(payload) });
      closeModal();
      setStatus('Timetable entry saved.');
      await loadEntries();
      window.dispatchEvent(new CustomEvent('campusspace:data-changed', { detail: { type: 'timetable', source: 'timetable' } }));
    } catch (error) {
      setStatus(error.message || 'Unable to save timetable entry.', true);
    }
  });

  let classrooms = [];
  async function loadReferenceOptions() {
    const currentTeacher = teacherSelect.value;
    const currentDept = departmentSelect.dataset.pendingValue || departmentSelect.value;
    const currentRoom = classroomSelect.dataset.pendingValue || classroomSelect.value;
    delete departmentSelect.dataset.pendingValue;
    delete classroomSelect.dataset.pendingValue;

    const [teacherList, departments, classroomList] = await Promise.all([
      fetchJSON('/api/admin/teachers'),
      fetchJSON('/api/admin/departments'),
      fetchJSON('/api/admin/classrooms'),
    ]);
    teachers = teacherList;
    classrooms = classroomList.filter(room => room.active !== false);
    const currentGridTeacher = gridTeacherFilter ? gridTeacherFilter.value : '';
    const currentGridRoom = gridRoomFilter ? gridRoomFilter.value : '';
    fillOptions(teacherSelect, teachers.filter(teacher => teacher.active !== false), 'Select teacher', teacher => teacher.fullName);
    fillOptions(departmentSelect, departments, 'Select department', department => department.name);
    fillOptions(classroomSelect, classrooms, 'Select classroom', room => [room.name, room.building].filter(Boolean).join(' · '));
    if (gridTeacherFilter) {
      fillOptions(gridTeacherFilter, teachers.filter(teacher => teacher.active !== false), 'All Teachers', teacher => teacher.fullName);
      if (currentGridTeacher) gridTeacherFilter.value = currentGridTeacher;
    }
    if (gridRoomFilter) {
      fillOptions(gridRoomFilter, classrooms, 'All Classrooms', room => [room.name, room.building].filter(Boolean).join(' · '));
      if (currentGridRoom) gridRoomFilter.value = currentGridRoom;
    }

    if (currentTeacher) teacherSelect.value = currentTeacher;
    if (currentDept) departmentSelect.value = currentDept;
    if (currentRoom) classroomSelect.value = currentRoom;
  }

  loadReferenceOptions()
    .then(loadEntries)
    .catch(error => {
      setStatus(error.message || 'Unable to load timetable data.', true);
    });

  window.addEventListener('campusspace:data-changed', (event) => {
    if (['teacher', 'department', 'classroom'].includes(event.detail?.type)) {
      const createdRoom = event.detail?.type === 'classroom' && event.detail?.created ? event.detail?.record : null;
      if (createdRoom && modal && modal.getAttribute('aria-hidden') === 'false') {
        classroomSelect.dataset.pendingValue = createdRoom.id;
      }
      loadReferenceOptions().then(() => {
        if (createdRoom) {
          if (modal && modal.getAttribute('aria-hidden') === 'false') {
            classroomSelect.value = createdRoom.id;
            classroomSelect.dispatchEvent(new Event('change'));
          } else {
            const timetableSection = document.getElementById('timetable-section');
            if (timetableSection && !timetableSection.hidden) {
              setStatus(`Classroom "${createdRoom.name}" (${createdRoom.building}) added and ready to schedule.`);
            }
          }
        }
        renderEntries();
      }).catch(() => {});
    } else if (event.detail?.type === 'timetable' && event.detail?.source !== 'timetable') {
      loadEntries().catch(() => {});
    }
  });

  window.addEventListener('campusspace:clock-minute', () => {
    const timetableSection = document.getElementById('timetable-section');
    if (entries.length && (!timetableSection || !timetableSection.hidden)) {
      renderEntries();
    }
  });
});
