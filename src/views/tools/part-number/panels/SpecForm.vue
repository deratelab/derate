<script setup lang="ts">
import { tr } from '@/composables/useLocale'
/**
 * 规格匹配专业输入表单（三类无源器件统一空输入 + 工程示例 placeholder + 一致封装交互）。
 *
 * 按类别渲染专属字段（电阻/电感/电容），保留原选项集、顺序与 label/value 分离
 * （精度下拉显示 GR 编码后缀）。草稿由父级 controller 持有；本组件只读展示并回传
 * `field`（字段更新）、`reset`（清空条件）与 `match`（执行一次规格匹配）事件。
 */
import { computed } from 'vue'
import { QuestionFilled } from '@element-plus/icons-vue'
import type { RuleCategory as PartCategory } from '@/domain/part-number/types'
import { toleranceDisplayLabel } from '@/domain/part-number/categories/resistor/encoding'
import { PACKAGE_POWER_OPTIONS } from '@/domain/part-number/package-config'
import { GR_MWV_TABLE } from '@/domain/part-number/categories/resistor/gr-voltage-table'
import type { SpecFormState } from './spec-form-state'

defineOptions({ name: 'SpecForm' })

const props = defineProps<{ category: PartCategory; form: SpecFormState }>()

const emit = defineEmits<{
  (e: 'field', key: keyof SpecFormState, value: string): void
  (e: 'reset'): void
  (e: 'match'): void
}>()

const packageOptions = [
  '01005',
  '0201',
  '0402',
  '0603',
  '0805',
  '1206',
  '1210',
  '1812',
  '2010',
  '2512'
]
/** 电阻封装下拉：不提供 01005；电容（MLCC）保留完整 packageOptions。 */
const resistorPackageOptions = packageOptions.filter((p) => p !== '01005')
/** CCTC稀疏矩阵新增 2220；只扩 MLCC 控件，不扩大电阻封装选项。 */
const mlccPackageOptions = [...packageOptions, '2220']
/** 电感常用封装快捷预设（可下拉选择，也可自由输入如 2.5×2.0mm）。 */
const inductorPackageOptions = [
  '0603',
  '0805',
  '1008',
  '1210',
  '2016',
  '2520',
  '3225',
  '4018',
  '4020',
  '5040',
  '6045'
]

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
</script>

