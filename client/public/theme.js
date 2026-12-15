// Sets the chosen theme (light or dark) before the page is first drawn, so it never flashes the
// other one. A file, not an inline script: the app's Content-Security-Policy runs only its own
// files. The key and values match client/src/app/settings/prefs.ts; anything else means "follow
// the system setting", which needs nothing set.
(function () {
  try {
    var theme = localStorage.getItem('markdown-notebook.theme');
    if (theme === 'light' || theme === 'dark') document.documentElement.setAttribute('data-theme', theme);
  } catch (e) {
    // Storage turned off: follow the system setting.
  }
})();
