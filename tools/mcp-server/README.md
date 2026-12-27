# Local read-only Derate tools

This development entry point uses JSON-RPC over stdio. It supports the
2025-11-25 initialization handshake and 2026-07-28 discovery and per-request
metadata. It opens no network listener. **Your client may send inputs and tool
results to a model provider or save them in logs.** Start with synthetic data.
Only enable a local Catalog if you intend to share its selected data with the
client. The service has no write, repair, import or trust-granting tools.

The formal desktop build also packages the same deterministic script with a
material manifest under `mcp/`. Those packaged resources and their native
build fingerprint are build inputs, not a managed service or a trust grant.
The desktop does not bundle, install or automatically discover Node. The
independent developer setup below remains separate; no active Catalog access
or managed startup is authorized by the bundled script.

### Managed desktop service (off by default)

A separate Windows native `derate-catalog managed-mcp` entry takes no
additional arguments. It is disabled by default and requires verified desktop
build materials and protected authority. The MCP Service section in Settings offers
explicit native Node selection, recheck, enable, stop/retry, an independent
read-only local Catalog sharing toggle, and an inert JSON/TOML configuration
template. It contains only the fixed launcher and `managed-mcp` argument;
preview/copy never updates a third-party client configuration or contains the
chosen Node path, Catalog profile or token. Displayed version and architecture
are last verification results, not a fresh execution. Recent session
observations may expire or be unavailable; pending stop must be retried, not
inferred from a count.

For Windows builds, run `pnpm tauri build` from the repository root.
Running the raw Tauri CLI bypasses MCP packaging. If the app reports
missing components, rebuild and launch the new executable with its matching
resources or install the rebuilt package. Selecting Node again cannot
supply a missing build fingerprint.

For Windows desktop development, run `pnpm tauri dev` to prepare
the launcher and matching resources. The development build keeps a separate
permission store per installation identity. In Settings, select a trusted
Node executable and wait for the check. Turn on the switch to display the
configuration automatically. Paste JSON or TOML into the client and reconnect.

The validation host registers none of the ten native commands. Local Catalog
sharing is strictly separate from the MCP master switch, defaults to off, is
never auto-enabled on overwrite upgrades, and requires an explicit privacy
confirmation while MCP is enabled on Windows. Non-Windows platforms stay
fail-closed. Do not edit protected state to bypass checks.

