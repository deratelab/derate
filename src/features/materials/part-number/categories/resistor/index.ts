/** 电阻品类公共出口：规格解析/投影、纯编码及电压参考。 */
export type { ResistorFormFields, ResistorFormSpec, ResistorSpec } from '@/domain/part-number/categories/resistor/spec'
export {
  extractResistorSpec,
  isGrAgPartNumberToken,
  resistorPackageAliasOf,
  resolveSpecPower,
  specFromResistorFormFields
} from '@/domain/part-number/categories/resistor/spec'
export {
  projectResistorParams,
  projectResistorRequest,
  projectResistorTypedSpec,
  readResistorParamSequence,
  readResistorParams,
  type ResistorParamFields,
  type ResistorTypedProjection
} from './projection'
export {
  GR_MWV_SOURCE,
  GR_MWV_TABLE,
  resolveEntryVoltageScope,
  resolveGiantohmGrVoltageScope,
  type GrMwvRow,
  type GrVoltageScopeCandidate,
  type GrVoltageScopeResult
} from '@/domain/part-number/categories/resistor/voltage-reference'
export { GR_TOL_CODE_BY_TEXT, getPackageCode, toleranceDisplayLabel, tolToGRCode } from '@/domain/part-number/categories/resistor/encoding'
