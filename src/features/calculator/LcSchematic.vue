<script setup lang="ts">
import { tr } from '@/composables/useLocale'
import { computed } from 'vue'
import type { LcMode, LcResult } from '@/features/calculator/presentation/lc-filter'
import { numericItem } from '@/features/calculator/presentation/selection-display'

const props = defineProps<{
  mode: LcMode
  result: LcResult | null
  showLoad: boolean
  resistance: number | null
}>()
const emit = defineEmits<{ 'focus-field': [key: string] }>()
type LcKey = 'l' | 'c' | 'fc'
const units: Record<LcKey, string> = { l: 'H', c: 'F', fc: 'Hz' }
const solved = computed(() =>
  props.mode === 'calc-l' ? 'l' : props.mode === 'calc-c' ? 'c' : 'fc'
)

function reading(value: number, unit: string): string {
  return String(numericItem('', value, unit).value).replace(' u', ' μ')
}
function label(key: LcKey) {
  const role = key === solved.value ? '求解' : '已知'
  const value = props.result?.[key]
  return role + ' · ' + (value === undefined ? '—' : reading(value, units[key]))
}
function focus(key: LcKey | 'loadResistance') {
  if (key === 'loadResistance') emit('focus-field', props.showLoad ? key : 'responseMode')
  else emit('focus-field', key === solved.value ? 'mode' : key)
}
</script>

<template>
  <figure class="schematic" data-testid="lc-schematic">
    <figcaption>{{ tr('单端 LC 低通连接', 'Single-ended LC low-pass circuit') }}</figcaption>
    <div class="diagram">
      <svg
        viewBox="0 0 570 156"
        role="group"
        :aria-label="tr('串联 L，输出端的 C 和可选纯阻负载并联至 GND', 'Series L, with C and optional resistive load in parallel to GND')"
      >
        <path class="wire" d="M30 49H138m104 0h294M30 128h506m-501 0v8m-10 0h20m-16 5h12m-9 5h6" />
        <path class="wire" d="M290 49v35m0 8v36" />
        <circle class="pin" cx="30" cy="49" r="4" />
        <circle class="pin" cx="536" cy="49" r="4" />
        <circle class="node" cx="290" cy="49" r="3" />
        <circle class="node" cx="290" cy="128" r="3" />
        <text class="terminal" x="30" y="35">VIN</text>
        <text class="terminal" x="536" y="35" text-anchor="end">VOUT</text>
        <text x="52" y="147">GND</text>

        <g
          class="part"
          role="button"
          tabindex="0"
          :aria-label="tr('定位电感输入或计算目标', 'Focus inductance input or calculation target')"
          @click="focus('l')"
          @keydown.enter.prevent="focus('l')"
          @keydown.space.prevent="focus('l')"
        >
          <rect class="target" x="129" y="10" width="123" height="48" rx="5" />
          <path class="wire" d="M138 49h12q9-22 18 0q9-22 18 0q9-22 18 0q9-22 18 0h20" />
          <text class="part-text" x="190" y="28" text-anchor="middle" data-reading="l">
            L · {{ label('l') }}
          </text>
        </g>
        <g
          class="part"
          role="button"
          tabindex="0"
          :aria-label="tr('定位电容输入或计算目标', 'Focus capacitance input or calculation target')"
          @click="focus('c')"
          @keydown.enter.prevent="focus('c')"
          @keydown.space.prevent="focus('c')"
        >
          <rect class="target" x="269" y="66" width="134" height="47" rx="5" />
          <path class="wire" d="M277 84h26m-26 8h26" />
          <text class="part-text" x="316" y="84">C</text>
          <text x="316" y="101" data-reading="c">{{ label('c') }}</text>
        </g>
        <g
          class="part"
          role="button"
          tabindex="0"
          :aria-label="tr('定位特征频率输入或计算目标', 'Focus characteristic frequency input or calculation target')"
          @click="focus('fc')"
          @keydown.enter.prevent="focus('fc')"
          @keydown.space.prevent="focus('fc')"
        >
          <rect class="target" x="35" y="72" width="158" height="33" rx="5" />
          <text class="part-text" x="48" y="93" data-reading="f0">f₀ · {{ label('fc') }}</text>
        </g>

        <template v-if="showLoad">
          <path class="wire" d="M445 49v19m0 38v22" />
          <circle class="node" cx="445" cy="49" r="3" />
          <circle class="node" cx="445" cy="128" r="3" />
        </template>
        <g
          class="part"
          role="button"
          tabindex="0"
          :aria-label="tr('定位输出端或负载输入', 'Focus output or load input')"
          @click="focus('loadResistance')"
          @keydown.enter.prevent="focus('loadResistance')"
          @keydown.space.prevent="focus('loadResistance')"
        >
          <template v-if="showLoad">
            <rect class="target" x="426" y="61" width="98" height="50" rx="5" />
            <rect class="wire" x="436" y="68" width="18" height="38" rx="2" />
            <text class="part-text" x="465" y="81">R</text>
            <text x="465" y="99" data-reading="load">
              {{ resistance === null ? '—' : reading(resistance, 'Ω') }}
            </text>
          </template>
          <template v-else>
            <rect class="target" x="421" y="73" width="104" height="30" rx="5" />
            <text class="part-text" x="473" y="92" text-anchor="middle" data-reading="load">
              {{ tr('开路', 'Open circuit') }}
            </text>
          </template>
        </g>
      </svg>
    </div>
  </figure>
</template>

<style scoped>
.schematic {
  min-width: 0;
  margin: 0;
  background: var(--el-bg-color, #fff);
  border: 1px solid var(--el-border-color-light, #ddd);
  border-radius: 10px;
}

figcaption {
  padding: 8px 12px;
  font-size: 13px;
  font-weight: 600;
  color: var(--el-text-color-primary);
  border-bottom: 1px solid var(--el-border-color-extra-light);
}

.diagram {
  overflow-x: auto;
  background-image: radial-gradient(var(--el-border-color-lighter) 0.7px, transparent 0.7px);
  background-size: 16px 16px;
}

svg {
  display: block;
  width: 100%;
  max-width: 690px;
  min-width: 430px;
  margin: 0 auto;
  color: var(--el-text-color-regular, #484b51);
}

.wire,
.pin {
  fill: none;
  stroke: currentcolor;
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-width: 1.5;
}

.pin {
  fill: var(--el-bg-color, #fff);
}

.node,
text {
  fill: currentcolor;
}

text {
  font-size: 11px;
}

.terminal,
.part-text {
  font-size: 12px;
  font-weight: 650;
}

.target {
  fill: var(--el-color-primary-light-9, #ecf5ff);
  fill-opacity: 0.63;
}

.part {
  cursor: pointer;
  outline: none;
}

.part:hover .target,
.part:focus-visible .target {
  stroke: var(--el-color-primary, #409eff);
}

.part-text {
  fill: var(--el-color-primary-dark-2, #1765a8);
}
</style>
