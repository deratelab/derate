<script setup lang="ts">
import { tr } from '@/composables/useLocale'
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
      <strong>{{ tr('从示波器读取振铃参数', 'Read ringing parameters from the oscilloscope') }}</strong>
      <span>{{
        readouts ? (stale ? tr('上次计算，待重算', 'Previous calculation, awaiting recalculation') : tr('实时计算读数', 'Live readings')) : tr('静态示意，输入有效参数后显示读数', 'Illustration; enter valid parameters to view readings')
      }}</span>
    </figcaption>
    <p
      >{{ tr('测量 V(A) − V(B)。A 为开关节点（例如 MOSFET 漏极），B 为该节点的局部参考端（例为源极）；所有读数用同一对测量点。', 'Measure V(A) − V(B). A is the switching node (e.g. MOSFET drain) and B its local reference (e.g. source); use the same pair of points for every reading.') }}</p
    >
    <div class="waveforms">
      <div class="plot">
        <svg viewBox="0 0 520 178" role="img" :aria-label="tr('开关周期，测量相邻同类开关沿之间的时间', 'Switching period, time between adjacent equivalent switching edges')">
          <text x="20" y="18">{{ tr('开关时标', 'Switching time scale') }}</text>
          <path class="axis" d="M36 40v109h456m-5-4 5 4-5 4" />
          <path class="signal" d="M36 136h55V75h115v61h138V75h115v61h28" />
          <path class="guide" d="M91 42v98m253-98v98" />
          <path class="dimension" d="M91 46h253m-249-4-4 4 4 4m245-8 4 4-4 4" />
          <text x="217" y="38" text-anchor="middle">{{ tr('Tsw（同类开关沿）', 'Tsw (equivalent switching edges)') }}</text>
          <rect class="zoom" x="82" y="64" width="30" height="78" rx="3" />
          <text x="120" y="101">{{ tr('放大这一开关沿', 'Zoom in on this switching edge') }}</text>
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
          :aria-label="tr('放大开关沿，读出相邻同向峰间的振铃周期、峰值和按母线平台估算的过冲', 'Zoom in to measure the ringing period, peak level and overshoot relative to the bus plateau')"
        >
          <text x="20" y="18">{{ tr('振铃时标 · V(A) − V(B)', 'Ringing time scale · V(A) − V(B)') }}</text>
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
            <text x="190" y="43">{{ tr('相邻同向峰', 'Adjacent peaks of the same polarity') }}</text>
            <text x="310" y="65">{{ tr('衰减包络（示意）', 'Decay envelope (illustrative)') }}</text>
          </template>
          <template v-else>
            <path class="signal" :d="`M36 139H${start}V${baseline}H489`" />
            <text x="133" y="87">{{ tr('Vpeak = Vdc，假设过冲 ΔV 为 0', 'Vpeak = Vdc, assuming zero overshoot ΔV') }}</text>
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
          :aria-label="tr('测量 A 对 B，原有寄生电容 Cp 与新增串联 Rs、Cs 吸收支路并联', 'Measure A relative to B; parasitic Cp is parallel to the added series Rs–Cs snubber')"
        >
          <text x="20" y="18">{{ tr('测量点与吸收支路', 'Measurement points and snubber branch') }}</text>
          <text x="37" y="41">{{ tr('A · 开关节点', 'A · Switching node') }}</text>
          <text x="37" y="166">{{ tr('B · 局部参考端', 'B · Local reference') }}</text>
          <path class="connection" d="M42 50h354M42 145h354" />
          <circle class="node" cx="42" cy="50" r="3" />
          <circle class="node" cx="42" cy="145" r="3" />
          <path class="connection parasitic" d="M170 50v43m0 9v43" />
          <path class="connection" d="M154 93h32m-32 9h32" />
          <path class="connection" d="M337 50v13m0 24v21m-16 0h32m-32 9h32m-16 0v28" />
          <rect class="connection" x="329" y="63" width="16" height="24" />
          <text x="195" y="102">{{ tr('Cp · 等效寄生', 'Cp · Equivalent parasitic') }}</text>
          <text x="355" y="80">Rs</text>
          <text x="359" y="117">{{ tr('Cs · 外加', 'Cs · Added capacitor') }}</text>
        </svg>
      </div>
    </div>
    <p
      >{{ tr('两张图的时间尺度独立。当前功率估算把母线 Vdc 作为基准，按 ΔV = Vpeak − Vdc 作为 Cs 跨压，每个开关周期一次完整充放电。', 'The plots have independent time scales. The power estimate uses bus Vdc as reference and ΔV = Vpeak − Vdc across Cs, assuming one full charge/discharge per switching cycle.') }}</p
    >
    <p
      >{{ tr('Cp 是节点原有的等效寄生电容，可能包含 MOSFET 的 Coss 等。Cs 是串联 Rs 后跨接 A–B 的外加吸收电容，本页以 Cp 作为 Cs 的参考值。', 'Cp is the node’s existing equivalent parasitic capacitance, potentially including MOSFET Coss. Cs is the added snubber capacitor in series with Rs across A–B; this page uses Cp as the reference value for Cs.') }}</p
    >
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
