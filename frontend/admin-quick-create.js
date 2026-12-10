// frontend/admin-quick-create.js
(() => {
  async function postJson(url, payload) {
    const response = await fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(result.message || `Request failed (${response.status})`);
    }
    return result;
  }

  function emitDataChanged(type, record) {
    window.dispatchEvent(new CustomEvent('campusspace:data-changed', { detail: { type, record } }));
  }

  function selectCreatedOption(select, value, label) {
    if (!select) return;
    let opt = Array.from(select.options).find((o) => o.value === value);
    if (!opt) {
      opt = new Option(label, value);
      select.add(opt);
    }
    select.dataset.pendingValue = value;
    select.value = value;
    select.dispatchEvent(new Event('change'));
  }

  function initInlineDeptBlocks() {
    document.querySelectorAll('[data-inline-dept]').forEach((wrapper) => {
      const select = wrapper.querySelector('select');
      const toggleBtn = wrapper.querySelector('[data-add-dept-toggle]');
      const box = wrapper.querySelector('[data-add-dept-box]');
      const input = wrapper.querySelector('[data-add-dept-input]');
      const saveBtn = wrapper.querySelector('[data-add-dept-save]');
      const errorEl = wrapper.querySelector('[data-add-dept-error]');

      if (!select || !toggleBtn || !box || !input || !saveBtn) return;

      const setOpen = (open) => {
        box.hidden = !open;
        toggleBtn.setAttribute('aria-expanded', String(open));
        if (errorEl) errorEl.textContent = '';
        if (open) input.focus();
      };

      toggleBtn.addEventListener('click', () => setOpen(box.hidden));

      const saveDept = async () => {
        const name = input.value.trim();
        if (!name) {
          if (errorEl) errorEl.textContent = 'Enter a department name.';
          input.focus();
          return;
        }
        saveBtn.disabled = true;
        if (errorEl) errorEl.textContent = '';
        try {
          const dept = await postJson('/api/admin/departments', { name });
          input.value = '';
          setOpen(false);
          selectCreatedOption(select, dept.id, dept.name);
          emitDataChanged('department', dept);
        } catch (err) {
          if (errorEl) errorEl.textContent = err.message || 'Could not add department.';
        } finally {
          saveBtn.disabled = false;
        }
      };

      saveBtn.addEventListener('click', saveDept);
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          saveDept();
        }
      });
    });
  }

  function initInlineClassroomBlocks() {
    document.querySelectorAll('[data-inline-classroom]').forEach((wrapper) => {
      const select = wrapper.querySelector('select');
      const toggleBtn = wrapper.querySelector('[data-add-room-toggle]');
      const box = wrapper.querySelector('[data-add-room-box]');
      const nameInput = wrapper.querySelector('[data-add-room-name]');
      const buildingInput = wrapper.querySelector('[data-add-room-building]');
      const capacityInput = wrapper.querySelector('[data-add-room-capacity]');
      const saveBtn = wrapper.querySelector('[data-add-room-save]');
      const errorEl = wrapper.querySelector('[data-add-room-error]');

      if (!select || !toggleBtn || !box || !nameInput || !buildingInput || !saveBtn) return;

      const setOpen = (open) => {
        box.hidden = !open;
        toggleBtn.setAttribute('aria-expanded', String(open));
        if (errorEl) errorEl.textContent = '';
        if (open) nameInput.focus();
      };

      toggleBtn.addEventListener('click', () => setOpen(box.hidden));

      const saveRoom = async () => {
        const name = nameInput.value.trim();
        const building = buildingInput.value.trim();
        const capacity = Number(capacityInput?.value || 40);
        if (!name || !building) {
          if (errorEl) errorEl.textContent = 'Enter room name and building.';
          (name ? buildingInput : nameInput).focus();
          return;
        }
        if (!Number.isInteger(capacity) || capacity < 1 || capacity > 10000) {
          if (errorEl) errorEl.textContent = 'Capacity must be 1–10000.';
          capacityInput?.focus();
          return;
        }
        saveBtn.disabled = true;
        if (errorEl) errorEl.textContent = '';
        try {
          const room = await postJson('/api/admin/classrooms', { name, roomNumber: name, building, capacity });
          nameInput.value = '';
          buildingInput.value = '';
          if (capacityInput) capacityInput.value = '40';
          setOpen(false);
          selectCreatedOption(select, room.id, `${room.name} · ${room.building}`);
          const entryForm = wrapper.closest('form');
          if (entryForm) {
            if (entryForm.elements.building) entryForm.elements.building.value = room.building || '';
            if (entryForm.elements.classroomNumber) entryForm.elements.classroomNumber.value = room.name || '';
          }
          emitDataChanged('classroom', room);
        } catch (err) {
          if (errorEl) errorEl.textContent = err.message || 'Could not add classroom.';
        } finally {
          saveBtn.disabled = false;
        }
      };

      saveBtn.addEventListener('click', saveRoom);
      [nameInput, buildingInput, capacityInput].filter(Boolean).forEach((field) => {
        field.addEventListener('keydown', (event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            saveRoom();
          }
        });
      });
    });
  }

  function initClassroomModal() {
    const modal = document.getElementById('classroom-modal');
    const form = document.getElementById('classroom-form');
    const closeBtn = document.getElementById('classroom-modal-close');
    const msgEl = document.getElementById('classroom-modal-message');
    const triggers = [
      document.getElementById('create-classroom'),
      document.getElementById('timetable-create-classroom'),
    ].filter(Boolean);

    if (!modal || !form) return;

    const openModal = () => {
      form.reset();
      if (msgEl) {
        msgEl.textContent = '';
        msgEl.className = 'inline-add-error';
      }
      modal.style.display = 'flex';
      modal.setAttribute('aria-hidden', 'false');
    };

    const closeModal = () => {
      modal.style.display = 'none';
      modal.setAttribute('aria-hidden', 'true');
    };

    triggers.forEach((btn) => btn.addEventListener('click', openModal));
    if (closeBtn) closeBtn.addEventListener('click', closeModal);
    modal.addEventListener('click', (event) => {
      if (event.target === modal) closeModal();
    });

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const submit = form.querySelector('button[type="submit"]');
      const values = Object.fromEntries(new FormData(form));
      submit.disabled = true;
      if (msgEl) msgEl.textContent = '';
      try {
        const room = await postJson('/api/admin/classrooms', {
          name: values.name,
          roomNumber: values.name,
          building: values.building,
          floor: values.floor,
          capacity: Number(values.capacity),
          roomType: values.roomType,
          facilities: values.facilities,
        });
        closeModal();
        emitDataChanged('classroom', room);
      } catch (err) {
        if (msgEl) msgEl.textContent = err.message || 'Could not save classroom.';
      } finally {
        submit.disabled = false;
      }
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    initInlineDeptBlocks();
    initInlineClassroomBlocks();
    initClassroomModal();
  });
})();
