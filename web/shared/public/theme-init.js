// Applies the saved theme before the app renders (no light/dark flash).
// External file (not inline) so it is allowed by the server's Content-Security-Policy.
// "system" (the default) follows the OS; settingsStore takes over after load.
(function () {
  var theme = 'system';
  try {
    theme = (JSON.parse(localStorage.getItem('lanova.settings') || '{}').theme) || 'system';
  } catch (e) {}
  var dark = theme === 'dark' || (theme !== 'light' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', dark);
})();
