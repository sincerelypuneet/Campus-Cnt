// frontend/campus-map.js
(() => {
  const CAMPUS_MAP_CONFIG = Object.freeze({
    title: 'MITS Map — Official Campus Map of MITS Gwalior',
    subtitle: 'Madhav Institute of Technology and Science (MITS), Gwalior, Madhya Pradesh',
    description:
      'Navigate classrooms, computer laboratories, departments, and hostels using UniMap interactive campus navigation or inspect the campus location map below.',
    unimapUrl: 'https://unimap.dotrwt.in',
    shareUrl: 'https://share.google/qYrhAGMkhJbyXn9nD',
    previewImageUrl: 'https://unimap.dotrwt.in/og-image.png',
    googleDirectionsUrl:
      'https://www.google.com/maps/search/?api=1&query=Madhav+Institute+of+Technology+and+Science+Gwalior',
    googleEmbedUrl:
      'https://www.google.com/maps/embed?origin=mfe&pb=!1m3!2m1!1sMadhav+Institute+of+Technology+and+Science,+Gwalior!6i17',
    osmEmbedUrl:
      'https://www.openstreetmap.org/export/embed.html?bbox=78.2015,26.2295,78.2095,26.2355&layer=mapnik&marker=26.2326,78.2052',
    coordinatesText: '26.2326° N, 78.2052° E · Race Course Road, Gwalior, MP',
  });

  function createEl(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function createExternalLink(href, className, text) {
    const link = createEl('a', className, text);
    link.href = href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    return link;
  }

  window.CampusMapConfig = CAMPUS_MAP_CONFIG;

  window.renderCampusMap = function renderCampusMap(container, options = {}) {
    if (!container) return null;

    const { portal = '', showFullPageLink = false } = options;
    const isAdminLayout = portal === 'admin';
    const primaryBtnClass = isAdminLayout ? 'action-btn' : 'button button--primary';
    const secondaryBtnClass = isAdminLayout ? 'button button--quiet' : 'button button--quiet';

    const stack = createEl('div', 'campus-map-stack');

    // 1. Official UniMap Card (MITS Gwalior)
    const heroCard = createEl('section', 'panel campus-map-hero');
    heroCard.setAttribute('aria-label', CAMPUS_MAP_CONFIG.title);

    const previewWrap = createEl('div', 'campus-map-preview');
    const previewImg = document.createElement('img');
    previewImg.src = CAMPUS_MAP_CONFIG.previewImageUrl;
    previewImg.alt = 'MITS Gwalior Official Campus Map (UniMap) preview';
    previewImg.loading = 'lazy';
    const previewFallback = createEl('div', 'campus-map-preview-fallback');
    previewFallback.hidden = true;
    previewFallback.append(
      createEl('strong', '', 'UniMap · MITS Gwalior'),
      createEl('span', '', 'Interactive indoor & campus navigation')
    );
    previewImg.addEventListener('error', () => {
      previewImg.hidden = true;
      previewFallback.hidden = false;
    });
    previewWrap.append(previewImg, previewFallback);

    const copyWrap = createEl('div', 'campus-map-copy');
    const badgeRow = createEl('div', 'campus-map-badges');
    badgeRow.append(createEl('span', 'read-only', 'Official MITS Gwalior Map'));
    badgeRow.append(createEl('span', 'badge badge--neutral', 'Faculty & Students'));

    const heading = createEl('h2', '', CAMPUS_MAP_CONFIG.title);
    const subtitle = createEl('p', 'campus-map-subtitle', CAMPUS_MAP_CONFIG.subtitle);
    const desc = createEl('p', 'campus-map-desc', CAMPUS_MAP_CONFIG.description);

    const actions = createEl('div', 'campus-map-actions');
    actions.append(
      createExternalLink(CAMPUS_MAP_CONFIG.unimapUrl, primaryBtnClass, 'Open Interactive UniMap ↗'),
      createExternalLink(CAMPUS_MAP_CONFIG.shareUrl, secondaryBtnClass, 'Open Campus Share Link ↗')
    );
    if (showFullPageLink) {
      const fullLink = createEl('a', secondaryBtnClass, 'Open Full Map View');
      fullLink.href = portal ? `campus-map.html?from=${encodeURIComponent(portal)}` : 'campus-map.html';
      actions.append(fullLink);
    }

    const note = createEl(
      'p',
      'campus-map-note',
      'UniMap opens in a dedicated interactive view for classroom, lab, department, and hostel indoor routing (direct framing is disabled by unimap.dotrwt.in).'
    );

    copyWrap.append(badgeRow, heading, subtitle, desc, actions, note);
    heroCard.append(previewWrap, copyWrap);

    // 2. Embedded Live Campus Location Map (Google Maps + OpenStreetMap switcher)
    const embedPanel = createEl('section', 'panel campus-map-embed-panel');
    embedPanel.setAttribute('aria-label', 'MITS Gwalior Campus Location Map');

    const headerRow = createEl('div', 'section-title-row campus-map-embed-header');
    const titleBox = createEl('div');
    titleBox.append(
      createEl('h2', '', 'Live Campus Location Map'),
      createEl('p', 'panel-subtitle', CAMPUS_MAP_CONFIG.coordinatesText)
    );

    const providerSwitch = createEl('div', 'category-switch');
    providerSwitch.setAttribute('role', 'group');
    providerSwitch.setAttribute('aria-label', 'Switch map provider');

    const googleBtn = createEl('button', 'category-button is-active', 'Google Maps');
    googleBtn.type = 'button';
    const osmBtn = createEl('button', 'category-button', 'OpenStreetMap');
    osmBtn.type = 'button';
    providerSwitch.append(googleBtn, osmBtn);

    headerRow.append(titleBox, providerSwitch);

    const frameWrap = createEl('div', 'campus-map-frame-wrap');
    const iframe = document.createElement('iframe');
    iframe.className = 'campus-map-iframe';
    iframe.title = 'Madhav Institute of Technology and Science, Gwalior Campus Map';
    iframe.src = CAMPUS_MAP_CONFIG.googleEmbedUrl;
    iframe.loading = 'lazy';
    iframe.referrerPolicy = 'no-referrer-when-downgrade';
    iframe.allowFullscreen = true;
    frameWrap.append(iframe);

    const footerRow = createEl('div', 'campus-map-embed-footer');
    footerRow.append(
      createEl('span', '', 'Madhav Institute of Technology and Science, Gwalior'),
      createExternalLink(CAMPUS_MAP_CONFIG.googleDirectionsUrl, 'text-button', 'Open in Google Maps ↗')
    );

    googleBtn.addEventListener('click', () => {
      if (googleBtn.classList.contains('is-active')) return;
      googleBtn.classList.add('is-active');
      osmBtn.classList.remove('is-active');
      iframe.src = CAMPUS_MAP_CONFIG.googleEmbedUrl;
    });

    osmBtn.addEventListener('click', () => {
      if (osmBtn.classList.contains('is-active')) return;
      osmBtn.classList.add('is-active');
      googleBtn.classList.remove('is-active');
      iframe.src = CAMPUS_MAP_CONFIG.osmEmbedUrl;
    });

    embedPanel.append(headerRow, frameWrap, footerRow);
    stack.append(heroCard, embedPanel);

    container.replaceChildren(stack);
    return stack;
  };

  async function initStandaloneMapPage() {
    const root = document.getElementById('campus-map-root');
    if (!root) return;

    const params = new URLSearchParams(window.location.search);
    const from = params.get('from');
    const backLink = document.getElementById('campus-map-back');
    let portal = '';

    if (backLink) {
      if (from === 'student') {
        backLink.href = 'student.html';
        backLink.textContent = '← Student dashboard';
        portal = 'student';
      } else if (from === 'admin') {
        backLink.href = 'admin.html';
        backLink.textContent = '← Admin dashboard';
        portal = 'admin';
      } else if (from === 'faculty') {
        backLink.href = 'timetable.html';
        backLink.textContent = '← Faculty timetable';
        portal = 'faculty';
      } else {
        try {
          const response = await fetch('/api/auth/me', { credentials: 'same-origin' });
          if (response.ok) {
            const payload = await response.json();
            const role = payload?.user?.role;
            if (role === 'student') {
              backLink.href = 'student.html';
              backLink.textContent = '← Student dashboard';
              portal = 'student';
            } else if (role === 'admin') {
              backLink.href = 'admin.html';
              backLink.textContent = '← Admin dashboard';
              portal = 'admin';
            } else if (role === 'teacher') {
              backLink.href = 'timetable.html';
              backLink.textContent = '← Faculty timetable';
              portal = 'faculty';
            }
          }
        } catch (_) {
          // Keep default index.html back link for unauthenticated guests
        }
      }
    }

    window.renderCampusMap(root, { portal, showFullPageLink: false });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initStandaloneMapPage, { once: true });
  } else {
    initStandaloneMapPage();
  }
})();
