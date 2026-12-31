<script setup lang="ts">
import { t } from '@/composables/useLocale'
/**
 * 规格匹配专业输入表单（三类无源器件统一空输入 + 工程示例 placeholder + 一致封装交互）。
 *
 * 按类别渲染专属字段（电阻/电感/电容），保留原选项集、顺序与 label/value 分离
 * （精度下拉显示 GR 编码后缀）。草稿由父级 controller 持有；本组件只读展示并回传
 * `field`（字段更新）、`reset`（清空条件）与 `match`（执行一次规格匹配）事件。
 */
import { computed, ref, watch } from 'vue'
import SpecQuantityField from './SpecQuantityField.vue'
import { specFieldErrorKey, validateSpecForm } from './spec-form-input'
import { MLCC_PACKAGE_OPTIONS, RESISTOR_PACKAGE_OPTIONS } from '@/shared/units'
import { QuestionFilled } from '@element-plus/icons-vue'
import {
  GR_MWV_TABLE,
  PACKAGE_POWER_OPTIONS,
  toleranceDisplayLabel,
  type RuleCategory as PartCategory
} from '@/domain/part-number'
import { INDUCTOR_PACKAGE_OPTIONS, type SpecFormState } from './spec-form-state'

defineOptions({ name: 'SpecForm' })

const props = defineProps<{ category: PartCategory; form: SpecFormState; busy?: boolean }>()

const emit = defineEmits<{
  (e: 'field', key: keyof SpecFormState, value: string): void
  (e: 'reset'): void
  (e: 'match'): void
}>()

const toleranceOptionsMap: Record<PartCategory, string[]> = {
  resistor: ['±0.5%', '±1%', '±5%', '±10%'],
  mlcc: ['±0.05pF', '±0.1pF', '±0.25pF', '±0.5pF', '±1%', '±2%', '±5%', '±10%', '±20%'],
  inductor: ['±20%', '±30%']
}
const mlccTolerancePicoFarad = toleranceOptionsMap.mlcc.filter((t) => t.endsWith('pF'))
const mlccTolerancePercent = toleranceOptionsMap.mlcc.filter((t) => t.endsWith('%'))
const dielectricOptions = [
  'C0G',
  'X5R',
  'X6R',
  'X6S',
  'X6T',
  'X7R',
  'X7S',
  'X7T',
  'X8R',
  'Y5V',
  'Y5U',
  'Z5U',
  'U2J'
]
const resistorVoltageOptions = [...new Set(GR_MWV_TABLE.map((row) => row.mwvV))].map((v) => `${v}V`)

const hasAnyValue = computed(() =>
  Object.values(props.form).some((value) => typeof value === 'string' && value.trim().length > 0)
)
const touched = ref(new Set<keyof SpecFormState>())
const submitted = ref(false)
const validation = computed(() => validateSpecForm(props.category, props.form))
const primary = computed(() =>
  props.category === 'resistor'
    ? 'resistance'
    : props.category === 'mlcc'
      ? 'capacitance'
      : 'inductance'
)
function fieldError(key: keyof SpecFormState): string {
  if (!submitted.value && !touched.value.has(key)) return ''
  if (validation.value.fields.has(key)) return t(specFieldErrorKey(props.category, key))
  if (submitted.value && key === primary.value && validation.value.missing)
    return t('materials.diagnostic-missing-core')
  return ''
}
function touch(key: keyof SpecFormState) {
  touched.value.add(key)
}
function submit() {
  if (props.busy) return
  submitted.value = true
  if (validation.value.fields.size || validation.value.missing) return
  emit('match')
}
function reset() {
  touched.value.clear()
  submitted.value = false
  emit('reset')
}
watch(
  () => props.category,
  () => {
    touched.value.clear()
    submitted.value = false
  }
)
</script>

