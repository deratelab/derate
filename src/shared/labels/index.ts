/**
 * 词形归一化（去括号注释、小写、去空白与分隔标点）。
 *
 * 类别同义词与 BOM 列名别名复用同一归一化，避免两处口径漂移。
 */
export function normalizeLabelKey(text: string): string {
  return text
    .replace(/[（(][^）)]*[）)]/g, '')
    .toLowerCase()
    .replace(/[\s_\-./:：、,，]/g, '')
}
