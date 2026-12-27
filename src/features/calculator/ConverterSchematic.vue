<script setup lang="ts">
import { t } from '@/composables/useLocale'
import { calculatorText } from './calculator-language'
import { computed } from 'vue'
import BuckSchematic from './BuckSchematic.vue'
import BoostSchematic from './BoostSchematic.vue'
import { converterParts, type ConverterPartKey } from './converter-parts'

const props = defineProps<{
  topology: 'buck' | 'boost'
  values:
    | (Record<ConverterPartKey, string> & {
        vin: string
        vout: string
        error: string
        peak: string
        peakVin: string
        isatWarning: boolean
      })
    | null
  activePart: ConverterPartKey | null
}>()
const emit = defineEmits<{ 'edit-part': [key: ConverterPartKey, element: SVGElement] }>()
const inductanceX = computed(() => (props.topology === 'buck' ? 246 : 135))

function activate(key: ConverterPartKey, event: Event) {
  emit('edit-part', key, event.currentTarget as SVGElement)
}
const parts = [
  { key: 'cin', title: 'Cin', x: 112, y: 119 },
  { key: 'cout', title: 'Cout', x: 410, y: 119 },
  { key: 'rt', title: 'Rt', x: 579, y: 99 },
  { key: 'rb', title: 'Rb', x: 579, y: 183 }
] as const
</script>

<template>
  <div class="schematic" :data-testid="topology + '-schematic'">
    <svg
      viewBox="0 0 660 268"
      role="group"
      :aria-label="
        topology === 'buck'
          ? t('calculator.buck-circuit-and-component-values')
          : t('calculator.boost-circuit-and-component-values')
      "
    >
      <component :is="topology === 'buck' ? BuckSchematic : BoostSchematic" />
      <path class="wire" d="M32 238H611m-579 0v10m-11 0h22m-19 5h16m-13 5h10" />
      <circle class="pin" cx="32" cy="72" r="4" />
      <circle class="pin" cx="630" cy="72" r="4" />
      <text class="terminal" x="29" y="30">VIN</text>
      <text x="29" y="49" data-reading="vin">{{ values?.vin ?? '—' }}</text>
      <text class="terminal output narrow-terminal" x="630" y="46" text-anchor="end">VOUT</text>
      <text class="terminal output" x="630" y="26" text-anchor="end" data-reading="vout">
        VOUT {{ values?.vout ?? '—' }}
      </text>
      <text class="annotation" x="630" y="46" text-anchor="end" data-reading="voltage-error">
        {{ t('calculator.nominal-error') }} {{ values?.error ?? '—' }}
      </text>

      <path class="wire" d="M84 72v42m0 8v116M483 72v42m0 8v116M560 72v18m0 38v46m0 38v26" />
      <circle class="node" cx="84" cy="72" r="3" />
      <circle class="node" cx="84" cy="238" r="3" />
      <circle class="node" cx="483" cy="72" r="3" />
      <circle class="node" cx="483" cy="238" r="3" />
      <circle class="node" cx="560" cy="72" r="3" />
      <circle class="node" cx="560" cy="238" r="3" />

      <g
        class="part"
        role="button"
        tabindex="0"
        :aria-label="t('calculator.edit-inductor-l')"
        :aria-expanded="activePart === 'l'"
        data-part="l"
        :transform="'translate(' + inductanceX + ' 0)'"
        @click="activate('l', $event)"
        @keydown.enter.prevent="activate('l', $event)"
        @keydown.space.prevent="activate('l', $event)"
      >
        <rect class="target" x="-3" y="39" width="119" height="40" rx="5" />
        <path class="wire" d="M0 72h15q9-25 18 0q9-25 18 0q9-25 18 0q9-25 18 0h25" />
        <text class="part-value" x="53" y="53" text-anchor="middle" data-reading="l">
          L {{ values?.l ?? '—' }}
        </text>
      </g>
      <g :transform="'translate(' + inductanceX + ' 0)'">
        <text
          class="annotation"
          :class="{ danger: values?.isatWarning }"
          :x="topology === 'boost' ? 74 : 53"
          y="98"
          text-anchor="middle"
          data-reading="peak"
        >
          Ipeak {{ values?.peak || '—' }}
        </text>
        <text
          v-if="values?.peakVin"
          class="annotation"
          x="74"
          y="115"
          text-anchor="middle"
          data-reading="peak-vin"
        >
          {{ t('calculator.worst-case-vin') }} {{ values.peakVin }}
        </text>
      </g>

      <g
        v-for="part in parts"
        :key="part.key"
        class="part"
        role="button"
        tabindex="0"
        :aria-label="t('calculator.edit') + calculatorText(converterParts[part.key].label)"
        :aria-expanded="activePart === part.key"
        :data-part="part.key"
        @click="activate(part.key, $event)"
        @keydown.enter.prevent="activate(part.key, $event)"
        @keydown.space.prevent="activate(part.key, $event)"
      >
        <template v-if="part.key === 'cin'">
          <rect class="target" x="66" y="92" width="99" height="57" rx="5" />
          <path class="wire" d="M72 114h24m-24 8h24" />
        </template>
        <template v-else-if="part.key === 'cout'">
          <rect class="target" x="398" y="92" width="104" height="57" rx="5" />
          <path class="wire" d="M471 114h24m-24 8h24" />
        </template>
        <template v-else-if="part.key === 'rt'">
          <rect class="target" x="545" y="82" width="93" height="57" rx="5" />
          <rect class="wire" x="551" y="90" width="18" height="38" rx="2" />
        </template>
        <template v-else>
          <rect class="target" x="545" y="164" width="93" height="57" rx="5" />
          <rect class="wire" x="551" y="174" width="18" height="38" rx="2" />
        </template>
        <text class="part-title" :x="part.x" :y="part.y">{{ part.title }}</text>
        <text class="part-value" :x="part.x" :y="part.y + 17" :data-reading="part.key">
          {{ values?.[part.key] ?? '—' }}
        </text>
      </g>

      <circle class="node" cx="560" cy="155" r="3" />
      <path class="wire signal" d="M560 155H632m-195 48h23" />
      <text class="annotation" x="630" y="149" text-anchor="end">FB</text>
      <text class="annotation" x="466" y="207">FB</text>
      <rect class="controller" x="309" y="187" width="128" height="32" rx="5" />
      <text class="annotation" x="373" y="207" text-anchor="middle">
        {{ t('calculator.ideal-controller') }}
      </text>
      <text class="annotation" x="49" y="256">GND</text>
    </svg>
  </div>