<template>
  <el-form label-position="top" size="default" class="spec-form" @submit.prevent="submit">
    <!-- 电阻 -->
    <template v-if="category === 'resistor'">
      <el-form-item :label="t('materials.resistance')" :error="fieldError('resistance')">
        <SpecQuantityField
          :key="category + '-resistance'"
          :form="form"
          field="resistance"
          :label="t('materials.resistance')"
          :placeholder="t('materials.e-g-10k-4-7k-100r')"
          :invalid="!!fieldError('resistance')"
          @value="(v) => emit('field', 'resistance', v)"
          @blur="touch('resistance')"
          @submit="submit"
        />
      </el-form-item>
      <el-form-item :label="t('materials.package')" :error="fieldError('pkg')">
        <el-select
          :model-value="form.pkg"
          clearable
          :placeholder="t('materials.e-g-0603-0402')"
          @update:model-value="(v: string) => emit('field', 'pkg', v ?? '')"
        >
          <el-option :label="t('materials.any-filter')" value="" />
          <el-option v-for="o in RESISTOR_PACKAGE_OPTIONS" :key="o" :label="o" :value="o" />
        </el-select>
      </el-form-item>
      <el-form-item :label="t('materials.tolerance')" :error="fieldError('tolerance')">
        <el-select
          :model-value="form.tolerance"
          clearable
          :placeholder="t('materials.e-g-1-5')"
          @update:model-value="(v: string) => emit('field', 'tolerance', v ?? '')"
        >
          <el-option :label="t('materials.any-filter')" value="" />
          <el-option
            v-for="o in toleranceOptionsMap.resistor"
            :key="o"
            :label="toleranceDisplayLabel(o)"
            :value="o"
          />
        </el-select>
      </el-form-item>
      <el-form-item :label="t('materials.power')" :error="fieldError('power')">
        <SpecQuantityField
          :key="category + '-power'"
          :form="form"
          field="power"
          :label="t('materials.power')"
          :placeholder="t('materials.e-g-1-10w-1-16w')"
          :presets="PACKAGE_POWER_OPTIONS"
          :invalid="!!fieldError('power')"
          @value="(v) => emit('field', 'power', v)"
          @blur="touch('power')"
          @submit="submit"
        />
      </el-form-item>
      <el-form-item :error="fieldError('voltage')">
        <template #label>
          <span class="voltage-label">
            {{ t('materials.voltage') }}
            <el-tooltip
              :content="t('materials.check-package-maximum-working-voltage-only')"
              placement="top"
            >
              <el-icon
                class="voltage-label-hint"
                tabindex="0"
                role="img"
                :aria-label="t('materials.check-package-maximum-working-voltage-only')"
              >
                <QuestionFilled />
              </el-icon>
            </el-tooltip>
          </span>
        </template>
        <SpecQuantityField
          :key="category + '-voltage'"
          :form="form"
          field="voltage"
          :label="t('materials.voltage')"
          :placeholder="t('materials.e-g-50v-75v')"
          :presets="resistorVoltageOptions"
          data-testid="resistor-voltage"
          :invalid="!!fieldError('voltage')"
          @value="(v) => emit('field', 'voltage', v)"
          @blur="touch('voltage')"
          @submit="submit"
        />
      </el-form-item>
    </template>

    <!-- 电感 -->
    <template v-else-if="category === 'inductor'">
      <el-form-item :label="t('materials.inductance')" :error="fieldError('inductance')">
        <SpecQuantityField
          :key="category + '-inductance'"
          :form="form"
          field="inductance"
          :label="t('materials.inductance')"
          :placeholder="t('materials.e-g-10uh-4-7uh-100nh')"
          :invalid="!!fieldError('inductance')"
          @value="(v) => emit('field', 'inductance', v)"
          @blur="touch('inductance')"
          @submit="submit"
        />
      </el-form-item>
      <el-form-item :label="t('materials.package')" :error="fieldError('pkg')">
        <el-select
          :model-value="form.pkg"
          filterable
          allow-create
          default-first-option
          clearable
          :placeholder="t('materials.e-g-3225-2-5-2-0mm')"
          @update:model-value="
            (v: string) => {
              touch('pkg')
              emit('field', 'pkg', v ?? '')
            }
          "
          @blur="touch('pkg')"
        >
          <el-option :label="t('materials.any-filter')" value="" />
          <el-option v-for="o in INDUCTOR_PACKAGE_OPTIONS" :key="o" :label="o" :value="o" />
        </el-select>
      </el-form-item>
      <el-form-item label="DCR" :error="fieldError('dcr')">
        <SpecQuantityField
          :key="category + '-dcr'"
          :form="form"
          field="dcr"
          label="DCR"
          :placeholder="t('materials.e-g-240m')"
          :invalid="!!fieldError('dcr')"
          @value="(v) => emit('field', 'dcr', v)"
          @blur="touch('dcr')"
          @submit="submit"
        />
      </el-form-item>
      <el-form-item :label="t('materials.tolerance')" :error="fieldError('tolerance')">
        <el-select
          :model-value="form.tolerance"
          clearable
          :placeholder="t('materials.e-g-20-30')"
          @update:model-value="(v: string) => emit('field', 'tolerance', v ?? '')"
        >
          <el-option :label="t('materials.any-filter')" value="" />
          <el-option
            v-for="o in toleranceOptionsMap.inductor"
            :key="o"
            :label="toleranceDisplayLabel(o)"
            :value="o"
          />
        </el-select>
      </el-form-item>
      <el-form-item :label="t('materials.current')" :error="fieldError('current')">
        <SpecQuantityField
          :key="category + '-current'"
          :form="form"
          field="current"
          :label="t('materials.current')"
          :placeholder="t('materials.e-g-0-85a')"
          :invalid="!!fieldError('current')"
          @value="(v) => emit('field', 'current', v)"
          @blur="touch('current')"
          @submit="submit"
        />
      </el-form-item>
    </template>

    <!-- 电容 MLCC -->
    <template v-else>
      <el-form-item :label="t('materials.capacitance')" :error="fieldError('capacitance')">
        <SpecQuantityField
          :key="category + '-capacitance'"
          :form="form"
          field="capacitance"
          :label="t('materials.capacitance')"
          :placeholder="t('materials.e-g-100nf-10uf-100pf')"
          :invalid="!!fieldError('capacitance')"
          @value="(v) => emit('field', 'capacitance', v)"
          @blur="touch('capacitance')"
          @submit="submit"
        />
      </el-form-item>
      <el-form-item :label="t('materials.package')" :error="fieldError('pkg')">
        <el-select
          :model-value="form.pkg"
          clearable
          :placeholder="t('materials.e-g-0603-0402')"
          @update:model-value="(v: string) => emit('field', 'pkg', v ?? '')"
        >
          <el-option :label="t('materials.any-filter')" value="" />
          <el-option v-for="o in MLCC_PACKAGE_OPTIONS" :key="o" :label="o" :value="o" />
        </el-select>
      </el-form-item>
      <el-form-item :label="t('materials.tolerance')" :error="fieldError('tolerance')">
        <el-select
          :model-value="form.tolerance"
          clearable
          :placeholder="t('materials.e-g-10-5')"
          @update:model-value="(v: string) => emit('field', 'tolerance', v ?? '')"
        >
          <el-option :label="t('materials.any-filter')" value="" />
          <el-option-group :label="t('materials.absolute-tolerance-pf')">
            <el-option
              v-for="o in mlccTolerancePicoFarad"
              :key="o"
              :label="toleranceDisplayLabel(o)"
              :value="o"
            />
          </el-option-group>
          <el-option-group :label="t('materials.tolerance-percentage')">
            <el-option
              v-for="o in mlccTolerancePercent"
              :key="o"
              :label="toleranceDisplayLabel(o)"
              :value="o"
            />
          </el-option-group>
        </el-select>
      </el-form-item>
      <el-form-item :label="t('materials.rated-voltage')" :error="fieldError('voltage')">
        <SpecQuantityField
          :key="category + '-voltage'"
          :form="form"
          field="voltage"
          :label="t('materials.rated-voltage')"
          :placeholder="t('materials.e-g-50v-16v-1kv')"
          :invalid="!!fieldError('voltage')"
          @value="(v) => emit('field', 'voltage', v)"
          @blur="touch('voltage')"
          @submit="submit"
        />
      </el-form-item>
      <el-form-item :label="t('materials.dielectric')" :error="fieldError('dielectric')">
        <el-select
          :model-value="form.dielectric"
          clearable
          :placeholder="t('materials.e-g-x7r-c0g')"
          @update:model-value="(v: string) => emit('field', 'dielectric', v ?? '')"
        >
          <el-option :label="t('materials.any-filter')" value="" />
          <el-option v-for="o in dielectricOptions" :key="o" :label="o" :value="o" />
        </el-select>
      </el-form-item>
    </template>

    <el-form-item class="spec-form-actions">
      <el-button type="primary" :disabled="busy" @click="submit">{{
        t('materials.match-specifications')
      }}</el-button>
      <el-button v-if="hasAnyValue" text @click="reset">{{
        t('materials.clear-criteria')
      }}</el-button>
    </el-form-item>
  </el-form>
</template>

<style scoped>
.spec-form {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px 16px;
}

.spec-form :deep(.el-form-item) {
  min-width: 0;
  margin: 0;
}

.spec-form :deep(.el-form-item__label) {
  height: auto;
  margin-bottom: 4px;
  font-size: 12.5px;
  line-height: 1.3;
}

.spec-form :deep(.el-input),
.spec-form :deep(.el-select) {
  width: 100%;
  min-width: 0;
}

.spec-form-actions {
  align-self: end;
}

@container spec-card (min-width: 1120px) {
  .spec-form {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}

@container spec-card (max-width: 620px) {
  .spec-form {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@container spec-card (max-width: 350px) {
  .spec-form {
    grid-template-columns: minmax(0, 1fr);
  }
}

.voltage-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.voltage-label-hint {
  font-size: 14px;
  color: var(--el-text-color-secondary);
  cursor: help;
}
</style>
