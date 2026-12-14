// Build flags. In the source tree this is a development build: the Events demo (a wallet-event
// scoring demo that is not part of chat) and the test runner are shown under Settings -> Advanced.
// scripts/build-store.js replaces this file with SALIENCE_DEV = false for the Chrome Web Store
// package, which hides those dev-only parts (elements with class "devonly").
globalThis.SALIENCE_DEV = true;
if (!globalThis.SALIENCE_DEV) document.documentElement.classList.add('store');
