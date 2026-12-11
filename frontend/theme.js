(() => {
  const storageKey = "campus-space-theme";
  const CAMPUS_TIMEZONE = "Asia/Kolkata";
  const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

  function readSavedTheme() {
    try {
      const fromLocal = window.localStorage?.getItem(storageKey);
      if (fromLocal === "dark" || fromLocal === "light") return fromLocal;
    } catch (_) {}
    try {
      const fromSession = window.sessionStorage?.getItem(storageKey);
      if (fromSession === "dark" || fromSession === "light") return fromSession;
    } catch (_) {}
    return "light";
  }

  function persistTheme(theme) {
    try { window.localStorage?.setItem(storageKey, theme); } catch (_) {}
    try { window.sessionStorage?.setItem(storageKey, theme); } catch (_) {}
  }

  let currentTheme = readSavedTheme();
  let serverTimeOffsetMs = 0;

  function applyTheme(theme) {
    currentTheme = theme;
    document.documentElement.dataset.theme = theme;
    document.body.dataset.theme = theme;

    const themeColor = document.querySelector('meta[name="theme-color"]');
    if (themeColor) themeColor.content = theme === "dark" ? "#0e1c2b" : "#f2f7fc";

    const toggle = document.querySelector(".theme-toggle");
    if (toggle) {
      toggle.textContent = theme === "dark" ? "☀ Light mode" : "☾ Dark mode";
      toggle.setAttribute("aria-label", `Switch to ${theme === "dark" ? "light" : "dark"} mode`);
      toggle.setAttribute("aria-pressed", String(theme === "dark"));
    }
  }

  function initializeThemeControl() {
    applyTheme(currentTheme);

    const toggle = document.createElement("button");
    toggle.className = "theme-toggle";
    toggle.type = "button";
    toggle.addEventListener("click", () => {
      const nextTheme = currentTheme === "dark" ? "light" : "dark";
      persistTheme(nextTheme);
      applyTheme(nextTheme);
    });

    const header = document.querySelector("header");
    if (header) header.append(toggle);
    else document.body.append(toggle);

    applyTheme(currentTheme);
  }

  function nowInServerClock() {
    return new Date(Date.now() + serverTimeOffsetMs);
  }

  function minuteOfDay(value) {
    const match = /^(\d{1,2}):([0-5]\d)(?:\s*(AM|PM))?$/i.exec(String(value || "").trim());
    if (!match) return null;
    let hour = Number(match[1]);
    const minute = Number(match[2]);
    if (hour < 0 || hour > 24 || (match[3] && (hour < 1 || hour > 12)) || (hour === 24 && minute !== 0)) {
      return null;
    }
    if (match[3]) {
      hour %= 12;
      if (match[3].toUpperCase() === "PM") hour += 12;
    }
    return hour * 60 + minute;
  }

  let campusPartsFormatter = null;
  function getCampusDateParts(date = nowInServerClock()) {
    const target = date instanceof Date ? date : new Date(date);
    try {
      if (!campusPartsFormatter) {
        campusPartsFormatter = new Intl.DateTimeFormat("en-US", {
          timeZone: CAMPUS_TIMEZONE,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          weekday: "long",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hourCycle: "h23",
        });
      }
      const map = {};
      campusPartsFormatter.formatToParts(target).forEach((part) => {
        if (part.type !== "literal") map[part.type] = part.value;
      });
      const rawHour = Number(map.hour);
      const hours = rawHour === 24 ? 0 : rawHour;
      const minutes = Number(map.minute);
      const weekday = map.weekday || WEEKDAYS[target.getDay()];
      return {
        dateKey: `${map.year}-${map.month}-${map.day}`,
        weekday,
        hours,
        minutes,
        minutesOfDay: hours * 60 + minutes,
      };
    } catch (_) {
      const hours = target.getHours();
      const minutes = target.getMinutes();
      return {
        dateKey: `${target.getFullYear()}-${String(target.getMonth() + 1).padStart(2, "0")}-${String(target.getDate()).padStart(2, "0")}`,
        weekday: WEEKDAYS[target.getDay()],
        hours,
        minutes,
        minutesOfDay: hours * 60 + minutes,
      };
    }
  }

  function formatClockTime(date = nowInServerClock()) {
    return date.toLocaleTimeString([], {
      timeZone: CAMPUS_TIMEZONE,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  }

  function formatClockDate(date = nowInServerClock()) {
    return date.toLocaleDateString([], {
      timeZone: CAMPUS_TIMEZONE,
      weekday: "short",
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  }

  function getClassStatus(entry, now = nowInServerClock()) {
    if (!entry) return { state: "other_day", label: "", shortLabel: "" };
    const parts = getCampusDateParts(now);
    const todayName = parts.weekday;
    if (String(entry.day || "").trim().toLowerCase() !== todayName.toLowerCase()) {
      return { state: "other_day", label: entry.day || "", shortLabel: "" };
    }
    const startMin = minuteOfDay(entry.startTime);
    const endMin = minuteOfDay(entry.endTime);
    if (startMin === null || endMin === null || endMin <= startMin) {
      return { state: "scheduled", label: "Scheduled today", shortLabel: "Today" };
    }
    const nowMin = parts.minutesOfDay;
    if (startMin <= nowMin && nowMin < endMin) {
      const remainingMin = endMin - nowMin;
      return {
        state: "live",
        label: `Live Now · ${remainingMin}m left`,
        shortLabel: "LIVE",
        remainingMin,
      };
    }
    if (startMin > nowMin) {
      const startsInMin = startMin - nowMin;
      if (startsInMin <= 60) {
        return {
          state: "upcoming",
          label: `Starts in ${startsInMin}m`,
          shortLabel: `${startsInMin}m`,
          startsInMin,
        };
      }
      return { state: "scheduled", label: "Upcoming today", shortLabel: "Today", startsInMin };
    }
    return { state: "ended", label: "Completed", shortLabel: "Ended" };
  }

  function getRoomLiveStatus(roomId, timetable = [], now = nowInServerClock()) {
    const roomEntries = (Array.isArray(timetable) ? timetable : []).filter(
      (e) => e && e.active !== false && e.classroomId === roomId
    );
    if (!roomEntries.length) {
      return { hasSchedule: false, inClass: false, currentEntry: null, nextEntry: null, availability: "unknown" };
    }
    const parts = getCampusDateParts(now);
    const todayName = parts.weekday;
    const nowMin = parts.minutesOfDay;
    const todayEntries = roomEntries
      .filter((e) => String(e.day || "").trim().toLowerCase() === todayName.toLowerCase())
      .map((e) => ({ entry: e, startMin: minuteOfDay(e.startTime), endMin: minuteOfDay(e.endTime) }))
      .filter((x) => x.startMin !== null && x.endMin !== null)
      .sort((a, b) => a.startMin - b.startMin);

    const active = todayEntries.find((x) => x.startMin <= nowMin && nowMin < x.endMin);
    const next = todayEntries.find((x) => x.startMin > nowMin);
    return {
      hasSchedule: true,
      inClass: Boolean(active),
      currentEntry: active ? active.entry : null,
      nextEntry: next ? next.entry : null,
      availability: active ? "busy" : "free",
    };
  }

  window.CampusLiveClock = {
    timeZone: CAMPUS_TIMEZONE,
    now: () => nowInServerClock(),
    minuteOfDay,
    getCampusParts: getCampusDateParts,
    weekdayName: (date = nowInServerClock()) => getCampusDateParts(date).weekday,
    formatClockTime,
    formatClockDate,
    getClassStatus,
    getRoomLiveStatus,
  };

  function initializeLiveClock() {
    if (document.getElementById("live-digital-clock")) return;

    const clock = document.createElement("aside");
    clock.id = "live-digital-clock";
    clock.className = "live-digital-clock";
    clock.setAttribute("aria-label", "Live digital clock (IST)");

    const dot = document.createElement("span");
    dot.className = "live-clock-dot";
    dot.setAttribute("aria-hidden", "true");

    const readout = document.createElement("div");
    readout.className = "live-clock-readout";

    const timeEl = document.createElement("span");
    timeEl.className = "live-clock-time";

    const dateEl = document.createElement("small");
    dateEl.className = "live-clock-date";

    readout.append(timeEl, dateEl);
    clock.append(dot, readout);
    document.body.append(clock);

    let lastMinuteKey = "";

    function updateClock() {
      const now = nowInServerClock();
      const parts = getCampusDateParts(now);
      timeEl.textContent = formatClockTime(now);
      dateEl.textContent = formatClockDate(now);
      const minuteKey = `${parts.dateKey}-${parts.hours}-${parts.minutes}`;
      if (lastMinuteKey && lastMinuteKey !== minuteKey) {
        window.dispatchEvent(new CustomEvent("campusspace:clock-minute", { detail: { now, parts } }));
      }
      lastMinuteKey = minuteKey;
    }

    updateClock();
    window.setInterval(() => {
      if (!document.hidden) updateClock();
    }, 1000);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) updateClock();
    });

    if (typeof fetch === "function") {
      fetch("/api/health", { cache: "no-store" })
        .then((res) => (res.ok ? res.json() : null))
        .then((health) => {
          const parsed = health?.serverTime ? Date.parse(health.serverTime) : NaN;
          if (!Number.isNaN(parsed)) {
            const delta = parsed - Date.now();
            if (Math.abs(delta) > 3000) {
              serverTimeOffsetMs = delta;
              updateClock();
            }
          }
        })
        .catch(() => {});
    }
  }

  function initSharedControls() {
    initializeThemeControl();
    initializeLiveClock();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initSharedControls, { once: true });
  } else {
    initSharedControls();
  }

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("/sw.js").catch(() => null);
    }, { once: true });
  }
})();
