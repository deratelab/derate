# Derate public reference components

Document: `DERATE-REFERENCE-1`, revision `2`.

The prose of this document is original to the Derate project and licensed under
[Apache-2.0](../LICENSE). The virtual component parameter tables below (and the
corresponding data in [seed-source.json](../src-tauri/resources/catalog/seed-source.json)
and [seed.zip](../src-tauri/resources/catalog/seed.zip)) are dedicated to the
public domain under [CC0 1.0](../LICENSES/CC0-1.0.txt).

## Scope and boundaries

Every identifier prefixed with `DERATE-DEMO-` is a synthetic, project-authored
reference model for offline calculation and interface verification. These rows
are not manufacturer part numbers, do not cite commercial datasheets, and make
no claim of physical measurement, vendor qualification, availability, or
interchangeability. Do not use them to qualify hardware or place purchase orders.

In this bundled `derate.catalog/1.0` archive (`packageId: deratereference-seed`,
`version: derate-reference-catalog-2`), the record status `verified` means every
populated physical and electrical parameter matches the corresponding table row
in this document and satisfies the Catalog 1.0 evidence coverage checks. It is
not a cryptographic signature, hardware test certificate, or approval for
selection. On a desktop profile, the bundled Seed is mounted strictly as
`embedded` / `reference`: users can search these 15 entries by exact value or
identifier and inspect their parameters and evidence, but the bundled Seed cannot
be granted `selection` authorization or automatically written into a BOM.

## Reference resistor models

Each `0603` resistor reference model stipulates a nominal body size of 1.6 mm ×
0.8 mm and a 0.1 W model power limit. The `0805` current-sense reference model
stipulates a nominal body size of 2.0 mm × 1.25 mm and a 0.25 W model power
limit. Power checks use `P = I²R` against the declared tolerance and stipulated
model limit; no generic voltage rating is inferred from footprint size.

| Identifier | Size (nominal) | Nominal resistance (Ω) | Tolerance (%) | Model power limit (W) |
| --- | --- | ---: | ---: | ---: |
| DERATE-DEMO-R0603-22R | 0603 | 22 | 1 | 0.1 |
| DERATE-DEMO-R0603-100R | 0603 | 100 | 1 | 0.1 |
| DERATE-DEMO-R0603-300R | 0603 | 300 | 1 | 0.1 |
| DERATE-DEMO-R0603-1K | 0603 | 1000 | 1 | 0.1 |
| DERATE-DEMO-R0603-10K | 0603 | 10000 | 1 | 0.1 |
| DERATE-DEMO-R0603-26K1 | 0603 | 26100 | 1 | 0.1 |
| DERATE-DEMO-R0603-26K7 | 0603 | 26700 | 1 | 0.1 |
| DERATE-DEMO-R0805-50M | 0805 | 0.05 | 1 | 0.25 |

## Reference capacitor models

Each `0603` capacitor reference model stipulates a nominal body size of 1.6 mm ×
0.8 mm. `C0G` and `X7R` are idealized dielectric labels for reference matching
only; DC bias derating, ESR, ripple current, and lifetime are not modeled.

| Identifier | Size (nominal) | Nominal capacitance (F) | Model voltage limit (V) | Tolerance (%) | Dielectric |
| --- | --- | ---: | ---: | ---: | --- |
| DERATE-DEMO-C0603-100P | 0603 | 0.0000000001 | 50 | 5 | C0G |
| DERATE-DEMO-C0603-1N | 0603 | 0.000000001 | 50 | 5 | C0G |
| DERATE-DEMO-C0603-100N | 0603 | 0.0000001 | 50 | 10 | X7R |
| DERATE-DEMO-C0603-1U | 0603 | 0.000001 | 25 | 10 | X7R |

## Reference inductor models

Each `5030` shielded inductor reference model stipulates a nominal outline of
5.0 mm × 5.0 mm × 3.0 mm. Inductance, DCR, rated current, and saturation current
below are stipulated comparison inputs rather than measured characteristic curves.

| Identifier | Size label | Nominal inductance (H) | DCR (Ω) | Model current limit (A) | Model saturation threshold (A) |
| --- | --- | ---: | ---: | ---: | ---: |
| DERATE-DEMO-L5030-4U7 | 5030 | 0.0000047 | 0.08 | 1.6 | 2.1 |
| DERATE-DEMO-L5030-10U | 5030 | 0.00001 | 0.12 | 1.3 | 1.8 |
| DERATE-DEMO-L5030-15U | 5030 | 0.000015 | 0.2 | 1.0 | 1.5 |

## Independent divider calculation example

On a fresh desktop profile, you can search `DERATE-DEMO-R0603-10K` and
`DERATE-DEMO-R0603-26K1` in the bundled read-only reference catalog, inspect
their linked evidence (`DERATE-REFERENCE-1`, revision `2`), and manually enter
their nominal values into the resistor network calculator in divider mode. With
a 12 V input, upper resistor `R1 = 26.1 kΩ`, and lower resistor `R2 = 10 kΩ`,
the ideal nominal output voltage is
`12 × 10000 / (26100 + 10000) ≈ 3.3241 V`, with approximately `1.105 mW`
dissipated in `R2` (within the 0.1 W reference model limit). Verified
recommendation and reverse parameter binding back into a calculator require an
external Catalog 1.0 package that you explicitly authorize for `selection`; the
bundled reference Seed remains read-only and non-orderable.
