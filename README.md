# Derate

Derate is an offline-first electronics workbench built with Tauri, Vue, TypeScript, and Rust. It can interpret part numbers, match BOM rows, compare component specifications, run circuit calculations, and work with a local component catalog without an account or backend.

On a fresh desktop profile, you can search the [bundled reference catalog](docs/catalog-reference-seed.md) by exact value or identifier, inspect its linked reference evidence, and enter parameters into any calculator. The bundled Seed is read-only (`embedded` / `reference`) and contains project-authored synthetic examples—not orderable manufacturer part numbers; verified recommendation and reverse binding into calculators require an explicitly authorized external Catalog 1.0 package. BOM import and selection import/export support **.xlsx** and **.csv**. Convert legacy **.xls** files before importing them.

## Get started

Use the Node version in [.nvmrc](.nvmrc), pnpm 10.15.0, Rust 1.88.0+, Git, and OpenSSH (including `ssh-keygen`). For desktop development, install [Tauri's platform prerequisites](https://v2.tauri.app/start/prerequisites/): MSVC build tools and WebView2 on Windows, the Xcode command-line tools on macOS, or the GTK/WebKitGTK and other native development packages on Linux.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open [127.0.0.1:5173](http://127.0.0.1:5173). No private configuration is required. For native development, use `node build/release.cjs dev` instead. Browser mode does not provide native file pickers, serial ports, or Catalog writes. Desktop users can manage their local Catalog from Settings.

Public builds do not check for updates in the background. Use [GitHub Releases](https://github.com/deratelab/derate/releases) to check manually. Feedback stays local by default. Never put secrets in client-side `VITE_*` configuration.

## Verify and build

```sh
pnpm build:tools
pnpm ts:check:tauri
pnpm ts:check:tools
pnpm lint:eslint
pnpm lint:style
pnpm test:unit
pnpm test:ui
pnpm test:integration
cargo test --locked --manifest-path src-tauri/Cargo.toml
pnpm exec playwright install chromium
pnpm verify e2e --suite routing,workbench,catalog
node build/release.cjs build -- --debug --no-bundle -- --locked
```

Build before the first type check to generate component and auto-import declarations. On Ubuntu CI (or a clean Ubuntu development machine), use `pnpm exec playwright install --with-deps chromium` to install browser dependencies too. The browser harness is not a native installer or WebView test. CI is defined for Windows, macOS, and Linux; it does not sign, notarize, or publish packages. A headless catalog CLI can be built without the desktop feature and its native dependencies.

## Catalog and contributing

- [Derate Catalog Package 1.0 specification and CLI](docs/catalog-package.md): build or validate an interchange archive with `derate-catalog`. The desktop imports Catalog 1.0. Older Catalog archives are rejected; see the [migration and recovery notes](docs/catalog-package.md#retired-archive-formats-and-database-recovery). An integrity digest is not a signature.
- [Architecture](docs/architecture.md) and [development guide (中文)](docs/development.md): implementation, testing, and contribution guidance. `src/` is the app, `src-tauri/` the native host and catalog core, `tests/` the regressions, and `tools/` the development and data tools.
- Historical governance and source archives are not part of the public tree. The standard test commands use public fixtures; authorized maintainers can run [the separate private replay](docs/development.md#private-evidence-replay). A clean public checkout does not inherit historical Git objects or establish approval of historical signatures.

## Licensing

Project code and documentation (including the explanatory prose of [docs/catalog-reference-seed.md](docs/catalog-reference-seed.md)) are licensed under [Apache-2.0](LICENSE) unless otherwise marked. See [NOTICE](NOTICE) and [the licensing scope and third-party notices](LICENSES/README.md) for retained upstream terms. The [Catalog 1.0](docs/catalog-package.md) specification uses CC BY 4.0; the project-authored virtual reference parameter tables and bundled Seed data use CC0 1.0. These grants do not cover external evidence or third-party works.
