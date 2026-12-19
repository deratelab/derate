import { resolve } from 'path'
import { configDefaults, defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'
import { workbookBrowserPlugin } from './build/workbook-browser.cjs'
import {
  assertPrivateEvidenceInventory,
  assertPrivateGovernanceInventory,
  assertPrivateReplayInventory
} from './tools/part-number-series-import/evidence-paths'

// Vitest 配置：默认 node 环境面向纯函数单测（料号解析、电路计算），
// 组件级单测（tests/components/SpecMatchPanel.spec.ts）通过文件头 `// @vitest-environment jsdom` 切换
const root = process.cwd()

export default defineConfig(({ mode }) => {
  const privateEvidence = mode === 'private-evidence'
  if (privateEvidence) {
    assertPrivateEvidenceInventory()
    assertPrivateReplayInventory()
    assertPrivateGovernanceInventory()
  }
  return {
    // 解析 .vue SFC（组件单测需要；纯函数测试不引入 .vue 文件，不受影响）
    plugins: [vue(), workbookBrowserPlugin()],
    resolve: {
      alias: [
        // 与 vite.config.ts 保持一致：@/ 指向工具台源码
        { find: /\@\//, replacement: `${resolve(root, 'src')}/` }
      ]
    },
    test: {
      environment: 'node',
      // Git/SSH 密集 fixture：避免默认高并发竞争；文件隔离仍保持默认开启。
      minWorkers: 1,
      maxWorkers: 6,
      benchmark: { include: ['tests/**/*.bench.ts'] },
      include: [privateEvidence ? 'tests/**/*.private.spec.ts' : 'tests/**/*.spec.ts'],
      exclude: privateEvidence ? configDefaults.exclude : [...configDefaults.exclude, 'tests/**/*.private.spec.ts']
    }
  }
})
