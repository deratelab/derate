<script setup lang="ts">
import { tr } from '@/composables/useLocale'
import { calculatorError, calculatorText } from './calculator-language'
/**
 * RC 吸收电路 (Snubber) 计算器
 *
 * 实时计算、原子成功快照；非法或不可表示草稿立即撤销结果、波形读数、复制与选型联动资格。
 * 寄生电容辅助估算仍需用户显式采用；能量耗散估算严禁映射为电阻额定功率。
 */
import { reactive, computed, getCurrentInstance, onBeforeUnmount, onMounted } from 'vue'
import { ElMessage } from 'element-plus'
import { calculateSnubber, type SnubberInput, type SnubberResult } from '@/domain/electrical'
import { checkSnubberParts, formatSnubberResult } from '@/features/calculator/presentation/rc-snubber'
import { formatSpecFormValue } from './presentation/e-series'
import { quantizeESeries, recommendCapacitorVoltageV } from '@/domain/electrical'
import { useCalcInputPanel, type PanelDraft } from './useCalcInputPanel'
import CalcInputPanel, { type InputField, type UnitOption } from './CalcInputPanel.vue'
import CalcPresetMenu from './CalcPresetMenu.vue'
import CalcResultPanel from './CalcResultPanel.vue'
import CalculatorPageLayout from './CalculatorPageLayout.vue'
import BoundPartBadge from './BoundPartBadge.vue'
import CalcLinkButton from './CalcLinkButton.vue'
import RcRingingGuide from './RcRingingGuide.vue'
import RcParasiticCapacitanceEstimate from './RcParasiticCapacitanceEstimate.vue'
import type { CalcResultGroup } from '@/features/calculator/presentation/common'
import {
  consumeCalculatorSnapshot,
  consumeSelectionReturn,
  startCalculatorToSelectionLinkage,
  type BoundCalculatorPart,
  type LinkageNavigator
} from '@/features/materials/calculator-linkage'
import {
  getCalculatorSessionDraft,
  saveCalculatorSessionDraft
} from './calculator-session-draft'

defineOptions({ name: 'RcSnubberCalculator' })

const CALCULATOR_ID = 'rc-snubber-calculator' as const
const CALCULATOR_ROUTE = '/tools/circuit-calc/rc-snubber'
const instance = getCurrentInstance()

function currentNavigator(): LinkageNavigator | null {
  const router = instance?.appContext.config.globalProperties.$router as
    | { push?: LinkageNavigator }
    | undefined
  return typeof router?.push === 'function' ? (to) => router.push!(to) : null
}

const FREQ: UnitOption[] = [
  { label: 'Hz', scale: 1 },
  { label: 'kHz', scale: 1e3 },
  { label: 'MHz', scale: 1e6 }
]
const CAP_PF: UnitOption[] = [
  { label: 'pF', scale: 1e-12 },
  { label: 'nF', scale: 1e-9 }
]

const defaults = {
  values: { fr: 50, cp: 200, vpeak: 60, vdc: 24, fsw: 100 },
  unitScales: { fr: 1e6, cp: 1e-12, fsw: 1e3 }
}
const ui = reactive<Record<string, number | string>>({ ...defaults.values })
const unitScales = reactive<Record<string, number>>({ ...defaults.unitScales })

const fields: InputField[] = [
  { key: 'fr', label: '振铃频率', unit: 'MHz', unitOptions: FREQ, hint: '50' },
  { key: 'cp', label: '寄生电容 Cp', unit: 'pF', unitOptions: CAP_PF, hint: '200' },
  { key: 'vpeak', label: '振铃峰值电压', unit: 'V', hint: '60' },
  { key: 'vdc', label: '直流母线电压', unit: 'V', hint: '24' },
  { key: 'fsw', label: '开关频率', unit: 'kHz', unitOptions: FREQ, hint: '100' }
]

function si(k: string): number {
  return Number(ui[k]) * (unitScales[k] ?? 1)
}

function validateModelNumbers(): void {
  for (const field of fields) {
    const raw = ui[field.key]
    const n = Number(raw)
    if (raw === '' || raw === null || raw === undefined || !Number.isFinite(n)) {
      throw new Error(`请输入有效的${field.label}`)
    }
    const scale = unitScales[field.key] ?? 1
    const scaleValid = field.unitOptions
      ? field.unitOptions.some((option) => option.scale === scale)
      : scale === 1
    if (!scaleValid) throw new Error(`${field.label}单位倍率非法`)
    const siVal = n * scale
    if (!Number.isFinite(siVal) || (n !== 0 && siVal === 0)) {
      throw new Error(`${field.label}超出可表示范围`)
    }
  }
}

