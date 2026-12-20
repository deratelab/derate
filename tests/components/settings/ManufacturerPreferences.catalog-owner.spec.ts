// @vitest-environment jsdom
import {afterEach,beforeEach,describe,it,expect,vi}from 'vitest'
import {mount,flushPromises}from '@vue/test-utils'
import ElementPlus from 'element-plus'
const native=vi.hoisted(()=>({invoke:vi.fn()}))
vi.mock('@tauri-apps/api/core',()=>({invoke:(...args:unknown[])=>native.invoke(...args)}))
import ManufacturerPreferences from '@/features/settings/ManufacturerPreferences.vue'
import {disposeCatalogApplication,getCatalogApplication}from '@/features/catalog'
import {useDesktopSettingsStoreWithOut}from '@/features/settings/desktopSettings'
import {AUTO_RECOMMENDATION_PREFERENCES_STORAGE_KEY,defaultAutoRecommendationConfig}from '@/features/materials/part-number/auto-recommendation-preferences'
import { catalogNativeFixture } from '../../features/catalog/native-fixture'
beforeEach(()=>{useDesktopSettingsStoreWithOut().resetForTests();localStorage.clear()})
afterEach(()=>{useDesktopSettingsStoreWithOut().resetForTests();disposeCatalogApplication();vi.clearAllMocks();vi.unstubAllGlobals()})
describe('settings Catalog snapshot identity',()=>{
 it('does not use old manufacturer facts after observing a new generation',async()=>{
  vi.stubGlobal('__TAURI_INTERNALS__',{})
  let data=catalogNativeFixture('A')
  native.invoke.mockImplementation(async(command:string)=>{
   if(command==='catalog_local_summary') return data.summary
   if(command==='catalog_local_parts') return data.page
   throw new Error('retired Catalog command: '+command)
  })
  const owner=getCatalogApplication();const first=await owner.loadFacts()
  const wrapper=mount(ManufacturerPreferences,{global:{plugins:[ElementPlus]}});await flushPromises()
  expect(first?.facts[0].entry.catalogPreferenceId).toBe('giantohm')
  data=catalogNativeFixture('B',2);await owner.refreshStatus();await flushPromises()
  expect(first?.snapshot.parts[0].version).toBe('A')
  expect(owner.localFactsProjection).toBeNull()
  await owner.loadFacts();await flushPromises()
  expect(owner.localFactsProjection?.snapshot.parts[0]).toMatchObject({version:'B',record:{specsSummary:'B facts'}})
  wrapper.unmount()
 })
})
it('retains the last valid recommendation preferences after a corrupt storage update',async()=>{
 const settings=useDesktopSettingsStoreWithOut(),key=AUTO_RECOMMENDATION_PREFERENCES_STORAGE_KEY,bad='{broken preferences'
 localStorage.setItem(key,bad);settings.initialize()
 const wrapper=mount(ManufacturerPreferences,{global:{plugins:[ElementPlus]}});await flushPromises()
 expect(wrapper.find('[data-testid="recommendation-storage"]').text()).toContain('首次读取已恢复默认偏好')
 expect(localStorage.getItem(key)).toBe(bad)
 const selected=defaultAutoRecommendationConfig();selected.resistor['rule-giantohm']={mode:'selected',seriesKeys:[],seriesDielectricKeys:{}}
 settings.applyRecommendationConfig(selected);const revision=settings.recommendationRevision
 localStorage.setItem(key,bad);window.dispatchEvent(new StorageEvent('storage',{key,newValue:bad}));await flushPromises()
 expect(wrapper.find('[data-testid="recommendation-storage"]').text()).toContain('保留最近有效偏好')
 expect(settings.recommendationConfig).toEqual(selected);expect(settings.recommendationRevision).toBe(revision)
 expect(localStorage.getItem(key)).toBe(bad);wrapper.unmount()
})
