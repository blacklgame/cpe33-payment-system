/* Navigation drawer + Modern Dark/Light Theme Toggle */
(function () {
  var STORAGE_KEY = "color-scheme";
  var mql = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

  function getMeta() {
    var meta = document.querySelector('meta[name="color-scheme"]');
    if (!meta) {
      meta = document.createElement("meta");
      meta.name = "color-scheme";
      meta.content = "light dark";
      document.head.appendChild(meta);
    }
    return meta;
  }

  function getStoredScheme() {
    try {
      var v = localStorage.getItem(STORAGE_KEY);
      return v === "light" || v === "dark" ? v : null;
    } catch (_) {
      return null;
    }
  }

  function getSystemScheme() {
    return mql && mql.matches ? "dark" : "light";
  }

  function applyMeta(scheme) {
    getMeta().content = scheme === "light" || scheme === "dark" ? scheme : "light dark";
  }

  function toggleColorScheme() {
    var metaContent = getMeta().content;
    var rendered = (metaContent === "light" || metaContent === "dark")
      ? metaContent
      : getSystemScheme();
    var target = rendered === "dark" ? "light" : "dark";
    var system = getSystemScheme();

    try {
      if (target !== system) {
        localStorage.setItem(STORAGE_KEY, target);
        applyMeta(target);
      } else {
        localStorage.removeItem(STORAGE_KEY);
        applyMeta("light dark");
      }
    } catch (_) {
      // Storage blocked — still apply in-memory for this page
      applyMeta(target);
    }
  }

  // Keep open tabs in sync when preference changes in another tab
  window.addEventListener("storage", function (e) {
    if (e.key === STORAGE_KEY) {
      applyMeta(e.newValue);
    }
  });

  // React to OS theme changes only when following system preference (never erase stored override)
  if (mql && typeof mql.addEventListener === "function") {
    mql.addEventListener("change", function () {
      if (!getStoredScheme()) {
        applyMeta("light dark");
      }
    });
  }

  function buildThemeToggleButton() {
    var btn = document.createElement("button");
    btn.type = "button";
    btn.id = "themeToggle";
    btn.className = "theme-toggle-btn";
    btn.setAttribute("title", "สลับธีมสว่าง / มืด");
    btn.innerHTML =
      '<span class="theme-opt-to-light">' +
        '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
          '<circle cx="12" cy="12" r="4"/>' +
          '<path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>' +
        '</svg>' +
        '<span class="theme-toggle-label">Light</span>' +
        '<span class="sr-only">Switch to light theme</span>' +
      '</span>' +
      '<span class="theme-opt-to-dark">' +
        '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
          '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>' +
        '</svg>' +
        '<span class="theme-toggle-label">Dark</span>' +
        '<span class="sr-only">Switch to dark theme</span>' +
      '</span>';
    btn.addEventListener("click", toggleColorScheme);
    return btn;
  }

  document.addEventListener("DOMContentLoaded", function () {
    // 1. Mobile navigation hamburger menu
    var toggleBtn = document.getElementById("navToggle");
    var navLinks = document.querySelector(".nav-links");

    if (toggleBtn && navLinks) {
      toggleBtn.addEventListener("click", function (e) {
        e.stopPropagation();
        navLinks.classList.toggle("open");
      });

      document.addEventListener("click", function (e) {
        if (!navLinks.contains(e.target) && !toggleBtn.contains(e.target)) {
          navLinks.classList.remove("open");
        }
      });
    }

    // 2. Inject theme toggle button into header (always visible on desktop & mobile)
    var header = document.querySelector("header");
    if (header && !document.getElementById("themeToggle")) {
      var themeBtn = buildThemeToggleButton();
      var controls = document.createElement("div");
      controls.className = "header-controls";
      controls.appendChild(themeBtn);
      if (toggleBtn && toggleBtn.parentNode === header) {
        controls.appendChild(toggleBtn);
      }
      header.appendChild(controls);
    }
  });
})();
