(() => {
  const DEVELOPER = {
    name: 'Puneet Kumar Singh',
    monogram: 'PKS',
    title: 'Creator & Lead Full-Stack Architect',
    tagline: 'Designing and engineering CampusSpace — turning complex campus scheduling into an effortless, zero-conflict experience.',
    email: 'sincerely.puneet@gmail.com',
    linkedinUrl: 'https://www.linkedin.com/qr/AQCUtWCFRwS6ZcDFrcW_9185JPv_vcsFd9mawztWi-zrssIVytasb3AIwhnpEz0THQwFtxoCfiaHO2CAQ8nsly5HTxuMLRoRCBE?trkCode=inapp',
    linkedinQrSrc: 'puneet-linkedin-qr.jpg',
    instagramUrl: 'https://www.instagram.com/sincerely.puneet?knvt=MTdnMXNnMjJjc3I0dQ==',
    instagramHandle: '@sincerely.puneet',
    location: 'MITS Gwalior • Smart Campus Initiative',
    highlights: [
      {
        icon: '⚡',
        title: 'Centralized Conflict Engine',
        detail: 'Strict time-overlap detection across faculty timetables, classrooms, HPC workstations, blackouts, and maintenance windows with atomic write locks.',
      },
      {
        icon: '🗺',
        title: 'Interactive Spatial Blueprints',
        detail: 'Floor-by-floor live availability maps, custom SVG building floorplans, one-tap room lookup, and instant QR check-in workflows.',
      },
      {
        icon: '🔐',
        title: 'Enterprise Security & Auth',
        detail: 'Email & password authentication with bcrypt hashing, student self-registration, HTTP-only cookie and Bearer token sessions, instant tokenVersion revocation, and strict portal isolation.',
      },
      {
        icon: '📡',
        title: 'Real-Time Intelligence & PWA',
        detail: 'Live SSE notification streams, automatic no-show slot recovery, iCalendar (.ics) exports, audit trails, and offline-ready PWA caching.',
      },
    ],
    metrics: [
      { value: '3', label: 'Unified Portals', sub: 'Student • Faculty • Admin' },
      { value: 'Zero', label: 'Double Bookings', sub: 'Interval Overlap Guarded' },
      { value: 'Live', label: 'Spatial Floor Map', sub: 'Real-Time Room Telemetry' },
      { value: '24/7', label: 'Smart Automation', sub: 'QR Check-In & Auto-Release' },
    ],
    stack: [
      'Node.js',
      'Express',
      'Vanilla ES6+',
      'Glassmorphism CSS',
      'Dark & Light Themes',
      'Server-Sent Events',
      'SVG Floor Blueprints',
      'Email & Password Auth',
      'RBAC Security',
      'iCalendar (.ics)',
      'PWA Service Worker',
      'Automated Node Tests',
    ],
  };

  function portalLabel(portal) {
    if (portal === 'admin') return 'Admin Command Center';
    if (portal === 'faculty') return 'Faculty Portal';
    if (portal === 'visitor') return 'CampusSpace Showcase';
    return 'Student Portal';
  }

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  async function copyText(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
    const helper = document.createElement('textarea');
    helper.value = text;
    helper.setAttribute('readonly', '');
    helper.style.position = 'fixed';
    helper.style.opacity = '0';
    document.body.appendChild(helper);
    helper.select();
    const ok = document.execCommand('copy');
    helper.remove();
    return ok;
  }

  function renderDeveloperProfile(container, options = {}) {
    if (!container) return;
    const portal = options.portal || 'student';
    const onCopy = typeof options.onCopy === 'function' ? options.onCopy : null;
    const mailtoHref = `mailto:${DEVELOPER.email}?subject=${encodeURIComponent('CampusSpace — Connecting with Puneet Kumar Singh')}`;

    container.innerHTML = `
      <div class="dev-showcase">
        <section class="dev-hero">
          <div class="dev-hero-top">
            <div class="dev-identity">
              <div class="dev-avatar" aria-hidden="true">
                <span>${escapeHtml(DEVELOPER.monogram)}</span>
              </div>
              <div class="dev-identity-text">
                <div class="dev-badges">
                  <span class="dev-badge dev-badge-primary">★ ${escapeHtml(DEVELOPER.title)}</span>
                  <span class="dev-badge">${escapeHtml(portalLabel(portal))}</span>
                </div>
                <h2 class="dev-name">${escapeHtml(DEVELOPER.name)}</h2>
                <p class="dev-tagline">${escapeHtml(DEVELOPER.tagline)}</p>
                <p class="dev-meta">${escapeHtml(DEVELOPER.location)}</p>
              </div>
            </div>
            <div class="dev-actions">
              <a class="dev-btn dev-btn-primary" href="${mailtoHref}">
                ✉ Email Puneet →
              </a>
              <a class="dev-btn dev-btn-linkedin" href="${escapeHtml(DEVELOPER.linkedinUrl)}" target="_blank" rel="noopener noreferrer">
                in LinkedIn →
              </a>
              <a class="dev-btn dev-btn-instagram" href="${escapeHtml(DEVELOPER.instagramUrl)}" target="_blank" rel="noopener noreferrer">
                ◎ Instagram →
              </a>
              <button type="button" class="dev-btn dev-btn-secondary" data-dev-copy-email="${escapeHtml(DEVELOPER.email)}">
                ⧉ Copy Email
              </button>
            </div>
          </div>

          <p class="dev-manifesto">
            Built with an obsession for clarity, speed, and reliability, <strong>CampusSpace</strong> brings every
            classroom, computer lab, faculty schedule, and administrative control into one cohesive digital ecosystem —
            engineered end-to-end by <strong>${escapeHtml(DEVELOPER.name)}</strong>.
          </p>

          <div class="dev-stats-row">
            ${DEVELOPER.metrics.map((metric) => `
              <div class="dev-stat-card">
                <span class="dev-stat-value">${escapeHtml(metric.value)}</span>
                <span class="dev-stat-label">${escapeHtml(metric.label)}</span>
                <span class="dev-stat-sub">${escapeHtml(metric.sub)}</span>
              </div>
            `).join('')}
          </div>
        </section>

        <section class="dev-section-block">
          <div class="dev-section-head">
            <h3>Crafted Architecture &amp; Signature Systems</h3>
            <span>Engineered end-to-end across backend APIs, spatial maps, and multi-portal UX</span>
          </div>
          <div class="dev-highlights-grid">
            ${DEVELOPER.highlights.map((item) => `
              <article class="dev-highlight-card">
                <div class="dev-highlight-icon" aria-hidden="true">${escapeHtml(item.icon)}</div>
                <div>
                  <h4>${escapeHtml(item.title)}</h4>
                  <p>${escapeHtml(item.detail)}</p>
                </div>
              </article>
            `).join('')}
          </div>
        </section>

        <section class="dev-section-block">
          <div class="dev-section-head">
            <h3>Technology Stack &amp; Engineering Pillars</h3>
            <span>Built with clean modular design and automated test verification</span>
          </div>
          <div class="dev-stack-list">
            ${DEVELOPER.stack.map((tech) => `<span class="dev-stack-chip">${escapeHtml(tech)}</span>`).join('')}
          </div>
        </section>

        <section class="dev-section-block">
          <div class="dev-section-head">
            <h3>Social Profiles &amp; Direct Connect</h3>
            <span>Connect professionally on LinkedIn, follow updates on Instagram, or scan the QR code</span>
          </div>
          <div class="dev-social-grid">
            <article class="dev-social-card dev-social-card--qr">
              <a class="dev-qr-frame" href="${escapeHtml(DEVELOPER.linkedinUrl)}" target="_blank" rel="noopener noreferrer" title="Open Puneet Kumar Singh on LinkedIn">
                <img src="${escapeHtml(DEVELOPER.linkedinQrSrc)}" alt="LinkedIn QR code for Puneet Kumar Singh" loading="lazy" />
              </a>
              <div class="dev-social-body">
                <span class="dev-social-tag dev-social-tag--linkedin">LinkedIn Profile &amp; QR</span>
                <h4>${escapeHtml(DEVELOPER.name)}</h4>
                <p>Scan with your phone camera or click below to connect with Puneet on LinkedIn.</p>
                <a class="dev-btn dev-btn-linkedin" href="${escapeHtml(DEVELOPER.linkedinUrl)}" target="_blank" rel="noopener noreferrer">
                  Open LinkedIn →
                </a>
              </div>
            </article>

            <article class="dev-social-card">
              <div class="dev-social-body">
                <span class="dev-social-tag dev-social-tag--instagram">Instagram</span>
                <h4>${escapeHtml(DEVELOPER.instagramHandle)}</h4>
                <p>Follow behind-the-scenes builds, campus life, and projects on Instagram.</p>
                <a class="dev-btn dev-btn-instagram" href="${escapeHtml(DEVELOPER.instagramUrl)}" target="_blank" rel="noopener noreferrer">
                  Open Instagram →
                </a>
              </div>
            </article>

            <article class="dev-social-card">
              <div class="dev-social-body">
                <span class="dev-social-tag">Direct Email</span>
                <h4>${escapeHtml(DEVELOPER.email)}</h4>
                <p>Have feedback, feature ideas, or collaboration inquiries? Drop a message anytime.</p>
                <div class="dev-social-actions">
                  <a class="dev-btn dev-btn-primary" href="${mailtoHref}">Send Email →</a>
                </div>
              </div>
            </article>
          </div>
        </section>

        <section class="dev-section-block">
          <div class="dev-section-head">
            <h3>Send Direct Feedback / Feature Idea</h3>
            <span>Saved in CampusSpace and forwarded to ${escapeHtml(DEVELOPER.name)}</span>
          </div>
          <form class="dev-feedback-form" data-dev-feedback-form>
            <label>Your Name<input type="text" name="name" maxlength="100" placeholder="Optional" value="${escapeHtml(options.userName || '')}" /></label>
            <label>Your Email<input type="email" name="email" maxlength="254" placeholder="Optional reply email" value="${escapeHtml(options.userEmail || '')}" /></label>
            <label>Category
              <select name="category">
                <option value="feature">Feature Request</option>
                <option value="praise">Appreciation</option>
                <option value="bug">Bug / Issue</option>
                <option value="other">General Inquiry</option>
              </select>
            </label>
            <label>Subject<input type="text" name="subject" maxlength="140" placeholder="Short headline" required /></label>
            <label class="dev-form-wide">Message<textarea name="message" rows="3" maxlength="1500" placeholder="Share your thoughts, feature ideas, or feedback for Puneet..." required></textarea></label>
            <div class="dev-form-wide" style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
              <button type="submit" class="dev-btn dev-btn-primary">✉ Send to Puneet</button>
              <p class="dev-feedback-status" data-dev-feedback-status role="status" aria-live="polite"></p>
            </div>
          </form>
        </section>

        <section class="dev-connect-banner">
          <div>
            <h3>Connect with ${escapeHtml(DEVELOPER.name)}</h3>
            <p>Reach out via <a href="${escapeHtml(DEVELOPER.linkedinUrl)}" target="_blank" rel="noopener noreferrer">LinkedIn</a>, <a href="${escapeHtml(DEVELOPER.instagramUrl)}" target="_blank" rel="noopener noreferrer">Instagram (${escapeHtml(DEVELOPER.instagramHandle)})</a>, or <a href="${mailtoHref}">${escapeHtml(DEVELOPER.email)}</a>.</p>
          </div>
          <a class="dev-btn dev-btn-primary" href="${escapeHtml(DEVELOPER.linkedinUrl)}" target="_blank" rel="noopener noreferrer">Connect on LinkedIn →</a>
        </section>
      </div>
    `;

    const copyBtn = container.querySelector('[data-dev-copy-email]');
    if (copyBtn) {
      copyBtn.addEventListener('click', async () => {
        try {
          await copyText(DEVELOPER.email);
          const original = copyBtn.textContent;
          copyBtn.textContent = '✓ Copied!';
          copyBtn.classList.add('is-copied');
          if (onCopy) onCopy(`Copied ${DEVELOPER.email}`);
          setTimeout(() => {
            if (copyBtn.isConnected) {
              copyBtn.textContent = original;
              copyBtn.classList.remove('is-copied');
            }
          }, 2200);
        } catch {
          if (onCopy) onCopy(`Email: ${DEVELOPER.email}`, true);
        }
      });
    }

    const fbForm = container.querySelector('[data-dev-feedback-form]');
    const fbStatus = container.querySelector('[data-dev-feedback-status]');
    if (fbForm) {
      fbForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        const btn = fbForm.querySelector('button[type="submit"]');
        if (btn) btn.disabled = true;
        if (fbStatus) {
          fbStatus.className = 'dev-feedback-status';
          fbStatus.textContent = 'Sending feedback...';
        }
        try {
          const payload = Object.fromEntries(new FormData(fbForm));
          const response = await fetch('/api/feedback', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          const res = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(res.message || 'Could not send feedback.');
          fbForm.reset();
          if (options.userName && fbForm.elements.name) fbForm.elements.name.value = options.userName;
          if (options.userEmail && fbForm.elements.email) fbForm.elements.email.value = options.userEmail;
          if (fbStatus) {
            fbStatus.className = 'dev-feedback-status is-success';
            fbStatus.textContent = res.message || 'Thank you! Feedback submitted.';
          }
          if (onCopy) onCopy(res.message || 'Feedback submitted.');
          if (typeof options.onFeedbackSubmitted === 'function') options.onFeedbackSubmitted(res.feedback);
        } catch (err) {
          if (fbStatus) {
            fbStatus.className = 'dev-feedback-status is-error';
            fbStatus.textContent = err.message || 'Could not submit feedback.';
          }
          if (onCopy) onCopy(err.message || 'Could not submit feedback.');
        } finally {
          if (btn) btn.disabled = false;
        }
      });
    }
  }

  window.CAMPUS_DEVELOPER = DEVELOPER;
  window.renderDeveloperProfile = renderDeveloperProfile;
})();
