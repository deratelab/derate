<script setup lang="ts">
import { t } from '@/composables/useLocale'
import { computed } from 'vue'
import {
  formatLcResponseFrequency,
  lcGainDb,
  LC_READOUT_FREQUENCY,
  type LcResponse
} from '@/features/calculator/presentation/lc-filter'

const props = defineProps<{ response: LcResponse }>()
const left = 69
const right = 556
const top = 24
const bottom = 190
const halfPowerDb = -10 * Math.log10(2)

const chart = computed(() => {
  const { naturalFrequency, cutoffFrequency, dampingTerm, gainAt20kHz } = props.response
  const logFrequencies = [naturalFrequency, cutoffFrequency, LC_READOUT_FREQUENCY].map(Math.log10)
  const first = Math.max(Math.log10(Number.MIN_VALUE), Math.floor(Math.min(...logFrequencies) - 1))
  const last = Math.min(308, Math.ceil(Math.max(...logFrequencies) + 1))
  const gain = (frequency: number) => lcGainDb(naturalFrequency, dampingTerm, frequency)
  const samples = [
    ...Array.from({ length: 181 }, (_, index) => 10 ** (first + ((last - first) * index) / 180)),
    naturalFrequency,
    cutoffFrequency,
    LC_READOUT_FREQUENCY
  ]
  if (dampingTerm < Math.SQRT2) {
    const peakFrequency = naturalFrequency * Math.sqrt(1 - dampingTerm ** 2 / 2)
    if (peakFrequency >= 10 ** first) samples.push(peakFrequency)
  }
  samples.sort((a, b) => a - b)
  const gains = samples.map(gain)
  const minGain = 10 * Math.floor(Math.min(-20, ...gains) / 10)
  const maxGain = 10 * Math.ceil(Math.max(10, ...gains) / 10)
  const gridStep = 10 * Math.ceil((maxGain - minGain) / 60)
  const gainLevels = new Set([maxGain, 0, minGain])
  for (let db = Math.ceil(minGain / gridStep) * gridStep; db < maxGain; db += gridStep) {
    if (db - minGain >= gridStep / 2 && maxGain - db >= gridStep / 2) gainLevels.add(db)
  }
  const x = (frequency: number) =>
    left + ((Math.log10(frequency) - first) / (last - first)) * (right - left)
  const y = (db: number) => top + ((maxGain - db) / (maxGain - minGain)) * (bottom - top)
  return {
    path: samples
      .map((frequency, index) => `${x(frequency).toFixed(2)},${y(gains[index]).toFixed(2)}`)
      .join(' '),
    frequencyTicks: Array.from({ length: 5 }, (_, index) => {
      const frequency = 10 ** (first + ((last - first) * index) / 4)
      return { x: x(frequency), label: formatLcResponseFrequency(frequency) }
    }),
    gainTicks: [...gainLevels].map((db) => ({ y: y(db), label: db })),
    f0: x(naturalFrequency),
    cutoff: { x: x(cutoffFrequency), y: y(halfPowerDb) },
    readout: { x: x(LC_READOUT_FREQUENCY), y: y(gainAt20kHz) }
  }
})
</script>

<template>
  <figure data-testid="lc-response-chart" class="response">
    <figcaption>
      <strong>{{ t('calculator.loaded-frequency-response') }}</strong>
    </figcaption>
    <div class="plot">
      <svg
        viewBox="0 0 590 240"
        role="img"
        :aria-label="t('calculator.output-input-voltage-ratio-in-db-logarithmic-frequency-axis')"
      >
        <text :x="left" y="14">20 log₁₀ |Vout / Vin| (dB)</text>
        <g v-for="tick in chart.gainTicks" :key="tick.label">
          <path class="grid-line" :d="`M${left} ${tick.y}H${right}`" />
          <text :x="left - 7" :y="tick.y + 4" text-anchor="end">{{ tick.label }}</text>
        </g>
        <g v-for="tick in chart.frequencyTicks" :key="tick.x">
          <path class="grid-line" :d="`M${tick.x} ${top}V${bottom}`" />
          <text :x="tick.x" :y="bottom + 17" text-anchor="middle">{{ tick.label }}</text>
        </g>
        <path class="axis" :d="`M${left} ${top}V${bottom}H${right}`" />
        <path class="reference" :d="`M${chart.f0} ${top}V${bottom}`" />
        <path class="half-power" :d="`M${left} ${chart.cutoff.y}H${right}`" />
        <polyline class="curve" :points="chart.path" />
        <circle class="cutoff" :cx="chart.cutoff.x" :cy="chart.cutoff.y" r="4" />
        <rect
          class="readout"
          :x="chart.readout.x - 3.5"
          :y="chart.readout.y - 3.5"
          width="7"
          height="7"
        />
        <text :x="(left + right) / 2" :y="bottom + 40" text-anchor="middle">
          {{ t('calculator.frequency-log-scale') }}
        </text>
      </svg>
    </div>
    <div class="legend">
      <span
        ><i class="reference-key" aria-hidden="true"></i
        >{{ t('calculator.lc-characteristic-frequency-f0') }}</span
      >
      <span
        ><i class="cutoff-key" aria-hidden="true"></i
        >{{ t('calculator.half-power-point-3-db') }}</span
      >
      <span
        ><i class="readout-key" aria-hidden="true"></i>{{ t('calculator.20-khz-reading') }}</span
      >
    </div>
  </figure>
</template>

<style scoped>
.response {
  min-width: 0;
  padding: 12px 16px;
  margin: 0;
  color: var(--el-text-color-primary, #333);
  background: var(--el-bg-color, #fff);
  border: 1px solid var(--el-border-color-light, #ddd);
  border-radius: 10px;
}

figcaption {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px 14px;
  font-size: 14px;
}

.plot {
  overflow-x: auto;
}

svg {
  display: block;
  width: 100%;
  max-width: 750px;
  min-width: 440px;
  margin: 6px auto 0;
}

text {
  fill: currentcolor;
  font-size: 12px;
}

.grid-line,
.axis,
.reference,
.half-power,
.curve {
  fill: none;
  vector-effect: non-scaling-stroke;
}

.grid-line {
  stroke: var(--el-border-color-light, #ddd);
}

.axis,
.reference {
  stroke: var(--el-text-color-secondary, #606266);
}

.reference {
  stroke-dasharray: 4 4;
}

.half-power {
  stroke: var(--el-color-primary-light-5, #a0cfff);
  stroke-dasharray: 3 4;
}

.curve {
  stroke: var(--el-color-primary, #409eff);
  stroke-width: 2;
}

.cutoff,
.readout {
  fill: var(--el-bg-color, #fff);
  stroke: var(--el-color-primary, #409eff);
  stroke-width: 2;
}

.legend {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 18px;
  margin: 2px 0 4px;
  font-size: 12px;
}

.legend span {
  display: inline-flex;
  gap: 6px;
  align-items: center;
}

.reference-key {
  width: 14px;
  border-top: 1px dashed var(--el-text-color-secondary, #606266);
}

.cutoff-key,
.readout-key {
  width: 7px;
  height: 7px;
  border: 2px solid var(--el-color-primary, #409eff);
}

.cutoff-key {
  border-radius: 50%;
}
</style>
