# Third-party notices

Salience Chat is licensed under the Apache License 2.0 (see `LICENSE`). It bundles or installs the
following third-party components. Versions were read from the bundled files.

## Bundled in the extension (`extension/vendor/`)

### Transformers.js 4.3.2 (`transformers.min.js`)

- Source: https://github.com/huggingface/transformers.js
- License: Apache License 2.0. The license text shipped with it is `extension/vendor/transformers-LICENSE.txt`
  (identical to the Apache 2.0 text in `LICENSE`).
- The minified bundle includes ONNX Runtime Web's JavaScript API (see below) and small helper libraries
  that are part of the Transformers.js distribution; their notices are covered by the upstream packages.

### ONNX Runtime Web 1.31.0-dev (`ort-wasm-simd-threaded.asyncify.mjs`, `ort-wasm-simd-threaded.asyncify.wasm`, and the runtime code inside `transformers.min.js`)

- Source: https://github.com/microsoft/onnxruntime (package `onnxruntime-web`; version strings in the bundle: web `1.31.0-dev.20260914-8d85527a0`, common `1.31.0-dev.20260911-2a43ec07e`)
- License: MIT License, Copyright (c) Microsoft Corporation. Full text: https://github.com/microsoft/onnxruntime/blob/main/LICENSE
- ONNX Runtime's own third-party notices: https://github.com/microsoft/onnxruntime/blob/main/ThirdPartyNotices.txt
- Note: the bundled files carry no license header; the license above is that of the upstream project.

MIT License text (as used by ONNX Runtime):

```
MIT License

Copyright (c) Microsoft Corporation

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Embedding model: all-MiniLM-L6-v2, ONNX conversion (`models/Xenova/all-MiniLM-L6-v2/`)

- Original model: `sentence-transformers/all-MiniLM-L6-v2` (the `_name_or_path` in the bundled `config.json`),
  https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2 — license stated on the model card: Apache License 2.0.
- ONNX / quantized conversion: https://huggingface.co/Xenova/all-MiniLM-L6-v2 (files `model_quantized.onnx`,
  `tokenizer.json`, `tokenizer_config.json`, `config.json`).
- Note: no license file is bundled with the model files. Check both model cards before publishing and keep
  this entry in step with them.

## Installed by the Windows installer

### Node.js (`bridge/node/node.exe`)

- `installer/build.js` copies the `node.exe` it runs on into the installer as the bridge's runtime
  (the version is printed when the installer is built and shown in Settings → Advanced).
- Source and license: https://github.com/nodejs/node/blob/main/LICENSE (MIT License for Node.js, plus the
  licenses of the components it includes, all listed in that file).
- The license text for the bundled version is `installer/node-LICENSE.txt` (its version is in
  `installer/node-LICENSE.version`); setup installs it as `bridge/node/LICENSE`. `installer/build.js` refuses to
  build if that version differs from the Node.js it bundles.

## Used but not bundled

These are not part of this package. The bridge runs them if they are already on the PC, or downloads
them from the vendor when you ask it to; each is under its vendor's own license and terms:

- **Claude Code** (Anthropic): downloaded from Anthropic only when you click *Install Claude Code*.
- **Codex CLI** (OpenAI): found on PATH, in an npm global install, or in the ChatGPT VS Code extension.
