// Applies the saved theme before the panel paints (no flash). Themes: system | light | dark | black.
(function () {
  try { var t = localStorage.getItem('theme') || 'system'; if (t !== 'system') document.documentElement.setAttribute('data-theme', t); } catch (e) {}
})();
