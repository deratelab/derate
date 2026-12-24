<script setup lang="ts">
import { t } from '@/composables/useLocale'
</script>

<template>
  <g class="power-path">
    <path class="wire" d="M32 72H124m46 0h76m112 0h272M209 72v51m0 28v87" />
    <path class="wire" d="M124 72l40-19m6 19V60m39 63l-18 24m18 4v-7" />
    <circle class="node" cx="209" cy="72" r="3" />
    <circle class="node" cx="209" cy="238" r="3" />
    <text x="147" y="38" text-anchor="middle">{{ t('calculator.high-side-switch') }}</text>
    <text x="210" y="55" text-anchor="middle">SW</text>
    <text x="246" y="146">{{ t('calculator.synchronous-freewheel') }}</text>
    <path class="wire signal" d="M337 187v-20H194v-22m160 42v-30H231V92h-82V65" />
  </g>
</template>
