# Third-party notices

Derate's own software is Apache-2.0. This does not relicense third-party components, override their terms, or imply that every dependency uses Apache-2.0. The [NOTICE](NOTICE) and [license scope](LICENSES/README.md) apply to the source tree.

## Frontend and development dependencies

[The npm inventory](LICENSES/npm-dependencies.csv) is cross-checked against `pnpm-lock.yaml`. Each listed registry release has a lock integrity digest. The client graph column describes reachable dependencies in the lock, not modules proven to be embedded in every artifact. Build/test tooling, the browser runner, and platform-only packages are included separately in the inventory. Chromium and installed OS webviews are independent upstream products, not relicensed by this repository.

- Vue, Vue Router, Pinia, Element Plus and its icon component package retain their upstream terms. The Derate logo, desktop icon set and favicon are project artwork derived from [one SVG source](src/assets/chip.svg), not the Element Plus artwork or third-party branding.
- ExcelJS 4.4.0 is MIT software, Copyright (c) 2014-2019 Guyon Roche. The XLSX worker is rebuilt from the lock-installed ExcelJS source and exact browser dependencies, not the opaque upstream browser prebundle. Compatibility shims are scoped to the source-build module; there is no general Node bridge. See the [workbook dependency inventory](LICENSES/workbook-dependencies.csv) and [original workbook notices](LICENSES/workbook-third-party.txt), also emitted with the built site under legal/. The build rejects a mismatch between these declarations and the XLSX source bundle.
- fflate 0.8.2 is [MIT](LICENSES/third-party/fflate-0.8.2.txt); SSF 0.11.2 is [Apache-2.0](LICENSES/third-party/ssf-0.11.2.txt) and retains the copyright notice of SheetJS LLC; saxes 5.0.1 is [ISC](LICENSES/third-party/saxes-5.0.1.txt) and saxes 6.0.0 is [ISC](LICENSES/third-party/saxes-6.0.0.txt) (the [upstream tagged license](https://github.com/lddubeau/saxes/blob/v6.0.0/LICENSE) is omitted by npm). The application no longer fetches SheetJS from an external CDN.
- For dual-licensed npm packages use the permissive choice where applicable (e.g. MIT for JSZip, not its GPL alternative). Retain the full terms where the expression requires more than one license. Build-tool data such as caniuse-lite retains the attribution conditions in its CC BY license. Blue Oak components retain their notice obligations.
- `buffers@0.1.1` omits the license field from the npm manifest. [The author's MIT/X11 declaration](https://github.com/bitpay/node-buffers/commit/1b745ee35d33eb166e15ef1866073a07c6d7de87) applies to the byte-identical entry file; [Debian's copyright record](https://sources.debian.org/copyright/license/node-buffers/0.1.1-2/) preserves the copyright attribution and MIT terms. The precise source/version link and exception are recorded in the inventory. `svg-tags@1.0.0` and `unplugin-element-plus@0.8.0` omit npm manifest declarations but have MIT LICENSE files in their released packages.

The formal desktop MCP material is a deterministic bundle of this repository's
source and uses only explicitly allowed Node built-in modules at runtime (including `node:stream` for bounded managed transport).
The build checks its source dependency closure; it does not redistribute
Node.js, npm, node_modules or a private runtime. The existing inventories and
notices remain applicable, and any user-installed Node.js remains an
independent upstream product.

## Native dependencies

[The Cargo inventory](LICENSES/cargo-dependencies.csv) lists the full checked-in Rust lock, not just the Windows build or the headless CLI graph. Registry archives are identified by version and lock checksum; path packages belonging to this repository are excluded. Linux GTK/WebKitGTK and the Windows/macOS webviews are system prerequisites and not part of this Rust list.

The managed Windows native transport directly uses the already lock-listed
`base64` 0.22.1 for private frame encoding (MIT OR Apache-2.0). The direct
dependency adds only a root lock-graph edge, not a new upstream package,
version or checksum. Its existing inventory and license terms remain
applicable.

- Derate selects permissive options where legally equivalent alternatives are offered (e.g. MIT for unescaper, and MIT or Apache-2.0 for r-efi, not GPL/LGPL alternatives). Compound expressions such as the Unicode data/code terms may require retaining both sets of terms.
- cssparser, cssparser-macros, dtoa-short, option-ext, selectors and serialport use [MPL-2.0](https://www.mozilla.org/MPL/2.0/). They are separable, file-level copyleft dependencies, not Apache-licensed code. See the [native corresponding-source notice](LICENSES/native-corresponding-source.md) for their exact registry archives and checksums, and [Mozilla distribution guidance](https://www.mozilla.org/en-US/MPL/2.0/FAQ/). The bundle configuration attaches this notice and license directory to installers. Raw binaries redistributed separately must be accompanied by the notices.
- The webpki root certificates package is data made available under [CDLA-Permissive-2.0](LICENSES/third-party/CDLA-Permissive-2.0.txt). Keep its license text with redistributed data. SQLite's C implementation in the bundled libsqlite3-sys dependency is upstream [public-domain SQLite](https://www.sqlite.org/copyright.html); that does not change the Rust wrapper license.

## Redistribution checklist

For each distributable build, include the project license/notice and the applicable original copyright, license and NOTICE texts for components actually redistributed; preserve embedded notices and provide matching source access where required. Do not copy development-only binaries or license the operating system components as part of Derate. Reconcile the generated bundle, including prebuilt third-party internals, with these inventories. Neither an inventory nor a successful source/CI build alone constitutes binary redistribution clearance.

Private archive contents, signed historical governance material, and manufacturer source documents are not included in these licenses or the public tree. A path, SHA-256, or citation is a reference, not a copy of or grant over the underlying work.
