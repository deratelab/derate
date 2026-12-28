# Working on Derate

Derate is an offline, single-user desktop electronics workbench built with Tauri 2, Vue 3, TypeScript, and Rust.

## Canonical docs

Do not duplicate these specs in agent instructions—read them on demand:
- Setup, commands, and build/test recipes: [README](README.md)
- Task-to-code/test map and verification scopes: [development guide](docs/development.md)
- Module boundaries, domain/Catalog trust contracts, and testing standards: [architecture guide](docs/architecture.md)
- Interchange package wire format and CLI: [Catalog 1.0](docs/catalog-package.md)
- Third-party notices and release process: [licensing](LICENSES/README.md), [release guide](docs/发布与在线更新.md)

## Engineering judgment & design principles

These principles describe the target state. Judge current behavior from actual source and reproducible evidence, converge legacy implementations incrementally within authorized scope, and do not expand a local task into a repo-wide cleanup.

- **Match the real threat model**: Derate is an offline, single-user local desktop app—not a multi-tenant OS sandbox. Protect real integrity boundaries (atomic persistence, leaving rejected user databases untouched, zip-slip and decompression-bomb limits, minimal IPC permissions, keeping private data/signing material out of public builds). Do **not** add adversarial anti-user defenses (busy-polling OS ACLs, per-chunk permission re-checks, rejecting normal environments such as Windows ARM64/ReFS/hardlinks/enterprise ACLs, or rejecting real-world Excel/CSV/EDA BOM files over harmless formatting, semicolons in descriptions, or standard EIA footprints like `0402`).
- **Balance long-term efficiency, maintainability, and readability**: Prefer mature tools and existing workbench primitives. Once a pattern repeats across 3+ sites (or forces synchronized multi-file edits), extract a small, transparent primitive grouped by business semantics and reason to change, then migrate equivalent callers and retire the old path within authorized scope. Modest typed declarative designs are welcome for repeated, stable structures. Keep merely visually similar code separate, avoid speculative frameworks, generic plugin systems, or rule DSLs, and prefer a direct implementation whenever an abstraction increases call-site complexity, weakens type safety, or hides business flow.
- **Keep a single source of truth and clean boundaries**: Ensure one clear lifecycle owner per resource and one canonical definition for schemas, unit parsers, and OS FFI helpers (centralize or use `windows-sys` rather than copy-pasting `unsafe`). Distinct models across input, output, persistence, and display projection are fine; eliminate semantically identical mirror DTOs, redundant validation round-trips, pass-through wrappers, stacked ref-counting layers, hot-path `JSON.stringify` diffing/cloning, and unshipped `#[cfg(test)]`-only production-like subsystems inside `src/` or `src-tauri/src/`. Before deleting shared components, helpers, or dependencies, verify static/dynamic/worker/CLI consumers and compare the cost of keeping, simplifying, reusing, or removing them so shared logic is not scattered back into callers; actively clean confirmed dead code, unused dependencies, template leftovers, and obsolete internal-mirroring tests in touched areas.
- **Unify workbench aesthetics and copy**: Converge on one visual language—the restrained, keyboard-accessible modern instrument workbench (`--tool-wb-*` light/dark tokens, tabular numerals, crisp zero-dependency SVGs, globally themed overlays/toasts without per-callsite `customClass` hacks) and one reactive `t()` i18n system (no `tr()` mixing, reverse Chinese-to-key maps, or hardcoded UI strings). Keep copy concise and engineer-friendly; avoid exposing internal governance jargon or unnecessary blocking modals.
- **Keep tooling proportional**: Prefer standard tools (e.g., `@playwright/test`) and consistent module formats over hand-rolled harnesses, duplicated scripts, and ad-hoc transpiler shims. Keep single-vendor offline data scripts decoupled from core app runtime.
- **Protect external compatibility, evolve internals freely**: Preserve true external contracts (app identifier, persisted user storage/catalog formats, `derate.catalog/1.0`, offline release configuration) and explain impact/recovery before breaking them. Freely refactor internal helpers, legacy names, and scattered module-boundary exceptions toward clean public boundaries. Preserve rule identity across formatting and behavior-preserving refactors. Version intentional changes to rule semantics explicitly and cover them with independent behavioral regression tests.

## Verification & collaboration

- **Verify proportionally**: Choose the smallest set of checks that covers the diff and risk (e.g., `pnpm exec vitest run <spec>` for targeted runs; see [README](README.md), [development guide](docs/development.md), and [Public CI](.github/workflows/ci.yml) for full commands). Write independent, behavior-first tests; never weaken assertions to hide a failure, and replace brittle internal-mirroring tests when cleaning up obsolete internals. Report what passed, failed, or was not run.
- **Keep diffs clean and safe**: Fix obvious adjacent bugs or dead code when cleanly scoped rather than layering workarounds on top of rot. Use stable names (no temporary task IDs or phase codes). Update docs when user-facing behavior or external contracts change.
- **Respect review mode and authorization**: Reply in the user's language, and leave files unchanged when asked only for an assessment, design, or review. Get explicit authorization before committing, pushing, merging, discarding changes, rewriting history, deleting branches/worktrees, changing shared data, or publishing a release.
- **Protect private boundaries**: Keep secrets, private evidence (`DERATE_EVIDENCE_DIR`), user data, caches, and build artifacts out of version control; treat `VITE_*` values as public.
