// frontend/classrooms-admin.js
(() => {
  document.addEventListener('DOMContentLoaded', () => {
    const tableBody = document.querySelector('#classroom-table tbody');
    const searchInput = document.getElementById('classroom-search-input');
    const buildingFilter = document.getElementById('classroom-building-filter');
    const statusFilter = document.getElementById('classroom-status-filter');
    const searchBtn = document.getElementById('classroom-search-btn');
    const countBadge = document.getElementById('classroom-count-badge');
    const statusBanner = document.getElementById('classroom-status');
    const buildingSuggestions = document.getElementById('classroom-building-suggestions');

    const modal = document.getElementById('classroom-modal');
    const modalTitle = document.getElementById('classroom-modal-title');
    const modalClose = document.getElementById('classroom-modal-close');
    const modalMessage = document.getElementById('classroom-modal-message');
    const form = document.getElementById('classroom-form');
    const qrModal = document.getElementById('qr-modal');
    const qrClose = document.getElementById('qr-modal-close');
    const qrTitle = document.getElementById('qr-modal-title');
    const qrSubtitle = document.getElementById('qr-modal-subtitle');
    const qrContainer = document.getElementById('qr-svg-container');
    const qrLinkText = document.getElementById('qr-room-link-text');
    const qrOpenLink = document.getElementById('qr-open-status-link');
    const qrCopyBtn = document.getElementById('qr-copy-link-btn');
    const qrPrintBtn = document.getElementById('qr-print-btn');

    const triggerButtons = [
      document.getElementById('add-classroom-btn'),
      document.getElementById('create-classroom'),
      document.getElementById('timetable-create-classroom'),
    ].filter(Boolean);

    if (!tableBody || !modal || !form) return;

    let classrooms = [];
    let highlightedId = null;

    async function fetchJSON(url, options = {}) {
      const response = await fetch(url, {
        credentials: 'same-origin',
        ...options,
        headers: {
          ...(options.headers || {}),
          ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        },
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(result.message || `Request failed (${response.status})`);
      }
      return result;
    }

    function setStatus(text, isError = false) {
      if (!statusBanner) return;
      statusBanner.className = isError ? 'form-error' : 'form-success';
      statusBanner.textContent = text;
    }

    function setModalError(text = '') {
      if (!modalMessage) return;
      modalMessage.className = 'inline-add-error admin-lab-wide';
      modalMessage.textContent = text;
    }

    function emitClassroomChanged(record, created = false) {
      window.dispatchEvent(new CustomEvent('campusspace:data-changed', {
        detail: { type: 'classroom', record, created, source: 'classrooms-admin' },
      }));
    }

    function populateBuildingControls() {
      const buildings = Array.from(new Set(
        classrooms
          .map((room) => String(room.building || '').trim())
          .filter(Boolean)
      )).sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));

      if (buildingFilter) {
        const previous = buildingFilter.value;
        buildingFilter.replaceChildren(new Option('All Buildings', ''));
        buildings.forEach((building) => buildingFilter.add(new Option(building, building)));
        if (previous && buildings.includes(previous)) {
          buildingFilter.value = previous;
        }
      }

      if (buildingSuggestions) {
        buildingSuggestions.replaceChildren(...buildings.map((building) => {
          const option = document.createElement('option');
          option.value = building;
          return option;
        }));
      }
    }

    function compareClassrooms(a, b) {
      if (highlightedId) {
        if (a.id === highlightedId && b.id !== highlightedId) return -1;
        if (b.id === highlightedId && a.id !== highlightedId) return 1;
      }
      const aActive = a.active !== false ? 0 : 1;
      const bActive = b.active !== false ? 0 : 1;
      if (aActive !== bActive) return aActive - bActive;

      const byBuilding = String(a.building || '').localeCompare(String(b.building || ''), undefined, {
        numeric: true,
        sensitivity: 'base',
      });
      if (byBuilding !== 0) return byBuilding;

      const byFloor = String(a.floor ?? a.floorNumber ?? '').localeCompare(String(b.floor ?? b.floorNumber ?? ''), undefined, {
        numeric: true,
        sensitivity: 'base',
      });
      if (byFloor !== 0) return byFloor;

      return String(a.roomNumber || a.name || '').localeCompare(String(b.roomNumber || b.name || ''), undefined, {
        numeric: true,
        sensitivity: 'base',
      });
    }

    function renderClassrooms() {
      const query = String(searchInput?.value || '').trim().toLowerCase();
      const selectedBuilding = buildingFilter?.value || '';
      const selectedStatus = statusFilter?.value || 'active';

      const filtered = classrooms
        .filter((room) => {
          const isActive = room.active !== false;
          if (selectedStatus === 'active' && !isActive) return false;
          if (selectedStatus === 'inactive' && isActive) return false;
          if (selectedBuilding && String(room.building || '').trim() !== selectedBuilding) return false;
          if (!query) return true;
          const haystack = [
            room.name,
            room.roomNumber,
            room.classroomNumber,
            room.building,
            room.floor,
            room.roomType,
            ...(Array.isArray(room.facilities) ? room.facilities : []),
            ...(Array.isArray(room.resources) ? room.resources : []),
          ].filter((v) => v !== undefined && v !== null).join(' ').toLowerCase();
          return haystack.includes(query);
        })
        .sort(compareClassrooms);

      if (countBadge) {
        const activeCount = classrooms.filter((room) => room.active !== false).length;
        countBadge.textContent = filtered.length === activeCount && selectedStatus === 'active' && !query && !selectedBuilding
          ? `${activeCount} classrooms`
          : `Showing ${filtered.length} of ${classrooms.length} classrooms`;
      }

      tableBody.replaceChildren();
      if (!filtered.length) {
        const row = tableBody.insertRow();
        const cell = row.insertCell();
        cell.colSpan = 9;
        cell.textContent = 'No classrooms match the current filter.';
        return;
      }

      filtered.forEach((room) => {
        const tr = tableBody.insertRow();
        if (highlightedId && room.id === highlightedId) {
          tr.classList.add('classroom-row-highlight');
        }
        const facilitiesList = Array.isArray(room.facilities) && room.facilities.length
          ? room.facilities
          : Array.isArray(room.resources)
            ? room.resources
            : [];
        const capacity = room.capacity ?? room.seatingCapacity ?? '';

        [
          room.name || room.roomNumber || 'Classroom',
          room.roomNumber || room.classroomNumber || room.name || '—',
          room.building || '—',
          room.floor !== undefined && room.floor !== '' ? String(room.floor) : '—',
          capacity ? `${capacity}` : '—',
          room.roomType || 'Classroom',
          facilitiesList.length ? facilitiesList.join(', ') : '—',
        ].forEach((value) => {
          tr.insertCell().textContent = value;
        });

        const isActive = room.active !== false;
        const statusBadge = document.createElement('span');
        statusBadge.className = `status-badge ${isActive ? 'active' : 'inactive'}`;
        statusBadge.textContent = isActive ? 'Active' : 'Inactive';
        tr.insertCell().appendChild(statusBadge);

        const actionsCell = tr.insertCell();
        actionsCell.className = 'timetable-actions classroom-actions';

        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'action-btn';
        editBtn.dataset.action = 'edit';
        editBtn.dataset.id = room.id;
        editBtn.textContent = 'Edit';

        const qrBtn = document.createElement('button');
        qrBtn.type = 'button';
        qrBtn.className = 'action-btn';
        qrBtn.dataset.action = 'qr';
        qrBtn.dataset.id = room.id;
        qrBtn.textContent = 'QR';

        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = 'action-btn';
        toggleBtn.dataset.action = isActive ? 'deactivate' : 'restore';
        toggleBtn.dataset.id = room.id;
        toggleBtn.textContent = isActive ? 'Deactivate' : 'Restore';

        actionsCell.append(editBtn, qrBtn, toggleBtn);
      });
    }

    async function loadClassrooms() {
      const data = await fetchJSON('/api/admin/classrooms');
      classrooms = Array.isArray(data) ? data : [];
      populateBuildingControls();
      renderClassrooms();
    }

    function openModal(classroom = null) {
      form.reset();
      delete form.dataset.editId;
      setModalError('');

      if (classroom) {
        form.dataset.editId = classroom.id;
        if (modalTitle) modalTitle.textContent = 'Edit Classroom';
        form.elements.name.value = classroom.name || classroom.roomNumber || '';
        if (form.elements.roomNumber) {
          form.elements.roomNumber.value = classroom.roomNumber || classroom.classroomNumber || '';
        }
        form.elements.building.value = classroom.building || '';
        form.elements.floor.value = classroom.floor !== undefined && classroom.floor !== null ? String(classroom.floor) : '';
        form.elements.capacity.value = classroom.capacity ?? classroom.seatingCapacity ?? 40;
        form.elements.roomType.value = classroom.roomType || 'Classroom';
        const facilities = Array.isArray(classroom.facilities) && classroom.facilities.length
          ? classroom.facilities
          : Array.isArray(classroom.resources)
            ? classroom.resources
            : [];
        form.elements.facilities.value = facilities.join(', ');
      } else {
        if (modalTitle) modalTitle.textContent = 'Add Classroom';
        if (buildingFilter?.value && form.elements.building) {
          form.elements.building.value = buildingFilter.value;
        }
      }

      modal.style.display = 'flex';
      modal.setAttribute('aria-hidden', 'false');
    }

    function closeModal() {
      delete form.dataset.editId;
      setModalError('');
      modal.style.display = 'none';
      modal.setAttribute('aria-hidden', 'true');
    }

    triggerButtons.forEach((btn) => {
      btn.addEventListener('click', () => openModal(null));
    });
    if (modalClose) modalClose.addEventListener('click', closeModal);
    modal.addEventListener('click', (event) => {
      if (event.target === modal) closeModal();
    });

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const submitBtn = form.querySelector('button[type="submit"]');
      const editId = form.dataset.editId;
      const values = Object.fromEntries(new FormData(form));
      const payload = {
        name: String(values.name || '').trim(),
        roomNumber: String(values.roomNumber || '').trim(),
        building: String(values.building || '').trim(),
        floor: String(values.floor || '').trim(),
        capacity: Number(values.capacity),
        roomType: String(values.roomType || '').trim() || 'Classroom',
        facilities: String(values.facilities || ''),
      };

      submitBtn.disabled = true;
      setModalError('');
      try {
        const room = await fetchJSON(
          editId ? `/api/admin/classrooms/${encodeURIComponent(editId)}` : '/api/admin/classrooms',
          {
            method: editId ? 'PUT' : 'POST',
            body: JSON.stringify(payload),
          }
        );
        highlightedId = room.id;
        closeModal();
        await loadClassrooms();
        setStatus(`Classroom "${room.name}" (${room.building}) ${editId ? 'updated' : 'added'}.`);
        emitClassroomChanged(room, !editId);
      } catch (err) {
        setModalError(err.message || 'Could not save classroom.');
      } finally {
        submitBtn.disabled = false;
      }
    });

    async function openQrModal(room) {
      if (!qrModal || !qrContainer) return;
      let roomUrl = `${window.location.origin}/room.html?id=${encodeURIComponent(room.id)}`;
      if (qrTitle) qrTitle.textContent = `${room.name || room.roomNumber} · QR Check-In`;
      if (qrSubtitle) qrSubtitle.textContent = [room.building, room.floor !== '' && room.floor !== undefined ? `Floor ${room.floor}` : ''].filter(Boolean).join(' · ');
      const applyQrUrl = (url) => {
        if (window.CampusQr?.generateSvg) {
          qrContainer.innerHTML = window.CampusQr.generateSvg(url, 220);
        } else {
          qrContainer.textContent = 'QR generator not loaded.';
        }
        if (qrLinkText) qrLinkText.value = url;
        if (qrOpenLink) qrOpenLink.href = url;
      };
      applyQrUrl(roomUrl);
      qrModal.style.display = 'flex';
      qrModal.setAttribute('aria-hidden', 'false');
      try {
        const qrInfo = await fetchJSON(`/api/admin/rooms/${encodeURIComponent(room.id)}/qr`);
        if (qrInfo?.qrUrlPath) {
          roomUrl = `${window.location.origin}/${qrInfo.qrUrlPath.replace(/^\/+/, '')}`;
          applyQrUrl(roomUrl);
        }
      } catch (_) {}
    }

    function closeQrModal() {
      if (!qrModal) return;
      qrModal.style.display = 'none';
      qrModal.setAttribute('aria-hidden', 'true');
    }

    if (qrClose) qrClose.addEventListener('click', closeQrModal);
    if (qrModal) {
      qrModal.addEventListener('click', (event) => {
        if (event.target === qrModal) closeQrModal();
      });
    }
    if (qrCopyBtn && qrLinkText) {
      qrCopyBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(qrLinkText.value);
          setStatus('Room QR status link copied to clipboard.');
        } catch (_) {
          qrLinkText.select();
          setStatus('Select and copy the URL shown in the QR dialog.');
        }
      });
    }
    if (qrPrintBtn) {
      qrPrintBtn.addEventListener('click', () => window.print());
    }

    tableBody.addEventListener('click', async (event) => {
      const btn = event.target.closest('button[data-action]');
      if (!btn) return;
      const room = classrooms.find((item) => item.id === btn.dataset.id);
      if (!room) return;

      if (btn.dataset.action === 'qr') {
        openQrModal(room);
        return;
      }

      if (btn.dataset.action === 'edit') {
        openModal(room);
        return;
      }

      if (btn.dataset.action === 'deactivate') {
        const confirmed = window.CampusAdminUI?.confirm
          ? await window.CampusAdminUI.confirm({
              title: 'Deactivate Classroom',
              message: `Deactivate classroom "${room.name}" (${room.building})?`,
              confirmLabel: 'Deactivate',
              danger: true,
            })
          : window.confirm(`Deactivate classroom "${room.name}" (${room.building})?`);
        if (!confirmed) return;
        btn.disabled = true;
        try {
          await fetchJSON(`/api/admin/classrooms/${encodeURIComponent(room.id)}`, { method: 'DELETE' });
          await loadClassrooms();
          setStatus(`Classroom "${room.name}" deactivated.`);
          emitClassroomChanged({ ...room, active: false }, false);
        } catch (err) {
          setStatus(err.message || 'Could not deactivate classroom.', true);
          btn.disabled = false;
        }
        return;
      }

      if (btn.dataset.action === 'restore') {
        btn.disabled = true;
        try {
          const restored = await fetchJSON(`/api/admin/classrooms/${encodeURIComponent(room.id)}`, {
            method: 'PUT',
            body: JSON.stringify({ active: true }),
          });
          highlightedId = restored.id;
          await loadClassrooms();
          setStatus(`Classroom "${restored.name}" restored.`);
          emitClassroomChanged(restored, false);
        } catch (err) {
          setStatus(err.message || 'Could not restore classroom.', true);
          btn.disabled = false;
        }
      }
    });

    if (searchInput) searchInput.addEventListener('input', renderClassrooms);
    if (buildingFilter) buildingFilter.addEventListener('change', renderClassrooms);
    if (statusFilter) statusFilter.addEventListener('change', renderClassrooms);
    if (searchBtn) searchBtn.addEventListener('click', renderClassrooms);

    loadClassrooms().catch((err) => {
      setStatus(err.message || 'Unable to load classrooms.', true);
    });

    window.addEventListener('campusspace:data-changed', (event) => {
      if (event.detail?.type === 'classroom' && event.detail?.source !== 'classrooms-admin') {
        if (event.detail?.record?.id) {
          highlightedId = event.detail.record.id;
        }
        loadClassrooms().catch(() => {});
      }
    });
  });
})();
