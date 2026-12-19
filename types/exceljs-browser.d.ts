/** Source-built ExcelJS public workbook API, scoped to the disposable file worker. */
declare module 'virtual:derate-workbook' {
  const ExcelJS: typeof import('exceljs')
  export default ExcelJS
}
