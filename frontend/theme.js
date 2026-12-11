(() => {
  const storageKey = "campus-space-theme";
  const savedTheme = window.sessionStorage.getItem(storageKey);
  let currentTheme = savedTheme === "dark" ? "dark" : "light";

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
      window.sessionStorage.setItem(storageKey, nextTheme);
      applyTheme(nextTheme);
    });

    const header = document.querySelector("header");
    if (header) header.append(toggle);
    else document.body.append(toggle);

    applyTheme(currentTheme);
  }

  function initializeLiveClock() {
    if (document.getElementById("live-digital-clock")) return;

    const clock = document.createElement("aside");
    clock.id = "live-digital-clock";
    clock.className = "live-digital-clock";
    clock.setAttribute("aria-label", "Live digital clock");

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

    function updateClock() {
      const now = new Date();
      timeEl.textContent = now.toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
      dateEl.textContent = now.toLocaleDateString([], {
        weekday: "short",
        month: "short",
        day: "numeric",
        year: "numeric",
      });
    }

    updateClock();
    window.setInterval(() => {
      if (!document.hidden) updateClock();
    }, 1000);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) updateClock();
    });
  }

  const CLASS_STATUS_INTERVAL_MS = 5 * 60 * 1000;
  window.CAMPUS_CLASS_STATUS_INTERVAL_MS = CLASS_STATUS_INTERVAL_MS;
  window.getLiveClassSlotStatus = function getLiveClassSlotStatus(entry, now = new Date()) {
    if (!entry || !entry.day || !entry.startTime || !entry.endTime) return null;
    const todayName = new Intl.DateTimeFormat("en-US", { weekday: "long" }).format(now);
    if (String(entry.day).toLowerCase() !== todayName.toLowerCase()) return null;
    const parseMin = (hhmm) => {
      const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || "").trim());
      return m ? Number(m[1]) * 60 + Number(m[2]) : null;
    };
    const start = parseMin(entry.startTime);
    const end = parseMin(entry.endTime);
    if (start === null || end === null || end <= start) return null;
    const nowMin = now.getHours() * 60 + now.getMinutes();
    if (nowMin >= start && nowMin < end) return { status: "in_class", label: "In Class Now" };
    if (nowMin < start) return { status: "upcoming", label: "Upcoming Today" };
    return { status: "completed", label: "Completed" };
  };
  window.scheduleLiveClassCheck = function scheduleLiveClassCheck(checkFn, options = {}) {
    if (typeof checkFn !== "function") return { stop() {}, markChecked() {} };
    const intervalMs = Number(options.intervalMs) > 0 ? Number(options.intervalMs) : CLASS_STATUS_INTERVAL_MS;
    const shouldRun = typeof options.shouldRun === "function" ? options.shouldRun : () => true;
    let lastCheckedMs = Date.now();
    let timerId = null;

    function markChecked() {
      lastCheckedMs = Date.now();
    }

    function runTick() {
      if (document.hidden || !shouldRun()) return;
      lastCheckedMs = Date.now();
      try {
        Promise.resolve(checkFn()).catch(() => {});
      } catch (_) {}
    }

    function onVisibilityChange() {
      if (!document.hidden && Date.now() - lastCheckedMs >= intervalMs && shouldRun()) {
        runTick();
      }
    }

    timerId = window.setInterval(runTick, intervalMs);
    document.addEventListener("visibilitychange", onVisibilityChange);

    return {
      markChecked,
      stop() {
        if (timerId !== null) {
          window.clearInterval(timerId);
          timerId = null;
        }
        document.removeEventListener("visibilitychange", onVisibilityChange);
      },
    };
  };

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
