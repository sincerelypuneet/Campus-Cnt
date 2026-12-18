// frontend/admin-extra.js – Student add modal, Reports & Utilization, Notifications & Announcements, Settings, and Bulk Timetable CSV Import
(() => {
  document.addEventListener('DOMContentLoaded', () => {
    const escapeHtml = (value) => String(value == null ? '' : value)
      .replace(/[&<>"']/g, (character) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
      })[character]);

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

    function setMessage(el, text, isError = false) {
      if (el) {
        el.className = isError ? 'form-error' : 'form-success';
        el.textContent = text;
      }
      if (text && window.CampusAdminUI?.toast) {
        window.CampusAdminUI.toast(text, { type: isError ? 'error' : 'success' });
      }
    }

    async function confirmAction(message, { title = 'Confirm Action', confirmLabel = 'Confirm', danger = true } = {}) {
      if (window.CampusAdminUI?.confirm) {
        return window.CampusAdminUI.confirm({ title, message, confirmLabel, danger });
      }
      return window.confirm(message);
    }

    // ---------- 1. Student Management Directory & Add/Edit Modal ----------
    const addStudentBtn = document.getElementById('add-student');
    const openAddStudentBtn = document.getElementById('open-add-student-btn');
    const studentModal = document.getElementById('student-modal');
    const studentModalTitle = document.getElementById('student-modal-title');
    const studentModalClose = document.getElementById('student-modal-close');
    const studentForm = document.getElementById('student-form');
    const studentPasswordLabel = document.getElementById('student-password-label');
    const studentModalMsg = document.getElementById('student-modal-message');

    const studentTableBody = document.querySelector('#student-table tbody');
    const studentCountBadge = document.getElementById('student-count-badge');
    const studentSearchInput = document.getElementById('student-search-input');
    const studentDeptFilter = document.getElementById('student-dept-filter');
    const studentSemFilter = document.getElementById('student-sem-filter');
    const studentStatusFilter = document.getElementById('student-status-filter');
    const studentSearchBtn = document.getElementById('student-search-btn');
    const studentDirectoryStatus = document.getElementById('student-directory-status');
    const studentPaginationInfo = document.getElementById('student-pagination-info');
    const studentPageSizeSelect = document.getElementById('student-page-size');
    const studentPrevPageBtn = document.getElementById('student-prev-page');
    const studentNextPageBtn = document.getElementById('student-next-page');
    const studentPageLabel = document.getElementById('student-page-label');
    let studentsList = [];
    let studentPage = 1;
    let studentPageSize = Number(studentPageSizeSelect?.value) || 50;

    function openStudentModal(existingStudent = null) {
      if (!studentModal || !studentForm) return;
      studentForm.reset();
      if (studentModalMsg) {
        studentModalMsg.className = 'inline-add-error admin-lab-wide';
        studentModalMsg.textContent = '';
      }
      const isEdit = Boolean(existingStudent?.id);
      if (studentModalTitle) studentModalTitle.textContent = isEdit ? 'Edit Student' : 'Add Student';
      studentForm.elements.id.value = existingStudent?.id || '';
      studentForm.elements.fullName.value = existingStudent?.fullName || '';
      studentForm.elements.email.value = existingStudent?.email || '';
      studentForm.elements.email.required = !isEdit || Boolean(existingStudent?.email);
      studentForm.elements.studentId.value = existingStudent?.studentId || '';
      studentForm.elements.department.value = existingStudent?.department || '';
      studentForm.elements.program.value = existingStudent?.program || '';
      studentForm.elements.semester.value = existingStudent?.semester || '';
      studentForm.elements.section.value = existingStudent?.section || '';
      if (studentForm.elements.phone) studentForm.elements.phone.value = existingStudent?.phone || '';
      if (studentPasswordLabel) studentPasswordLabel.hidden = isEdit;
      studentForm.elements.password.disabled = isEdit;

      studentModal.style.display = 'flex';
      studentModal.setAttribute('aria-hidden', 'false');
    }

    function closeStudentModal() {
      if (!studentModal) return;
      studentModal.style.display = 'none';
      studentModal.setAttribute('aria-hidden', 'true');
    }

    function syncStudentFilterOptions() {
      if (studentDeptFilter) {
        const currentDept = studentDeptFilter.value;
        const depts = Array.from(new Set(studentsList.map((s) => String(s.department || '').trim()).filter(Boolean)))
          .sort((a, b) => a.localeCompare(b));
        studentDeptFilter.innerHTML = `<option value="">All Departments</option>${depts.map((d) => `<option value="${escapeHtml(d)}">${escapeHtml(d)}</option>`).join('')}`;
        if (depts.includes(currentDept)) studentDeptFilter.value = currentDept;
      }
      if (studentSemFilter) {
        const currentSem = studentSemFilter.value;
        const sems = Array.from(new Set(studentsList.map((s) => String(s.semester || '').trim()).filter(Boolean)))
          .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
        studentSemFilter.innerHTML = `<option value="">All Semesters</option>${sems.map((sem) => `<option value="${escapeHtml(sem)}">${escapeHtml(sem)}</option>`).join('')}`;
        if (sems.includes(currentSem)) studentSemFilter.value = currentSem;
      }
    }

    function renderStudentsDirectory() {
      if (!studentTableBody) return;
      const query = String(studentSearchInput?.value || '').trim().toLowerCase();
      const statusMode = studentStatusFilter?.value || 'active';
      const deptFilter = String(studentDeptFilter?.value || '').trim().toLowerCase();
      const semFilter = String(studentSemFilter?.value || '').trim().toLowerCase();

      const filtered = studentsList.filter((s) => {
        const isActive = s.active !== false;
        if (statusMode === 'active' && !isActive) return false;
        if (statusMode === 'inactive' && isActive) return false;
        if (deptFilter && String(s.department || '').trim().toLowerCase() !== deptFilter) return false;
        if (semFilter && String(s.semester || '').trim().toLowerCase() !== semFilter) return false;
        if (query) {
          const hay = [s.fullName, s.email, s.studentId, s.department, s.program, s.semester]
            .join(' ')
            .toLowerCase();
          if (!hay.includes(query)) return false;
        }
        return true;
      });

      const totalFiltered = filtered.length;
      const totalPages = Math.max(1, Math.ceil(totalFiltered / studentPageSize));
      if (studentPage > totalPages) studentPage = totalPages;
      if (studentPage < 1) studentPage = 1;
      const startIndex = (studentPage - 1) * studentPageSize;
      const pageRows = filtered.slice(startIndex, startIndex + studentPageSize);

      if (studentCountBadge) {
        studentCountBadge.textContent = `${totalFiltered.toLocaleString()} student${totalFiltered === 1 ? '' : 's'}`;
      }
      if (studentPaginationInfo) {
        if (totalFiltered === 0) {
          studentPaginationInfo.textContent = 'Showing 0 of 0';
        } else {
          const startNum = startIndex + 1;
          const endNum = Math.min(startIndex + pageRows.length, totalFiltered);
          studentPaginationInfo.textContent = `Showing ${startNum.toLocaleString()}–${endNum.toLocaleString()} of ${totalFiltered.toLocaleString()}`;
        }
      }
      if (studentPageLabel) {
        studentPageLabel.textContent = `Page ${studentPage} of ${totalPages}`;
      }
      if (studentPrevPageBtn) studentPrevPageBtn.disabled = studentPage <= 1;
      if (studentNextPageBtn) studentNextPageBtn.disabled = studentPage >= totalPages;

      studentTableBody.innerHTML = pageRows.length
        ? pageRows.map((s) => {
            const isActive = s.active !== false;
            const programLabel = [s.program, s.semester, s.section ? `Sec ${s.section}` : ''].filter(Boolean).join(' · ');
            return `<tr>
              <td>${escapeHtml(s.fullName || 'Student')}</td>
              <td>${escapeHtml(s.email || '—')}</td>
              <td>${escapeHtml(s.studentId || '—')}</td>
              <td>${escapeHtml(s.department || '—')}</td>
              <td>${escapeHtml(programLabel || '—')}</td>
              <td><span class="status ${isActive ? 'status-active' : 'status-inactive'}">${isActive ? 'Active' : 'Inactive'}</span></td>
              <td class="classroom-actions">
                <button type="button" class="edit-btn" data-edit-student="${escapeHtml(s.id)}">Edit</button>
                ${s.userId && isActive ? `<button type="button" class="edit-btn" data-revoke-user="${escapeHtml(s.userId)}">Revoke</button>` : ''}
                ${isActive
                  ? `<button type="button" class="delete-btn" data-deactivate-student="${escapeHtml(s.id)}">Deactivate</button>`
                  : `<button type="button" class="edit-btn" data-restore-student="${escapeHtml(s.id)}">Restore</button>`}
              </td>
            </tr>`;
          }).join('')
        : '<tr><td colspan="7">No students match the current filter.</td></tr>';
    }

    async function loadStudentsDirectory() {
      if (!studentTableBody) return;
      try {
        const rows = await fetchJSON('/api/admin/students');
        studentsList = Array.isArray(rows) ? rows : [];
        syncStudentFilterOptions();
        renderStudentsDirectory();
      } catch (err) {
        if (studentDirectoryStatus) setMessage(studentDirectoryStatus, err.message || 'Could not load students.', true);
      }
    }

    if (studentModal && studentForm) {
      addStudentBtn?.addEventListener('click', () => openStudentModal(null));
      openAddStudentBtn?.addEventListener('click', () => openStudentModal(null));
      studentModalClose?.addEventListener('click', closeStudentModal);
      studentModal.addEventListener('click', (event) => {
        if (event.target === studentModal) closeStudentModal();
      });

      studentForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        const submit = studentForm.querySelector('button[type="submit"]');
        const values = Object.fromEntries(new FormData(studentForm));
        const editingId = String(values.id || '').trim();
        delete values.id;
        if (editingId) delete values.password;

        submit.disabled = true;
        if (studentModalMsg) studentModalMsg.textContent = '';
        try {
          const url = editingId ? `/api/admin/students/${encodeURIComponent(editingId)}` : '/api/admin/students';
          const method = editingId ? 'PUT' : 'POST';
          const result = await fetchJSON(url, {
            method,
            body: JSON.stringify(values),
          });
          closeStudentModal();
          const msgText = editingId
            ? `Student "${result.student?.fullName || values.fullName}" updated.`
            : `Student "${result.student?.fullName || values.fullName}" added.`;
          setMessage(document.getElementById('dashboard-feedback'), msgText);
          setMessage(studentDirectoryStatus, msgText);
          await loadStudentsDirectory();
          window.dispatchEvent(new CustomEvent('campusspace:data-changed', { detail: { type: 'student', record: result.student } }));
        } catch (err) {
          if (studentModalMsg) {
            studentModalMsg.className = 'inline-add-error admin-lab-wide';
            studentModalMsg.textContent = err.message || 'Could not save student.';
          }
        } finally {
          submit.disabled = false;
        }
      });
    }

    const resetStudentPageAndRender = () => {
      studentPage = 1;
      renderStudentsDirectory();
    };
    studentSearchBtn?.addEventListener('click', resetStudentPageAndRender);
    studentSearchInput?.addEventListener('input', resetStudentPageAndRender);
    studentDeptFilter?.addEventListener('change', resetStudentPageAndRender);
    studentSemFilter?.addEventListener('change', resetStudentPageAndRender);
    studentStatusFilter?.addEventListener('change', resetStudentPageAndRender);
    studentPageSizeSelect?.addEventListener('change', () => {
      studentPageSize = Number(studentPageSizeSelect.value) || 50;
      studentPage = 1;
      renderStudentsDirectory();
    });
    studentPrevPageBtn?.addEventListener('click', () => {
      if (studentPage > 1) {
        studentPage -= 1;
        renderStudentsDirectory();
      }
    });
    studentNextPageBtn?.addEventListener('click', () => {
      studentPage += 1;
      renderStudentsDirectory();
    });

    studentTableBody?.addEventListener('click', async (event) => {
      const editBtn = event.target.closest('[data-edit-student]');
      if (editBtn) {
        const stu = studentsList.find((s) => s.id === editBtn.dataset.editStudent);
        if (stu) openStudentModal(stu);
        return;
      }

      const deactBtn = event.target.closest('[data-deactivate-student]');
      if (deactBtn) {
        const ok = await confirmAction('Deactivate this student account?', {
          title: 'Deactivate Student',
          confirmLabel: 'Deactivate',
          danger: true,
        });
        if (!ok) return;
        deactBtn.disabled = true;
        try {
          await fetchJSON(`/api/admin/students/${encodeURIComponent(deactBtn.dataset.deactivateStudent)}`, { method: 'DELETE' });
          setMessage(studentDirectoryStatus, 'Student account deactivated.');
          await loadStudentsDirectory();
          window.dispatchEvent(new CustomEvent('campusspace:data-changed', { detail: { type: 'student' } }));
        } catch (err) {
          setMessage(studentDirectoryStatus, err.message || 'Could not deactivate student.', true);
          deactBtn.disabled = false;
        }
        return;
      }

      const restoreBtn = event.target.closest('[data-restore-student]');
      if (restoreBtn) {
        restoreBtn.disabled = true;
        try {
          await fetchJSON(`/api/admin/students/${encodeURIComponent(restoreBtn.dataset.restoreStudent)}`, {
            method: 'PUT',
            body: JSON.stringify({ active: true }),
          });
          setMessage(studentDirectoryStatus, 'Student account restored.');
          await loadStudentsDirectory();
          window.dispatchEvent(new CustomEvent('campusspace:data-changed', { detail: { type: 'student' } }));
        } catch (err) {
          setMessage(studentDirectoryStatus, err.message || 'Could not restore student.', true);
          restoreBtn.disabled = false;
        }
        return;
      }

      const revokeBtn = event.target.closest('[data-revoke-user]');
      if (revokeBtn) {
        revokeBtn.disabled = true;
        try {
          const res = await fetchJSON(`/api/admin/users/${encodeURIComponent(revokeBtn.dataset.revokeUser)}/revoke-sessions`, {
            method: 'POST',
          });
          setMessage(studentDirectoryStatus, res.message || 'Active sessions revoked.');
        } catch (err) {
          setMessage(studentDirectoryStatus, err.message || 'Could not revoke sessions.', true);
        } finally {
          revokeBtn.disabled = false;
        }
      }
    });

    function downloadCsvRows(rows, filename) {
      const csv = rows.map((r) => r.map((cell) => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      link.click();
      URL.revokeObjectURL(url);
    }

    // ---------- 2. Reports & Utilization ----------
    const reportsStatsGrid = document.getElementById('reports-stats-grid');
    const reportsBuildingChart = document.getElementById('reports-building-chart');
    const reportsHourlyChart = document.getElementById('reports-hourly-chart');
    const reportsBreakdownChart = document.getElementById('reports-breakdown-chart');
    const printReportsBtn = document.getElementById('print-reports-btn');
    const reportsTeacherBody = document.querySelector('#reports-teacher-table tbody');
    const reportsClassroomBody = document.querySelector('#reports-classroom-table tbody');
    const reportsLabBody = document.querySelector('#reports-lab-table tbody');
    const exportReportsBtn = document.getElementById('export-reports-csv');
    const refreshReportsBtn = document.getElementById('refresh-reports-btn');
    let lastReportData = null;

    function renderStackedColumnSvg(container, rows, { labelKey, series, emptyText = 'No chart data available.' }) {
      if (!container) return;
      if (!Array.isArray(rows) || !rows.length) {
        container.innerHTML = `<p class="admin-lab-muted">${escapeHtml(emptyText)}</p>`;
        return;
      }
      const width = 560;
      const height = 210;
      const padLeft = 34;
      const padRight = 14;
      const padTop = 22;
      const padBottom = 40;
      const plotW = width - padLeft - padRight;
      const plotH = height - padTop - padBottom;

      const totals = rows.map((row) => series.reduce((sum, s) => sum + Number(row[s.key] || 0), 0));
      const maxVal = Math.max(1, ...totals);
      const slotW = plotW / rows.length;
      const barW = Math.min(34, Math.max(12, slotW * 0.56));

      const barsSvg = rows.map((row, idx) => {
        const total = totals[idx];
        const x = padLeft + idx * slotW + (slotW - barW) / 2;
        let currentBottomY = padTop + plotH;
        const segments = series.map((s) => {
          const val = Number(row[s.key] || 0);
          const segH = (val / maxVal) * plotH;
          const y = currentBottomY - segH;
          currentBottomY = y;
          return segH > 0
            ? `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${segH.toFixed(1)}" rx="3" fill="${s.color}"><title>${escapeHtml(row[labelKey])}: ${s.label} = ${val}</title></rect>`
            : '';
        }).join('');

        const rawLabel = String(row[labelKey] || '');
        const shortLabel = rawLabel.length > 10 ? `${rawLabel.slice(0, 9)}…` : rawLabel;
        const labelX = padLeft + idx * slotW + slotW / 2;
        return `${segments}
          <text x="${labelX.toFixed(1)}" y="${Math.max(12, currentBottomY - 5).toFixed(1)}" text-anchor="middle" class="report-svg-value">${total}</text>
          <text x="${labelX.toFixed(1)}" y="${height - 14}" text-anchor="middle" class="report-svg-label">${escapeHtml(shortLabel)}</text>`;
      }).join('');

      const legend = series.map((s) =>
        `<span style="display:inline-flex;align-items:center;gap:5px;font-size:12px;"><span style="width:10px;height:10px;border-radius:2px;background:${s.color};display:inline-block;"></span>${escapeHtml(s.label)}</span>`
      ).join('');

      container.innerHTML = `
        <div style="display:flex;gap:14px;flex-wrap:wrap;margin-bottom:6px;">${legend}</div>
        <svg class="report-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Analytics bar chart">
          <line x1="${padLeft}" y1="${padTop + plotH}" x2="${width - padRight}" y2="${padTop + plotH}" stroke="currentColor" stroke-opacity="0.18" />
          ${barsSvg}
        </svg>`;
    }

    function renderReports(report) {
      lastReportData = report;
      if (reportsStatsGrid && report.totals) {
        const cards = [
          ['Total Bookings', report.totals.totalBookings],
          ['Classroom Reservations', report.totals.classroomReservations],
          ['Lab Bookings', report.totals.labBookings],
          ['Pending HPC Requests', report.totals.pendingHpcRequests],
          ['Scheduled Classes', report.totals.scheduledClasses],
          ['Active Maintenance', report.totals.activeMaintenance],
          ['Active Students', report.totals.activeStudents],
          ['Office Appointments', report.totals.totalAppointments],
        ];
        reportsStatsGrid.replaceChildren(...cards.map(([label, val]) => {
          const card = document.createElement('div');
          card.className = 'stat-card';
          const v = document.createElement('div');
          v.className = 'value';
          v.textContent = String(val ?? 0);
          const l = document.createElement('div');
          l.className = 'label';
          l.textContent = label;
          card.append(v, l);
          return card;
        }));
      }

      const buildingRows = (report.buildingUtilization || []).map((b) => ({
        building: b.building,
        scheduledClasses: b.scheduledClasses || 0,
        bookings: (b.reservations || 0) + (b.labBookings || 0),
      }));
      renderStackedColumnSvg(reportsBuildingChart, buildingRows, {
        labelKey: 'building',
        series: [
          { key: 'scheduledClasses', label: 'Classes', color: '#1769aa' },
          { key: 'bookings', label: 'Bookings', color: '#0d9488' },
        ],
        emptyText: 'No building activity recorded yet.',
      });

      renderStackedColumnSvg(reportsHourlyChart, report.hourlyDemand || [], {
        labelKey: 'label',
        series: [
          { key: 'scheduledClasses', label: 'Classes', color: '#2563eb' },
          { key: 'bookings', label: 'Bookings', color: '#f59e0b' },
        ],
        emptyText: 'No hourly demand data available.',
      });

      const heatmapEl = document.getElementById('reports-heatmap');
      if (heatmapEl) {
        const rows = report.buildingHourlyHeatmap || [];
        if (rows.length) {
          const hours = rows[0].hours || [];
          const maxCount = Math.max(1, ...rows.flatMap((r) => (r.hours || []).map((h) => h.count || 0)));
          const level = (c) => (c === 0 ? 0 : c / maxCount <= 0.25 ? 1 : c / maxCount <= 0.5 ? 2 : c / maxCount <= 0.75 ? 3 : 4);
          heatmapEl.innerHTML = `<table class="heatmap"><thead><tr><th>Building</th>${hours.map((h) => `<th>${escapeHtml(h.label || h.hour)}</th>`).join('')}<th>Peak</th></tr></thead><tbody>${rows.map((r) => `<tr><th>${escapeHtml(r.building)}</th>${(r.hours || []).map((h) => `<td data-level="${level(h.count || 0)}" title="${escapeHtml(r.building)} ${escapeHtml(h.hour)}: ${escapeHtml(h.count || 0)} activity">${escapeHtml(h.count || 0)}</td>`).join('')}<td>${escapeHtml(r.peakHour || '—')} (${escapeHtml(r.peakCount || 0)})</td></tr>`).join('')}</tbody></table>`;
        } else {
          heatmapEl.innerHTML = '<p class="admin-lab-muted">No building activity recorded yet.</p>';
        }
      }
      const bottlenecksEl = document.getElementById('reports-bottlenecks');
      if (bottlenecksEl) {
        const list = report.bottlenecks || [];
        bottlenecksEl.innerHTML = list.length
          ? `<p style="margin-top:10px;"><strong>Top bottlenecks:</strong> ${list.slice(0, 3).map((b) => `${escapeHtml(b.building)} peaks ${escapeHtml(b.peakHour)} (${escapeHtml(b.peakCount)} activities)`).join(' · ')}</p>`
          : '';
      }

      if (reportsBreakdownChart) {
        const items = report.bookingStatusBreakdown || [];
        const totalItems = Math.max(1, items.reduce((sum, i) => sum + Number(i.count || 0), 0));
        reportsBreakdownChart.innerHTML = items.length
          ? `<div style="display:grid;gap:10px;padding-top:4px;">${items.map((item) => {
              const pct = Math.round((Number(item.count || 0) / totalItems) * 100);
              return `<div style="display:grid;gap:4px;">
                <div style="display:flex;justify-content:space-between;font-size:12px;font-weight:700;">
                  <span>${escapeHtml(item.label)}</span>
                  <span>${escapeHtml(item.count)} (${pct}%)</span>
                </div>
                <div style="height:8px;border-radius:999px;background:rgba(148,163,184,0.22);overflow:hidden;">
                  <div style="width:${pct}%;height:100%;border-radius:999px;background:${escapeHtml(item.color || '#1769aa')};"></div>
                </div>
              </div>`;
            }).join('')}</div>`
          : '<p class="admin-lab-muted">No booking activity recorded yet.</p>';
      }

      if (reportsTeacherBody) {
        const list = report.teacherSummary || [];
        reportsTeacherBody.innerHTML = list.length
          ? list.map((t) => `<tr>
              <td>${escapeHtml(t.fullName)}</td>
              <td>${escapeHtml(t.department)}</td>
              <td>${escapeHtml(t.classCount)}</td>
              <td>${escapeHtml(t.weeklyHours)} hrs</td>
              <td>${escapeHtml((t.rooms || []).join(', ') || '—')}</td>
            </tr>`).join('')
          : '<tr><td colspan="5">No active teachers found.</td></tr>';
      }

      if (reportsClassroomBody) {
        const list = report.mostUsedClassrooms || report.classroomUtilization || [];
        reportsClassroomBody.innerHTML = list.length
          ? list.map((c) => `<tr>
              <td>${escapeHtml(c.name)}</td>
              <td>${escapeHtml(c.roomNumber || '—')}</td>
              <td>${escapeHtml(c.building || '—')}</td>
              <td>${escapeHtml(c.capacity)}</td>
              <td>${escapeHtml(c.scheduledClasses)}</td>
              <td>${escapeHtml(c.reservationCount)}</td>
              <td><strong>${escapeHtml(c.totalBookings)}</strong></td>
            </tr>`).join('')
          : '<tr><td colspan="7">No classroom data available.</td></tr>';
      }

      if (reportsLabBody) {
        const list = report.labUtilization || [];
        reportsLabBody.innerHTML = list.length
          ? list.map((l) => `<tr>
              <td>${escapeHtml(l.name)}</td>
              <td>${escapeHtml(l.category)}</td>
              <td>${escapeHtml(l.building || '—')}</td>
              <td>${escapeHtml(l.computerCount)}</td>
              <td>${escapeHtml(l.confirmedBookings)}</td>
              <td>${escapeHtml(l.pendingRequests)}</td>
            </tr>`).join('')
          : '<tr><td colspan="6">No laboratory data available.</td></tr>';
      }
    }

    async function loadReports() {
      if (!reportsStatsGrid) return;
      try {
        const report = await fetchJSON('/api/admin/reports');
        renderReports(report);
      } catch (err) {
        console.warn('Unable to load reports:', err);
      }
    }

    if (refreshReportsBtn) refreshReportsBtn.addEventListener('click', loadReports);
    document.getElementById('export-heatmap-csv')?.addEventListener('click', () => {
      if (!lastReportData) return;
      const heatmap = lastReportData.buildingHourlyHeatmap || [];
      const hours = heatmap[0]?.hours || [];
      const rows = [
        ['Building', ...hours.map((h) => h.hour), 'Peak Hour', 'Peak Count'],
        ...heatmap.map((r) => [r.building, ...(r.hours || []).map((h) => h.count), r.peakHour, r.peakCount]),
        [],
        ['Underused Classroom', 'Building', 'Total Bookings'],
        ...(lastReportData.underusedClassrooms || []).map((c) => [c.name, c.building, c.totalBookings]),
      ];
      downloadCsvRows(rows, 'campusspace-building-heatmap.csv');
    });
    if (printReportsBtn) printReportsBtn.addEventListener('click', () => window.print());
    if (exportReportsBtn) {
      exportReportsBtn.addEventListener('click', () => {
        if (!lastReportData) return;
        const rows = [
          ['Classroom', 'Room Number', 'Building', 'Capacity', 'Scheduled Classes', 'Reservations', 'Total Bookings'],
          ...(lastReportData.classroomUtilization || []).map((c) => [
            c.name, c.roomNumber, c.building, c.capacity, c.scheduledClasses, c.reservationCount, c.totalBookings,
          ]),
        ];
        downloadCsvRows(rows, 'campusspace-classroom-utilization.csv');
      });
    }

    // ---------- 3. Admin Notifications & Announcements ----------
    const announcementForm = document.getElementById('admin-announcement-form');
    const announcementListEl = document.getElementById('admin-announcements-list');
    const notificationsListEl = document.getElementById('admin-notifications-list');
    const notifBadge = document.getElementById('admin-notification-count');
    const notifStatusEl = document.getElementById('admin-notifications-status');
    const markAllAdminNotifsBtn = document.getElementById('admin-mark-all-read-btn');
    let notifFilter = 'all';
    let adminNotifications = [];

    function renderAdminNotifications() {
      if (notifBadge) {
        const unread = adminNotifications.filter((n) => !n.read).length;
        notifBadge.hidden = unread === 0;
        notifBadge.textContent = unread > 9 ? '9+' : String(unread);
      }
      if (!notificationsListEl) return;
      const visible = notifFilter === 'unread' ? adminNotifications.filter((n) => !n.read) : adminNotifications;
      notificationsListEl.innerHTML = visible.length
        ? visible.map((n) => `
            <article class="admin-maintenance-card" style="${n.read ? '' : 'border-left:4px solid #1769aa;'}">
              <div class="admin-maintenance-info">
                <strong>${escapeHtml(n.title || 'Update')}${n.read ? '' : ' · Unread'}</strong>
                <small>${escapeHtml(n.type || 'system')} · ${escapeHtml(n.createdAt ? new Date(n.createdAt).toLocaleString() : '')}</small>
                <p>${escapeHtml(n.message || '')}</p>
              </div>
              <div class="admin-maintenance-actions">
                ${n.read ? '' : `<button type="button" class="admin-small-button" data-admin-notif-read="${escapeHtml(n.id)}">Mark Read</button>`}
                <button type="button" class="admin-small-button admin-danger-button" data-admin-notif-del="${escapeHtml(n.id)}">Delete</button>
              </div>
            </article>`).join('')
        : '<p class="admin-lab-muted">No notifications match this filter.</p>';
    }

    async function loadAdminNotificationsAndAnnouncements() {
      if (!notificationsListEl && !announcementListEl) return;
      try {
        const [notifRes, annRes] = await Promise.all([
          fetchJSON('/api/admin/notifications'),
          fetchJSON('/api/admin/announcements'),
        ]);
        adminNotifications = notifRes.notifications || [];
        renderAdminNotifications();
        if (announcementListEl) {
          const items = Array.isArray(annRes) ? annRes : [];
          announcementListEl.innerHTML = items.length
            ? items.map((a) => `
                <article class="admin-maintenance-card">
                  <div class="admin-maintenance-info">
                    <strong>${escapeHtml(a.title)}</strong>
                    <small>Audience: ${escapeHtml(a.audience || 'all')} · Priority: ${escapeHtml(a.priority || 'normal')} · ${escapeHtml(a.createdAt ? new Date(a.createdAt).toLocaleString() : '')}</small>
                    <p>${escapeHtml(a.message || a.summary || '')}</p>
                  </div>
                  <div class="admin-maintenance-actions">
                    <button type="button" class="admin-small-button admin-danger-button" data-del-announcement="${escapeHtml(a.id)}">Remove</button>
                  </div>
                </article>`).join('')
            : '<p class="admin-lab-muted">No announcements published yet.</p>';
        }
      } catch (err) {
        console.warn('Unable to load notifications/announcements:', err);
      }
    }

    if (announcementForm) {
      announcementForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        const submit = announcementForm.querySelector('button[type="submit"]');
        submit.disabled = true;
        try {
          await fetchJSON('/api/admin/announcements', {
            method: 'POST',
            body: JSON.stringify(Object.fromEntries(new FormData(announcementForm))),
          });
          announcementForm.reset();
          setMessage(notifStatusEl, 'Announcement published and notifications delivered.');
          await loadAdminNotificationsAndAnnouncements();
        } catch (err) {
          setMessage(notifStatusEl, err.message || 'Could not publish announcement.', true);
        } finally {
          submit.disabled = false;
        }
      });
    }

    if (announcementListEl) {
      announcementListEl.addEventListener('click', async (event) => {
        const btn = event.target.closest('[data-del-announcement]');
        if (!btn) return;
        btn.disabled = true;
        try {
          await fetchJSON(`/api/admin/announcements/${encodeURIComponent(btn.dataset.delAnnouncement)}`, { method: 'DELETE' });
          setMessage(notifStatusEl, 'Announcement removed.');
          await loadAdminNotificationsAndAnnouncements();
        } catch (err) {
          setMessage(notifStatusEl, err.message || 'Could not remove announcement.', true);
          btn.disabled = false;
        }
      });
    }

    document.querySelectorAll('[data-admin-notif-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('[data-admin-notif-filter]').forEach((b) => b.classList.remove('is-active'));
        btn.classList.add('is-active');
        notifFilter = btn.dataset.adminNotifFilter;
        renderAdminNotifications();
      });
    });

    if (markAllAdminNotifsBtn) {
      markAllAdminNotifsBtn.addEventListener('click', async () => {
        try {
          await fetchJSON('/api/admin/notifications/read-all', { method: 'PATCH' });
          adminNotifications.forEach((n) => { n.read = true; });
          renderAdminNotifications();
          setMessage(notifStatusEl, 'All notifications marked as read.');
        } catch (err) {
          setMessage(notifStatusEl, err.message || 'Could not update notifications.', true);
        }
      });
    }

    if (notificationsListEl) {
      notificationsListEl.addEventListener('click', async (event) => {
        const readBtn = event.target.closest('[data-admin-notif-read]');
        const delBtn = event.target.closest('[data-admin-notif-del]');
        if (readBtn) {
          try {
            await fetchJSON(`/api/admin/notifications/${encodeURIComponent(readBtn.dataset.adminNotifRead)}`, {
              method: 'PATCH',
              body: JSON.stringify({ read: true }),
            });
            const found = adminNotifications.find((n) => n.id === readBtn.dataset.adminNotifRead);
            if (found) found.read = true;
            renderAdminNotifications();
          } catch (err) {
            setMessage(notifStatusEl, err.message || 'Could not update notification.', true);
          }
          return;
        }
        if (delBtn) {
          try {
            await fetchJSON(`/api/admin/notifications/${encodeURIComponent(delBtn.dataset.adminNotifDel)}`, { method: 'DELETE' });
            adminNotifications = adminNotifications.filter((n) => n.id !== delBtn.dataset.adminNotifDel);
            renderAdminNotifications();
          } catch (err) {
            setMessage(notifStatusEl, err.message || 'Could not delete notification.', true);
          }
        }
      });
    }

    // ---------- 4. Settings & Environment Diagnostics ----------
    const settingsForm = document.getElementById('admin-settings-form');
    const settingsStatus = document.getElementById('admin-settings-status');
    const diagnosticsEl = document.getElementById('admin-diagnostics');
    const adminPasswordForm = document.getElementById('admin-password-form');
    const adminPasswordStatus = document.getElementById('admin-password-status');

    async function loadSettings() {
      if (!settingsForm) return;
      try {
        const res = await fetchJSON('/api/admin/settings');
        const s = res.settings || {};
        settingsForm.elements.campusName.value = s.campusName || 'MITS Gwalior CampusSpace';
        settingsForm.elements.startTime.value = s.operatingHours?.startTime || '08:00';
        settingsForm.elements.endTime.value = s.operatingHours?.endTime || '20:00';
        settingsForm.elements.enforceOperatingHours.checked = Boolean(s.operatingHours?.enforceOperatingHours);
        settingsForm.elements.allowStudentClassrooms.checked = s.reservations?.allowStudentClassrooms !== false;
        settingsForm.elements.allowStudentLabs.checked = s.reservations?.allowStudentLabs !== false;
        settingsForm.elements.enforceBookingQuota.checked = Boolean(s.reservations?.enforceBookingQuota);
        settingsForm.elements.maxActiveBookingsPerStudent.value = s.reservations?.maxActiveBookingsPerStudent || 5;
        if (settingsForm.elements.autoReleaseNoShows) {
          settingsForm.elements.autoReleaseNoShows.checked = Boolean(s.reservations?.autoReleaseNoShows);
        }
        if (settingsForm.elements.noShowGraceMinutes) {
          settingsForm.elements.noShowGraceMinutes.value = s.reservations?.noShowGraceMinutes || 15;
        }
        if (settingsForm.elements.requirePhysicalQrToken) {
          settingsForm.elements.requirePhysicalQrToken.checked = Boolean(s.reservations?.requirePhysicalQrToken);
        }

        const storageWarningEl = document.getElementById('admin-storage-health-banner');
        if (storageWarningEl && res.diagnostics) {
          const st = res.diagnostics.storage;
          const isRemoteHost = !['localhost', '127.0.0.1'].includes(window.location.hostname);
          const warnings = [];
          if (st && !st.persistent) {
            warnings.push(`
              <div class="storage-warning-banner" role="alert">
                <div>
                  <strong>⚠ Ephemeral Storage Active (${escapeHtml(st.label || st.mode)})</strong>
                  <div>Bind a Cloudflare D1 database (<code>DB</code>) in <code>wrangler.jsonc</code> or configure <code>CLOUDFLARE_ACCOUNT_ID</code>, <code>CLOUDFLARE_D1_DATABASE_ID</code>, and <code>CLOUDFLARE_API_TOKEN</code>, then redeploy.</div>
                </div>
                <button type="button" class="action-btn" data-jump-settings-btn>View Setup Diagnostics</button>
              </div>`);
          }
          if (res.diagnostics.usingDefaultJwtSecret && isRemoteHost) {
            warnings.push(`
              <div class="storage-warning-banner" role="alert">
                <div>
                  <strong>⚠ Default JWT Secret Active</strong>
                  <div>Set a strong 32+ character <code>JWT_SECRET</code> in Vercel Production variables, then redeploy to protect admin and student sessions.</div>
                </div>
                <button type="button" class="action-btn" data-jump-settings-btn>View Diagnostics</button>
              </div>`);
          }
          storageWarningEl.innerHTML = warnings.join('');
          storageWarningEl.querySelectorAll('[data-jump-settings-btn]').forEach((btn) => {
            btn.addEventListener('click', () => {
              document.querySelector('.nav-link[data-section="settings"]')?.click();
            });
          });
        }

        if (diagnosticsEl && res.diagnostics) {
          const d = res.diagnostics;
          diagnosticsEl.innerHTML = `
            <div class="admin-maintenance-card">
              <div class="admin-maintenance-info">
                <strong>Database Storage: ${escapeHtml(d.storage?.label || d.storage?.mode || 'Local JSON')}</strong>
                <small>Persistent across restarts: ${d.storage?.persistent ? 'Yes' : 'No — bind D1 (DB) in wrangler.jsonc or set CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_D1_DATABASE_ID & CLOUDFLARE_API_TOKEN'}</small>
              </div>
              <span class="status-badge ${d.storage?.persistent ? 'status-active' : 'status-scheduled'}">${d.storage?.persistent ? 'Persistent' : 'Ephemeral'}</span>
            </div>
            <div class="admin-maintenance-card">
              <div class="admin-maintenance-info">
                <strong>Email Delivery (SMTP): ${d.smtpConfigured ? 'Configured' : 'Not configured'}</strong>
                <small>${d.smtpConfigured ? 'Password reset codes and campus email alerts can be delivered.' : 'Set SMTP_HOST/SMTP_USER/SMTP_PASS in environment variables to send password reset &amp; alert emails.'}</small>
              </div>
              <span class="status-badge ${d.smtpConfigured ? 'status-active' : 'status-scheduled'}">${d.smtpConfigured ? 'Ready' : 'Setup Needed'}</span>
            </div>
            <div class="admin-maintenance-card">
              <div class="admin-maintenance-info">
                <strong>JWT Secret: ${d.usingDefaultJwtSecret ? 'Development Default Active' : 'Custom Secret Configured'}</strong>
                <small>${d.usingDefaultJwtSecret ? 'Set a strong random JWT_SECRET before public production use.' : 'Session signing secret is configured via environment.'}</small>
              </div>
              <span class="status-badge ${d.usingDefaultJwtSecret ? 'status-cancelled' : 'status-active'}">${d.usingDefaultJwtSecret ? 'Action Recommended' : 'Secure'}</span>
            </div>
            <div class="admin-maintenance-card">
              <div class="admin-maintenance-info">
                <strong>Automated No-Show Sweep Cron: ${d.cronConfigured ? 'Authorized' : 'CRON_SECRET Unset'}</strong>
                <small>${d.cronConfigured ? 'Vercel scheduled no-show release endpoint is protected by CRON_SECRET.' : 'Set CRON_SECRET (16+ chars) to enable scheduled /api/cron/no-shows-sweep.'}</small>
              </div>
              <span class="status-badge ${d.cronConfigured ? 'status-active' : 'status-scheduled'}">${d.cronConfigured ? 'Protected' : 'Optional Setup'}</span>
            </div>`;
        }
      } catch (err) {
        console.warn('Unable to load settings:', err);
      }
    }

    if (settingsForm) {
      settingsForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        const submit = settingsForm.querySelector('button[type="submit"]');
        submit.disabled = true;
        try {
          await fetchJSON('/api/admin/settings', {
            method: 'PUT',
            body: JSON.stringify({
              campusName: settingsForm.elements.campusName.value.trim(),
              operatingHours: {
                startTime: settingsForm.elements.startTime.value,
                endTime: settingsForm.elements.endTime.value,
                enforceOperatingHours: settingsForm.elements.enforceOperatingHours.checked,
              },
              reservations: {
                allowStudentClassrooms: settingsForm.elements.allowStudentClassrooms.checked,
                allowStudentLabs: settingsForm.elements.allowStudentLabs.checked,
                enforceBookingQuota: settingsForm.elements.enforceBookingQuota.checked,
                maxActiveBookingsPerStudent: Number(settingsForm.elements.maxActiveBookingsPerStudent.value),
                autoReleaseNoShows: Boolean(settingsForm.elements.autoReleaseNoShows?.checked),
                noShowGraceMinutes: Number(settingsForm.elements.noShowGraceMinutes?.value || 15),
                requirePhysicalQrToken: Boolean(settingsForm.elements.requirePhysicalQrToken?.checked),
              },
            }),
          });
          setMessage(settingsStatus, 'Campus settings and policies saved.');
        } catch (err) {
          setMessage(settingsStatus, err.message || 'Could not save settings.', true);
        } finally {
          submit.disabled = false;
        }
      });
    }

    if (adminPasswordForm) {
      adminPasswordForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        const submit = adminPasswordForm.querySelector('button[type="submit"]');
        submit.disabled = true;
        try {
          await fetchJSON('/api/auth/change-password', {
            method: 'POST',
            body: JSON.stringify(Object.fromEntries(new FormData(adminPasswordForm))),
          });
          adminPasswordForm.reset();
          setMessage(adminPasswordStatus, 'Admin password updated.');
        } catch (err) {
          setMessage(adminPasswordStatus, err.message || 'Could not update password.', true);
        } finally {
          submit.disabled = false;
        }
      });
    }

    document.getElementById('admin-logout-all-btn')?.addEventListener('click', async () => {
      const ok = await confirmAction('Sign out all browsers and devices for your admin account?', {
        title: 'Revoke All Sessions',
        confirmLabel: 'Sign Out All',
        danger: true,
      });
      if (!ok) return;
      try {
        window.CampusLive?.disconnect();
        await fetchJSON('/api/auth/logout-all', { method: 'POST' });
        window.location.assign('login.html');
      } catch (err) {
        setMessage(adminPasswordStatus, err.message || 'Could not sign out sessions.', true);
      }
    });

    document.getElementById('admin-enable-push-btn')?.addEventListener('click', async () => {
      const res = await window.CampusLive?.enableBrowserNotifications();
      setMessage(adminPasswordStatus, res?.granted ? 'Desktop alerts enabled!' : `Notification permission: ${res?.status || 'unavailable'}`, !res?.granted);
    });

    // Database JSON Backup Export & Restore
    const backupExportBtn = document.getElementById('admin-backup-export-btn');
    const backupRestoreInput = document.getElementById('admin-backup-restore-input');
    const backupRestoreBtn = document.getElementById('admin-backup-restore-btn');
    const backupStatusEl = document.getElementById('admin-backup-status');

    backupExportBtn?.addEventListener('click', async () => {
      backupExportBtn.disabled = true;
      try {
        const snapshot = await fetchJSON('/api/admin/backup/export');
        const json = JSON.stringify(snapshot, null, 2);
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `campusspace-backup-${new Date().toISOString().slice(0, 10)}.json`;
        link.click();
        URL.revokeObjectURL(url);
        setMessage(backupStatusEl, 'Full database JSON backup downloaded.');
      } catch (err) {
        setMessage(backupStatusEl, err.message || 'Could not export backup.', true);
      } finally {
        backupExportBtn.disabled = false;
      }
    });

    backupRestoreBtn?.addEventListener('click', async () => {
      const file = backupRestoreInput?.files?.[0];
      if (!file) {
        setMessage(backupStatusEl, 'Select a saved CampusSpace backup .json file first.', true);
        return;
      }
      const ok = await confirmAction(`Restore database collections from "${file.name}"? Existing data in included collections will be replaced.`, {
        title: 'Restore Database Backup',
        confirmLabel: 'Restore Backup',
        danger: true,
      });
      if (!ok) return;
      backupRestoreBtn.disabled = true;
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        const collections = parsed?.collections && typeof parsed.collections === 'object' ? parsed.collections : parsed;
        const res = await fetchJSON('/api/admin/backup/restore', {
          method: 'POST',
          body: JSON.stringify({ collections }),
        });
        setMessage(backupStatusEl, res.message || 'Backup restored cleanly.');
        window.dispatchEvent(new CustomEvent('campusspace:data-changed', { detail: { type: 'backup' } }));
      } catch (err) {
        setMessage(backupStatusEl, err.message || 'Could not restore JSON backup.', true);
      } finally {
        backupRestoreBtn.disabled = false;
      }
    });

    // ---------- 5. Shared Parameterized Bulk CSV Import (Timetable, Teachers, Students) ----------
    const timetableImportBtn = document.getElementById('timetable-import-btn');
    const teacherImportBtn = document.getElementById('teacher-import-btn');
    const studentImportBtn = document.getElementById('student-import-btn');
    const importModal = document.getElementById('timetable-import-modal');
    const importTitleEl = document.getElementById('timetable-import-title');
    const importHintEl = document.getElementById('timetable-import-hint');
    const importCloseBtn = document.getElementById('timetable-import-close');
    const importFile = document.getElementById('timetable-csv-file');
    const importTextarea = document.getElementById('timetable-csv-text');
    const importPreviewBtn = document.getElementById('timetable-import-preview-btn');
    const importCommitBtn = document.getElementById('timetable-import-commit-btn');
    const sampleCsvBtn = document.getElementById('timetable-sample-csv-btn');
    const importSummaryEl = document.getElementById('timetable-import-summary');
    const importResultsEl = document.getElementById('timetable-import-results');

    const CSV_IMPORT_CONFIGS = {
      timetable: {
        title: 'Bulk Import Timetable CSV',
        hint: 'Columns: teacherEmail,subjectName,subjectCode,department,classOrSemester,section,day,startTime,endTime,building,floor,roomNumber. Preview checks teacher and classroom conflicts.',
        placeholder: 'teacherEmail,subjectName,subjectCode,department,classOrSemester,section,day,startTime,endTime,building,floor,roomNumber',
        endpoint: '/api/admin/timetable/import',
        sampleName: 'timetable-sample.csv',
        sampleRows: [
          'teacherEmail,subjectName,subjectCode,department,classOrSemester,section,day,startTime,endTime,building,floor,roomNumber',
          'teacher@college.edu,Data Structures,CS201,Computer Science,Semester 3,A,Monday,09:00,10:00,Main Building,1,J107',
        ].join('\n'),
        eventType: 'timetable',
        entityLabel: 'timetable entry(ies)',
      },
      teachers: {
        title: 'Bulk Import Teachers CSV',
        hint: 'Columns: fullName,email,department,employeeId,designation,phone,subjectsTaught,officeLocation,password (use ; between subjects).',
        placeholder: 'fullName,email,department,employeeId,designation,phone,subjectsTaught,officeLocation,password',
        endpoint: '/api/admin/teachers/import',
        sampleName: 'teachers-sample.csv',
        sampleRows: [
          'fullName,email,department,employeeId,designation,phone,subjectsTaught,officeLocation,password',
          'Dr. Ananya Sharma,ananya@mitsgwalior.in,Computer Science,FAC101,Associate Professor,9876543210,Algorithms;Data Structures,Cabin 204,Teacher@123',
        ].join('\n'),
        eventType: 'teacher',
        entityLabel: 'teacher account(s)',
      },
      students: {
        title: 'Bulk Import Students CSV',
        hint: 'Columns: fullName,email,studentId,department,program,semester,section,phone,password.',
        placeholder: 'fullName,email,studentId,department,program,semester,section,phone,password',
        endpoint: '/api/admin/students/import',
        sampleName: 'students-sample.csv',
        sampleRows: [
          'fullName,email,studentId,department,program,semester,section,phone,password',
          'Rohan Verma,rohan.verma@campusspace.local,0901CS231001,Computer Science,B.Tech,5th Semester,A,9893001122,Student@123',
        ].join('\n'),
        eventType: 'student',
        entityLabel: 'student account(s)',
      },
    };

    let activeImportKind = 'timetable';

    function openImportModal(kind = 'timetable') {
      if (!importModal) return;
      activeImportKind = CSV_IMPORT_CONFIGS[kind] ? kind : 'timetable';
      const cfg = CSV_IMPORT_CONFIGS[activeImportKind];
      if (importTitleEl) importTitleEl.textContent = cfg.title;
      if (importHintEl) importHintEl.textContent = cfg.hint;
      if (importTextarea) {
        importTextarea.placeholder = cfg.placeholder;
        importTextarea.value = '';
      }
      if (importFile) importFile.value = '';
      if (importSummaryEl) importSummaryEl.textContent = '';
      if (importResultsEl) importResultsEl.innerHTML = '';
      if (importCommitBtn) importCommitBtn.disabled = true;
      importModal.style.display = 'flex';
      importModal.setAttribute('aria-hidden', 'false');
    }

    function closeImportModal() {
      if (!importModal) return;
      importModal.style.display = 'none';
      importModal.setAttribute('aria-hidden', 'true');
    }

    if (importModal) {
      timetableImportBtn?.addEventListener('click', () => openImportModal('timetable'));
      teacherImportBtn?.addEventListener('click', () => openImportModal('teachers'));
      studentImportBtn?.addEventListener('click', () => openImportModal('students'));
      if (importCloseBtn) importCloseBtn.addEventListener('click', closeImportModal);
      importModal.addEventListener('click', (event) => {
        if (event.target === importModal) closeImportModal();
      });
    }

    if (importFile && importTextarea) {
      importFile.addEventListener('change', async () => {
        const file = importFile.files?.[0];
        if (!file) return;
        importTextarea.value = await file.text();
      });
    }

    if (sampleCsvBtn) {
      sampleCsvBtn.addEventListener('click', () => {
        const cfg = CSV_IMPORT_CONFIGS[activeImportKind];
        const blob = new Blob([cfg.sampleRows], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = cfg.sampleName;
        link.click();
        URL.revokeObjectURL(url);
      });
    }

    async function runCsvImport(dryRun) {
      const cfg = CSV_IMPORT_CONFIGS[activeImportKind];
      const csvText = String(importTextarea?.value || '').trim();
      if (!csvText) {
        setMessage(importSummaryEl, 'Paste CSV text or select a CSV file first.', true);
        return;
      }
      if (importPreviewBtn) importPreviewBtn.disabled = true;
      if (importCommitBtn) importCommitBtn.disabled = true;
      try {
        const res = await fetchJSON(cfg.endpoint, {
          method: 'POST',
          body: JSON.stringify({ csvText, dryRun }),
        });
        if (dryRun) {
          setMessage(
            importSummaryEl,
            `Checked ${res.totalRows} row(s): ${res.validCount} valid, ${res.conflictCount} conflict(s), ${res.errorCount} error(s).`,
            res.validCount === 0
          );
          if (importCommitBtn) importCommitBtn.disabled = res.validCount === 0;
        } else {
          setMessage(
            importSummaryEl,
            `Imported ${res.importedCount} ${cfg.entityLabel}. (${res.conflictCount} conflicts, ${res.errorCount} errors skipped.)`
          );
          if (activeImportKind === 'students') await loadStudentsDirectory();
          if (activeImportKind === 'teachers') document.getElementById('search-btn')?.click();
          window.dispatchEvent(new CustomEvent('campusspace:data-changed', { detail: { type: cfg.eventType } }));
        }
        if (importResultsEl) {
          importResultsEl.innerHTML = (res.results || []).map((r) => `
            <div class="admin-maintenance-card" style="padding:8px 10px;">
              <div class="admin-maintenance-info">
                <strong>Row ${r.rowNumber}: ${escapeHtml(r.status.toUpperCase())}</strong>
                <small>${escapeHtml(r.message)}</small>
              </div>
            </div>`).join('');
        }
      } catch (err) {
        setMessage(importSummaryEl, err.message || 'CSV import failed.', true);
      } finally {
        if (importPreviewBtn) importPreviewBtn.disabled = false;
      }
    }

    if (importPreviewBtn) importPreviewBtn.addEventListener('click', () => runCsvImport(true));
    if (importCommitBtn) importCommitBtn.addEventListener('click', () => runCsvImport(false));

    // ---------- 6. Operations: Events, Holidays/Blackouts, No-Show Sweep & Issue Tickets ----------
    const opsStatusEl = document.getElementById('admin-ops-status');
    const blackoutForm = document.getElementById('admin-blackout-form');
    const blackoutsListEl = document.getElementById('admin-blackouts-list');
    const overrideForm = document.getElementById('admin-override-form');
    const overrideRoomSelect = document.getElementById('admin-override-classroom');
    const overridesListEl = document.getElementById('admin-overrides-list');
    const eventsListEl = document.getElementById('admin-events-list');
    const issuesListEl = document.getElementById('admin-issues-list');
    const issueFilterEl = document.getElementById('issue-status-filter');
    const noShowSweepBtn = document.getElementById('admin-run-noshow-btn');

    async function loadOperationsData() {
      if (!blackoutsListEl && !eventsListEl && !issuesListEl && !overridesListEl) return;
      try {
        const issQuery = issueFilterEl?.value ? `?status=${encodeURIComponent(issueFilterEl.value)}` : '';
        const [blkRes, evtRes, issRes, ovrRes, roomsRes] = await Promise.all([
          fetchJSON('/api/blackouts'),
          fetchJSON('/api/event-requests'),
          fetchJSON(`/api/admin/issues${issQuery}`),
          fetchJSON('/api/admin/timetable-overrides').catch(() => ({ overrides: [] })),
          overrideRoomSelect ? fetchJSON('/api/admin/classrooms').catch(() => []) : Promise.resolve([]),
        ]);

        if (overrideRoomSelect && Array.isArray(roomsRes) && roomsRes.length) {
          const prevVal = overrideRoomSelect.value;
          const activeRooms = roomsRes.filter((r) => r && r.active !== false);
          overrideRoomSelect.innerHTML = `<option value="">-- Select classroom --</option>${activeRooms.map((r) => `<option value="${escapeHtml(r.id)}">${escapeHtml(r.name || r.roomNumber)} (${escapeHtml(r.building || '')})</option>`).join('')}`;
          if (prevVal) overrideRoomSelect.value = prevVal;
        }

        if (overridesListEl) {
          const overrides = ovrRes.overrides || [];
          overridesListEl.innerHTML = overrides.length
            ? overrides.map((o) => `
                <article class="admin-maintenance-card">
                  <div class="admin-maintenance-info">
                    <strong>${escapeHtml(o.title)} (${escapeHtml(o.mode)})</strong>
                    <small>${escapeHtml(o.startDate)}${o.endDate && o.endDate !== o.startDate ? `..${escapeHtml(o.endDate)}` : ''} · ${escapeHtml(o.startTime)}–${escapeHtml(o.endTime)}${o.classroomNumber ? ` · ${escapeHtml(o.classroomNumber)} (${escapeHtml(o.building || '')})` : ''}</small>
                    ${o.note ? `<p>${escapeHtml(o.note)}</p>` : ''}
                  </div>
                  <div class="admin-maintenance-actions">
                    <button type="button" class="admin-small-button admin-danger-button" data-del-override="${escapeHtml(o.id)}">Remove</button>
                  </div>
                </article>`).join('')
            : '<p class="admin-lab-muted">No temporary timetable overrides active.</p>';
        }

        if (blackoutsListEl) {
          const blackouts = blkRes.blackouts || [];
          blackoutsListEl.innerHTML = blackouts.length
            ? blackouts.map((b) => `
                <article class="admin-maintenance-card">
                  <div class="admin-maintenance-info">
                    <strong>${escapeHtml(b.title)} (${escapeHtml(b.kind || 'holiday')})</strong>
                    <small>${escapeHtml(b.startDate)} to ${escapeHtml(b.endDate)} · ${b.blockStudentBookings ? 'Bookings Blocked' : 'Bookings Allowed'} · ${b.pauseRegularClasses ? 'Classes Paused' : 'Classes Active'}</small>
                  </div>
                  <div class="admin-maintenance-actions">
                    <button type="button" class="admin-small-button admin-danger-button" data-del-blackout="${escapeHtml(b.id)}">Remove</button>
                  </div>
                </article>`).join('')
            : '<p class="admin-lab-muted">No active holiday or exam blackout dates configured.</p>';
        }

        if (eventsListEl) {
          const events = evtRes.events || [];
          eventsListEl.innerHTML = events.length
            ? events.map((e) => {
                const st = String(e.status || 'pending').toLowerCase();
                return `<article class="admin-maintenance-card">
                  <div class="admin-maintenance-info">
                    <strong>${escapeHtml(e.title)} · ${escapeHtml((e.roomNames || []).join(', '))}</strong>
                    <small>${escapeHtml(e.requesterEmail)} · ${escapeHtml(e.startDate)}${e.endDate !== e.startDate ? `..${escapeHtml(e.endDate)}` : ''} (${escapeHtml(e.startTime)}–${escapeHtml(e.endTime)}) · ${escapeHtml(st)}</small>
                    <p>${escapeHtml(e.purpose || '')}</p>
                  </div>
                  <div class="admin-maintenance-actions">
                    ${st === 'pending' ? `
                      <button type="button" class="admin-small-button" data-event-decision="approved:${escapeHtml(e.id)}">Approve</button>
                      <button type="button" class="admin-small-button admin-danger-button" data-event-decision="rejected:${escapeHtml(e.id)}">Decline</button>
                    ` : ''}
                  </div>
                </article>`;
              }).join('')
            : '<p class="admin-lab-muted">No seminar or event booking requests.</p>';
        }

        if (issuesListEl) {
          const issues = issRes.issues || [];
          issuesListEl.innerHTML = issues.length
            ? issues.map((iss) => `
                <article class="admin-maintenance-card">
                  <div class="admin-maintenance-info">
                    <strong>[${escapeHtml(String(iss.severity || 'medium').toUpperCase())}] ${escapeHtml(iss.title)} (${escapeHtml(iss.status || 'open')})</strong>
                    <small>${escapeHtml([iss.resourceName || 'General', iss.reporterEmail, iss.createdAt ? new Date(iss.createdAt).toLocaleString() : ''].filter(Boolean).join(' · '))}</small>
                    <p>${escapeHtml(iss.description || '')}</p>
                  </div>
                  <div class="admin-maintenance-actions">
                    ${iss.status === 'open' ? `<button type="button" class="admin-small-button" data-issue-status="in_progress:${escapeHtml(iss.id)}">In Progress</button>` : ''}
                    ${iss.status !== 'resolved' ? `<button type="button" class="admin-small-button" data-issue-status="resolved:${escapeHtml(iss.id)}">Resolve</button>` : ''}
                    ${iss.resourceId && !iss.maintenanceId ? `<button type="button" class="admin-small-button" data-issue-maint="${escapeHtml(iss.id)}">Schedule Maint</button>` : ''}
                  </div>
                </article>`).join('')
            : '<p class="admin-lab-muted">No facility issue tickets matching this filter.</p>';
        }
      } catch (err) {
        console.warn('Unable to load operations data:', err);
      }
    }

    blackoutForm?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const submit = blackoutForm.querySelector('button[type="submit"]');
      submit.disabled = true;
      try {
        await fetchJSON('/api/admin/blackouts', {
          method: 'POST',
          body: JSON.stringify({
            title: blackoutForm.elements.title.value.trim(),
            kind: blackoutForm.elements.kind.value,
            startDate: blackoutForm.elements.startDate.value,
            endDate: blackoutForm.elements.endDate.value,
            blockStudentBookings: blackoutForm.elements.blockStudentBookings.checked,
            pauseRegularClasses: blackoutForm.elements.pauseRegularClasses.checked,
          }),
        });
        blackoutForm.reset();
        setMessage(opsStatusEl, 'Blackout period added.');
        await loadOperationsData();
      } catch (err) {
        setMessage(opsStatusEl, err.message || 'Could not add blackout.', true);
      } finally {
        submit.disabled = false;
      }
    });

    const buildingModeForm = document.getElementById('admin-building-mode-form');
    buildingModeForm?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const submit = buildingModeForm.querySelector('button[type="submit"]');
      submit.disabled = true;
      try {
        const result = await fetchJSON('/api/admin/building-modes', {
          method: 'POST',
          body: JSON.stringify({
            building: buildingModeForm.elements.building.value.trim(),
            mode: buildingModeForm.elements.mode.value,
            startDate: buildingModeForm.elements.startDate.value,
            endDate: buildingModeForm.elements.endDate.value,
            title: buildingModeForm.elements.title.value.trim(),
          }),
        });
        setMessage(opsStatusEl, `Building mode enabled for ${result.blackout?.building || ''}. Notified ${result.notifiedCount || 0} affected booking(s); notice is live on the kiosk board.`);
        buildingModeForm.reset();
        await loadOperationsData();
      } catch (err) {
        setMessage(opsStatusEl, err.message || 'Could not enable building mode.', true);
      } finally {
        submit.disabled = false;
      }
    });

    overrideForm?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const submit = overrideForm.querySelector('button[type="submit"]');
      submit.disabled = true;
      try {
        await fetchJSON('/api/admin/timetable-overrides', {
          method: 'POST',
          body: JSON.stringify({
            title: overrideForm.elements.title.value.trim(),
            mode: overrideForm.elements.mode.value,
            classroomId: overrideForm.elements.classroomId.value,
            startDate: overrideForm.elements.startDate.value,
            endDate: overrideForm.elements.endDate.value,
            startTime: overrideForm.elements.startTime.value,
            endTime: overrideForm.elements.endTime.value,
            note: overrideForm.elements.note?.value.trim() || '',
          }),
        });
        overrideForm.reset();
        setMessage(opsStatusEl, 'Timetable override saved.');
        await loadOperationsData();
      } catch (err) {
        setMessage(opsStatusEl, err.message || 'Could not save timetable override.', true);
      } finally {
        submit.disabled = false;
      }
    });

    noShowSweepBtn?.addEventListener('click', async () => {
      noShowSweepBtn.disabled = true;
      try {
        const res = await fetchJSON('/api/admin/no-shows/sweep', {
          method: 'POST',
          body: JSON.stringify({ force: true }),
        });
        setMessage(opsStatusEl, `No-show sweep complete: ${res.releasedCount || 0} reservation(s) released.`);
      } catch (err) {
        setMessage(opsStatusEl, err.message || 'No-show sweep failed.', true);
      } finally {
        noShowSweepBtn.disabled = false;
      }
    });

    issueFilterEl?.addEventListener('change', loadOperationsData);

    document.getElementById('operations-section')?.addEventListener('click', async (event) => {
      const delOverride = event.target.closest('[data-del-override]');
      if (delOverride) {
        delOverride.disabled = true;
        try {
          await fetchJSON(`/api/admin/timetable-overrides/${encodeURIComponent(delOverride.dataset.delOverride)}`, { method: 'DELETE' });
          setMessage(opsStatusEl, 'Timetable override removed.');
          await loadOperationsData();
        } catch (err) {
          setMessage(opsStatusEl, err.message || 'Could not remove override.', true);
          delOverride.disabled = false;
        }
        return;
      }

      const delBlackout = event.target.closest('[data-del-blackout]');
      if (delBlackout) {
        delBlackout.disabled = true;
        try {
          await fetchJSON(`/api/admin/blackouts/${encodeURIComponent(delBlackout.dataset.delBlackout)}`, { method: 'DELETE' });
          setMessage(opsStatusEl, 'Blackout period removed.');
          await loadOperationsData();
        } catch (err) {
          setMessage(opsStatusEl, err.message || 'Could not remove blackout.', true);
          delBlackout.disabled = false;
        }
        return;
      }

      const evtDecisionBtn = event.target.closest('[data-event-decision]');
      if (evtDecisionBtn) {
        const [decision, id] = evtDecisionBtn.dataset.eventDecision.split(':');
        const note = decision === 'rejected' ? (window.prompt('Optional decline reason:') || '') : '';
        evtDecisionBtn.disabled = true;
        try {
          await fetchJSON(`/api/admin/event-requests/${encodeURIComponent(id)}/decision`, {
            method: 'POST',
            body: JSON.stringify({ decision, note }),
          });
          setMessage(opsStatusEl, `Event request ${decision}.`);
          await loadOperationsData();
        } catch (err) {
          setMessage(opsStatusEl, err.message || `Could not mark event ${decision}.`, true);
          evtDecisionBtn.disabled = false;
        }
        return;
      }

      const issStatusBtn = event.target.closest('[data-issue-status]');
      if (issStatusBtn) {
        const [status, id] = issStatusBtn.dataset.issueStatus.split(':');
        issStatusBtn.disabled = true;
        try {
          await fetchJSON(`/api/admin/issues/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ status }),
          });
          setMessage(opsStatusEl, `Issue updated to ${status}.`);
          await loadOperationsData();
        } catch (err) {
          setMessage(opsStatusEl, err.message || 'Could not update issue.', true);
          issStatusBtn.disabled = false;
        }
        return;
      }

      const issMaintBtn = event.target.closest('[data-issue-maint]');
      if (issMaintBtn) {
        const date = window.prompt('Maintenance date (YYYY-MM-DD):', new Date().toISOString().slice(0, 10));
        if (!date) return;
        const startTime = window.prompt('Start time (HH:MM):', '17:00');
        const endTime = window.prompt('End time (HH:MM):', '18:00');
        if (!startTime || !endTime) return;
        issMaintBtn.disabled = true;
        try {
          await fetchJSON(`/api/admin/issues/${encodeURIComponent(issMaintBtn.dataset.issueMaint)}`, {
            method: 'PATCH',
            body: JSON.stringify({
              status: 'in_progress',
              createMaintenance: true,
              date,
              startTime,
              endTime,
            }),
          });
          setMessage(opsStatusEl, 'Maintenance window scheduled from issue ticket.');
          await loadOperationsData();
        } catch (err) {
          setMessage(opsStatusEl, err.message || 'Could not schedule maintenance from ticket.', true);
          issMaintBtn.disabled = false;
        }
      }
    });

    // ---------- 7. Security Audit Logs ----------
    const auditTableBody = document.querySelector('#admin-audit-table tbody');
    const auditSearchInput = document.getElementById('audit-search-input');
    const auditRefreshBtn = document.getElementById('audit-refresh-btn');
    const auditExportBtn = document.getElementById('audit-export-csv');
    let cachedAuditLogs = [];

    async function loadAuditLogs() {
      if (!auditTableBody) return;
      try {
        const q = auditSearchInput?.value?.trim();
        const res = await fetchJSON(`/api/admin/audit-logs${q ? `?search=${encodeURIComponent(q)}` : ''}`);
        cachedAuditLogs = res.logs || [];
        auditTableBody.innerHTML = cachedAuditLogs.length
          ? cachedAuditLogs.map((log) => `<tr>
              <td>${escapeHtml(log.createdAt ? new Date(log.createdAt).toLocaleString() : '')}</td>
              <td>${escapeHtml(log.actorEmail || 'system')}</td>
              <td>${escapeHtml(log.actorRole || '')}</td>
              <td><code>${escapeHtml(log.action || '')}</code></td>
              <td>${escapeHtml(log.summary || '')}</td>
            </tr>`).join('')
          : '<tr><td colspan="5">No matching audit events recorded yet.</td></tr>';
      } catch (err) {
        console.warn('Unable to load audit logs:', err);
      }
    }

    auditRefreshBtn?.addEventListener('click', loadAuditLogs);
    auditSearchInput?.addEventListener('input', loadAuditLogs);
    auditExportBtn?.addEventListener('click', () => {
      const rows = [
        ['Timestamp', 'Actor', 'Role', 'Action', 'Summary'],
        ...cachedAuditLogs.map((l) => [l.createdAt, l.actorEmail, l.actorRole, l.action, l.summary]),
      ];
      downloadCsvRows(rows, 'campusspace-audit-logs.csv');
    });

    const feedbackInboxRoot = document.getElementById('admin-feedback-inbox-root');
    const feedbackRefreshBtn = document.getElementById('admin-feedback-refresh-btn');

    async function loadAdminFeedbackInbox() {
      if (!feedbackInboxRoot) return;
      try {
        const res = await fetchJSON('/api/admin/feedback');
        const items = res.feedback || [];
        feedbackInboxRoot.innerHTML = items.length
          ? items.map((fb) => `
            <article class="admin-maintenance-card">
              <div class="admin-maintenance-info">
                <strong>[${escapeHtml(String(fb.category || 'feature').toUpperCase())}] ${escapeHtml(fb.subject || 'Feedback')} · ${escapeHtml(fb.name || 'User')}</strong>
                <small>${escapeHtml(fb.email || 'no email')} · ${escapeHtml(fb.role || 'visitor')} · ${escapeHtml(fb.createdAt ? new Date(fb.createdAt).toLocaleString() : '')}</small>
                <p style="margin:6px 0 0;font-size:13px;">${escapeHtml(fb.message || '')}</p>
              </div>
              <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                <span class="status-badge ${fb.status === 'resolved' ? 'status-active' : fb.status === 'reviewed' ? 'status-scheduled' : 'status-cancelled'}">${escapeHtml(fb.status || 'new')}</span>
                ${fb.status !== 'resolved' ? `<button type="button" class="action-btn" data-fb-status="resolved" data-fb-id="${escapeHtml(fb.id)}">Resolve</button>` : ''}
                <button type="button" class="button button--quiet" data-fb-del="${escapeHtml(fb.id)}">Delete</button>
              </div>
            </article>`).join('')
          : '<p class="admin-lab-muted">No developer feedback messages yet. Submissions from any portal appear here.</p>';
      } catch (err) {
        console.warn('Unable to load developer feedback inbox:', err);
      }
    }

    feedbackRefreshBtn?.addEventListener('click', loadAdminFeedbackInbox);
    feedbackInboxRoot?.addEventListener('click', async (event) => {
      const statusBtn = event.target.closest('[data-fb-status]');
      const delBtn = event.target.closest('[data-fb-del]');
      if (statusBtn) {
        statusBtn.disabled = true;
        try {
          await fetchJSON(`/api/admin/feedback/${encodeURIComponent(statusBtn.dataset.fbId)}`, {
            method: 'PATCH',
            body: JSON.stringify({ status: statusBtn.dataset.fbStatus }),
          });
          await loadAdminFeedbackInbox();
        } catch (_) {
          statusBtn.disabled = false;
        }
        return;
      }
      if (delBtn) {
        delBtn.disabled = true;
        try {
          await fetchJSON(`/api/admin/feedback/${encodeURIComponent(delBtn.dataset.fbDel)}`, { method: 'DELETE' });
          await loadAdminFeedbackInbox();
        } catch (_) {
          delBtn.disabled = false;
        }
      }
    });

    function renderAdminDeveloper() {
      const root = document.getElementById('admin-developer-root');
      if (root && typeof window.renderDeveloperProfile === 'function') {
        window.renderDeveloperProfile(root, {
          portal: 'admin',
          onFeedbackSubmitted: loadAdminFeedbackInbox,
        });
      }
      loadAdminFeedbackInbox();
    }

    // Initial load & live sync
    loadStudentsDirectory();
    loadReports();
    loadAdminNotificationsAndAnnouncements();
    loadSettings();
    loadOperationsData();
    renderAdminDeveloper();

    if (window.CampusLive?.subscribe) {
      window.CampusLive.subscribe('notification', () => loadAdminNotificationsAndAnnouncements());
      window.CampusLive.subscribe('issues', () => loadOperationsData());
      window.CampusLive.subscribe('events-booking', () => loadOperationsData());
      window.CampusLive.subscribe('blackouts', () => loadOperationsData());
      window.CampusLive.subscribe('audit', () => {
        if (!document.getElementById('audit-section')?.hidden) loadAuditLogs();
      });
    }

    window.addEventListener('campusspace:data-changed', () => {
      loadStudentsDirectory();
      loadReports();
      loadAdminNotificationsAndAnnouncements();
      loadOperationsData();
    });

    window.addEventListener('campusspace:section-changed', (event) => {
      const section = event.detail?.section;
      if (section === 'students') loadStudentsDirectory();
      if (section === 'reports') loadReports();
      if (section === 'notifications') loadAdminNotificationsAndAnnouncements();
      if (section === 'operations') loadOperationsData();
      if (section === 'audit') loadAuditLogs();
      if (section === 'settings') loadSettings();
      if (section === 'developer') renderAdminDeveloper();
    });
  });
})();
