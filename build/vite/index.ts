import Vue from '@vitejs/plugin-vue'
import progress from 'vite-plugin-progress'
import EslintPlugin from 'vite-plugin-eslint'
// @ts-ignore
import ElementPlus from 'unplugin-element-plus/vite'
import Components from 'unplugin-vue-components/vite'
import { ElementPlusResolver } from 'unplugin-vue-components/resolvers'
import UnoCSS from 'unocss/vite'

export function createVitePlugins(command: 'build' | 'serve' = 'serve') {
  return [
    Vue(),
    UnoCSS(),
    progress(),
    ElementPlus({}),
    Components({
      // 生成自定义 `components.d.ts` 全局声明（写入本项目 types/ 目录）
      dts: 'types/components.d.ts',
      // 自定义组件的解析器
      resolvers: [ElementPlusResolver()],
      globs: ['src/components/**/**.{vue, md}']
    }),
    ...(command === 'serve'
      ? [
          EslintPlugin({
            cache: true,
            include: ['src/**/*.vue', 'src/**/*.ts', 'src/**/*.tsx'] // 开发期反馈（工具台自持源码）
          })
        ]
      : [])
  ]
}
