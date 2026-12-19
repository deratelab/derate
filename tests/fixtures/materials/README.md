# Materials table fixtures

- `workbook-fixture.ts` assembles OOXML parts directly with a ZIP utility, independently of the application spreadsheet codec. The sheet, styles, cache values and expected results are authored specifically for the tests; no manufacturer or user workbook is included.
- `legacy-bom.xls` is a synthetic BIFF8/OLE2 workbook generated locally from one sheet named `BOM` containing only the two rows `["料号", "数量"]` and `["REF-R10K", 7]`. It exists solely as a format-rejection fixture, contains no real production data, and uses the repository license. SHA-256: `47b1992b79e4a9e2bd4187c17ef506e989f61aeafaf7260926cb63c27a39f866`.
