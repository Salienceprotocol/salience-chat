// Links used by the setup guide in the panel.
// bridgeDownload: the download page of the bridge setup (the GitHub release of salience-chat). While it is
// empty, the guide's Download button opens the website instead, and scripts/build-store.js prints a warning.
// githubRepo: "owner/salience-chat" once the GitHub repo is public. It turns on the one-line install command in the
// guide (irm https://github.com/<githubRepo>/releases/latest/download/install.ps1 | iex); installer/build.js
// reads it to write dist/install.ps1. While empty, the guide shows only the setup download.
globalThis.SALIENCE_LINKS = {
  githubRepo: 'Salienceprotocol/salience-chat',
  bridgeDownload: 'https://github.com/Salienceprotocol/salience-chat/releases/latest',
  website: 'https://claude.ai/artifact/AAWwRyayfFgchF5pe3ji6X',
};
