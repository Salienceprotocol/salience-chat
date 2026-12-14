// v2 design helpers: suggestion chips in the empty chat, and the empty-state markup reused by showMessages().
(() => {
  const box = document.getElementById('messages');
  const empty = box.querySelector('.empty');
  if (empty) window.EMPTY_CHAT = empty.outerHTML;
  box.addEventListener('click', e => {
    const b = e.target.closest('[data-suggest]');
    if (!b) return;
    const input = document.getElementById('input');
    input.value = b.dataset.suggest;
    input.focus();
  });
})();
