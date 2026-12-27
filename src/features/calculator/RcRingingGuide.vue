<script setup lang="ts">
import { t } from '@/composables/useLocale'
import { computed } from 'vue'
import type { SnubberInput } from '@/domain/electrical'
import { numericItem } from '@/features/calculator/presentation/selection-display'

const props = defineProps<{ input: SnubberInput | null; stale: boolean }>()
const hasPositiveOvershoot = computed(() => !props.input || props.input.vpeak > props.input.vdc)

function formatPeriod(frequency: number): string {
  const seconds = 1 / frequency
  return Number.isFinite(seconds)
    ? String(numericItem('', seconds, 's', 2).value).replace(' us', ' μs')
    : '超出显示范围'
}

const readouts = computed(() => {
  if (!props.input) return null
  const { fr, fsw, vpeak, vdc } = props.input
  return {
    switchingFrequency: numericItem('', fsw, 'Hz', 2).value,
    switching: formatPeriod(fsw),
    ringingFrequency: numericItem('', fr, 'Hz', 2).value,
    ringing: formatPeriod(fr),
    peak: numericItem('', vpeak, 'V', 2).value,
    baseline: numericItem('', vdc, 'V', 2).value,
    overshoot: numericItem('', vpeak - vdc, 'V', 2).value
  }
})

const start = 93
const baseline = 103
const period = 90
const amplitude = 54
const decay = 144
const angularFrequency = (2 * Math.PI) / period
const slope = 1 / (decay * angularFrequency)
const nextPeak = baseline - amplitude * Math.exp(-period / decay)
const times = Array.from({ length: 397 }, (_, index) => index)
const points = (voltage: (t: number) => number) =>
  times.map((t) => `${start + t},${(baseline - voltage(t)).toFixed(2)}`).join(' ')
const waveform = points(
  (t) =>
    amplitude *
    Math.exp(-t / decay) *
    (Math.cos(t * angularFrequency) + slope * Math.sin(t * angularFrequency))
)
const upperEnvelope = points((t) => amplitude * Math.hypot(1, slope) * Math.exp(-t / decay))
const lowerEnvelope = points((t) => -amplitude * Math.hypot(1, slope) * Math.exp(-t / decay))
</script>

