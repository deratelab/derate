/** Authorized historical replay input and process-owned regression output. */
import { mkdirSync, mkdtempSync, rmSync } from 'fs'
import { resolve, join } from 'path'
import { tmpdir } from 'os'
import { resolveEvidencePath } from '../../../tools/part-number-series-import/evidence-paths'

/** A pinned original; only private-evidence suites call this entry. */
export function fixtureFile(name: string): string {
  return resolveEvidencePath('tests/fixtures/part-number/' + name)
}

/**
 * 回归明细产物目录（每个测试进程独立，可重复运行且不写入仓库）。
 *
 * 固定同名目录会让并行 worker 互相覆盖同名产物，因此按进程创建唯一目录，
 * 并在进程退出时只清理本次自建的目录。
 */
const runDir = process.env.TAURI_VERIFY_RUN_DIR
const outputParent = runDir ? join(runDir, 'artifacts') : tmpdir()
mkdirSync(outputParent, { recursive: true })
export const fixtureOutDir = mkdtempSync(join(outputParent, 'tauri-part-number-regression-'))
process.once('exit', () => {
  // CLI run 内的报告保留归属和可追溯性；独立 Vitest 的临时产物随进程清理。
  if (runDir) return
  try {
    rmSync(fixtureOutDir, { recursive: true, force: true })
  } catch {
    // 退出期清理失败不改变测试结论；目录位于系统临时目录，可重建。
  }
})

/** 回归明细产物路径（自动创建目录） */
export function fixtureOut(name: string): string {
  mkdirSync(fixtureOutDir, { recursive: true })
  return resolve(fixtureOutDir, name)
}
