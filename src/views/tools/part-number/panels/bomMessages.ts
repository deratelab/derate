import { tr } from '@/composables/useLocale'
import type { BomRowReason, MaterialApplication } from '@/features/materials/material-application'
import type { BomBatchResult } from '@/features/materials/material-batch'
import { fieldLabelOf } from './businessCandidateDisplay'

type Publication = Awaited<ReturnType<MaterialApplication['applyBomRows']>>

export function pendingReason({ reason, field }: BomRowReason): string {
  const label = field === 'power' ? tr('额定功率', 'Rated power') : field && fieldLabelOf(field)
  switch (reason) {
    case 'ambiguous-core':
      return tr('阻值有多种解释，请确认单位', 'Confirm the resistance unit before selecting')
    case 'voltage-required':
      return tr('请先确认所需耐压', 'Confirm the required voltage rating')
    case 'voltage-exceeded':
      return tr('工作电压超出参考上限', 'Working voltage exceeds the reference limit')
    case 'voltage-unverified':
      return tr('工作电压上限待核实', 'Check the working voltage limit')
    case 'zero-dcr':
      return tr('请核实器件库中的零直流电阻', 'Review the zero DCR in the catalog')
    case 'invalid-dcr':
      return tr('器件库直流电阻异常', 'Invalid catalog DCR')
    case 'equivalent':
      return tr('多个等效候选，请手动选择', 'Choose between equivalent candidates')
    case 'tradeoff':
    case 'incomparable':
      return tr('候选规格存在取舍，请手动比较', 'Compare the tradeoffs before selecting')
    case 'missing-evidence':
      return label
        ? tr(`${label}未知，请核实`, `${label} is unknown. Check the specification.`)
        : tr('候选缺少可核对的参数', 'Candidate specifications are incomplete')
    case 'unmet':
      return label
        ? tr(`${label}不满足要求`, `${label} does not meet the requirement`)
        : tr('候选不满足已指定条件', 'Candidates do not meet the requirements')
    default:
      return tr('当前行判定受阻或候选池不完整', 'Row blocked or candidate pool incomplete')
  }
}

export function matchNotice({
  summary: s,
  textCount
}: Pick<BomBatchResult, 'summary' | 'textCount'>): string {
  if (!s.total) return tr('没有可匹配的 BOM 行', 'No BOM rows to match')
  if (!s.complete)
    return tr(
      `BOM 匹配未全部完成：共 ${s.total} 行，完成 ${s.completed}、部分完成 ${s.partial}、受阻 ${s.blocked}、失败 ${s.failed}、取消 ${s.cancelled}、未处理 ${s.unprocessed}`,
      `BOM matching incomplete. Total ${s.total}, completed ${s.completed}, partial ${s.partial}, blocked ${s.blocked}, failed ${s.failed}, cancelled ${s.cancelled}, unprocessed ${s.unprocessed}`
    )
  const imported = s.total - textCount
  if (textCount && imported)
    return tr(
      `已完成 ${textCount} 行文本与 ${imported} 行导入 BOM 匹配`,
      `BOM matching complete. Pasted ${textCount}, imported ${imported}`
    )
  return tr(
    textCount ? `已完成 ${textCount} 行 BOM 匹配` : `已完成 ${imported} 行导入 BOM 匹配`,
    `BOM matching complete. ${textCount ? 'Pasted' : 'Imported'} ${s.total}`
  )
}

export function publicationNotice(
  result: Publication,
  batch?: Pick<BomBatchResult, 'summary' | 'textCount'>
): string {
  const { drafted, selected, retained, blocked, exhausted, failed, firstReason } = result
  const reason = firstReason && pendingReason(firstReason)
  if (!batch)
    return tr(
      `自动选型：选中 ${selected}，无合格 ${exhausted}，受阻 ${blocked}，沿用 ${retained}，失败 ${failed}` +
        (reason ? `（${reason}）` : ''),
      `Automatic selection. Selected ${selected}, no eligible candidate ${exhausted}, blocked ${blocked}, retained ${retained}, failed ${failed}` +
        (reason ? `. ${reason}` : '')
    )
  const parts = [tr(`自动填入草稿 ${drafted} 行`, `Drafts filled ${drafted}`)]
  if (selected) parts.push(tr(`已核验应用 ${selected} 行`, `Verified selections ${selected}`))
  if (retained) parts.push(tr(`沿用原选型 ${retained} 行`, `Retained ${retained}`))
  if (blocked) parts.push(tr(`受阻 ${blocked} 行`, `Blocked ${blocked}`))
  if (exhausted) parts.push(tr(`无合格候选 ${exhausted} 行`, `No eligible candidate ${exhausted}`))
  if (failed) parts.push(tr(`失败 ${failed} 行`, `Failed ${failed}`))
  if (reason) parts.push(reason)
  return matchNotice(batch) + tr(`（${parts.join('，')}）`, `. ${parts.join(', ')}`)
}

export function stoppedNotice(stopped: string, count: number): string {
  const cause =
    stopped === 'cancelled'
      ? tr('已取消', 'Cancelled')
      : stopped === 'batch-failed'
        ? tr('批处理失败', 'Batch failed')
        : stopped === 'context-changed-rerun-required'
          ? tr('匹配条件已变化，请重新匹配', 'Matching settings changed. Run matching again.')
          : stopped
  return tr(
    `自动选用已停止，未处理 ${count} 行（${cause}）`,
    `Automatic selection stopped. Unprocessed ${count} (${cause})`
  )
}
