(function () {
  // Vercel Web Analytics queue stub (external file to stay strict-CSP compliant)
  window.va = window.va || function () {
    (window.vaq = window.vaq || []).push(arguments);
  };

  try {
    var saved = localStorage.getItem("color-scheme");
    if (saved === "light" || saved === "dark") {
      var meta = document.querySelector('meta[name="color-scheme"]');
      if (meta) meta.content = saved;
    }
  } catch (_) {
    // Ignore storage errors and keep system default
  }
})();