<template>
  <el-form :inline="true" size="default" class="spec-form" @submit.prevent="emit('match')">
    <!-- 电阻 -->
    <template v-if="category === 'resistor'">
      <el-form-item :label="tr('阻值', 'Resistance')">
        <el-input
          :model-value="form.resistance"
          clearable
          :placeholder="tr('如 10k / 4.7k / 100R', 'e.g. 10k / 4.7k / 100R')"
          @update:model-value="(v: string) => emit('field', 'resistance', v ?? '')"
          @keyup.enter="emit('match')"
        />
      </el-form-item>
      <el-form-item :label="tr('封装', 'Package')">
        <el-select
          popper-class="wb-popper"
          :model-value="form.pkg"
          clearable
          :placeholder="tr('如 0603 / 0402', 'e.g. 0603 / 0402')"
          @update:model-value="(v: string) => emit('field', 'pkg', v ?? '')"
        >
          <el-option :label="tr('不限', 'Any')" value="" />
          <el-option v-for="o in resistorPackageOptions" :key="o" :label="o" :value="o" />
        </el-select>
      </el-form-item>
      <el-form-item :label="tr('精度', 'Tolerance')">
        <el-select
          popper-class="wb-popper"
          :model-value="form.tolerance"
          clearable
          :placeholder="tr('如 ±1% / ±5%', 'e.g. ±1% / ±5%')"
          @update:model-value="(v: string) => emit('field', 'tolerance', v ?? '')"
        >
          <el-option :label="tr('不限', 'Any')" value="" />
          <el-option
            v-for="o in toleranceOptionsMap.resistor"
            :key="o"
            :label="toleranceDisplayLabel(o)"
            :value="o"
          />
        </el-select>
      </el-form-item>
      <el-form-item :label="tr('功率', 'Power')">
        <el-select
          popper-class="wb-popper"
          :model-value="form.power"
          clearable
          :placeholder="tr('如 1/10W / 1/16W', 'e.g. 1/10W / 1/16W')"
          class="select-wide"
          @update:model-value="(v: string) => emit('field', 'power', v ?? '')"
        >
          <el-option :label="tr('不限', 'Any')" value="" />
          <el-option v-for="o in PACKAGE_POWER_OPTIONS" :key="o" :label="o" :value="o" />
        </el-select>
      </el-form-item>
      <el-form-item>
        <template #label>
          <span class="voltage-label">
            {{ tr('电压', 'Voltage') }}
            <el-tooltip :content="tr('仅核对封装最大工作电压', 'Check package maximum working voltage only')" placement="top">
              <el-icon
                class="voltage-label-hint"
                tabindex="0"
                role="img"
                :aria-label="tr('仅核对封装最大工作电压', 'Check package maximum working voltage only')"
              >
                <QuestionFilled />
              </el-icon>
            </el-tooltip>
          </span>
        </template>
        <el-select
          popper-class="wb-popper"
          :model-value="form.voltage"
          filterable
          allow-create
          default-first-option
          clearable
          :placeholder="tr('如 50V / 75V', 'e.g. 50V / 75V')"
          data-testid="resistor-voltage"
          @update:model-value="(v: string) => emit('field', 'voltage', v ?? '')"
        >
          <el-option :label="tr('不限', 'Any')" value="" />
          <el-option v-for="o in resistorVoltageOptions" :key="o" :label="o" :value="o" />
        </el-select>
      </el-form-item>
    </template>

    <!-- 电感 -->
    <template v-else-if="category === 'inductor'">
      <el-form-item :label="tr('感值', 'Inductance')">
        <el-input
          :model-value="form.inductance"
          clearable
          :placeholder="tr('如 10uH / 4.7uH / 100nH', 'e.g. 10uH / 4.7uH / 100nH')"
          @update:model-value="(v: string) => emit('field', 'inductance', v ?? '')"
          @keyup.enter="emit('match')"
        />
      </el-form-item>
      <el-form-item :label="tr('封装', 'Package')">
        <el-select
          popper-class="wb-popper"
          :model-value="form.pkg"
          filterable
          allow-create
          default-first-option
          clearable
          :placeholder="tr('如 3225 / 2.5×2.0mm', 'e.g. 3225 / 2.5×2.0mm')"
          @update:model-value="(v: string) => emit('field', 'pkg', v ?? '')"
        >
          <el-option :label="tr('不限', 'Any')" value="" />
          <el-option v-for="o in inductorPackageOptions" :key="o" :label="o" :value="o" />
        </el-select>
      </el-form-item>
      <el-form-item label="DCR">
        <el-input
          :model-value="form.dcr"
          clearable
          :placeholder="tr('如 240mΩ', 'e.g. 240mΩ')"
          @update:model-value="(v: string) => emit('field', 'dcr', v ?? '')"
          @keyup.enter="emit('match')"
        />
      </el-form-item>
      <el-form-item :label="tr('精度', 'Tolerance')">
        <el-select
          popper-class="wb-popper"
          :model-value="form.tolerance"
          clearable
          :placeholder="tr('如 ±20% / ±30%', 'e.g. ±20% / ±30%')"
          @update:model-value="(v: string) => emit('field', 'tolerance', v ?? '')"
        >
          <el-option :label="tr('不限', 'Any')" value="" />
          <el-option
            v-for="o in toleranceOptionsMap.inductor"
            :key="o"
            :label="toleranceDisplayLabel(o)"
            :value="o"
          />
        </el-select>
      </el-form-item>
      <el-form-item :label="tr('电流', 'Current')">
        <el-input
          :model-value="form.current"
          clearable
          :placeholder="tr('如 0.85A', 'e.g. 0.85A')"
          @update:model-value="(v: string) => emit('field', 'current', v ?? '')"
          @keyup.enter="emit('match')"
        />
      </el-form-item>
    </template>

    <!-- 电容 MLCC -->
    <template v-else>
      <el-form-item :label="tr('容值', 'Capacitance')">
        <el-input
          :model-value="form.capacitance"
          clearable
          :placeholder="tr('如 100nF / 10uF / 100pF', 'e.g. 100nF / 10uF / 100pF')"
          @update:model-value="(v: string) => emit('field', 'capacitance', v ?? '')"
          @keyup.enter="emit('match')"
        />
      </el-form-item>
      <el-form-item :label="tr('封装', 'Package')">
        <el-select
          popper-class="wb-popper"
          :model-value="form.pkg"
          clearable
          :placeholder="tr('如 0603 / 0402', 'e.g. 0603 / 0402')"
          @update:model-value="(v: string) => emit('field', 'pkg', v ?? '')"
        >
          <el-option :label="tr('不限', 'Any')" value="" />
          <el-option v-for="o in mlccPackageOptions" :key="o" :label="o" :value="o" />
        </el-select>
      </el-form-item>
      <el-form-item :label="tr('精度', 'Tolerance')">
        <el-select
          popper-class="wb-popper"
          :model-value="form.tolerance"
          clearable
          :placeholder="tr('如 ±10% / ±5%', 'e.g. ±10% / ±5%')"
          @update:model-value="(v: string) => emit('field', 'tolerance', v ?? '')"
        >
          <el-option :label="tr('不限', 'Any')" value="" />
          <el-option-group :label="tr('绝对值容差 (pF)', 'Absolute tolerance (pF)')">
            <el-option
              v-for="o in mlccTolerancePicoFarad"
              :key="o"
              :label="toleranceDisplayLabel(o)"
              :value="o"
            />
          </el-option-group>
          <el-option-group :label="tr('百分比容差 (%)', 'Tolerance (%)')">
            <el-option
              v-for="o in mlccTolerancePercent"
              :key="o"
              :label="toleranceDisplayLabel(o)"
              :value="o"
            />
          </el-option-group>
        </el-select>
      </el-form-item>
      <el-form-item :label="tr('耐压', 'Rated voltage')">
        <el-input
          :model-value="form.voltage"
          clearable
          :placeholder="tr('如 50V / 16V / 1kV', 'e.g. 50V / 16V / 1kV')"
          @update:model-value="(v: string) => emit('field', 'voltage', v ?? '')"
          @keyup.enter="emit('match')"
        />
      </el-form-item>
      <el-form-item :label="tr('介质', 'Dielectric')">
        <el-select
          popper-class="wb-popper"
          :model-value="form.dielectric"
          clearable
          :placeholder="tr('如 X7R / C0G', 'e.g. X7R / C0G')"
          @update:model-value="(v: string) => emit('field', 'dielectric', v ?? '')"
        >
          <el-option :label="tr('不限', 'Any')" value="" />
          <el-option v-for="o in dielectricOptions" :key="o" :label="o" :value="o" />
        </el-select>
      </el-form-item>
    </template>

    <el-form-item class="spec-form-actions">
      <el-button type="primary" @click="emit('match')">{{ tr('匹配选型', 'Match specifications') }}</el-button>
      <el-button v-if="hasAnyValue" text @click="emit('reset')">{{ tr('清空条件', 'Clear criteria') }}</el-button>
    </el-form-item>
  </el-form>
</template>

<style scoped>
.spec-form :deep(.el-select) {
  min-width: 148px;
}

.spec-form .select-wide {
  min-width: 148px;
}

.spec-form-actions {
  margin-right: 0;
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
