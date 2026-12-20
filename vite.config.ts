import {resolve} from 'path'
import {readFileSync} from 'node:fs'
import type {ConfigEnv, UserConfig} from 'vite'
import {loadEnv} from 'vite'
import {createVitePlugins} from './build/vite'
import {workbookBrowserPlugin} from './build/workbook-browser.cjs'
import {workbookNoticePlugin} from './build/workbook-notices.cjs'
import {entries, exclude, include} from "./build/vite/optimize"
// 当前执行node命令时文件夹的地址(工作目录)
const root = process.cwd()

// 路径查找
function pathResolve(dir: string) {
    return resolve(root, '.', dir)
}

// https://vitejs.dev/config/
export default ({mode, command}: ConfigEnv): UserConfig => {
    // 统一使用配置函数收到的 mode 参数加载环境变量（原实现手工解析 process.argv，脆弱且难读）
    const env = command === 'build' ? process.env : loadEnv(mode, root)
    const releasePath = process.env.DERATE_RELEASE_FRONTEND
    const release = releasePath
        ? JSON.parse(readFileSync(releasePath, 'utf8'))
        : {appTitle: mode === 'workbench-validation' ? 'Derate Validation' : 'Derate', remoteAdminUrl: '', feedbackUrl: '', updaterEnabled: false}
    const base = env.VITE_BASE_PATH || '/'
    const releaseEnv = {
        VITE_APP_TITLE: release.appTitle,
        VITE_REMOTE_ADMIN_URL: release.remoteAdminUrl,
        VITE_FEEDBACK_ENDPOINT: release.feedbackUrl,
        VITE_UPDATER_ENABLED: String(release.updaterEnabled),
        VITE_BASE_PATH: base
    }
    const htmlTitle = String(release.appTitle).replace(/[&<>"']/g, character =>
        ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[character] || character)
    const proxyTarget = env.VITE_DEV_PROXY_TARGET?.trim()
    return {
        base,
        root: root,
        // Production only consumes scoped wrapper inputs, not local deployment dotenv files.
        envDir: command === 'build' ? pathResolve('build/vite') : root,
        envPrefix: mode === 'test' ? 'VITE_' : 'DERATE_PUBLIC_BUILD_UNUSED_',
        define: mode === 'test' ? {} : Object.fromEntries(Object.entries(releaseEnv).map(
            ([key, value]) => ['import.meta.env.' + key, JSON.stringify(value)])),
        publicDir: process.env.DERATE_RELEASE_PUBLIC_DIR || 'public',
        // 服务端渲染
        server: {
            port: Number(env.VITE_PORT || 5173),
            host: "127.0.0.1",
            strictPort: true,
            watch: {
                // These are task evidence, nested worktrees, or generated output.
                ignored: [
                    '**/.agent/**',
                    '**/.agents/**',
                    '**/.search-engine/**',
                    '**/.cctc-integration/**',
                    '**/src-tauri/target/**',
                    '**/dist-tools/**'
                ]
            },
            open: env.VITE_OPEN === 'true',
            fs: {
                // 本应用自持源码（不引用 frontend/），仅需放行本应用根目录
                allow: [pathResolve('.')]
            },
            // Optional local integration. By default the offline workbench has no API proxy.
            proxy: proxyTarget ? {
                [env.VITE_API_URL || '/api/v1']: {
                    target: proxyTarget,
                    ws: false,
                    changeOrigin: true,
                },
            } : undefined,
        },
        // 项目使用的vite插件。 单独提取到build/vite/plugin中管理
        plugins: [
            ...createVitePlugins(command),
            workbookBrowserPlugin(),
            workbookNoticePlugin(),
            {name: 'derate-release-title', transformIndexHtml: html =>
                html.replace(/(<title>)[^<]*(<\/title>)/, (_full, open, close) => open + htmlTitle + close)
                    .replaceAll('__DERATE_APP_TITLE__', htmlTitle)}
        ],
        css: {
            preprocessorOptions: {
                scss: {
                    additionalData: '@use "@/styles/variables.scss" as *;',
                    javascriptEnabled: true,
                    silenceDeprecations: ["legacy-js-api"], // 参考自 https://stackoverflow.com/questions/78997907/the-legacy-js-api-is-deprecated-and-will-be-removed-in-dart-sass-2-0-0
                }
            }
        },
        resolve: {
            extensions: ['.mjs', '.js', '.ts', '.jsx', '.tsx', '.json', '.scss', '.css'],
            alias: [
                {
                    find: /^@\//,
                    replacement: `${pathResolve('src')}/`
                }
            ]
        },
        esbuild: {
            drop: [
                ...(command === 'build' && env.VITE_DROP_DEBUGGER === 'true' ? ['debugger' as const] : []),
                ...(command === 'build' && env.VITE_DROP_CONSOLE === 'true' ? ['console' as const] : [])
            ]
        },
        // Module workers keep the XLSX codec out of the initial CSV/clipboard worker.
        worker: {format: 'es', plugins: () => [workbookBrowserPlugin()]},
        build: {
            minify: 'esbuild',
            outDir: env.VITE_OUT_DIR || (mode === 'tools' ? 'dist-tools' : 'dist'),
            sourcemap: env.VITE_SOURCEMAP === 'true' ? 'inline' : false,
            rollupOptions: {
                input: mode === 'workbench-validation' ? pathResolve('workbench-validation.html') : undefined,
                output: {
                    manualChunks(id) {
                        const modulePath = id.replace(/\\/g, '/')
                        if (!modulePath.includes('/node_modules/')) return
                        if (/\/node_modules\/(?:element-plus|@element-plus\/icons-vue)\//.test(modulePath))
                            return 'element-plus'
                        if (/\/node_modules\/(?:vue|@vue\/[^/]+|vue-router|pinia|vue-demi)\//.test(modulePath))
                            return 'vue-runtime'
                        // Workbook dependencies are isolated in the independent file worker.
                    }
                }
            },
        },
        optimizeDeps: {entries, include, exclude}
    }
}
