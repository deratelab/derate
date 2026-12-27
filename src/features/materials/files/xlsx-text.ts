/** SpreadsheetML ST_Xstring escapes are consumed once, from left to right. */
const escapeMarker = /_x([0-9a-f]{4})_/gi

export function hasXlsxEscape(value: string): boolean {
  return /_x[0-9a-f]{4}_/i.test(value)
}

export function decodeXlsxText(value: string): string {
  return value.replace(escapeMarker, (_, code: string) =>
    String.fromCharCode(Number.parseInt(code, 16))
  )
}

export function encodeXlsxText(value: string): string {
  // Protect the underscore of literal escape markers before escaping XML-
  // unsafe characters (including CR, which a plain XML parse normalizes).
  return value
    .replace(/_(?=x[0-9a-f]{4}_)/gi, '_x005F_')
    .replace(
      /[\u0000-\u0008\u000b-\u001f\u007f\ufffe\uffff]/g,
      (character) =>
        '_x' + character.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0') + '_'
    )
}
