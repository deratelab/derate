<script setup lang="ts">
import { t } from '@/composables/useLocale'
</script>

<template>
  <g class="power-path">
    <path class="wire" d="M32 72H135m112 0h93m27 0h263M278 72v46m0 34v86" />
    <path class="wire" d="M340 60l27 12-27 12ZM367 58v28m-89 32v6m0 22v6m0-28l-18 20" />
    <circle class="node" cx="278" cy="72" r="3" />
    <circle class="node" cx="278" cy="238" r="3" />
    <text x="278" y="54" text-anchor="middle">SW</text>
    <text x="354" y="44" text-anchor="middle">{{ t('calculator.rectifier-diode') }}</text>
    <text x="289" y="144">{{ t('calculator.low-side-switch') }}</text>
    <path class="wire signal" d="M331 187v-22h-85v-25h21" />
  </g>
</template>