The controlled native implementation validates explicitly confirmed,
local Windows x64 Node.js `>= 20.0.0` using executable and file identity
checks and a real MCP/Worker handshake. Choose a trusted node.exe yourself.
Discovery checks local paths without executing candidates. Only selection
by single-use token or the native file picker permits self-check. A bare
Cargo build without assets allows path preview only. There is no startup
probing, shell execution, or automatic download. It uses its own Job, a monotonic authority generation
and per-session identity. Real stdout delivery uses bounded cancellable standard I/O on synchronous or overlapped local byte pipes; unsupported pipes fail closed. Revocation stops delivery
and drains only the owned child, never an external client. This cooperative
same-user boundary is not protection against a
malicious account owner, administrator or OS.
See [development verification](../../docs/development.md#windows-managed-stdio-isolation).

When optional Windows read-only local Catalog sharing is explicitly enabled, the desktop host keeps its exclusive profile lock and single writer, qualifies standard SQLite WAL, and serves at most four independent short read-only transactions. Only one authenticated bounded local control stream per console session is needed; the launcher and Node worker never open the database. Requests fix their generation and release their read slot before any response delivery. Public RPC bytes cannot issue internal typed messages, choose a profile/path, SQL, process or permission. The operation token, original RPC ID, protected authority epoch and host liveness remain independent of the Worker. Revocation denies further old-epoch delivery, cancels in-flight readers and preserves offline pure tools; a bounded partly emitted frame closes its own stream rather than reporting success. Normal host exit drains requests, checkpoints WAL and releases the exclusive lock. Already emitted bytes cannot be retracted. Windows-native qualification is distinct from cross-platform SQLite tests.
See [managed Catalog isolation](../../docs/development.md#windows-managed-catalog-isolation).
The standalone instructions below remain unchanged.

## Build and connect

From a reviewed checkout with Node 20 and the [locked dependencies](../../docs/development.md)
installed, run the following from the repository root. The first command
writes the bundle to a new file without shell encoding conversions. Move it
into a private installation directory outside the checkout.

```sh
node -e "const b=require('node:child_process').execFileSync(process.execPath,['tools/mcp-server/cli.cjs','--bundle'],{maxBuffer:16777216});require('node:fs').writeFileSync('derate-mcp.cjs',b,{flag:'wx'})"
```

Use an absolute Node executable and an argument array in the client's local
stdio configuration. Replace both example paths. No shell or runtime
node_modules directory is needed.

```json
{
  "mcpServers": {
    "derate": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/Derate tools/derate-mcp.cjs"]
    }
  }
}
```

For Catalog access, build the matching executable **with default features**.

```sh
cargo build --locked --manifest-path src-tauri/Cargo.toml --bin derate-catalog
```

Copy the executable from the Cargo debug output into a sibling directory
`bin/derate-catalog` (Windows uses `bin/derate-catalog.exe`) next to the
bundle. Keep both under your control. The service never searches PATH.
Close the desktop application. Append `"--catalog-profile"` and the absolute
local directory **containing** `catalog/` as separate arguments, or set
`DERATE_MCP_CATALOG_PROFILE` for that process. Leave both unset by default.
The [database and host lock](../../docs/catalog-package.md#optional-read-only-local-query)
must already exist. An active, legacy, damaged or recovery-pending profile
is refused. All companion files must be absent, even if empty. Windows can also
read a healthy, fully checkpointed, closed 2/2 (WAL-format) database on a
protected local volume with actual exclusion guarantees, as specified in the linked Catalog query contract;
other platforms refuse 2/2 until separately validated. Each request still
performs full integrity verification in one transaction. Neither the standalone
service nor its CLI grants permission to read an active database. Do not
remove companion files or bypass an incomplete desktop shutdown to force access.

## Check results

- `calculate_circuit` accepts numeric Buck, Boost and snubber inputs in SI units.
  For Buck and Boost, input `deltaIl` is a dimensionless ratio (0.3 means
  30%). Buck output `deltaIL` is the peak-to-peak current in amperes.
- `parse_part_number` parses one passive part or matches supplied candidates.
  Matching ranks only the distinct part numbers supplied by the caller,
  using the same specification ordering as the business CLI. It does not
  generate alternatives or apply desktop preferences. Rule results are unverified.
- `catalog_overview` supplies the current generation. Use it for
  `catalog_query` lookup, page and DC-DC/LDO power filters. If the generation
  changes, restart the query. Built-in references cannot be purchased.
  Tombstones block the corresponding identities.
- `bom_precheck` accepts up to 100 lines or structured rows. Catalog risks
  require `includeLocalCatalogRisks: true`. Use `mfr` for a canonical
  manufacturer ID and `manufacturerPartNumber` for the full part number.
  The preview takes the first three ranked rule candidates per row before
  checking the Catalog. A Catalog lookup checks up to 300 distinct keys,
  prioritizing submitted identities. An effective Catalog record suppresses
  the corresponding rule candidate. Unchecked candidates are withheld when
  risk checks are requested. Neither case pulls a fourth candidate into the preview.
  No source file is opened or modified.

For a known candidate total, add the row's `candidateCoverage.returnedCount`,
`suppressedCount`, `withheldUncheckedCount` and `omittedCount` to reconcile
the total. A null total leaves the omitted count unknown. Top-level counts
refer to BOM rows. With `catalogStatus: "not-checked"`, there is no evidence
of Catalog absence. Only a checked key in `missingPartKeys` establishes a
miss for that generation. The preview grants no automatic selection authority.

Check `structuredContent.complete` even after a successful request. A false
value means the answer covers only part of the requested work. Read
`incompleteReasons`, counts, known risks and unexamined scope. Continue using
the returned next offset and the same generation and filter, or narrow the
request. A partial search with zero hits cannot establish absence. A partial
check with no reported risks cannot clear an entire BOM. A false
`evidenceNeedsRecheck` flag alone does not establish evidence completeness.
The full response frame is limited to 256 KiB. Text summaries are previews.

To disconnect, remove the client entry and any profile environment setting.
After the server exits, remove only the standalone files you installed.
No Catalog migration or desktop uninstall is needed.

The standalone runner uses the same ordinary esbuild bundle entry semantics as the business CLI. Its bounded sequential Worker is reused only after healthy completion; cancellation, bridge faults and retirement terminate it before any new Worker may start. Parameter names and fact validation are shared with the canonical Catalog definitions without merging CLI and MCP request limits.
