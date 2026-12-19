/**
 * 系列配置 registry：按 seriesKey 解析维护侧配置。
 *
 * 只读取目录下的 `*.series-config.json`，不做模块 import、
 * 不接受任意可执行模块路径 —— 新增系列只增加配置数据。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { parseSeriesConfig, WorkflowConfigError, type SeriesConfig } from './recipe'

export interface SeriesConfigRegistry {
  registryPath: string
  configs: SeriesConfig[]
  /** 文件相对路径 → SHA-256 用于报告绑定 */
  digests: Array<{ file: string; sha256: string }>
}

const CONFIG_SUFFIX = '.series-config.json'

export function readSeriesConfigRegistry(registryPath: string): SeriesConfigRegistry {
  const absolute = path.resolve(registryPath)
  if (!existsSync(absolute) || !statSync(absolute).isDirectory()) {
    throw new WorkflowConfigError(`系列配置 registry 目录不存在：${registryPath}`)
  }
  const files = readdirSync(absolute)
    .filter((name) => name.endsWith(CONFIG_SUFFIX))
    .sort()
  const configs: SeriesConfig[] = []
  for (const file of files) {
    const parsed = JSON.parse(readFileSync(path.join(absolute, file), 'utf8')) as unknown
    configs.push(parseSeriesConfig(parsed))
  }
  const seen = new Set<string>()
  for (const config of configs) {
    if (seen.has(config.seriesKey)) {
      throw new WorkflowConfigError(`系列配置 registry 存在重复 seriesKey：${config.seriesKey}`)
    }
    seen.add(config.seriesKey)
  }
  return { registryPath: absolute, configs, digests: [] }
}

export function configBySeriesKey(
  registry: SeriesConfigRegistry,
  seriesKey: string
): SeriesConfig | undefined {
  return registry.configs.find((config) => config.seriesKey === seriesKey)
}
