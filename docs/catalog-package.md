# Derate Catalog Package 1.0

The project-authored specification text on this page is licensed under [CC BY 4.0](../LICENSES/CC-BY-4.0.txt). Attribute it to Derate contributors and indicate changes. This does not relicense referenced software, third-party material, or data.

`derate.catalog/1.0` is the offline interchange format for component records and their source documents. The [headless CLI](#command-line-tool) can pack and validate it without a server or a desktop runtime. The current desktop, bundled Seed and validation profile use Catalog 1.0. Catalog 1.0 is the only supported archive format.

## Container and integrity

The ZIP root contains exactly three regular file entries: `manifest.json`, `documents.jsonl` and `parts.jsonl`. Producers may store or deflate entries. Readers reject paths, directories, links, duplicate entries, encryption, multi-disk archives, ZIP64 and inconsistent ZIP metadata. Readers do not fetch URLs in a package.

All three entries are UTF-8 without a BOM. JSON objects reject duplicate keys and unknown structural fields. JSONL has one JSON object per line, with LF or CRLF; its last line may omit the terminator. Blank lines are invalid. `parts.jsonl` must have at least one record; `documents.jsonl` can have zero bytes but must be present. Count and hash **exact uncompressed entry bytes**, including original line separators, not normalized JSON.

The manifest requires:

| Field | Meaning |
| --- | --- |
| `protocolVersion` | Exactly `derate.catalog/1.0`. Do not include `formatVersion` or `schemaVersion`. |
| `packageId` | Stable lowercase ASCII slug, matching `^[a-z0-9][a-z0-9._-]{0,63}$`. |
| `version` | Immutable content version matching `^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$`, separate from the protocol and application versions. |
| `generatedAt` | UTC `YYYY-MM-DDTHH:mm:ss[.fraction]Z`, with one to nine digits if a fraction is present. It may not be more than 24 hours ahead of the validating clock; equality is allowed. |
| `files` | Exactly two keys, `documents.jsonl` and `parts.jsonl`. Each maps to an object containing a SHA-256 hex string in `sha256` and a nonnegative integer `byteLength`. |

Optional manifest fields are `note`, `license`, `homepage` and a bounded JSON object `extensions`. Extension objects are limited to 4 KiB serialized and four levels of nesting. Extensions cannot grant trust or alter qualification. The keys `filePath` and `file_path` are forbidden at any depth. A manifest does not contain coverage counts, snapshots or an archive digest.

`archiveSha256` is the SHA-256 digest of the **complete original ZIP**. It is returned by validation, not written into the package. It is the only identity of the archive bytes. Neither the two member digests nor a document's `fileSha256` identifies the archive. These digests are integrity checks, not signatures or proof of authorship.

### Resource limits

| Resource | Limit |
| --- | ---: |
| Raw ZIP | 64 MiB |
| Manifest | 64 KiB |
| Total actual decompressed data | 128 MiB |
| Actual decompressed document member | 32 MiB |
| Documents per package | 10,000 |
| Document index and parsing budget | 16 MiB of conservative accounting, not a process RSS limit |
| Part identity index budget | 32 MiB of conservative accounting |
| JSONL row, excluding line terminator | 64 KiB |
| Compression ratio | 1000:1 |

There is no 1,000-record limit on `parts.jsonl`. This says nothing about how many records will fit in a specific desktop or Worker; exchange-format validation and downstream capacity are separate.

## Documents and part records

A document row requires `id`, `mfr` and `fileSha256`. The identifier is a nonempty trimmed case-sensitive string of at most 128 UTF-8 bytes; it is unique within the archive. The hash is a 64-character hexadecimal SHA-256 of the referenced source file, not a claim that the source file is included. Optional metadata: `title`, `sourceUrl`, `docNo`, `revision`, `docType`, `extensions`.

Each part requires four fields:

| Field | Meaning |
| --- | --- |
| `mfr` | Canonical manufacturer slug, with the same syntax as `packageId`. The display name is not part of this identity. |
| `mpn` | Nonempty part number after trimming, at most 255 characters, with no control characters. Preserve case, internal punctuation, spacing and packaging suffixes. |
| `schemaKey` | One of `resistor`, `mlcc`, `inductor`, `mcu`, `dcdc`, `ldo`, `charger`. Type recognition is not a claim of selection-rule support. |
| `status` | `draft`, `verified` or `tombstone`. |

Derive the case-sensitive part identity as `mfr + ":" + mpn`, splitting at the **first** colon when decoding; never transmit a separate `partKey`. Duplicate identities are invalid even if the category or status differs. Do not derive a manufacturer from a display name or derive a series from a part-number prefix.

Optional part metadata: `manufacturerName`, `series`, `seriesName`, `packageCode`, `packingCode`, `qualificationGrade`, `rohsStatus`, `reachStatus`, `mslLevel`, `spq`, `specsSummary`, `displayFields`, `lifecycleStatus`. The two series fields are independent and neither is part of identity or verification. A missing or null lifecycle is semantically unknown; allowed values are `unknown`, `active`, `nrnd`, `eol`, and `obsolete`. The qualification grades are `AEC-Q100`, `AEC-Q200`, `AEC-Q101`, `industrial`, `commercial`, and `unknown`. `spq` is a positive signed 32-bit integer; `displayFields` contains at most ten unique field paths. Optional metadata accepts both omission and null on read; the packer omits metadata nulls. It does not erase false, zero or empty arrays. Required fields, `physical`, `specs` and their contents cannot be null. Unknown keys are not dropped to make input valid.

- **Draft:** May omit physical and electrical data. Where supplied, standard values use the [shared parameter registry](../src-tauri/catalog/parameters.json) and declared units, ranges and enumeration semantics. `specs.customParams` is an array of objects with nonempty string `key`, `label` and `value`, and optional string `unit`. Keys are unique, use at most 256 UTF-8 bytes and retain their spelling; labels and values use at most 4096 bytes each. Unknown custom semantics are read-only. Name an evidence field as `specs.customParams.<key>`.
- **Verified:** Requires `verification` with UTC `verifiedAt` and nonempty `verifiedBy`, as well as `evidence`. Each evidence item requires `docId`, a positive integer `pageNo`, `locatorText`, `coveredFields` and boolean `needsRecheck`. Include all standard parameters required for the category. Each coverage list names only populated fields without repetitions. Every populated parameter must have evidence that does not need rechecking. An evidence reference (even on a draft) must resolve within this archive version to a document with the exact same `mfr`. Never borrow evidence from another manufacturer, package, or version.
- **Tombstone:** Expresses suppression with exactly the four required fields. It cannot carry parameters, verification, metadata or evidence.

## Command-line tool

From the repository root:

```sh
cargo build --locked --manifest-path src-tauri/Cargo.toml --no-default-features --bin derate-catalog
cargo run --locked --manifest-path src-tauri/Cargo.toml --no-default-features --bin derate-catalog -- pack source.json catalog.zip
cargo run --locked --manifest-path src-tauri/Cargo.toml --no-default-features --bin derate-catalog -- validate catalog.zip
```

`pack` reads one JSON object with the manifest fields above **except** `files`, plus `documents` and `parts` arrays. It generates the two JSONL members and their digests, validates the result using the same reader as `validate`, then publishes without overwriting an existing destination. The CLI limits the authoring JSON input to 16 MiB; the independent archive reader uses the streaming member limits above. Use a writable output directory that supports hard links. The same input produces identical bytes with the locked implementation: input row order is preserved, JSON keys are sorted, JSONL terminates each row with LF, and ZIP entries use Stored compression and fixed time/metadata. The archive contains no implicit current timestamp. `validate` prints a JSON receipt that includes `archiveSha256`, `packageId`, `version`, `documentCount` and `partCount`. Failures use stderr and exit 1; invalid command usage exits 2. Neither command imports a catalog or modifies SQLite.

`inspect`, `diff` and `unpack` apply the same validator and byte budgets. `inspect PACKAGE.zip` emits the manifest and the same receipt as `validate`. `diff BEFORE.zip AFTER.zip` reports the two validated receipts, sorted added/removed/changed document IDs and part keys, differing part schemas, and different archive identities for the same package/version. Formatting-only differences in a JSON row do not count as record changes, but can still change the archive identity. `unpack PACKAGE.zip NEW_DIRECTORY` requires an existing plain parent with hard-link support, refuses reuse, parent traversal and links, and preserves the precise verified bytes of the three fixed members. The archive commands do not open or mutate a desktop database.

### Optional read-only local query

The default desktop-feature CLI also supports `query PROFILE EXPECTED_GENERATION OFFSET LIMIT` (page size 1–200). For example:

```sh
cargo run --locked --manifest-path src-tauri/Cargo.toml --bin derate-catalog -- query /path/to/closed-profile 1 0 25
```

The profile must be explicitly supplied and already initialized with the v6 database and its existing host lock. Close the desktop app first. The query holds the existing shared host lock and refuses an active host, any rollback journal, WAL or SHM companion file (even an empty one), recovery marker, stale generation, and uncertain or unsupported database state. A healthy, closed 1/1 SQLite database (rollback journal format) retains the original read-only transaction. On Windows, a healthy, fully checkpointed, closed 2/2 database (WAL format, with no companion files) is accepted only on a local NTFS volume after retaining protected file and ancestor-directory handles to exclude writers and path replacement. This protected path alone uses `mode=ro&immutable=1`. Closed 2/2 queries are refused on other platforms pending independent validation.

Both modes require the v6 full integrity and effective-record verification once per transaction, with separate 128 MiB limits for the main file and transaction logical size. They never create or repair files, enable WAL, grant local trust, or authorize active database sharing. The response is the bounded effective-record page. The headless `--no-default-features` package tools do not include local query support.

On Windows, a profile with optional lifecycle coordination assets also requires an exclusive maintenance barrier before a new host performs startup preflight or a closed-profile query reads the database. The original host lock is acquired first; four fixed reader slots and the stable maintenance lock are coordination objects, not authorization. A partial or questionable coordination file group is rejected, and a reader never creates these files. A copied endpoint, stale lease, or an old or unknown host cannot grant active access. Test-only local process handshakes and process-owned reader locks do not enable any public live-database entry point. Older binaries do not recognize the extra barrier after a host crash, so production active sharing remains disabled pending compatibility and joint adoption.

An internal Windows-only test reader exercises active WAL snapshots without exposing a CLI or desktop authorization. Its private VFS is tied to the locked SQLite 3.53.2 Windows DMS layout. It requires an identified live host permit, retained identities of all three existing files, a shared DMS lock, and native read-only SHM mappings within existing regions. It refuses missing read marks, unavailable or inconsistent regions, recovery, creation, writes, truncation, deletion and checkpoint. Each request uses one committed transaction with one full verification; the main file and logical size are separately limited to 128 MiB, WAL to 64 MiB and SHM to 4 MiB, with four reader slots and a transaction deadline no longer than two seconds. Internal bounded results are released only after the transaction and SQLite connection close successfully and the permit is rechecked; cancelled, expired or revoked reads do not return results. A close failure fail-stops only the isolated reader itself. This isolation reader does not change the public closed-profile CLI contract or grant production live database sharing. A separate Windows managed-broker isolation path uses the same reader with a native-owned typed private channel, per-operation identity, protected permission epoch and retained live-host identity. Read authority is never inferred from a client request, Node response, copied endpoint, or ordinary database generation. It returns only a complete same-generation read after closure; the final stdout fence independently checks revocation and host liveness. Ordinary data generation changes need not invalidate a completed consistent snapshot; revocation does. Active and closed Catalog grants in the production managed entry remain off, and signed installation, real user hosts/clients and other platforms are not qualified. See [managed Catalog isolation](development.md#windows-managed-catalog-isolation).

A normal desktop shutdown stops admitting new work and waits for existing work to drain before closing the database; if WAL is enabled in an isolated validation profile, the legitimate desktop writer checkpoints and verifies the file group before releasing the exclusive host lock. A busy or failed shutdown must retain the lock and report that closure is incomplete; retry through the desktop rather than deleting companion files. After an abnormal termination, keep the original file group intact and use the existing recovery workflow below. Production does not opt into WAL by default.

## Retired archive formats and database recovery

`derate-catalog` supports only the `derate.catalog/1.0` archive format. The desktop, validation builds and CLI reject earlier archive formats (`partbench.lite/2.0`), unknown protocol versions and mixed-member ZIPs. The desktop also rejects external imports using the reserved conversion ID `legacy-lite-file` or the built-in Seed namespace. CLI validation grants no local trust.

The desktop database lives exclusively at `<app_root>/catalog/catalog.sqlite3` using the pure SQLite `v6` schema. Derate checks for legacy files at `<app_root>/catalog-v2/catalog.sqlite3` and `<app_root>/catalog-exchange.sqlite3` without reading or changing their contents. If the current database is absent, any legacy database or orphaned SQLite sidecar blocks initialization. Close the application and back up each complete file group before moving it aside, or use a separate clean profile. If a valid independent current database already exists, Settings displays a coexistence notice. To carry records forward, export them in a compatible environment as `derate.catalog/1.0` JSON, pack and validate with `derate-catalog`, and import the archive from Settings.

If `<app_root>/catalog/catalog.sqlite3` has an unsupported schema version, altered DDL, or damaged pages, startup fails closed without modifying any bytes or creating sidecars on the original file. Close all Derate instances, back up the `catalog/` directory (including any `-wal`, `-shm`, or `-journal` files), and either recover the backup offline or re-import verified Catalog 1.0 archives into a fresh directory. Do not delete or overwrite user databases automatically.

## Independent minimal archive

This example uses only the Python standard library, does not invoke Derate's packer, and demonstrates exact bytes for a fictional draft record and an empty document member. It creates a new file and refuses to overwrite an existing one. The dates and hashes are sample data. The separately authored [minimal archive](../src-tauri/catalog/fixtures/catalog-exchange/minimal.zip) and [masking archive](../src-tauri/catalog/fixtures/catalog-exchange/masking.zip) are fixtures for independent validation. Both name `samsung:EXAMPLE-A`; the first supplies a draft, the second a tombstone. They test the format and provide inputs for a future consumer test of cross-archive suppression.

| Fixture | SHA-256 of ZIP bytes |
| --- | --- |
| minimal.zip | `865db955e60f501685b996093fcd490d868c02da167b0cb2c5cf9b8e8144f86b` |
| masking.zip | `2f5cf163e3fcc8a594ad3375535f1dd1ef99b52cfc44d68896cb271c3b93e1a5` |

```python
import hashlib
import json
import zipfile

docs = b""
parts = b'{"mfr":"example","mpn":"DEMO-1","schemaKey":"resistor","status":"draft"}\n'
assert hashlib.sha256(docs).hexdigest() == (
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
)
assert len(parts) == 73 and hashlib.sha256(parts).hexdigest() == (
    "7a629d88bac07a715bad50cc454d14f7f24698476a576123d8daa8e33738ef36"
)
members = {"documents.jsonl": docs, "parts.jsonl": parts}
manifest = {
    "protocolVersion": "derate.catalog/1.0",
    "packageId": "example-demo",
    "version": "r1",
    "generatedAt": "2026-01-01T00:00:00Z",
    "files": {
        name: {"sha256": hashlib.sha256(data).hexdigest(), "byteLength": len(data)}
        for name, data in members.items()
    },
}
with zipfile.ZipFile("example-demo.zip", "x") as archive:
    archive.writestr(zipfile.ZipInfo("manifest.json"), json.dumps(manifest))
    for name, data in members.items():
        archive.writestr(zipfile.ZipInfo(name), data)
```

## Desktop consumer semantics

The desktop mounts multiple `derate.catalog/1.0` archives concurrently and resolves conflicts deterministically by mount priority:

- If a higher-priority package holds a `draft` for `example:DEMO-1` and a lower-priority package holds a `verified` row for that same key, the effective record is the high-priority draft. Its fields and evidence are never supplemented from the lower-priority row. If the higher-priority record is a `tombstone`, the identity is suppressed across all sources, including generated rule candidates and automatic selection. Disabling the higher-priority mount exposes the lower-priority record on the next snapshot while active runs retain their original snapshot facts.
- An external archive begins as `reference` only. Its package ID, display name, and declared verification cannot confer local `selection` authorization or prove continuity with a past source. Replacing an unproven source requires explicit confirmation and resets the selection grant. For an enabled, explicitly authorized external mount only, a strictly newer archive may be selected as a separate unchecked confirmation in the same import. The native transaction verifies the single-use preview, generation, current grant, package, source and exact new version/digest before granting selection to the new source. Exact reimports, older versions, initial imports, unmounted packages and previously ungranted mounts cannot use this shortcut. Unmounting does not erase version history. Local recovery can clear a selected unmounted package's history only with explicit confirmation and a transactional generation check.
- `series` establishes a stable preference key within a manufacturer or source namespace; `seriesName` is display/search text. Both can occur together, or neither can occur. An unrestricted manufacturer preference includes unlabelled series; a series restriction does not unless the user explicitly includes them. Ambiguous legacy preferences never silently widen eligibility.
- The reserved built-in namespace is `deratereference-seed` (including hyphen-prefixed children). Checking a valid archive does not grant built-in privileges to an external file: the headless reader validates well-formed archives with the reserved ID, whereas the desktop derives the built-in identity exclusively from its embedded resource and rejects any external import claiming it. Imported `verified` records are not automatically orderable, and built-in virtual demonstration records are never authorized for `selection` or written automatically into a BOM.

## Desktop Seed and profile lifecycle

Packaged Derate and its validation executable embed `derate.catalog/1.0` by default. The [current Seed source](../src-tauri/resources/catalog/seed-source.json) and [ZIP](../src-tauri/resources/catalog/seed.zip) provide 15 virtual reference parts (8 resistors, 4 capacitors, 3 inductors) backed by [DERATE-REFERENCE-1, revision 2](catalog-reference-seed.md). They are read-only calculation references (`embedded` / `reference`) and are not orderable. Both hosts embed the same checked-in Seed.

On first start of a fresh profile (`<app_root>/catalog/catalog.sqlite3` absent), the host acquires `<app_root>/catalog/catalog-host.lock`, validates the bundled Seed, initializes a pure SQLite `v6` database in a temporary staging file, and publishes it without overwriting any existing target. Subsequent normal startups perform a lightweight read-only preflight without copying or modifying the database. A disabled or unmounted Seed is never silently re-enabled on restart. **Restore built-in Seed** compares the mounted embedded version and archive SHA-256 against the currently bundled Seed: it upgrades an older embedded version or re-enables a disabled copy of the same version and digest, acts as an idempotent no-op if already mounted and enabled with the same version and digest, rejects same-version digest mismatches or rollbacks, and never alters other mounts or their `selection` grants.
