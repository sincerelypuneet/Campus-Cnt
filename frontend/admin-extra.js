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
      if (!el) return;
      el.className = isError ? 'form-error' : 'form-success';
      el.textContent = text;
    }

    // ---------- 1. Add Student Modal ----------
    const addStudentBtn = document.getElementById('add-student');
    const studentModal = document.getElementById('student-modal');
    const studentModalClose = document.getElementById('student-modal-close');
    const studentForm = document.getElementById('student-form');
    const studentModalMsg = document.getElementById('student-modal-message');

    function closeStudentModal() {
      if (!studentModal) return;
      studentModal.style.display = 'none';
      studentModal.setAttribute('aria-hidden', 'true');
    }

    if (addStudentBtn && studentModal && studentForm) {
      addStudentBtn.addEventListener('click', () => {
        studentForm.reset();
        if (studentModalMsg) {
          studentModalMsg.className = 'inline-add-error admin-lab-wide';
          studentModalMsg.textContent = '';
        }
        studentModal.style.display = 'flex';
        studentModal.setAttribute('aria-hidden', 'false');
      });

      if (studentModalClose) studentModalClose.addEventListener('click', closeStudentModal);
      studentModal.addEventListener('click', (event) => {
        if (event.target === studentModal) closeStudentModal();
      });

      studentForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        const submit = studentForm.querySelector('button[type="submit"]');
        const values = Object.fromEntries(new FormData(studentForm));
        submit.disabled = true;
        if (studentModalMsg) studentModalMsg.textContent = '';
        try {
          const created = await fetchJSON('/api/admin/students', {
            method: 'POST',
            body: JSON.stringify(values),
          });
          closeStudentModal();
          const dashboardList = document.getElementById('dashboard-feedback');
          if (dashboardList) {
            setMessage(dashboardList, `Student "${created.student?.fullName || values.fullName}" added.`);
          }
          window.dispatchEvent(new CustomEvent('campusspace:data-changed', { detail: { type: 'student', record: created.student } }));
        } catch (err) {
          if (studentModalMsg) {
            studentModalMsg.className = 'inline-add-error admin-lab-wide';
            studentModalMsg.textContent = err.message || 'Could not add student.';
          }
        } finally {
          submit.disabled = false;
        }
      });
    }

    // ---------- 2. Reports & Utilization ----------
    const reportsStatsGrid = document.getElementById('reports-stats-grid');
    const reportsTeacherBody = document.querySelector('#reports-teacher-table tbody');
    const reportsClassroomBody = document.querySelector('#reports-classroom-table tbody');
    const reportsLabBody = document.querySelector('#reports-lab-table tbody');
    const exportReportsBtn = document.getElementById('export-reports-csv');
    const refreshReportsBtn = document.getElementById('refresh-reports-btn');
    let lastReportData = null;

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
    if (exportReportsBtn) {
      exportReportsBtn.addEventListener('click', () => {
        if (!lastReportData) return;
        const rows = [
          ['Classroom', 'Room Number', 'Building', 'Capacity', 'Scheduled Classes', 'Reservations', 'Total Bookings'],
          ...(lastReportData.classroomUtilization || []).map((c) => [
            c.name, c.roomNumber, c.building, c.capacity, c.scheduledClasses, c.reservationCount, c.totalBookings,
          ]),
        ];
        const csv = rows.map((r) => r.map((cell) => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = 'campusspace-classroom-utilization.csv';
        link.click();
        URL.revokeObjectURL(url);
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

        if (diagnosticsEl && res.diagnostics) {
          const d = res.diagnostics;
          diagnosticsEl.innerHTML = `
            <div class="admin-maintenance-card">
              <div class="admin-maintenance-info">
                <strong>Database Storage: ${escapeHtml(d.storage?.label || d.storage?.mode || 'Local JSON')}</strong>
                <small>Persistent across restarts: ${d.storage?.persistent ? 'Yes' : 'No — set SUPABASE_URL & SUPABASE_SERVICE_ROLE_KEY in Vercel'}</small>
              </div>
              <span class="status-badge ${d.storage?.persistent ? 'status-active' : 'status-scheduled'}">${d.storage?.persistent ? 'Persistent' : 'Ephemeral'}</span>
            </div>
            <div class="admin-maintenance-card">
              <div class="admin-maintenance-info">
                <strong>Email OTP (SMTP): ${d.smtpConfigured ? 'Configured' : 'Not configured'}</strong>
                <small>${d.smtpConfigured ? 'Passwordless email login codes can be delivered.' : 'Set SMTP_HOST/SMTP_USER/SMTP_PASS in environment variables to send OTP codes.'}</small>
              </div>
              <span class="status-badge ${d.smtpConfigured ? 'status-active' : 'status-scheduled'}">${d.smtpConfigured ? 'Ready' : 'Setup Needed'}</span>
            </div>
            <div class="admin-maintenance-card">
              <div class="admin-maintenance-info">
                <strong>JWT Secret: ${d.usingDefaultJwtSecret ? 'Development Default Active' : 'Custom Secret Configured'}</strong>
                <small>${d.usingDefaultJwtSecret ? 'Set a strong random JWT_SECRET before public production use.' : 'Session signing secret is configured via environment.'}</small>
              </div>
              <span class="status-badge ${d.usingDefaultJwtSecret ? 'status-cancelled' : 'status-active'}">${d.usingDefaultJwtSecret ? 'Action Recommended' : 'Secure'}</span>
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

    // ---------- 5. Bulk Timetable CSV Import ----------
    const importOpenBtn = document.getElementById('timetable-import-btn');
    const importModal = document.getElementById('timetable-import-modal');
    const importCloseBtn = document.getElementById('timetable-import-close');
    const importFile = document.getElementById('timetable-csv-file');
    const importTextarea = document.getElementById('timetable-csv-text');
    const importPreviewBtn = document.getElementById('timetable-import-preview-btn');
    const importCommitBtn = document.getElementById('timetable-import-commit-btn');
    const sampleCsvBtn = document.getElementById('timetable-sample-csv-btn');
    const importSummaryEl = document.getElementById('timetable-import-summary');
    const importResultsEl = document.getElementById('timetable-import-results');

    function closeImportModal() {
      if (!importModal) return;
      importModal.style.display = 'none';
      importModal.setAttribute('aria-hidden', 'true');
    }

    if (importOpenBtn && importModal) {
      importOpenBtn.addEventListener('click', () => {
        if (importSummaryEl) importSummaryEl.textContent = '';
        if (importResultsEl) importResultsEl.innerHTML = '';
        if (importCommitBtn) importCommitBtn.disabled = true;
        importModal.style.display = 'flex';
        importModal.setAttribute('aria-hidden', 'false');
      });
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
        const sample = [
          'teacherEmail,subjectName,subjectCode,department,classOrSemester,section,day,startTime,endTime,building,floor,roomNumber',
          'teacher@college.edu,Data Structures,CS201,Computer Science,Semester 3,A,Monday,09:00,10:00,Main Building,1,J107',
        ].join('\n');
        const blob = new Blob([sample], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = 'timetable-sample.csv';
        link.click();
        URL.revokeObjectURL(url);
      });
    }

    async function runCsvImport(dryRun) {
      const csvText = String(importTextarea?.value || '').trim();
      if (!csvText) {
        setMessage(importSummaryEl, 'Paste CSV text or select a CSV file first.', true);
        return;
      }
      if (importPreviewBtn) importPreviewBtn.disabled = true;
      if (importCommitBtn) importCommitBtn.disabled = true;
      try {
        const res = await fetchJSON('/api/admin/timetable/import', {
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
            `Imported ${res.importedCount} timetable entry(ies). (${res.conflictCount} conflicts, ${res.errorCount} errors skipped.)`
          );
          window.dispatchEvent(new CustomEvent('campusspace:data-changed', { detail: { type: 'timetable' } }));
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

    // Initial load & live sync
    loadReports();
    loadAdminNotificationsAndAnnouncements();
    loadSettings();

    window.addEventListener('campusspace:data-changed', () => {
      loadReports();
      loadAdminNotificationsAndAnnouncements();
    });

    window.addEventListener('campusspace:section-changed', (event) => {
      const section = event.detail?.section;
      if (section === 'reports') loadReports();
      if (section === 'notifications') loadAdminNotificationsAndAnnouncements();
      if (section === 'settings') loadSettings();
    });
  });
})();
