import { tr, t } from '@/composables/useLocale'
import { materialViewLabel } from './materialViewLabel'
import type { EdaBomPreset } from '@/features/materials/files/eda-bom'
import { h, reactive } from 'vue'
import { ElMessageBox } from 'element-plus'
import type { ImportLayout } from '@/features/materials/files/parser'
import { previewBomColumns, type BomColumnOverrides } from '@/features/materials/files/bom-columns'
import type { ImportedSheet } from '@/features/materials/files/contract'
import type { BomFieldRole } from '@/features/materials/part-number/bom-field-roles'

type Option = readonly [value: string, label: string]
const roleChoices: readonly (readonly [BomFieldRole, string])[] = [
  ['unknown', '忽略列'],
  ['category', '类别'],
  ['series', '系列'],
  ['manufacturer', '厂商'],
  ['quantity', '数量'],
  ['lineNumber', '行号'],
  ['referenceDesignator', '位号'],
  ['itemNumber', '物料编号'],
  ['manufacturerPartNumber', '厂商料号'],
  ['package', '封装'],
  ['value', '量值'],
  ['tolerance', '容差'],
  ['power', '功率'],
  ['current', '电流'],
  ['ratedCurrent', '额定电流'],
  ['saturationCurrent', '饱和电流'],
  ['rmsCurrent', '有效值电流'],
  ['dcr', '直流电阻'],
  ['dielectric', '介质'],
  ['voltage', '电压'],
  ['tcr', '温度系数'],
  ['temperature', '温度'],
  ['compliance', '认证'],
  ['description', '规格描述'],
  ['remark', '备注']
]
function select(
  label: string,
  value: string,
  choices: readonly Option[],
  change: (value: string) => void
) {
  return h('p', [
    h('label', [
      materialViewLabel(label) + ' ',
      h(
        'select',
        {
          value,
          onChange: (event: Event) => change((event.target as HTMLSelectElement).value)
        },
        choices.map(([key, text]) => h('option', { value: key }, materialViewLabel(text)))
      )
    ])
  ])
}
function field(label: string, value: string, change: (value: string) => void) {
  return h('p', [
    h('label', [
      materialViewLabel(label) + ' ',
      h('input', {
        value,
        onInput: (event: Event) => change((event.target as HTMLInputElement).value)
      })
    ])
  ])
}
async function confirm(message: () => ReturnType<typeof h>, title: string): Promise<boolean> {
  try {
    await ElMessageBox({
      title: materialViewLabel(title),
      message,
      showCancelButton: true,
      confirmButtonText: t('materials.confirm'),
      cancelButtonText: t('materials.cancel')
    })
    return true
  } catch (reason) {
    if (reason === 'cancel' || reason === 'close') return false
    throw reason
  }
}
export async function configureBomLayout(): Promise<
  (ImportLayout & { preset?: EdaBomPreset }) | null
> {
  const state = reactive({ encoding: '', separator: '', worksheet: '', header: '', preset: '' })
  if (
    !(await confirm(
      () =>
        h('div', [
          select(
            'EDA 预设',
            state.preset,
            [
              ['', '通用表格'],
              ['kicad', 'KiCad'],
              ['altium', 'Altium'],
              ['easyeda', 'EasyEDA']
            ],
            (value) => {
              state.preset = value
            }
          ),
          select(
            '文本编码',
            state.encoding,
            [
              ['', '自动'],
              ['utf-8', 'UTF-8'],
              ['gbk', 'GBK'],
              ['utf-16le', 'UTF-16LE']
            ],
            (value) => {
              state.encoding = value
            }
          ),
          select(
            '文本分隔符',
            state.separator,
            [
              ['', '自动'],
              [',', '逗号'],
              [';', '分号'],
              ['\t', '制表符']
            ],
            (value) => {
              state.separator = value
            }
          ),
          field('XLSX 工作表名称（留空使用第一张）', state.worksheet, (value) => {
            state.worksheet = value
          }),
          field('物理表头行（留空使用默认）', state.header, (value) => {
            state.header = value
          })
        ]),
      '读取文件布局'
    ))
  )
    return null
  const headerRow = state.header.trim() ? Number(state.header) : undefined
  if (headerRow !== undefined && (!Number.isSafeInteger(headerRow) || headerRow < 1))
    throw new Error('file-header-invalid')
  return {
    encoding: (state.encoding || undefined) as ImportLayout['encoding'],
    separator: (state.separator || undefined) as ImportLayout['separator'],
    worksheet: state.worksheet || undefined,
    headerRow,
    preset: (state.preset || undefined) as EdaBomPreset | undefined
  }
}
export async function confirmBomColumns(
  sheet: ImportedSheet,
  preset?: EdaBomPreset
): Promise<BomColumnOverrides | null> {
  const columns = previewBomColumns(sheet, preset)
  const roles = reactive<Record<number, BomFieldRole>>({})
  if (
    !(await confirm(
      () =>
        h(
          'div',
          columns.map((column) =>
            select(
              tr(
                `第 ${column.index + 1} 列 ${column.header || '（空表头）'}${column.sample ? '：' + column.sample : ''}`,
                `Column ${column.index + 1}: ${column.header || '(empty header)'}${column.sample ? ': ' + column.sample : ''}`
              ),
              roles[column.index] ?? column.role,
              roleChoices,
              (value) => {
                roles[column.index] = value as BomFieldRole
              }
            )
          )
        ),
      '确认 BOM 列角色'
    ))
  )
    return null
  return { ...roles }
}
