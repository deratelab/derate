# Business CLI

Run `node tools/business-cli/cli.cjs` with one UTF-8 JSON object on stdin, then close stdin. A single JSON response is written to stdout. With `--bundle` the launcher emits a standalone Node 20+ JavaScript bundle to stdout (redirect to a file in a binary-safe shell). The bundled executable needs no Vue, Pinia, Tauri or project dependencies.

- `{"command":"calculate","calculator":"buck","input":{"vin":12,"vout":5,"iout":1,"fsw":100000,"deltaIl":0.3,"deltaVout":0.05,"deltaVin":0.1,"vref":0.6}}` (also boost and snubber with the domain input keys).
- `{"command":"parse","category":"resistor","partNumber":"GR0603F1000T5G00"}`
- `{"command":"match","category":"resistor","coreValue":100,"package":"0603","partNumbers":["GR0603F1000T5G00"]}`

Matching is intentionally restricted to supplied rule-parsable passive PNs and SI core values; it does not read a database, enumerate a catalog, grant trust, or auto-apply results. Ambiguous/non-matching parses are excluded. CSV/XLSX and native file paths are not accepted; the existing workbook adapter boundary remains unchanged.

Maximum input 256 KiB; maximum 500 candidate PNs, each 512 characters. Input timeout and evaluation deadline 5 seconds. Cancellation exit 130, resource limit/timeout exit 3, invalid input and unsupported command exit 2. Domain validation errors report a stable invalid-input code, never raw exception paths or stack text. Successful execution exits 0; a successful parse may still be unknown or ambiguous. No automatic recommendations are authorized.

CLI and MCP share Catalog parameter names and domain validation; each retains its own bounded public request protocol. The developer entry uses an ordinary esbuild bundle, not a TypeScript require hook.
