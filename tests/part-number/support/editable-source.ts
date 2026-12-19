import { existsSync, lstatSync, readdirSync, readFileSync } from 'fs'
import { join, relative, resolve, sep } from 'path'

export function fail(file: string, where: string, message: string): never {
  throw new Error(`[editable-fixtures] ${file}${where ? ` ${where}` : ''}: ${message}`)
}

export function describe(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

export function expectNonEmptyArray(value: unknown, file: string, where: string): unknown[] {
  if (!Array.isArray(value)) fail(file, where, `必须为数组，实际为 ${describe(value)}`)
  if (value.length === 0) fail(file, where, '数组为空（禁止空跑/静默跳过）')
  return value
}

// ── 分片发现与读取 ──────────────────────────────────────────────────────────

const EDITABLE_ROOT = resolve(process.cwd(), 'tests/fixtures/part-number/editable')

/** 固定阶段路径 → 原数组名（阶段是目录契约，不是文件清单）。 */
const STAGE_KEYS = new Map<string, string>([
  ['input/parser-correctness', 'parserCorrectness'],
  ['input/text-parse', 'textParseCases'],
  ['input/text-generation', 'textGenerationCases'],
  ['input/text-understanding', 'textUnderstandCases'],
  ['input/form', 'formCases'],
  ['input/bom', 'bomUnderstandCases'],
  ['matching/pool', 'poolCases'],
  ['matching/engine', 'engineCases']
])

export const CONTEXT_FILES = {
  factSets: 'context/fact-sets.json',
  representativePns: 'context/representative-pns.json'
} as const

/** 根级非分片 JSON：沿用的独立 PN 解析 / 生成 fixture，本轮不参与分片。 */
const ROOT_FIXTURES = new Set(['pn-parse.json', 'generation.json'])

/** 根文件和上下文同样在目录及符号链接检查后读取，不共享模块缓存中的 JSON 对象。 */
export function readFixture(file: 'pn-parse.json' | 'generation.json' | typeof CONTEXT_FILES[keyof typeof CONTEXT_FILES]): unknown {
  return readJsonFile(resolve(EDITABLE_ROOT, file))
}

function toPosix(value: string): string {
  return value.split(sep).join('/')
}

function relativeToRepo(abs: string): string {
  return toPosix(relative(process.cwd(), abs))
}

function listJsonFiles(dirAbs: string, out: string[]): void {
  for (const entry of readdirSync(dirAbs, { withFileTypes: true })) {
    const abs = join(dirAbs, entry.name)
    // 隐藏文件/目录同样参与发现：不能靠点前缀绕过阶段与 Schema 校验。
    if (entry.isSymbolicLink()) {
      fail(relativeToRepo(abs), '(root)', '不支持符号链接入口（无法保证阶段/Schema 校验）')
    }
    if (entry.isDirectory()) {
      listJsonFiles(abs, out)
      continue
    }
    if (entry.name.toLowerCase().endsWith('.json') && !entry.isFile()) {
      fail(relativeToRepo(abs), '(root)', '不支持的 JSON 入口类型（只接受普通文件与目录）')
    }
    if (entry.isFile() && entry.name.toLowerCase().endsWith('.json')) out.push(abs)
  }
}

function readJsonFile(abs: string): unknown {
  const file = relativeToRepo(abs)
  let text: string
  try {
    text = readFileSync(abs, 'utf8')
  } catch (error) {
    fail(file, '(root)', `无法读取：${(error as Error).message}`)
  }
  try {
    return JSON.parse(text)
  } catch (error) {
    return fail(file, '(root)', `JSON 解析失败：${(error as Error).message}`)
  }
}

/** 分片必须是非空案例数组；空文件表示案例被静默跳过，直接失败。 */
function readShard(abs: string): unknown[] {
  const file = relativeToRepo(abs)
  return expectNonEmptyArray(readJsonFile(abs), file, '(root)')
}

const shardFiles = new Map<string, string[]>()
if (!existsSync(EDITABLE_ROOT)) {
  fail(relativeToRepo(resolve(process.cwd(), 'tests/fixtures/part-number/editable')), '(root)', '可编辑 fixture 目录不存在')
}
if (lstatSync(EDITABLE_ROOT).isSymbolicLink()) {
  fail(relativeToRepo(EDITABLE_ROOT), '(root)', '可编辑 fixture 根目录不支持符号链接')
}
const discovered: string[] = []
listJsonFiles(EDITABLE_ROOT, discovered)
for (const abs of discovered.sort((left, right) => (toPosix(left) < toPosix(right) ? -1 : 1))) {
  const file = toPosix(relative(EDITABLE_ROOT, abs))
  if (!file.includes('/') && ROOT_FIXTURES.has(file)) continue
  if (file === CONTEXT_FILES.factSets || file === CONTEXT_FILES.representativePns) continue
  const segments = file.split('/')
  if (segments[0] === 'context') {
    fail(relativeToRepo(abs), '(root)', '未知 context 文件（只允许 fact-sets.json / representative-pns.json）')
  }
  if (segments.length < 3) {
    fail(relativeToRepo(abs), '(root)', '未知阶段文件（分片必须位于 固定阶段/品类 目录下）')
  }
  const stage = `${segments[0]}/${segments[1]}`
  if (!STAGE_KEYS.has(stage)) {
    fail(relativeToRepo(abs), '(root)', `未知阶段目录 "${stage}"（允许：${[...STAGE_KEYS.keys()].join(', ')}）`)
  }
  const list = shardFiles.get(stage) ?? []
  list.push(abs)
  shardFiles.set(stage, list)
}

for (const stage of STAGE_KEYS.keys()) {
  if ((shardFiles.get(stage) ?? []).length === 0) {
    fail(`tests/fixtures/part-number/editable/${stage}`, '(root)', '阶段没有任何分片（禁止空跑/静默跳过）')
  }
}
for (const file of Object.values(CONTEXT_FILES)) {
  if (!existsSync(resolve(EDITABLE_ROOT, file))) {
    fail(`tests/fixtures/part-number/editable/${file}`, '(root)', '共享上下文文件不存在')
  }
}

/** 依次读取某阶段的全部分片，保留分片内顺序；分片间按相对路径排序。 */
export function collectShardItems<T>(stage: string, parse: (raw: unknown, file: string, index: number) => T): readonly T[] {
  const files = (shardFiles.get(stage) ?? []).slice().sort((left, right) => (toPosix(left) < toPosix(right) ? -1 : 1))
  const items: T[] = []
  for (const abs of files) {
    const file = relativeToRepo(abs)
    readShard(abs).forEach((raw, index) => items.push(parse(raw, file, index)))
  }
  return items
}
