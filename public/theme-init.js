(function () {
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
