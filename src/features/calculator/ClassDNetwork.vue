<script setup lang="ts">
import { t } from '@/composables/useLocale'
import { calculatorText } from './calculator-language'
import { computed } from 'vue'
import {
  classDFilters,
  type ClassDTopology
} from '@/features/calculator/presentation/class-d-filter'
const props = defineProps<{ topology: ClassDTopology }>()
const mode = computed(() => classDFilters[props.topology])
</script>

<template>
  <svg
    viewBox="0 0 480 176"
    role="img"
    data-testid="class-d-network"
    :aria-label="calculatorText(mode.name) + t('calculator.output-filter-diagram')"
  >
    <g class="wire">
      <path d="M39 55h36q6-20 12 0q6-20 12 0q6-20 12 0q6-20 12 0H420v29m0 29v17H123" />
      <rect x="412" y="84" width="16" height="29" />
      <circle cx="39" cy="55" r="3" />
      <template v-if="mode.bridge">
        <path d="M39 130h36q6-20 12 0q6-20 12 0q6-20 12 0q6-20 12 0" />
        <circle cx="39" cy="130" r="3" />
      </template>
      <path v-else d="M123 130H39v14m-10 0h20m-16 5h12m-8 5h4" />
      <g v-if="mode.cbtl">
        <path d="M298 55v34 m-12 0h24 m-24 8h24 m-12 0v33" />
        <circle class="node" cx="298" cy="55" r="2.4" />
        <circle class="node" cx="298" cy="130" r="2.4" />
      </g>
      <g v-if="mode.cg">
        <path d="M202 55V39 m-10 0h20 m-20 -6h20 m-10 0V19h20 m0 -7v14 m5 -11v8 m5 -6v4" />
        <circle class="node" cx="202" cy="55" r="2.4" />
        <template v-if="mode.bridge">
          <path d="M202 130v12 m-10 0h20 m-20 6h20 m-10 0v14h20 m0 -7v14 m5 -11v8 m5 -6v4" />
          <circle class="node" cx="202" cy="130" r="2.4" />
        </template>
      </g>
    </g>
    <g class="labels">
      <text x="32" y="43">{{ mode.bridge ? 'OUT+' : 'OUT' }}</text>
      <text v-if="mode.bridge" x="32" y="150">OUT−</text>
      <text x="95" y="32">L</text>
      <text v-if="mode.bridge" x="95" y="152">L</text>
      <text v-if="mode.cg" x="167" y="36">Cg</text>
      <text v-if="mode.cg && mode.bridge" x="167" y="155">Cg</text>
      <text v-if="mode.cbtl" x="317" y="97">
        C
        <tspan dy="3" font-size="9">BTL</tspan>
      </text>
      <text x="358" y="102">{{ t('calculator.load-r') }}</text>
    </g>
  </svg>
</template>

<style scoped>
svg {
  display: block;
  width: 100%;
  max-height: 190px;
  min-width: 400px;
  color: var(--el-text-color-primary);
}

.wire {
  fill: none;
  stroke: currentcolor;
  stroke-width: 1.65;
  stroke-linejoin: round;
  stroke-linecap: round;
}

.node,
.labels {
  fill: currentcolor;
}

.labels {
  font:
    13px system-ui,
    sans-serif;
}
</style>
