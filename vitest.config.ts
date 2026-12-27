import { sourceAlias } from './build/source-alias'
import { configDefaults, defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'
import { workbookBrowserPlugin } from './build/workbook-browser.cjs'
// Vitest 配置：默认 node 环境面向纯函数单测（料号解析、电路计算），
// 组件级单测通过文件头 `// @vitest-environment jsdom` 切换
const root = process.cwd()

export default defineConfig(async ({ mode }) => {
  const privateEvidence = mode === 'private-evidence'
  if (privateEvidence) {
    const { assertPrivateEvidenceInventory, assertPrivateReplayInventory, assertPrivateGovernanceInventory } =
      await import('./tools/part-number-series-import/evidence-paths')
    assertPrivateEvidenceInventory()
    assertPrivateReplayInventory()
    assertPrivateGovernanceInventory()
  }
  return {
    // 解析 .vue SFC（组件单测需要；纯函数测试不引入 .vue 文件，不受影响）
    plugins: [vue(), workbookBrowserPlugin()],
    resolve: {
      alias: [sourceAlias(root)]
    },
    test: {
      environment: 'node',
      // Exercise the real ICSS breakpoint export, not Vitest's CSS module proxy.
      css: { include: [/breakpoints\.module\.scss$/] },
      // Git/SSH 密集 fixture：避免默认高并发竞争；文件隔离仍保持默认开启。
      minWorkers: 1,
      maxWorkers: privateEvidence ? 4 : 6,
      // Vitest 3 对同步子进程（Git/SSH/CLI 回放）严格执行默认 5s 超时，并在单文件累计 >60s 同步阻塞时
      // 触发 worker IPC 回执超时；仅在私有回放模式放宽超时并在用例间让出单次宏任务。
      ...(privateEvidence
        ? {
            testTimeout: 120_000,
            hookTimeout: 120_000,
            setupFiles: ['./tools/part-number-series-import/private-evidence-setup.ts']
          }
        : {}),
      benchmark: { include: ['tests/**/*.bench.ts'] },
      include: [privateEvidence ? 'tests/**/*.private.spec.ts' : 'tests/**/*.spec.ts'],
      exclude: [...configDefaults.exclude, 'tests/e2e/**', ...(!privateEvidence ? ['tests/**/*.private.spec.ts'] : [])]
    }
  }
})
