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
