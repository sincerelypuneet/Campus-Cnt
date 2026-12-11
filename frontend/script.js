// script.js - Handles landing role cards, live database metrics, and developer showcase modal

document.addEventListener('DOMContentLoaded', () => {
  const adminCard = document.getElementById('admin-card');
  const studentCard = document.getElementById('student-card');

  if (adminCard) {
    adminCard.addEventListener('click', () => {
      window.location.href = 'login.html';
    });
  }

  if (studentCard) {
    studentCard.addEventListener('click', () => {
      window.location.href = 'login-student.html';
    });
  }

  // Dynamically hydrate landing metrics from database
  fetch('/api/public/stats', { cache: 'no-store' })
    .then((res) => (res.ok ? res.json() : null))
    .then((stats) => {
      if (!stats) return;
      const roomsEl = document.getElementById('stat-classrooms');
      const labsEl = document.getElementById('stat-labs');
      const teachersEl = document.getElementById('stat-teachers');
      const buildingsEl = document.getElementById('stat-buildings');
      const buildingsLabelEl = document.getElementById('stat-buildings-label');
      if (roomsEl && typeof stats.classrooms === 'number') roomsEl.textContent = String(stats.classrooms);
      if (labsEl && typeof stats.labs === 'number') labsEl.textContent = String(stats.labs);
      if (teachersEl && typeof stats.teachers === 'number') teachersEl.textContent = String(stats.teachers);
      if (buildingsEl && typeof stats.buildings === 'number' && stats.buildings > 0) {
        buildingsEl.textContent = String(stats.buildings);
        if (buildingsLabelEl) buildingsLabelEl.textContent = 'Campus Buildings';
      }
    })
    .catch(() => {});

  // Landing Developer Showcase Modal
  const openDevBtn = document.getElementById('open-landing-dev-btn');
  const closeDevBtn = document.getElementById('close-landing-dev-btn');
  const devModal = document.getElementById('landing-dev-modal');
  const devRoot = document.getElementById('landing-dev-root');

  function openDevModal() {
    if (!devModal) return;
    if (devRoot && typeof window.renderDeveloperProfile === 'function') {
      window.renderDeveloperProfile(devRoot, { portal: 'visitor' });
    }
    devModal.hidden = false;
  }

  function closeDevModal() {
    if (devModal) devModal.hidden = true;
  }

  openDevBtn?.addEventListener('click', openDevModal);
  closeDevBtn?.addEventListener('click', closeDevModal);
  devModal?.addEventListener('click', (event) => {
    if (event.target === devModal) closeDevModal();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && devModal && !devModal.hidden) closeDevModal();
  });
});
