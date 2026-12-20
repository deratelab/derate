# Working on Derate

Derate is an offline electronics workbench built with Tauri 2, Vue 3, TypeScript, and Rust. It supports part number parsing, BOM matching, component selection, circuit calculations, and a local catalog. The app and public tests run without an account, a backend, or private data.

## Where to start

- See the [README](README.md) for setup and the [development guide](docs/development.md) for code and tests by task.
- The [architecture guide](docs/architecture.md) defines [module boundaries](docs/architecture.md#engineering-boundaries), [extension rules](docs/architecture.md#extension-contract), and [testing standards](docs/architecture.md#testing-contract).
- Follow the [Catalog 1.0 specification](docs/catalog-package.md) for package and CLI changes. Check [licensing and notices](LICENSES/README.md) before adding third-party code, dependencies, or data.
- Consult the [release guide](docs/发布与在线更新.md) for builds, signing, and updates.

## Repository map

| Path | Responsibility |
| --- | --- |
| `src/app/` | Desktop and validation entry points, routing, Pinia setup |
| `src/stores/`, `src/composables/` | Application state and shared Vue composables |
| `src/views/`, `src/components/` | Pages and reusable UI |
| `src/features/` | Application services, workers, `materials/part-number/` (input, matching, candidate evaluation), `catalog/` (state), and `catalog-records/` (record and verification models) |
| `src/domain/electrical/`, `src/domain/part-number/` | Pure circuit calculations, rule core, manufacturer coding definitions, and domain types |
| `src/shared/` | Shared numeric and unit utilities |
| `src/infrastructure/` | Desktop, Catalog IPC, and file adapters |
| `src-tauri/src/catalog_format/` | Package validation shared by the desktop app and headless CLI |
| `src-tauri/src/desktop/` | Desktop/validation hosts, native commands (`commands/`), and Catalog imports, persistence, and local access (`catalog/`) |
| `src-tauri/catalog/` | Parameter definitions and protocol fixtures |
| `tests/`, `src-tauri/tests/` | Frontend and tooling tests, Rust integration tests. Rust unit tests live alongside the code. |
| `tools/`, `build/` | Development CLI, architecture checks, browser tests, maintenance and build scripts |

## Engineering constraints

- Use public module entry points. Keep `src/shared/` independent of `src/domain/` and keep calculations and manufacturer rules independent of UI, state management, and IPC. Views consume evaluation results without recalculating scores or granting trust.
- In new or modified files, use `@/` across top-level modules under `src/`, relative imports within a module, and static string literals for local `import()` and `require()`. Preserve documented exceptions. Do not introduce `#/` or rewrite unrelated imports.
- Preserve units, precision, boundary behavior, and full part number identity across calculations, parsing, and exports. Distinguish missing values, invalid input, and valid zeroes.
- Do not reformat files or normalize imports in a rule's frozen dependency closure. When rule sources or their dependencies change, recompute and verify `contentHash` against the actual files. Preserve independent mutation tests.
- Accept only `derate.catalog/1.0`. Follow the [import contract](docs/architecture.md#catalog-ingestion-entries) and reject legacy, mixed-format, or malformed packages. Digests verify integrity only. CLI validation grants no local trust.
- Keep search visibility, automatic recommendation, and manual selection separate. The bundled Seed is reference-only. Verified automatic selection requires an eligible record from an authorized external Catalog source. Exclude Catalog drafts, revoked records, and shadowed records from automatic recommendations and generation.
- BOM matching may fill an empty target with an eligible rule-generated draft. Keep it unverified and never mark it as recommended.
- Rust controls file access, imports, and SQLite writes. Leave rejected databases and their companion files untouched. Minimize IPC permissions and isolate validation from production. Keep private configuration and signing material out of public builds.
- Preserve the app identifier, product name, storage keys and formats, and the public/overlay update configuration contract (public builds keep an empty updater public key and no background updates; private overlays inject updater keys and channels). Explain the impact and recovery plan and obtain approval before breaking compatibility.

## Development and verification

Install with `pnpm install --frozen-lockfile`. Use `pnpm dev` for the browser or `node build/release.cjs dev` for the desktop. Run `pnpm build:tools` before the first type check to generate declarations.

For a single public Vitest spec, run `pnpm exec vitest run <test-file>`. Public test commands exclude `*.private.spec.ts` replays, which run only via `pnpm test:private` with `DERATE_EVIDENCE_DIR`. Choose further checks by risk. See [Public CI](.github/workflows/ci.yml) for the full cross-platform checks.

| Change | Suggested checks |
| --- | --- |
| Calculations, part numbers, shared code | `pnpm test:unit` for typical, boundary, and invalid inputs. Run `node tools/architecture/check-boundaries.cjs` when module dependencies change. |
| Views, components, services | `pnpm ts:check:tauri`, `pnpm lint:eslint`, `pnpm lint:style`, and relevant `pnpm test:ui` or `pnpm test:integration` cases |
| Routing, workbench, Catalog UI | Install Chromium once with `pnpm exec playwright install chromium`. Select relevant suites from `pnpm verify e2e --suite routing,workbench,catalog`. |
| Catalog format and headless CLI | `cargo test --locked --manifest-path src-tauri/Cargo.toml --no-default-features` |
| Catalog persistence | Check producer and consumer compatibility, rejection paths, rollback, and original file preservation. |
| Rust, file access, IPC | Check formatting, run Clippy with warnings denied, and run affected tests with `cargo test --locked --manifest-path src-tauri/Cargo.toml`. Exercise affected native calls directly. Browser tests cover only the web layer. |
| Rust or Cargo compatibility | Run the full minimum supported Rust version (MSRV) matrix in [Public CI](.github/workflows/ci.yml) for the default, `--features workbench-validation`, and headless (`--no-default-features`) configurations. |
| Tools, dependencies, builds | `pnpm ts:check:tools`, `node --test build/release-config.test.cjs`, `node --test tools/architecture/check-boundaries.test.cjs`, and affected tool tests. Check builds, lockfiles, and third-party notices as applicable. |
| Documentation only | Check content, links, paths, and the diff. |

Derive expected results independently. Do not drop tests, lower thresholds, or change baselines to force a pass. Reuse results only while the relevant code, configuration, and environment still match. Report coverage, failures, skips, and checks left unrun.

## Collaboration

- Reply in the user's language and match each file's style. If the user requests only an assessment, design, or review, leave files unchanged.
- Preserve existing work. Get explicit authorization before committing, pushing, merging, discarding changes, rewriting history, or deleting branches or worktrees.
- Before changing shared data, writing to production, or publishing a release, confirm the target, authorization, verification steps, and recovery plan.
- Protect databases, uploads, and credentials. Treat `VITE_*` values as public. Keep private keys, user data, caches, and build artifacts out of version control.
- Keep changes focused and reuse existing code. Use stable names throughout code, tests, scripts, logs, and comments. Avoid task IDs and temporary phase names. Preserve protocol versions and business codes. Check the final diff and references to moved files.
- Verify current behavior against code, configuration, and reproducible tests. Distinguish approved plans from shipped features. Update the relevant documentation when behavior or contracts change.