function assembleInput(): SnubberInput {
  return {
    fr: si('fr'),
    cp: si('cp'),
    vpeak: Number(ui.vpeak),
    vdc: Number(ui.vdc),
    fsw: si('fsw')
  }
}

function buildBasis(): string {
  return fields
    .map((field) => {
      const unit =
        field.unitOptions?.find((item) => item.scale === (unitScales[field.key] ?? 1))?.label ??
        field.unit
      return field.label + '：' + String(ui[field.key]) + (unit ? ' ' + unit : '')
    })
    .join('；')
}

interface SnubberSnapshot {
  input: SnubberInput
  result: SnubberResult
  groups: CalcResultGroup[]
  basis: string
}

const boundParts = reactive<
  Partial<Record<'cs' | 'rs', BoundCalculatorPart & { selectedValue?: number }>>
>({})
const decoupledNotes = reactive<Partial<Record<'cs' | 'rs', string>>>({})

interface RcSnubberSessionDraft extends PanelDraft {
  boundParts: Partial<Record<'cs' | 'rs', BoundCalculatorPart & { selectedValue?: number }>>
  decoupledNotes: Partial<Record<'cs' | 'rs', string>>
}

const {
  inputPanel, draftValid, readDraft, onUpdateModelValue, onUpdateUnitScales, onDraftValidity,
  presetStatus, hasPreset, canRestore, refreshPreset, savePreset, restorePreset, resetDefaults
} = useCalcInputPanel(ui, unitScales, persistSnubberDraft)

let draftReady = false

function persistSnubberDraft(): void {
  if (!draftReady) return
  saveCalculatorSessionDraft<RcSnubberSessionDraft>(CALCULATOR_ID, {
    ...readDraft(),
    boundParts: { ...boundParts },
    decoupledNotes: { ...decoupledNotes }
  })
}

function onPresetRestored(): void {
  decoupleAll('已恢复预设，解除原绑定料号')
  persistSnubberDraft()
}

function onResetDefaults(): void {
  clearAllBindings()
  persistSnubberDraft()
}

function evaluateSnapshot(): { snapshot: SnubberSnapshot | null; error: string } {
  const panelValid = inputPanel.value ? inputPanel.value.isDraftValid() : true
  if (!draftValid.value || !panelValid) {
    return { snapshot: null, error: '存在空值、未完成或非法数值，请修正当前输入' }
  }
  try {
    validateModelNumbers()
    const input = assembleInput()
    const result = calculateSnubber(input)
    const groups = formatSnubberResult(result)
    groups.push(
      ...checkSnubberParts(input, result, {
        rs: boundParts.rs?.selectedValue,
        cs: boundParts.cs?.selectedValue
      })
    )
    return {
      snapshot: {
        input: { ...input },
        result,
        groups,
        basis: buildBasis()
      },
      error: ''
    }
  } catch (error) {
    return {
      snapshot: null,
      error: tr('计算失败：', 'Calculation failed: ') + calculatorError(error)
    }
  }
}

// 唯一原子成功快照：实时派生，展示、波形读数、复制与选型联动共用同一有效态
const live = computed(() => evaluateSnapshot())
const snapshot = computed(() => live.value.snapshot)
const errorMessage = computed(() => live.value.error)
const hasCalculated = computed(() => snapshot.value !== null)
const results = computed(() => snapshot.value?.groups ?? [])
const basis = computed(() => snapshot.value?.basis ?? '')

function clearSelected(slot: 'cs' | 'rs') {
  delete boundParts[slot]
  delete decoupledNotes[slot]
}

function decoupleAll(reason = '已手动修改输入，解除原厂料号绑定') {
  for (const key of ['cs', 'rs'] as const) {
    if (boundParts[key]) {
      delete boundParts[key]
      decoupledNotes[key] = reason
    }
  }
}

function clearAllBindings() {
  for (const key of ['cs', 'rs'] as const) {
    delete boundParts[key]
    delete decoupledNotes[key]
  }
}

function adoptEstimate(capacitance: number): void {
  const value = capacitance / unitScales.cp
  if (!inputPanel.value?.replaceNumericDraft('cp', value)) {
    ElMessage.error({ message: '当前单位下无法填写 Cp 估算值', customClass: 'wb-message' })
    return
  }
  decoupleAll('已采用估算 Cp，解除原绑定料号')
  ElMessage.success({ message: '已采用估算值到 Cp，结果已实时更新', customClass: 'wb-message' })
}

