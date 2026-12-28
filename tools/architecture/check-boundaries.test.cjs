'use strict'

const assert = require('node:assert/strict')
const path = require('node:path')
const { test } = require('node:test')
const ts = require('typescript')
const { checkBoundaries } = require('./check-boundaries.cjs')

const root = path.resolve(__dirname, 'virtual-test-root')
const base = {
  'src/shared/numbers/index.ts': "export { finite } from './finite'",
  'src/shared/numbers/finite.ts': 'export const finite = Number.isFinite',
  'src/domain/electrical/index.ts': "export { resistor } from './resistor'",
  'src/domain/electrical/resistor.ts': "import { finite } from '@/shared/numbers'\nexport const resistor = finite",
  'src/views/Legacy.vue': '<script setup lang="ts">import { resistor } from "@/domain/electrical"</script>'
}
const options = {
  baseUrl: root,
  moduleResolution: ts.ModuleResolutionKind.Node10,
  paths: { '@/*': ['src/*'], '#electrical/*': ['src/domain/electrical/*'] }
}
const audit = (files) => checkBoundaries(root, new Map(Object.entries({ ...base, ...files })), options)
const rules = (files) => audit(files).violations.map((entry) => entry.rule)

test('legal public aliases and relative imports, lazy public import, named re-export and no matches in strings', () => {
  assert.deepEqual(rules({
    'src/views/Use.ts': "export { resistor } from '../domain/electrical'\n" +
      "export const lazy = () => import('@/domain/electrical')\n" +
      "export const inert = \"import '@/shared/numbers/finite'\""
  }), [])
})

test('SFC imports resolve protected private paths and report the actual source line', () => {
  assert.deepEqual(audit({
    'src/views/Legacy.vue': '<template><p>view</p></template>\n<script setup lang="ts">\n' +
      'import { resistor } from "../domain/electrical/resistor"\n</script>'
  }).violations, [{
    from: 'src/views/Legacy.vue', line: 3, rule: 'private-module-import', target: 'src/domain/electrical/resistor.ts'
  }])
})

for (const [label, prefix] of [
  ['lazy', "export const leak = () => import('@/domain/electrical/resistor')"],
  ['second tsconfig alias', "export { resistor } from '#electrical/resistor'"],
  ['type-only', "export type Probe = typeof import('@/domain/electrical/resistor').resistor"],
  ['commonjs', "const r = require('@/domain/electrical/resistor')"],
  ['worker URL', "new Worker(new URL('../domain/electrical/resistor.ts', import.meta.url), { type: 'module' })"]
]) {
  test(label + ' cannot bypass a private path', () => {
    assert.deepEqual(rules({ 'src/views/Probe.ts': prefix }), ['private-module-import'])
  })
}

test('legacy Vue script src and /src paths cannot bypass the private entry', () => {
  assert.deepEqual(rules({
    'src/views/Probe.vue': '<script src="/src/domain/electrical/resistor.ts"></script>'
  }), ['private-module-import'])
})

test('shared cannot import domain even through the public entry', () => {
  assert.deepEqual(rules({
    'src/shared/numbers/finite.ts': "import type { resistor } from '@/domain/electrical'\nexport const finite = Number.isFinite"
  }), ['shared-to-domain'])
})

test('domain cannot access a Vue page, platform package or unresolved local target', () => {
  const findings = audit({
    'src/domain/electrical/resistor.ts': "import View from '@/views/Legacy.vue'\n" +
      "import type { Component } from 'vue'\nimport { other } from './missing'\nexport const resistor = View"
  }).violations
  assert.deepEqual(findings.map((item) => item.rule), Array(3).fill('inward-dependency'))
  assert.equal(findings[0].target, 'src/views/Legacy.vue')
  assert.equal(findings[2].target, './missing')
})

test('computed import, glob and Worker are rejected in a pure module', () => {
  assert.deepEqual(rules({
    'src/domain/electrical/resistor.ts': "export const resistor = (p: string) => import(p)\n" +
      "import.meta.glob('./**/*.ts')\nnew Worker('./worker.ts')"
  }), Array(3).fill('non-static-platform-edge'))
})

test('value cycle includes the source chain; type-only private imports within a module do not create it', () => {
  const broken = {
    'src/domain/electrical/resistor.ts': "export { constants as resistor } from './values'",
    'src/domain/electrical/values.ts': "import { resistor } from './resistor'; export const constants = resistor"
  }
  const failures = audit(broken).violations
  assert.equal(failures.length, 1)
  assert.equal(failures[0].rule, 'runtime-cycle')
  assert.match(failures[0].target, /resistor\.ts -> .*values\.ts -> .*resistor\.ts$/)
  assert.deepEqual(rules({
    'src/domain/electrical/resistor.ts': "import type { B } from './values'; export type A = { value: B }",
    'src/domain/electrical/values.ts': "import type { A } from './resistor'; export type B = { value: A }"
  }), [])
})

test('missing public entry and implicit export star fail closed', () => {
  assert.deepEqual(rules({
    'src/domain/thermal/values.ts': 'export const kelvin = 1',
    'src/domain/electrical/index.ts': "export type * from './resistor'"
  }), ['implicit-public-export', 'missing-public-entry'])
})

test('unresolved protected import is not silently skipped for an unmigrated caller', () => {
  assert.deepEqual(rules({
    'src/views/Probe.ts': "import '@/domain/electrical/missing'"
  }), ['unresolved-boundary-edge'])
})


test('production source cannot depend on test or tool helpers; inert documentation is fine', () => {
  assert.deepEqual(rules({
    'tests/support/fixture.ts': 'export const datum = 1',
    'tools/check.ts': 'export const tool = true',
    'src/features/probe.ts': "import { datum } from '../../tests/support/fixture'\n" +
      "export const load = () => import('../../tools/check')\n" +
      "export const label = 'tests/support/fixture'"
  }), ['runtime-to-tooling', 'runtime-to-tooling'])
})


test('only explicit entry points expose rules and units', () => {
  const own = {
    'src/domain/part-number/index.ts': 'export type Marker = true',
    'src/domain/part-number/rule-core/index.ts': "export { parse } from './business-parser'",
    'src/domain/part-number/rule-core/business-parser.ts': "export const parse = 1",
    'src/domain/part-number/rules/mlcc/cctc-tcc-matrix/0603.ts': 'export const shard = 1',
    'src/shared/units/index.ts': 'export type Marker = true',
    'src/shared/units/component-units.ts': 'export const unit = 1'
  }
  assert.deepEqual(rules({ ...own, 'src/views/Use.ts':
    "import { parse } from '@/domain/part-number/rule-core'\n" +
    "import { unit } from '@/shared/units'"
  }), [])
  assert.deepEqual(rules({ ...own, 'src/views/Use.ts':
    "import { parse } from '@/domain/part-number/rule-core/business-parser'\n" +
    "import { unit } from '@/shared/units/component-units'"
  }), ['private-module-import', 'private-module-import'])
  assert.deepEqual(rules({ ...own, 'src/views/Use.ts':
    "import { shard } from '@/domain/part-number/rules/mlcc/cctc-tcc-matrix/0603'"
  }), ['private-module-import'])
})

test('platform adapters and Catalog records cannot import their consumers', () => {
  assert.deepEqual(rules({
    'src/features/materials/model.ts': 'export type Fact = unknown',
    'src/features/catalog-records/read.ts': "import type { Fact } from '../materials/model'",
    'src/infrastructure/catalog/read.ts': "import '@/features/catalog-records/read'"
  }).sort(), ['catalog-record-to-materials', 'infrastructure-to-feature'])
})
