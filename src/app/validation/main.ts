import { createApp } from 'vue'
import ElementPlus from 'element-plus'
import 'element-plus/dist/index.css'
import '@/styles/index.scss'
import { createMemoryHistory, createRouter } from 'vue-router'
import { setupStore } from '@/app/pinia'
import WorkbenchValidationShell from './WorkbenchValidationShell.vue'
import PartSelectionTool from '@/views/tools/part-number/PartSelectionTool.vue'

/**
 * workbench-validation 独立宿主：最小装配真实业务页 + memory router。
 *
 * 不使用默认 App/ToolShell/原生正式身份，也不共享正式用户数据目录。
 */
const app = createApp(WorkbenchValidationShell)
const router = createRouter({
  history: createMemoryHistory(),
  routes: [{ path: '/:pathMatch(.*)*', component: PartSelectionTool }]
})
app.use(ElementPlus)
setupStore(app)
app.use(router)
void router.isReady().then(() => app.mount('#app'))
