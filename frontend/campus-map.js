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

  function resolveUniMapFloorCode(building = '', floor = '') {
    const b = String(building || '').trim().toLowerCase();
    const f = String(floor ?? '').trim().toLowerCase();
    const isZero = f === '0' || f === 'gf' || f.includes('ground');
    const isOne = f === '1' || f === 'ff' || f.includes('first');
    const isTwo = f === '2' || f === 'sf' || f.includes('second');
    if (b.includes('ai')) {
      if (isOne) return 'AI_FF';
      if (isTwo) return 'AI_SF';
      return 'AI_GF';
    }
    if (b.includes('main')) {
      if (isOne) return 'Main_FF';
      if (isTwo) return 'Main_SF';
      return 'Main_GF';
    }
    return 'Campus_Map';
  }

  function buildMapHref({ from = '', building = '', floor = '', room = '', roomId = '', kind = '' } = {}) {
    const params = new URLSearchParams();
    if (from) params.set('from', from);
    if (building) params.set('building', building);
    if (floor !== undefined && floor !== null && String(floor).trim() !== '') params.set('floor', String(floor));
    if (room) params.set('room', room);
    if (roomId) params.set('roomId', roomId);
    if (kind) params.set('kind', kind);
    const qs = params.toString();
    return qs ? `campus-map.html?${qs}` : 'campus-map.html';
  }

  window.CampusMapHelpers = Object.freeze({
    resolveUniMapFloorCode,
    buildMapHref,
  });

  window.renderCampusMap = function renderCampusMap(container, options = {}) {
    if (!container) return null;

    const { portal = '', showFullPageLink = false, focus = null } = options;
    const isAdminLayout = portal === 'admin';
    const primaryBtnClass = isAdminLayout ? 'action-btn' : 'button button--primary';
    const secondaryBtnClass = isAdminLayout ? 'button button--quiet' : 'button button--quiet';

    const stack = createEl('div', 'campus-map-stack');

    const queryFocus = focus || (() => {
      const p = new URLSearchParams(window.location.search);
      const room = p.get('room') || '';
      const building = p.get('building') || '';
      const floor = p.get('floor') || '';
      const roomId = p.get('roomId') || '';
      const kind = p.get('kind') || '';
      return room || building || roomId ? { room, building, floor, roomId, kind } : null;
    })();

    if (queryFocus) {
      const floorCode = resolveUniMapFloorCode(queryFocus.building, queryFocus.floor);
      const focusPanel = createEl('section', 'panel campus-map-focus-panel');
      focusPanel.setAttribute('aria-label', 'Selected Campus Location');
      const focusHeader = createEl('div', 'section-title-row');
      const focusTitleWrap = createEl('div');
      const locationTitle = queryFocus.room || 'Selected Campus Space';
      const locationMeta = [
        queryFocus.building,
        queryFocus.floor !== '' ? `Floor ${queryFocus.floor}` : '',
        `UniMap Layer: ${floorCode}`,
      ].filter(Boolean).join(' · ');
      focusTitleWrap.append(
        createEl('h2', '', `Locating: ${locationTitle}`),
        createEl('p', 'panel-subtitle', locationMeta)
      );
      const focusActions = createEl('div', 'campus-map-actions');
      focusActions.append(createExternalLink(CAMPUS_MAP_CONFIG.unimapUrl, primaryBtnClass, `Find in UniMap (${floorCode}) ↗`));
      if (queryFocus.roomId) {
        const statusLink = createEl('a', secondaryBtnClass, 'Live Room Status');
        statusLink.href = `room.html?id=${encodeURIComponent(queryFocus.roomId)}`;
        focusActions.append(statusLink);
      }
      const clearBtn = createEl('button', secondaryBtnClass, 'Clear Focus');
      clearBtn.type = 'button';
      clearBtn.addEventListener('click', () => {
        focusPanel.remove();
      });
      focusActions.append(clearBtn);
      focusHeader.append(focusTitleWrap);
      focusPanel.append(focusHeader, focusActions);
      stack.append(focusPanel);
    }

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

    // Interactive Floor-by-Floor Live Availability Map
    const floorSection = createEl('section', 'panel floor-map-panel');
    floorSection.setAttribute('aria-label', 'Interactive Indoor Floor-by-Floor Live Availability');

    const floorHeader = createEl('div', 'section-title-row floor-map-header');
    const floorTitleWrap = createEl('div');
    floorTitleWrap.append(
      createEl('h2', '', 'Interactive Floor-by-Floor Live Availability Map'),
      createEl('p', 'panel-subtitle', 'Switch buildings and floors to inspect real-time room, lab, class, and maintenance status.')
    );

    const floorLegend = createEl('div', 'floor-legend');
    [
      ['free', 'Free'],
      ['in_class', 'In Class'],
      ['reserved', 'Reserved'],
      ['maintenance', 'Maintenance'],
    ].forEach(([key, label]) => {
      const chip = createEl('span', `floor-legend-chip floor-status--${key}`);
      const dot = createEl('span', 'floor-legend-dot');
      chip.append(dot, document.createTextNode(label));
      floorLegend.append(chip);
    });
    floorHeader.append(floorTitleWrap, floorLegend);

    const floorControls = createEl('form', 'floor-controls-bar');
    floorControls.addEventListener('submit', (e) => e.preventDefault());

    const todayKey = new Date().toISOString().slice(0, 10);
    const dateInput = document.createElement('input');
    dateInput.type = 'date';
    dateInput.className = 'filter-input floor-control-date';
    dateInput.value = todayKey;
    dateInput.setAttribute('aria-label', 'Date');

    const startInput = document.createElement('input');
    startInput.type = 'time';
    startInput.className = 'filter-input floor-control-time';
    startInput.setAttribute('aria-label', 'Start time');

    const endInput = document.createElement('input');
    endInput.type = 'time';
    endInput.className = 'filter-input floor-control-time';
    endInput.setAttribute('aria-label', 'End time');

    const searchInput = document.createElement('input');
    searchInput.type = 'search';
    searchInput.className = 'filter-input floor-control-search';
    searchInput.placeholder = 'Search room, lab, capacity, or equipment...';
    searchInput.setAttribute('aria-label', 'Search rooms and labs');

    const statusSelect = document.createElement('select');
    statusSelect.className = 'filter-input floor-control-select';
    statusSelect.setAttribute('aria-label', 'Filter status');
    [
      ['all', 'All statuses'],
      ['free', 'Free only'],
      ['occupied', 'Occupied (Class / Reserved)'],
      ['maintenance', 'Under maintenance'],
    ].forEach(([val, text]) => {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = text;
      statusSelect.append(opt);
    });

    const liveNowBtn = createEl('button', `${secondaryBtnClass} floor-live-btn`, 'Live Now');
    liveNowBtn.type = 'button';

    floorControls.append(dateInput, startInput, endInput, statusSelect, searchInput, liveNowBtn);

    const buildingTabsEl = createEl('div', 'floor-tabs-row');
    const floorTabsEl = createEl('div', 'floor-tabs-row floor-tabs-sub');
    const summaryStripEl = createEl('div', 'floor-summary-strip');
    const viewSwitchEl = createEl('div', 'category-switch floor-view-switch');
    viewSwitchEl.setAttribute('role', 'group');
    viewSwitchEl.setAttribute('aria-label', 'Floor map view mode');
    const gridViewBtn = createEl('button', 'category-button is-active', 'Grid Cards');
    gridViewBtn.type = 'button';
    const blueprintViewBtn = createEl('button', 'category-button', 'Floor Blueprint (SVG)');
    blueprintViewBtn.type = 'button';
    viewSwitchEl.append(gridViewBtn, blueprintViewBtn);

    const gridWrapEl = createEl('div', 'floor-room-grid-wrap');
    const inspectorEl = createEl('div', 'floor-inspector');
    inspectorEl.hidden = true;

    floorSection.append(
      floorHeader,
      floorControls,
      buildingTabsEl,
      floorTabsEl,
      viewSwitchEl,
      summaryStripEl,
      inspectorEl,
      gridWrapEl
    );

    const floorState = {
      selectedBuilding: queryFocus?.building || '',
      selectedFloor: queryFocus?.floor !== undefined && queryFocus?.floor !== '' ? String(queryFocus.floor) : '',
      selectedRoomId: queryFocus?.roomId || '',
      viewMode: 'grid',
      payload: null,
    };

    const STATUS_LABELS = {
      free: 'Free',
      in_class: 'In Class',
      reserved: 'Reserved',
      maintenance: 'Maintenance',
    };

    function renderInspector(room) {
      if (!room) {
        inspectorEl.hidden = true;
        inspectorEl.replaceChildren();
        return;
      }
      inspectorEl.hidden = false;
      const top = createEl('div', 'floor-inspector-head');
      const titleBox = createEl('div');
      titleBox.append(
        createEl('strong', 'floor-inspector-title', `${room.name}${room.roomNumber && room.roomNumber !== room.name ? ` (${room.roomNumber})` : ''}`),
        createEl('p', 'panel-subtitle', `${room.building} · ${room.floorLabel} · ${room.roomType} · Capacity ${room.capacity || 'N/A'}`)
      );
      const badge = createEl('span', `floor-status-pill floor-status--${room.status}`, STATUS_LABELS[room.status] || room.status);
      top.append(titleBox, badge);

      const detail = createEl('p', 'floor-inspector-detail', room.detail);
      const facilities = (Array.isArray(room.facilities) ? room.facilities : []).filter(Boolean);
      const tagsRow = createEl('div', 'chip-row');
      facilities.forEach((f) => tagsRow.append(createEl('span', 'chip chip--muted', String(f))));

      const actionRow = createEl('div', 'floor-inspector-actions');
      const liveLink = createEl('a', secondaryBtnClass, 'Live Room Status');
      liveLink.href = `room.html?id=${encodeURIComponent(room.id)}`;
      actionRow.append(liveLink);

      const uniBtn = createExternalLink(
        CAMPUS_MAP_CONFIG.unimapUrl,
        secondaryBtnClass,
        `Open ${resolveUniMapFloorCode(room.building, room.floor)} ↗`
      );
      actionRow.append(uniBtn);

      if (portal === 'student' || !portal) {
        const bookLink = createEl('a', primaryBtnClass, room.kind === 'lab' ? 'Book Workstation / Lab' : 'Reserve Classroom');
        bookLink.href = room.kind === 'lab' ? 'computer-labs.html' : 'find-classroom.html';
        actionRow.append(bookLink);
      }

      const closeBtn = createEl('button', secondaryBtnClass, 'Close');
      closeBtn.type = 'button';
      closeBtn.addEventListener('click', () => {
        floorState.selectedRoomId = '';
        renderInspector(null);
        renderFloorGrid();
      });
      actionRow.append(closeBtn);

      inspectorEl.replaceChildren(top, detail, ...(facilities.length ? [tagsRow] : []), actionRow);
    }

    function renderFloorGrid() {
      const data = floorState.payload;
      if (!data) return;

      const buildings = Array.isArray(data.buildings) ? data.buildings : [];
      if (!floorState.selectedBuilding || !buildings.some((b) => b.building === floorState.selectedBuilding)) {
        floorState.selectedBuilding = buildings[0]?.building || '';
      }

      buildingTabsEl.replaceChildren(
        ...buildings.map((b) => {
          const btn = createEl(
            'button',
            `floor-tab${b.building === floorState.selectedBuilding ? ' is-active' : ''}`,
            `${b.building} (${b.free}/${b.total} free)`
          );
          btn.type = 'button';
          btn.addEventListener('click', () => {
            floorState.selectedBuilding = b.building;
            floorState.selectedFloor = b.floors[0]?.floor ?? '';
            renderFloorGrid();
          });
          return btn;
        })
      );

      const activeBuildingObj = buildings.find((b) => b.building === floorState.selectedBuilding);
      const floors = activeBuildingObj?.floors || [];
      if (floorState.selectedFloor !== 'all' && !floors.some((f) => f.floor === floorState.selectedFloor)) {
        floorState.selectedFloor = floors[0]?.floor ?? 'all';
      }

      const allFloorsBtn = createEl('button', `floor-tab floor-tab--sm${floorState.selectedFloor === 'all' ? ' is-active' : ''}`, 'All Floors');
      allFloorsBtn.type = 'button';
      allFloorsBtn.addEventListener('click', () => {
        floorState.selectedFloor = 'all';
        renderFloorGrid();
      });

      floorTabsEl.replaceChildren(
        ...floors.map((f) => {
          const btn = createEl(
            'button',
            `floor-tab floor-tab--sm${floorState.selectedFloor === f.floor ? ' is-active' : ''}`,
            f.label
          );
          btn.type = 'button';
          btn.addEventListener('click', () => {
            floorState.selectedFloor = f.floor;
            renderFloorGrid();
          });
          return btn;
        }),
        allFloorsBtn
      );

      const q = searchInput.value.trim().toLowerCase();
      const statusFilter = statusSelect.value;

      const scopedRooms = (data.rooms || []).filter((room) => {
        if (floorState.selectedBuilding && room.building !== floorState.selectedBuilding) return false;
        if (floorState.selectedFloor !== 'all' && floorState.selectedFloor !== '' && room.floor !== floorState.selectedFloor) return false;
        if (statusFilter === 'free' && room.status !== 'free') return false;
        if (statusFilter === 'occupied' && !['in_class', 'reserved'].includes(room.status)) return false;
        if (statusFilter === 'maintenance' && room.status !== 'maintenance') return false;
        if (q) {
          const hay = [room.name, room.roomNumber, room.roomType, room.detail, String(room.capacity || ''), ...(room.facilities || [])]
            .join(' ')
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      const freeCount = scopedRooms.filter((r) => r.status === 'free').length;
      const busyCount = scopedRooms.filter((r) => ['in_class', 'reserved'].includes(r.status)).length;
      const maintCount = scopedRooms.filter((r) => r.status === 'maintenance').length;
      const windowLabel = data.isCustomWindow
        ? `${data.date} · ${data.startTime}–${data.endTime}`
        : `Live snapshot · ${data.date} (${data.weekday})`;
      const checkedLabel = floorState.lastCheckedAt
        ? `Checked ${floorState.lastCheckedAt} · Auto-checks every 5 min`
        : 'Auto-checks every 5 min';

      summaryStripEl.replaceChildren(
        createEl('span', 'floor-summary-meta', windowLabel),
        createEl('span', 'floor-summary-meta', `${scopedRooms.length} shown · ${freeCount} free · ${busyCount} occupied · ${maintCount} maintenance`),
        createEl('span', 'floor-summary-meta', checkedLabel)
      );

      if (!scopedRooms.length) {
        gridWrapEl.replaceChildren(createEl('div', 'empty-state', 'No classrooms or labs match these floor and filter settings.'));
        return;
      }

      const STATUS_STROKE = {
        free: '#16a34a',
        in_class: '#2563eb',
        reserved: '#d97706',
        maintenance: '#dc2626',
      };
      const STATUS_FILL = {
        free: 'rgba(22, 163, 74, 0.14)',
        in_class: 'rgba(37, 99, 235, 0.14)',
        reserved: 'rgba(217, 119, 6, 0.16)',
        maintenance: 'rgba(220, 38, 38, 0.16)',
      };

      function renderBlueprintSvg(rooms) {
        const half = Math.ceil(rooms.length / 2);
        const topRooms = rooms.slice(0, half);
        const bottomRooms = rooms.slice(half);
        const cols = Math.max(2, topRooms.length, bottomRooms.length);
        const cellW = 148;
        const gap = 14;
        const padX = 24;
        const svgW = Math.max(580, padX * 2 + cols * cellW + (cols - 1) * gap);
        const topY = 44;
        const boxH = 82;
        const corridorY = topY + boxH + 18;
        const corridorH = 38;
        const botY = corridorY + corridorH + 18;
        const svgH = bottomRooms.length ? botY + boxH + 26 : corridorY + corridorH + 26;

        const ns = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('class', 'floor-blueprint-svg');
        svg.setAttribute('viewBox', `0 0 ${svgW} ${svgH}`);
        svg.setAttribute('role', 'img');
        svg.setAttribute('aria-label', `${floorState.selectedBuilding || 'Campus'} floor blueprint`);

        const shellRect = document.createElementNS(ns, 'rect');
        shellRect.setAttribute('x', '6');
        shellRect.setAttribute('y', '6');
        shellRect.setAttribute('width', String(svgW - 12));
        shellRect.setAttribute('height', String(svgH - 12));
        shellRect.setAttribute('rx', '16');
        shellRect.setAttribute('class', 'blueprint-shell');
        svg.append(shellRect);

        const titleLabel = document.createElementNS(ns, 'text');
        titleLabel.setAttribute('x', String(padX));
        titleLabel.setAttribute('y', '28');
        titleLabel.setAttribute('class', 'blueprint-heading');
        const floorText = floorState.selectedFloor === 'all' ? 'All Floors' : (rooms[0]?.floorLabel || '');
        titleLabel.textContent = `${floorState.selectedBuilding || 'Building'} · ${floorText} — Architectural Wing View`;
        svg.append(titleLabel);

        const corr = document.createElementNS(ns, 'rect');
        corr.setAttribute('x', String(padX));
        corr.setAttribute('y', String(corridorY));
        corr.setAttribute('width', String(svgW - padX * 2));
        corr.setAttribute('height', String(corridorH));
        corr.setAttribute('rx', '8');
        corr.setAttribute('class', 'blueprint-corridor');
        svg.append(corr);

        const corrText = document.createElementNS(ns, 'text');
        corrText.setAttribute('x', String(svgW / 2));
        corrText.setAttribute('y', String(corridorY + 23));
        corrText.setAttribute('text-anchor', 'middle');
        corrText.setAttribute('class', 'blueprint-corridor-label');
        corrText.textContent = 'CENTRAL WALKWAY / STAIR & ELEVATOR CORE';
        svg.append(corrText);

        const drawWing = (list, y) => {
          list.forEach((room, idx) => {
            const x = padX + idx * (cellW + gap);
            const g = document.createElementNS(ns, 'g');
            g.setAttribute('class', `blueprint-room${floorState.selectedRoomId === room.id ? ' is-selected' : ''}`);
            g.setAttribute('tabindex', '0');
            g.setAttribute('role', 'button');
            g.setAttribute('aria-label', `${room.name}, ${STATUS_LABELS[room.status] || room.status}`);

            const rect = document.createElementNS(ns, 'rect');
            rect.setAttribute('x', String(x));
            rect.setAttribute('y', String(y));
            rect.setAttribute('width', String(cellW));
            rect.setAttribute('height', String(boxH));
            rect.setAttribute('rx', '10');
            rect.setAttribute('fill', STATUS_FILL[room.status] || STATUS_FILL.free);
            rect.setAttribute('stroke', STATUS_STROKE[room.status] || STATUS_STROKE.free);
            rect.setAttribute('stroke-width', floorState.selectedRoomId === room.id ? '3' : '1.6');

            const codeEl = document.createElementNS(ns, 'text');
            codeEl.setAttribute('x', String(x + 10));
            codeEl.setAttribute('y', String(y + 22));
            codeEl.setAttribute('class', 'blueprint-room-code');
            codeEl.textContent = String(room.roomNumber || room.name).slice(0, 14);

            const nameEl = document.createElementNS(ns, 'text');
            nameEl.setAttribute('x', String(x + 10));
            nameEl.setAttribute('y', String(y + 42));
            nameEl.setAttribute('class', 'blueprint-room-name');
            const cleanName = String(room.name || '');
            nameEl.textContent = cleanName.length > 18 ? `${cleanName.slice(0, 17)}…` : cleanName;

            const statusEl = document.createElementNS(ns, 'text');
            statusEl.setAttribute('x', String(x + 10));
            statusEl.setAttribute('y', String(y + 64));
            statusEl.setAttribute('class', 'blueprint-room-meta');
            statusEl.textContent = `${STATUS_LABELS[room.status] || room.status} · Cap ${room.capacity || '—'}`;

            g.append(rect, codeEl, nameEl, statusEl);
            const activate = () => {
              floorState.selectedRoomId = room.id;
              renderInspector(room);
              renderFloorGrid();
            };
            g.addEventListener('click', activate);
            g.addEventListener('keydown', (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                activate();
              }
            });
            svg.append(g);
          });
        };

        drawWing(topRooms, topY);
        drawWing(bottomRooms, botY);

        const wrap = createEl('div', 'floor-blueprint-scroll');
        wrap.append(svg);
        gridWrapEl.replaceChildren(wrap);
      }

      if (floorState.viewMode === 'blueprint') {
        renderBlueprintSvg(scopedRooms);
      } else {
        const cards = scopedRooms.map((room) => {
          const card = createEl(
            'button',
            `floor-room-tile floor-tile--${room.status}${floorState.selectedRoomId === room.id ? ' is-selected' : ''}`
          );
          card.type = 'button';
          const head = createEl('div', 'floor-tile-head');
          head.append(
            createEl('span', 'floor-tile-code', room.roomNumber || room.name),
            createEl('span', `floor-status-pill floor-status--${room.status}`, STATUS_LABELS[room.status] || room.status)
          );
          const nameEl = createEl('strong', 'floor-tile-name', room.name);
          const metaEl = createEl('span', 'floor-tile-meta', `${room.kind === 'lab' ? 'Lab' : 'Room'} · Cap ${room.capacity || '—'} · ${room.floorLabel}`);
          const detailEl = createEl('span', 'floor-tile-detail', room.detail);
          card.append(head, nameEl, metaEl, detailEl);

          card.addEventListener('click', () => {
            floorState.selectedRoomId = room.id;
            renderInspector(room);
            renderFloorGrid();
          });
          return card;
        });

        const grid = createEl('div', 'floor-room-grid');
        grid.append(...cards);
        gridWrapEl.replaceChildren(grid);
      }

      if (floorState.selectedRoomId) {
        const match = (data.rooms || []).find((r) => r.id === floorState.selectedRoomId);
        if (match) renderInspector(match);
      }
    }

    async function loadFloorStatus() {
      const params = new URLSearchParams();
      if (dateInput.value) params.set('date', dateInput.value);
      if (startInput.value && endInput.value && endInput.value > startInput.value) {
        params.set('startTime', startInput.value);
        params.set('endTime', endInput.value);
      }
      gridWrapEl.replaceChildren(createEl('p', 'dashboard-state', 'Loading live floor availability...'));
      try {
        const response = await fetch(`/api/campus-map/floor-status?${params.toString()}`, { credentials: 'same-origin' });
        if (response.status === 401 || response.status === 403) {
          summaryStripEl.replaceChildren();
          buildingTabsEl.replaceChildren();
          floorTabsEl.replaceChildren();
          gridWrapEl.replaceChildren(
            createEl('div', 'empty-state', 'Sign in as a student, teacher, or admin to view real-time room occupancy on the indoor floor map.')
          );
          return;
        }
        const data = await response.json();
        if (!response.ok) throw new Error(data.message || 'Unable to load floor availability.');
        floorState.lastCheckedMs = Date.now();
        floorState.lastCheckedAt = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        floorState.payload = data;
        container._floorLiveCheck?.markChecked?.();
        renderFloorGrid();
      } catch (err) {
        gridWrapEl.replaceChildren(createEl('div', 'empty-state', err.message || 'Could not load live floor map.'));
      }
    }

    gridViewBtn.addEventListener('click', () => {
      floorState.viewMode = 'grid';
      gridViewBtn.classList.add('is-active');
      blueprintViewBtn.classList.remove('is-active');
      renderFloorGrid();
    });
    blueprintViewBtn.addEventListener('click', () => {
      floorState.viewMode = 'blueprint';
      blueprintViewBtn.classList.add('is-active');
      gridViewBtn.classList.remove('is-active');
      renderFloorGrid();
    });

    liveNowBtn.addEventListener('click', () => {
      dateInput.value = todayKey;
      startInput.value = '';
      endInput.value = '';
      statusSelect.value = 'all';
      searchInput.value = '';
      loadFloorStatus();
    });
    [dateInput, startInput, endInput].forEach((input) => input.addEventListener('change', loadFloorStatus));
    statusSelect.addEventListener('change', renderFloorGrid);
    searchInput.addEventListener('input', renderFloorGrid);

    if (typeof container._floorLiveUnsub === 'function') {
      container._floorLiveUnsub();
    }
    if (typeof container._floorLiveCheck?.stop === 'function') {
      container._floorLiveCheck.stop();
    }
    if (window.CampusLive?.subscribe) {
      container._floorLiveUnsub = window.CampusLive.subscribe('floor-status', (payload) => {
        if (!document.body.contains(floorSection)) return;
        if (payload?.reason === 'periodic_class_check' && Date.now() - (floorState.lastCheckedMs || 0) < 4 * 60 * 1000) {
          return;
        }
        loadFloorStatus();
      });
    }
    if (typeof window.scheduleLiveClassCheck === 'function') {
      container._floorLiveCheck = window.scheduleLiveClassCheck(() => loadFloorStatus(), {
        shouldRun: () => document.body.contains(floorSection),
      });
    }

    loadFloorStatus();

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
    stack.append(floorSection, heroCard, embedPanel);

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
        backLink.href = 'teacher.html';
        backLink.textContent = '← Faculty portal';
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
              backLink.href = 'teacher.html';
              backLink.textContent = '← Faculty portal';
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
