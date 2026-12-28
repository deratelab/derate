<script setup lang="ts">
import { t } from '@/composables/useLocale'
import { computed, ref } from 'vue'
import { lcGainDb } from '@/features/calculator/presentation/lc-filter'
import type { ClassDResponse } from '@/features/calculator/presentation/class-d-filter'

const props = defineProps<{ responses: ClassDResponse[] }>()
const audio = ref(false)
const colors = Array.from({ length: 5 }, (_, i) => `var(--tool-wb-plot-${i + 1})`)
const dashes = ['', '8 3', '3 2', '9 3 2 3', '2 4']
const graph = computed(() => {
  if (!props.responses.length) return null
  const ticks = audio.value
    ? [20, 100, 1000, 10000, 20000]
    : [10, 100, 1000, 10000, 100000, 1000000]
  const first = ticks[0],
    last = ticks[ticks.length - 1]
  const positions = Array.from({ length: 241 }, (_, i) => first * (last / first) ** (i / 240))
  for (const r of props.responses) {
    const peak = r.naturalFrequency * Math.sqrt(1 - r.dampingTerm ** 2 / 2)
    for (const f of [r.naturalFrequency, r.cutoffFrequency, peak]) {
      if (f > first && f < last) positions.push(f)
    }
  }
  positions.sort((a, b) => a - b)
  const lines = props.responses.map((r) =>
    positions.map((f) => lcGainDb(r.naturalFrequency, r.dampingTerm, f))
  )
  const values = lines.flat()
  const lo = Math.min(...values, audio.value ? -1 : -10),
    hi = Math.max(...values, 1)
  const raw = (hi - lo) / 5
  const decade = 10 ** Math.floor(Math.log10(raw))
  const step = ([1, 2, 5, 10].find((s) => s * decade >= raw) ?? 10) * decade
  const bottom = Math.floor(lo / step) * step,
    top = Math.ceil(hi / step) * step
  const x = (f: number) => 54 + (592 * Math.log(f / first)) / Math.log(last / first)
  const y = (db: number) => 22 + (158 * (top - db)) / (top - bottom)
  return {
    xTicks: ticks.map((f) => ({
      x: x(f),
      label: f >= 1e6 ? f / 1e6 + 'M' : f >= 1e3 ? f / 1e3 + 'k' : String(f)
    })),
    yTicks: Array.from({ length: Math.round((top - bottom) / step) + 1 }, (_, i) => {
      const db = bottom + i * step
      return { y: y(db), label: Number(db.toPrecision(5)) }
    }),
    startAudio: x(20),
    endAudio: x(20000),
    lines: lines.map((line) =>
      line.map((v, i) => x(positions[i]).toFixed(2) + ',' + y(v).toFixed(2)).join(' ')
    )
  }
})
</script>
<template>
  <figure class="response" data-testid="class-d-response">
    <figcaption
      ><h3>{{ t('calculator.load-frequency-response') }}</h3
      ><div class="range" :aria-label="t('calculator.frequency-range')">
        <button type="button" :aria-pressed="!audio" @click="audio = false">{{
          t('calculator.full-range')
        }}</button>
        <button type="button" :aria-pressed="audio" @click="audio = true">{{
          t('calculator.audio-range')
        }}</button>
      </div></figcaption
    >
    <div v-if="graph" class="plot">
      <div class="plot-viewport">
        <svg
          viewBox="0 0 682 218"
          role="img"
          :aria-label="
            t('calculator.voltage-gain-for-each-speaker-load-logarithmic-frequency-axis')
          "
        >
          <rect
            v-if="!audio"
            class="audio-band"
            :x="graph.startAudio"
            y="22"
            :width="graph.endAudio - graph.startAudio"
            height="158"
          />
          <text x="12" y="15">dB</text>
          <g v-for="tick in graph.yTicks" :key="tick.y">
            <path class="grid" :d="'M54 ' + tick.y + 'H646'" />
            <text x="44" :y="tick.y + 4" text-anchor="end">{{ tick.label }}</text>
          </g>
          <g v-for="tick in graph.xTicks" :key="tick.x">
            <path class="grid" :d="'M' + tick.x + ' 22V180'" />
            <text :x="tick.x" y="201" text-anchor="middle">{{ tick.label }}</text>
          </g>
          <path
            v-if="!audio"
            class="marker"
            :d="'M' + graph.startAudio + ' 22V180M' + graph.endAudio + ' 22V180'"
          />
          <polyline
            v-for="(points, i) in graph.lines"
            :key="responses[i].load"
            :points="points"
            :stroke="colors[i]"
            :stroke-dasharray="dashes[i]"
            fill="none"
            stroke-width="2"
          />
          <text x="681" y="201" text-anchor="end">Hz</text>
        </svg>
      </div>
      <div class="legend"
        ><span v-for="(r, i) in responses" :key="r.load"
          ><svg viewBox="0 0 22 8" aria-hidden="true">
            <path
              d="M0 4H22"
              :stroke="colors[i]"
              :stroke-dasharray="dashes[i]"
              stroke-width="2.5"
            /></svg
          >{{ r.load }} Ω</span
        ></div
      >
    </div>
    <p v-else role="status">{{
      t('calculator.enter-valid-component-values-and-comparison-loads-to-view-the')
    }}</p>
  </figure>
</template>
<style scoped>
.response {
  min-width: 0;
  margin: 0;
}

figcaption,
.legend,
.range {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

figcaption {
  justify-content: space-between;
}

h3 {
  margin: 0;
  font-size: 15px;
}

.range {
  padding: 2px;
  background: var(--el-fill-color-light);
  border-radius: var(--tool-radius-control);
  gap: 1px;
}

button {
  padding: 4px 10px;
  font: inherit;
  font-size: 12px;
  color: var(--el-text-color-regular);
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: var(--tool-radius-sm);
}

button[aria-pressed='true'] {
  font-weight: 600;
  color: var(--el-color-primary);
  background: var(--el-bg-color);
}

.plot-viewport {
  margin: 8px 0 0;
  overflow-x: auto;
}

.plot-viewport > svg {
  display: block;
  width: 100%;
  max-width: 810px;
  min-width: 440px;
  margin: 0 auto;
}

.audio-band {
  fill: var(--el-color-primary-light-9);
}

text {
  fill: var(--el-text-color-regular);
  font:
    12px system-ui,
    sans-serif;
}

.grid {
  stroke: var(--el-border-color-light);
}

.marker {
  stroke: var(--el-text-color-secondary);
  stroke-dasharray: 4 4;
}

.legend {
  gap: 6px 18px;
  justify-content: center;
  font-size: 12px;
}

.legend span {
  display: inline-flex;
  gap: 5px;
  align-items: center;
}

.legend svg {
  width: 22px;
  height: 8px;
}

p {
  font-size: 13px;
  color: var(--el-text-color-secondary);
}

@media (width <= 600px) {
  text {
    font-size: 16px;
  }
}
</style>
