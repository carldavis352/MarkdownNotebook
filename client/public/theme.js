// Sets the chosen theme (light or dark) and colour palette before the page is first drawn, so it
// never flashes the others. A file, not an inline script: the app's Content-Security-Policy runs
// only its own files. The keys and values match client/src/app/settings/prefs.ts; anything else
// means the defaults (follow the system setting; the Classic palette), which need nothing set.
(function () {
  try {
    var theme = localStorage.getItem('markdown-notebook.theme');
    if (theme === 'light' || theme === 'dark') document.documentElement.setAttribute('data-theme', theme);
    var palette = localStorage.getItem('markdown-notebook.palette');
    if (palette === 'sage') document.documentElement.setAttribute('data-palette', palette);
  } catch (e) {
    // Storage turned off: the defaults.
  }
})();