function canCopyResult(): boolean {
  return evaluateSnapshot().snapshot !== null
}

async function linkSlot(slot: 'cs' | 'rs') {
  // 动作回调层硬防御：再次同步校验实时有效态，不可仅依赖按钮 disabled
  const current = evaluateSnapshot()
  const snap = current.snapshot
  if (!snap) return

  const commonSnapshot = {
    calculatorId: CALCULATOR_ID,
    savedAt: Date.now(),
    conditions: { ...ui },
    chip: {},
    parts: { unitScales: { ...unitScales } },
    boundParts: { ...boundParts }
  }

  if (slot === 'cs') {
    const q = quantizeESeries(snap.result.cs, 'E24')
    const capStr = formatSpecFormValue(q.nominal, 'capacitance')
    const recV = snap.input.vpeak > 0 ? recommendCapacitorVoltageV(snap.input.vpeak, 1.5) : null
    await startCalculatorToSelectionLinkage({
      calculatorId: CALCULATOR_ID,
      calculatorName: 'RC 吸收电路 (Snubber)',
      calculatorRoute: CALCULATOR_ROUTE,
      slotKey: 'cs',
      slotLabel: '吸收电容 Cs',
      category: 'mlcc',
      formFields: {
        capacitance: capStr,
        dielectric: 'C0G',
        ...(recV ? { voltage: formatSpecFormValue(recV, 'voltage') } : {})
      },
      expectedReverseFields: ['capacitance', 'esr', 'voltage'],
      summaryNote: `吸收电容 Cs：${q.series} 标准值 ${capStr} · C0G${recV ? ` · 建议耐压 ≥ ${recV}V` : ''}`,
      advisoryNote: '吸收电容需承受高 dv/dt 与开关峰值电压；请核对标称耐压与介质温漂。',
      snapshot: commonSnapshot,
      navigator: currentNavigator()
    })
    return
  }

  // 红线：严禁将 RC Snubber 的 ΔV 能量功率估算映射为电阻额定功率（power 必须保持为空）
  const q = quantizeESeries(snap.result.rs, 'E24')
  const resStr = formatSpecFormValue(q.nominal, 'resistance')
  await startCalculatorToSelectionLinkage({
    calculatorId: CALCULATOR_ID,
    calculatorName: 'RC 吸收电路 (Snubber)',
    calculatorRoute: CALCULATOR_ROUTE,
    slotKey: 'rs',
    slotLabel: '吸收电阻 Rs',
    category: 'resistor',
    formFields: {
      resistance: resStr
    },
    expectedReverseFields: ['resistance', 'tolerance', 'power'],
    summaryNote: `吸收电阻 Rs：理论 ${formatSpecFormValue(snap.result.rs, 'resistance')}，按 ${q.series} 量化为 ${resStr}`,
    advisoryNote: 'RC Snubber 能量功率估算不代表实际总损耗，已刻意留空额定功率字段，请结合脉冲耐受手工核对。',
    snapshot: commonSnapshot,
    navigator: currentNavigator()
  })
}

onMounted(() => {
  const saved = consumeCalculatorSnapshot(CALCULATOR_ID)
  let restoredRawDraft: RcSnubberSessionDraft | null = null
  let changed = false
  if (saved) {
    Object.assign(ui, saved.conditions)
    const savedParts = saved.parts as { unitScales?: Record<string, number> }
    if (savedParts.unitScales) Object.assign(unitScales, savedParts.unitScales)
    Object.assign(boundParts, saved.boundParts)
    changed = true
  } else {
    const sessionDraft = getCalculatorSessionDraft<RcSnubberSessionDraft>(CALCULATOR_ID)
    if (sessionDraft) {
      Object.assign(ui, sessionDraft.values)
      Object.assign(unitScales, sessionDraft.unitScales)
      clearAllBindings()
      Object.assign(boundParts, sessionDraft.boundParts)
      Object.assign(decoupledNotes, sessionDraft.decoupledNotes)
      restoredRawDraft = sessionDraft
    }
  }
  const returned = consumeSelectionReturn(CALCULATOR_ID)
  if (returned && (returned.slotKey === 'cs' || returned.slotKey === 'rs')) {
    const selectedValue =
      returned.slotKey === 'rs' ? returned.patch.resistanceOhm : returned.patch.capacitanceF
    boundParts[returned.slotKey] = { ...returned.binding, selectedValue }
    delete decoupledNotes[returned.slotKey]
    const check = evaluateSnapshot()
    if (!check.snapshot) {
      const reason = check.error
      delete boundParts[returned.slotKey]
      ElMessage.error('未绑定该候选，' + reason)
    }
    changed = true
  }
  if (changed && inputPanel.value) {
    inputPanel.value.applyExternalDraft({
      values: { ...ui },
      unitScales: { ...unitScales }
    })
  } else if (restoredRawDraft && inputPanel.value) {
    inputPanel.value.restoreRawDraft({
      values: { ...ui },
      textFields: restoredRawDraft.textFields,
      unitScales: { ...unitScales }
    })
  }
  draftReady = true
  persistSnubberDraft()
})

