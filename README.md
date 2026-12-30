# Derate

Derate is an offline-first electronics workbench built with Tauri, Vue, TypeScript, and Rust. It can interpret part numbers, match BOM rows, compare component specifications, run circuit calculations, and work with a local component catalog without an account or backend.

## Get started

In the desktop app, search the [bundled reference catalog](docs/catalog-reference-seed.md) by exact value or identifier. Try `DERATE-DEMO-R0603-10K`, inspect its linked evidence, and enter 10 kΩ in the resistor network calculator's voltage divider mode. The read-only Seed contains synthetic examples with no orderable manufacturer part numbers.

Verified recommendations require an external Catalog 1.0 package that you explicitly authorize for selection. When you start a selection from a calculator, you can send eligible rule-generated component values back to it. Those candidates remain unverified.

BOM import and selection import/export support **.xlsx** and **.csv**; BOM import also accepts **.tsv**. Convert legacy **.xls** files before importing them. Use custom import to specify the separator and physical header row if automatic detection is ambiguous. XLSX import applies the business limits to the selected sheet's used data range and decoded text, not to empty formatting or encoded XML text. Delimited export prefixes formula-like text with an apostrophe and import preserves that safe literal text.

During BOM import, confirm whether `Comment` (including `Comment (备注)`) should stay mapped to notes. Use a dedicated column such as `DNP` or `Fitted` for placement. Qualified headers such as `非DNP` and `DNP原因` do not control placement automatically. Use custom import to assign a placement role explicitly.

In the BOM results table, the header checkbox selects only eligible rows on the current page. Use the toolbar to select all eligible filtered rows, with total and outside-filter counts shown separately. Uninstalled and disputed-placement rows cannot be selected. Clear an individual target independently of checked rows; the source and confirmation history remain. Open a candidate dropdown to load its options; focus alone does not load them. The BOM workbench keeps the main result columns visible, provides a separate accessible file picker and a shared drop/paste area (one file per drop, with no partial import on multi-file drops), and can filter pending or abnormal rows separately (the counts may overlap). Successful matching with no newer draft collapses the input; failure, cancellation or new edits leave it open. Use the row actions to review or copy the complete original text and part number.

Smart selection keeps the input at the top during queries, with keyboard-accessible mode controls and read-only records below the input. Results retain their submitted conditions; edit the draft and the previous query remains visible and copyable.

LDO, resistor network, and Class-D calculator presets require valid active fields. Switching modes keeps the original hidden drafts; saving repairs invalid hidden fields only in the saved preset. Restoring explicitly loads the validated saved values.

Public builds do not check for updates in the background. Use [GitHub Releases](https://github.com/deratelab/derate/releases) to check manually. Feedback stays local by default.

## Development

Use the Node version in [.nvmrc](.nvmrc), pnpm 10.15.0, Rust 1.88.0+, Git, and OpenSSH (including `ssh-keygen`). For desktop development, install [Tauri's platform prerequisites](https://v2.tauri.app/start/prerequisites/): MSVC build tools and WebView2 on Windows, the Xcode command-line tools on macOS, or the GTK/WebKitGTK and other native development packages on Linux.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open [127.0.0.1:5173](http://127.0.0.1:5173). No private configuration is required. For native development, use `node build/release.cjs dev` instead. Browser mode does not provide native file pickers, serial ports, or Catalog writes. Desktop users can manage their local Catalog from Settings.

Never put secrets in client-side `VITE_*` configuration.

## Verify and build

```sh
pnpm build:tools
pnpm ts:check:tauri
pnpm ts:check:tools
pnpm lint:eslint
pnpm lint:style
pnpm lint:format
pnpm test:unit
pnpm test:ui
pnpm test:integration
cargo test --locked --manifest-path src-tauri/Cargo.toml
pnpm exec playwright install chromium
pnpm exec playwright test
node build/release.cjs build -- --debug --no-bundle -- --locked
```

Run `pnpm build:tools` before the first type check to generate component declarations. On a clean Ubuntu machine, use `pnpm exec playwright install --with-deps chromium` to install browser dependencies too. Browser tests cover the web layer only. CI runs on Windows, macOS, and Linux without signing, notarizing, or publishing packages. You can build the headless Catalog CLI without the desktop feature and its native dependencies.

## Catalog and contributing

- [Derate Catalog Package 1.0 specification and CLI](docs/catalog-package.md): build or validate an interchange archive with `derate-catalog`. The desktop imports Catalog 1.0. Older Catalog archives are rejected; see the [migration and recovery notes](docs/catalog-package.md#retired-archive-formats-and-database-recovery). An integrity digest is not a signature.
- [AI coding guidelines](AGENTS.md) cover project boundaries, Catalog trust rules, and which checks to run for each change.
- [Architecture](docs/architecture.md) and [development guide (中文)](docs/development.md): implementation, testing, and contribution guidance. `src/` is the app, `src-tauri/` the native host and catalog core, `tests/` the regressions, and `tools/` the development and data tools.
- Standard tests use public fixtures and require no private data. Authorized maintainers can run [the separate private replay](docs/development.md#private-evidence-replay).

## Licensing

Project code and documentation (including the explanatory prose of [docs/catalog-reference-seed.md](docs/catalog-reference-seed.md)) are licensed under [Apache-2.0](LICENSE) unless otherwise marked. See [NOTICE](NOTICE) and [the licensing scope and third-party notices](LICENSES/README.md) for retained upstream terms. The [Catalog 1.0](docs/catalog-package.md) specification uses CC BY 4.0; the project-authored virtual reference parameter tables and bundled Seed data use CC0 1.0. These grants do not cover external evidence or third-party works.
