// @vitest-environment jsdom
import { tagStub } from '../../support/element-stubs'
import {mount,flushPromises}from '@vue/test-utils'
import {afterEach,beforeEach,describe,it,expect,vi}from 'vitest'
const runtime=vi.hoisted(()=>({invoke:vi.fn()}))
vi.mock('@tauri-apps/api/core',()=>({invoke:(...args:unknown[])=>runtime.invoke(...args)}))
vi.mock('@tauri-apps/api/app',()=>({getVersion:async()=>'0.1.0'}))
import ApplicationInfo from '@/features/settings/ApplicationInfo.vue'
import {disposeCatalogApplication,getCatalogApplication}from '@/features/catalog'
import { setLocale } from '@/composables/useLocale'
import { catalogNativeFixture } from '../../features/catalog/native-fixture'
const stubs={ElTag:tagStub,ElSwitch:true,ElButton:{template:'<button><slot/></button>'}}
beforeEach(()=>{disposeCatalogApplication();vi.clearAllMocks();vi.stubGlobal('__TAURI_INTERNALS__',{});runtime.invoke.mockResolvedValue(catalogNativeFixture().summary)})
afterEach(()=>{disposeCatalogApplication();vi.unstubAllGlobals()})
describe('readonly Catalog status',()=>{
 it('reads only a native summary, with no management button or Worker',async()=>{
  const worker=vi.fn();vi.stubGlobal('Worker',worker)
  const wrapper=mount(ApplicationInfo,{global:{stubs}});await flushPromises()
  expect(runtime.invoke.mock.calls.map(([command])=>command)).toEqual(['catalog_local_summary'])
  expect(wrapper.text()).toContain('1 个已启用数据包 · 1 条已核验')
  expect(wrapper.text()).not.toContain('Lite')
  expect(wrapper.get('[data-testid="about-version"]').text()).toContain('v0.1.0')
  expect(wrapper.text()).toContain('检查更新')
  expect(wrapper.get('a').attributes('href')).toBe('https://github.com/deratelab/derate/releases')
  expect(wrapper.text()).not.toMatch(/(?:^|\s)在线(?:\s|$)/)
  expect(wrapper.find('button.status-catalog').exists()).toBe(false)
  expect(wrapper.text()).not.toContain('料号更新');expect(worker).not.toHaveBeenCalled()
  wrapper.unmount();vi.unstubAllGlobals()
 })
 it('opens the fixed Releases destination only after a native click and explains failures',async()=>{
  const wrapper=mount(ApplicationInfo,{global:{stubs}});await flushPromises()
  const release=wrapper.get('a')
  expect(release.attributes('rel')).toBe('noopener noreferrer')
  expect(runtime.invoke.mock.calls.map(([command])=>command)).toEqual(['catalog_local_summary'])
  await release.trigger('click');await flushPromises()
  expect(runtime.invoke).toHaveBeenLastCalledWith('open_derate_releases')
  expect(wrapper.find('[role=status]').exists()).toBe(false)
  runtime.invoke.mockRejectedValueOnce(new Error('browser unavailable'))
  await release.trigger('click');await flushPromises()
  expect(wrapper.get('[role=status]').text()).toContain('https://github.com/deratelab/derate/releases')
  wrapper.unmount()
 })
 it('shows current mounted sources and the localized read restriction instead of stale summary copy',async()=>{
  runtime.invoke.mockResolvedValue({...catalogNativeFixture().summary,projectionBytes:18*1024*1024})
  const wrapper=mount(ApplicationInfo,{global:{stubs}});await flushPromises()
  try {
   expect(wrapper.text()).toContain('1 个已启用数据包 · 1 条已核验')
   expect(wrapper.text()).toContain('已挂载但读取受限')
   expect(wrapper.find('[role=status]').exists()).toBe(false)
   setLocale('en-US');await flushPromises()
   expect(wrapper.text()).toContain('Mounted, but reading is restricted')
   expect(runtime.invoke.mock.calls.map(([command])=>command)).toEqual(['catalog_local_summary'])
  } finally {setLocale('zh-CN');wrapper.unmount()}
 })
 it('shows draft-only seed as zero verified records',async()=>{
  runtime.invoke.mockResolvedValue(catalogNativeFixture('seed',1,'draft').summary)
  const wrapper=mount(ApplicationInfo,{global:{stubs}});await flushPromises()
  expect(wrapper.text()).toContain('0 条已核验');expect(wrapper.find('.status-catalog').attributes('title')).toContain('1 条草稿')
  wrapper.unmount()
 })
 it('reports unavailable storage honestly without a recovery action or raw English code in ordinary UI',async()=>{
  runtime.invoke.mockRejectedValue({code:'database-recovery-required',message:'corrupt'})
  const wrapper=mount(ApplicationInfo,{global:{stubs}});await flushPromises()
  expect(wrapper.text()).toContain('元器件库需要恢复')
  expect(wrapper.text()).toContain('需要恢复')
  expect(wrapper.text()).not.toContain('database-recovery-required')
  expect(wrapper.find('.status-catalog').attributes('title')).not.toContain('database-recovery-required')
  expect(getCatalogApplication().state.error).toBe('database-recovery-required')
  expect(wrapper.find('button.status-catalog').exists()).toBe(false);wrapper.unmount()
 })
 it('maps catalog-profile-in-use to Chinese in ordinary UI while retaining raw diagnostic error',async()=>{
  runtime.invoke.mockRejectedValue({code:'catalog-profile-in-use',message:'locked'})
  const wrapper=mount(ApplicationInfo,{global:{stubs}});await flushPromises()
  expect(wrapper.text()).toContain('另一个工作台实例占用')
  expect(wrapper.text()).not.toContain('catalog-profile-in-use')
  expect(getCatalogApplication().state.error).toBe('catalog-profile-in-use')
  wrapper.unmount()
 })
 it('retains the last summary when a transport read fails',async()=>{
  const wrapper=mount(ApplicationInfo,{global:{stubs}});await flushPromises()
  runtime.invoke.mockRejectedValue(new Error('IPC disconnected'));await getCatalogApplication().refreshStatus();await flushPromises()
  expect(wrapper.text()).toContain('1 条已核验');expect(getCatalogApplication().state.error).toContain('IPC disconnected');wrapper.unmount()
 })
})