</template>

<style scoped>
.schematic {
  overflow: auto;
  background-image: radial-gradient(var(--el-border-color-lighter) 0.7px, transparent 0.7px);
  background-size: 16px 16px;
}

svg {
  display: block;
  width: 100%;
  max-width: 860px;
  min-width: 550px;
  margin: 0 auto;
  color: var(--el-text-color-regular);
}

.wire,
:deep(.wire) {
  fill: none;
  stroke: currentcolor;
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-width: 1.5;
}

.signal,
:deep(.signal) {
  stroke: var(--el-text-color-secondary);
  stroke-dasharray: 3 3;
}

.node,
:deep(.node) {
  fill: currentcolor;
}

.pin,
.controller {
  fill: var(--el-bg-color);
  stroke: currentcolor;
  stroke-width: 1.25;
}

text,
:deep(text) {
  fill: currentcolor;
  font-family: inherit;
  font-size: 11px;
  stroke: none;
}

.terminal {
  font-size: 13px;
  font-weight: 700;
}

.output {
  font-size: 15px;
  fill: var(--el-text-color-primary);
}

.narrow-terminal {
  display: none;
}

.annotation {
  fill: var(--el-text-color-regular);
}

.danger {
  fill: var(--el-color-danger);
}

.part {
  cursor: pointer;
  outline: none;
}

.target {
  fill: var(--el-color-primary-light-9);
  opacity: 0.58;
}

.part-value {
  font-size: 12px;
  font-weight: 650;
  fill: var(--el-color-primary-dark-2, #1765a8);
}

.part-title {
  font-size: 10px;
  font-weight: 600;
}

.part:hover .target,
.part[aria-expanded='true'] .target,
.part:focus-visible .target {
  opacity: 1;
  stroke: var(--el-color-primary);
  stroke-width: 1;
}

@container converter (max-width: 550px) {
  [data-reading='vout'],
  [data-reading='voltage-error'] {
    display: none;
  }

  .narrow-terminal {
    display: block;
  }
}
</style>