<template>
  <figure class="ringing-guide" data-testid="rc-ringing-guide">
    <figcaption>
      <strong>{{ t('calculator.read-ringing-parameters-from-the-oscilloscope') }}</strong>
      <span>{{
        readouts
          ? stale
            ? t('calculator.previous-calculation-awaiting-recalculation')
            : t('calculator.live-readings')
          : t('calculator.illustration-enter-valid-parameters-to-view-readings')
      }}</span>
    </figcaption>
    <p>{{ t('calculator.measure-v-a-v-b-a-is-the-switching-node') }}</p>
    <div class="waveforms">
      <div class="plot">
        <svg
          viewBox="0 0 520 178"
          role="img"
          :aria-label="
            t('calculator.switching-period-time-between-adjacent-equivalent-switching-edges')
          "
        >
          <text x="20" y="18">{{ t('calculator.switching-time-scale') }}</text>
          <path class="axis" d="M36 40v109h456m-5-4 5 4-5 4" />
          <path class="signal" d="M36 136h55V75h115v61h138V75h115v61h28" />
          <path class="guide" d="M91 42v98m253-98v98" />
          <path class="dimension" d="M91 46h253m-249-4-4 4 4 4m245-8 4 4-4 4" />
          <text x="217" y="38" text-anchor="middle">
            {{ t('calculator.tsw-equivalent-switching-edges') }}
          </text>
          <rect class="zoom" x="82" y="64" width="30" height="78" rx="3" />
          <text x="120" y="101">{{ t('calculator.zoom-in-on-this-switching-edge') }}</text>
          <text x="312" y="170">t · fsw = 1/Tsw</text>
        </svg>
        <p v-if="readouts" class="readouts" data-testid="rc-switching-period">
          fsw · {{ readouts.switchingFrequency }} / Tsw · {{ readouts.switching }}
        </p>
      </div>
      <div class="plot">
        <svg
          viewBox="0 0 520 178"
          role="img"
          :aria-label="t('calculator.zoom-in-to-measure-the-ringing-period-peak-level-and')"
        >
          <text x="20" y="18">{{ t('calculator.ringing-time-scale-v-a-v-b') }}</text>
          <path class="axis" d="M36 40v119h456m-5-4 5 4-5 4" />
          <path class="guide" :d="`M36 ${baseline}H489`" />
          <template v-if="hasPositiveOvershoot">
            <polyline class="envelope" :points="upperEnvelope" />
            <polyline class="envelope" :points="lowerEnvelope" />
            <path class="signal" :d="`M36 139H${start}V49`" />
            <polyline class="signal" :points="waveform" />
            <path
              class="guide"
              :d="`M36 49H${start}M${start} 37V49M${start + period} 37V${nextPeak}`"
            />
            <path
              class="dimension"
              d="M93 40h90m-86-4-4 4 4 4m82-8 4 4-4 4M68 50v52m-4-48 4-4 4 4m-8 44 4 4 4-4"
            />
            <circle class="peak" :cx="start" cy="49" r="3" />
            <circle class="peak" :cx="start + period" :cy="nextPeak" r="3" />
            <text x="42" y="43">Vpeak</text>
            <text x="40" y="81">ΔV</text>
            <text x="138" y="33" text-anchor="middle">Tr</text>
            <text x="190" y="43">{{ t('calculator.adjacent-peaks-of-the-same-polarity') }}</text>
            <text x="310" y="65">{{ t('calculator.decay-envelope-illustrative') }}</text>
          </template>
          <template v-else>
            <path class="signal" :d="`M36 139H${start}V${baseline}H489`" />
            <text x="133" y="87">{{ t('calculator.vpeak-vdc-assuming-zero-overshoot-v') }}</text>
          </template>
          <text x="42" y="116">Vdc</text>
          <text x="316" y="175">t · fr = 1/Tr</text>
        </svg>
        <p v-if="readouts" class="readouts" data-testid="rc-ringing-readouts">
          <span>fr · {{ readouts.ringingFrequency }} / Tr · {{ readouts.ringing }}</span>
          <span>Vpeak · {{ readouts.peak }}</span>
          <span>Vdc · {{ readouts.baseline }}</span>
          <span>ΔV · {{ readouts.overshoot }}</span>
        </p>
      </div>
      <div class="plot">
        <svg
          viewBox="0 0 520 178"
          role="img"
          :aria-label="t('calculator.measure-a-relative-to-b-parasitic-cp-is-parallel-to')"
        >
          <text x="20" y="18">{{ t('calculator.measurement-points-and-snubber-branch') }}</text>
          <text x="37" y="41">{{ t('calculator.a-switching-node') }}</text>
          <text x="37" y="166">{{ t('calculator.b-local-reference') }}</text>
          <path class="connection" d="M42 50h354M42 145h354" />
          <circle class="node" cx="42" cy="50" r="3" />
          <circle class="node" cx="42" cy="145" r="3" />
          <path class="connection parasitic" d="M170 50v43m0 9v43" />
          <path class="connection" d="M154 93h32m-32 9h32" />
          <path class="connection" d="M337 50v13m0 24v21m-16 0h32m-32 9h32m-16 0v28" />
          <rect class="connection" x="329" y="63" width="16" height="24" />
          <text x="195" y="102">{{ t('calculator.cp-equivalent-parasitic') }}</text>
          <text x="355" y="80">Rs</text>
          <text x="359" y="117">{{ t('calculator.cs-added-capacitor') }}</text>
        </svg>
      </div>
    </div>
    <p>{{ t('calculator.the-plots-have-independent-time-scales-the-power-estimate-uses') }}</p>
    <p>{{
      t('calculator.cp-is-the-node-s-existing-equivalent-parasitic-capacitance-potentially')
    }}</p>
  </figure>
</template>

<style scoped>
.ringing-guide {
  padding: 12px 16px;
  margin: 0 0 16px;
  color: var(--el-text-color-primary, #333);
  background: var(--el-bg-color, #fff);
  border: 1px solid var(--el-border-color-light, #ddd);
  border-radius: var(--tool-radius-card, 8px);
}

figcaption {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px 14px;
  font-size: 14px;
}

figcaption span {
  font-size: 12px;
  color: var(--el-text-color-secondary, #606266);
}

p {
  margin: 4px 0;
  font-size: 12px;
  line-height: 1.55;
  color: var(--el-text-color-secondary, #606266);
}

.waveforms {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr));
  gap: 6px 12px;
}

.plot {
  overflow-x: auto;
}

.readouts {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 4px 12px;
  color: var(--el-text-color-primary, #333);
}

svg {
  display: block;
  width: 100%;
  max-width: 565px;
  min-width: 340px;
  margin: 0 auto;
}

text {
  fill: currentcolor;
  font-size: 13px;
}

.axis,
.guide,
.dimension,
.envelope,
.signal,
.zoom,
.connection {
  fill: none;
  vector-effect: non-scaling-stroke;
}

.axis,
.guide,
.dimension,
.envelope {
  stroke: var(--el-text-color-secondary, #606266);
}

.guide,
.envelope,
.zoom,
.parasitic {
  stroke-dasharray: 4 3;
}

.signal,
.zoom,
.peak {
  stroke: var(--el-color-primary, #409eff);
  stroke-width: 1.6;
}

.peak {
  fill: var(--el-bg-color, #fff);
}

.connection {
  stroke: currentcolor;
  stroke-width: 1.5;
}

.node {
  fill: currentcolor;
}
</style>
