// @vitest-environment jsdom
import {afterEach,beforeEach,describe,it,expect,vi}from 'vitest'
import {mount,flushPromises}from '@vue/test-utils'
import ElementPlus from 'element-plus'
const native=vi.hoisted(()=>({invoke:vi.fn()}))
vi.mock('@tauri-apps/api/core',()=>({invoke:(...args:unknown[])=>native.invoke(...args)}))
import { setLocale } from '@/composables/useLocale'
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


it('keeps an empty custom-to-all draft clean and deletes a touched old empty selected entry', async () => {
  const store = useDesktopSettingsStoreWithOut()
  store.initialize()
  const wrapper = mount(ManufacturerPreferences, { global: { plugins: [ElementPlus] } })
  await flushPromises()
  const rule = wrapper.findAll('article').find(article => article.text().includes('本地规则') && article.text().includes('鼎声'))!
  const mode = (value: string) => rule.get('input[value="' + value + '"]')
  const save = () => wrapper.get('footer button')
  const dirty = () => wrapper.find('[data-testid="recommendation-dirty"]').exists()
  const revision = store.recommendationRevision
  await mode('selected').setValue(true)
  expect(dirty()).toBe(true)
  await mode('all').setValue(true)
  expect(dirty()).toBe(false)
  expect(save().attributes('disabled')).toBeDefined()
  expect(store.recommendationRevision).toBe(revision)

  await mode('selected').setValue(true)
  await save().trigger('click')
  await flushPromises()
  const key = '["resistor","rules","giantohm"]'
  expect(store.recommendationConfig.resistor[key]).toEqual({mode:'selected',seriesKeys:[],seriesDielectricKeys:{}})
  expect(store.recommendationRevision).toBe(revision + 1)
  await mode('all').setValue(true)
  await save().trigger('click')
  await flushPromises()
  expect(store.recommendationConfig.resistor).not.toHaveProperty(key)
  expect(JSON.parse(localStorage.getItem(AUTO_RECOMMENDATION_PREFERENCES_STORAGE_KEY)!).config.resistor).toEqual({})
  expect(store.recommendationRevision).toBe(revision + 2)
  wrapper.unmount()
})

it('assigns distinct selectors to rule and same-manufacturer Catalog options', async () => {
  vi.stubGlobal('__TAURI_INTERNALS__', {})
  const data = catalogNativeFixture('A')
  native.invoke.mockImplementation(async(command:string) => {
    if(command === 'catalog_local_summary') return data.summary
    if(command === 'catalog_local_parts') return data.page
    throw new Error('unexpected Catalog command: ' + command)
  })
  await getCatalogApplication().loadFacts()
  const wrapper = mount(ManufacturerPreferences, { global: { plugins: [ElementPlus] } })
  await flushPromises()
  const options = wrapper.find('[data-category="resistor"]').findAll('article')
  expect(options).toHaveLength(2)
  const ids = options.map(option => option.attributes('data-testid'))
  expect(new Set(ids).size).toBe(2)
  expect(ids).toContain('manufacturer-preference-resistor-rules-giantohm')
  expect(ids).toContain('manufacturer-preference-resistor-catalog-giantohm')
  wrapper.unmount()
})

it('switches rule and Catalog source labels bilingually without losing unsaved choice, series or revision', async()=>{
  const store=useDesktopSettingsStoreWithOut()
  vi.stubGlobal('__TAURI_INTERNALS__',{})
  const data=catalogNativeFixture('A')
  native.invoke.mockImplementation(async(command:string)=>{
    if(command==='catalog_local_summary') return data.summary
    if(command==='catalog_local_parts') return data.page
    throw new Error('unexpected Catalog command: '+command)
  })
  await getCatalogApplication().loadFacts()
  setLocale('zh-CN')
  const wrapper=mount(ManufacturerPreferences,{global:{plugins:[ElementPlus]}})
  try {
    await flushPromises()
    const rule=()=>wrapper.get('[data-testid="manufacturer-preference-resistor-rules-giantohm"]')
    const catalog=()=>wrapper.get('[data-testid="manufacturer-preference-resistor-catalog-giantohm"]')
    const source=(article:ReturnType<typeof rule>)=>article.get('.mp-source').text()
    expect(source(rule())).toBe('本地规则（解析/编码能力，非可信事实）')
    expect(source(catalog())).toContain('Catalog 1.0')
    await rule().get('input[value="selected"]').setValue(true)
    await rule().get('input[type="checkbox"]').setValue(true)
    const before=store.recommendationRevision
    const saved=localStorage.getItem(AUTO_RECOMMENDATION_PREFERENCES_STORAGE_KEY)
    const config=JSON.parse(JSON.stringify(store.recommendationConfig))
    const selected=()=>rule().get<HTMLInputElement>('input[value="selected"]').element.checked
    const series=()=>rule().findAll<HTMLInputElement>('input[type="checkbox"]').map(c=>[c.element.value,c.element.checked])
    const choices=series()
    const dirty=()=>wrapper.find('[data-testid="recommendation-dirty"]').exists()
    expect(selected()).toBe(true)
    expect(choices[0][1]).toBe(true)
    expect(dirty()).toBe(true)
    setLocale('en-US');await flushPromises()
    expect(source(rule())).toBe('Local rules (parsing and encoding capabilities, not verified facts)')
    expect(source(catalog())).toBe('Local Catalog 1.0')
    expect(selected()).toBe(true)
    expect(series()).toEqual(choices)
    expect(dirty()).toBe(true)
    expect(store.recommendationRevision).toBe(before)
    expect(store.recommendationConfig).toEqual(config)
    expect(localStorage.getItem(AUTO_RECOMMENDATION_PREFERENCES_STORAGE_KEY)).toBe(saved)
    setLocale('zh-CN');await flushPromises()
    expect(source(rule())).toBe('本地规则（解析/编码能力，非可信事实）')
    expect(source(catalog())).toBe('本地 Catalog 1.0')
    expect(series()).toEqual(choices)
    expect(selected()).toBe(true)
    expect(dirty()).toBe(true)
    expect(store.recommendationRevision).toBe(before)
  } finally {
    wrapper.unmount()
    setLocale('zh-CN')
  }
})
