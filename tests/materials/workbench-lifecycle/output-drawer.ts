import { expect } from 'vitest'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import { getMaterialService } from '@/features/materials/application-service'
import { type ImportedSheet } from '@/features/materials/files/parser'

export async function importHistoryForOutput() {
  const service = getMaterialService()
  const values = ['=1+2', '+CMD', '-2', '@SUM(A1)', ' \t=1+2', '中文\t双引号"\r\n下一行', '', '0012']
  const header = ['类别', '料号', '原始描述']
  const sheet: ImportedSheet = {
    header, columnCount: 3, diagnostics: [],
    rows: values.map((raw, i) => ({ rowNumber: i + 2, cells: ['电阻', '0012', raw].map((display, column) => ({
      column, name: header[column], rawValue: display, display, empty: !display
    })) }))
  }
  await service.application.importSelectionImport({ id: crypto.randomUUID(), name: 'history.csv', format: 'csv', sha256: 'b'.repeat(64), evidence: {} }, sheet)
  return { service, values }
}
export async function openOutput(page: VueWrapper) {
  expect(page.find('.ps-selection-summary').exists()).toBe(false)
  await page.get('[data-testid="selection-drawer-toggle"]').trigger('click')
  await flushPromises()
  const panel = page.findComponent({ name: 'SelectionResultPanel' })
  expect(panel.find('[data-testid="selection-result-hint"]').text()).toContain('保留各自的原始输入与来源')
  return panel
}