onBeforeUnmount(() => {
  persistSnubberDraft()
})

defineExpose({ ui, unitScales, linkSlot, canCopyResult })
</script>

<template>
  <CalculatorPageLayout :title="tr('RC 吸收电路 (Snubber)', 'RC snubber')" :subtitle="tr('开关节点振铃读数与串联 RC 吸收参数（实时计算）', 'Switch-node ringing and series RC snubber parameters (live calculation)')">
    <template #header-extra>
      <CalcPresetMenu
        :status="presetStatus"
        :has-preset="hasPreset"
        :can-restore="canRestore"
        @open="refreshPreset"
        @save="savePreset"
        @restore="restorePreset"
        @reset="resetDefaults"
      />
    </template>
    <RcRingingGuide :input="snapshot?.input ?? null" :stale="false" />
    <el-row :gutter="16" class="calc-grid">
      <el-col :xs="24" :md="10" :xl="8" class="calc-input-col">
        <CalcInputPanel
          ref="inputPanel"
          live
          hide-presets
          :fields="fields"
          :model-value="ui"
          :unit-scales="unitScales"
          :defaults="defaults"
          @update:model-value="onUpdateModelValue"
          @update:unit-scales="onUpdateUnitScales"
          @draft-validity="onDraftValidity"
          @preset-restored="onPresetRestored"
          @field-edit="decoupleAll()"
          @reset-defaults="onResetDefaults"
        />
        <RcParasiticCapacitanceEstimate @adopt="adoptEstimate" />
      </el-col>
      <el-col :xs="24" :md="14" :xl="16" class="calc-result-col">
        <template v-if="hasCalculated">
          <CalcResultPanel :groups="results" :basis="basis" :can-copy="canCopyResult" />
          <div class="snubber-linkage" :aria-label="tr('吸收元件选型联动', 'Snubber component selection')">
            <div class="snubber-linkage-actions">
              <CalcLinkButton
                variant="bar"
                :slot-label="tr('吸收电容 Cs', 'Snubber capacitor Cs')"
                test-id="snubber-link-cs"
                :disabled="!hasCalculated"
                :bound-part-number="boundParts.cs?.partNumber"
                @click="linkSlot('cs')"
              />
              <CalcLinkButton
                variant="bar"
                :slot-label="tr('吸收电阻 Rs', 'Snubber resistor Rs')"
                test-id="snubber-link-rs"
                :disabled="!hasCalculated"
                :bound-part-number="boundParts.rs?.partNumber"
                @click="linkSlot('rs')"
              />
            </div>
            <BoundPartBadge
              slot-key="cs"
              :slot-label="tr('吸收电容 Cs', 'Snubber capacitor Cs')"
              :binding="boundParts.cs"
              :decoupled-note="decoupledNotes.cs"
              @clear="clearSelected('cs')"
            />
            <BoundPartBadge
              slot-key="rs"
              :slot-label="tr('吸收电阻 Rs', 'Snubber resistor Rs')"
              :binding="boundParts.rs"
              :decoupled-note="decoupledNotes.rs"
              @clear="clearSelected('rs')"
            />
          </div>
        </template>
        <template v-else>
          <el-alert
            v-if="errorMessage"
            data-testid="calculator-validity-error"
            type="error"
            :closable="false"
            show-icon
            :title="calculatorText(errorMessage)"
          />
          <el-empty
            class="calc-empty"
            :description="errorMessage ? tr('当前输入无法发布结果，请修正参数', 'Current input cannot produce results; correct the parameters') : tr('请输入有效参数', 'Enter valid parameters')"
            :image-size="80"
          />
        </template>
      </el-col>
    </el-row>
  </CalculatorPageLayout>
</template>

<style scoped>
.calc-input-col {
  align-self: flex-start;
}

.calc-result-col {
  min-width: 0;
}

.calc-empty {
  padding: 48px 0;
}

.snubber-linkage {
  display: grid;
  gap: 8px;
  margin-top: 10px;
}

.snubber-linkage-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
</style>
