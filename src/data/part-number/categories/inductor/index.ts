/**
 * 电感品类模块公开出口。
 *
 * 提供规格提取（`spec.ts`）与 typed 投影（`projection.ts`）的统一导出入口。
 */
export type { InductorFormFields, InductorFormSpec, InductorSpec } from './spec'
export { extractInductorSpec, specFromInductorFormFields } from './spec'
export {
  projectInductorParams,
  projectInductorRequest,
  projectInductorTypedSpec,
  readInductorParamSequence,
  readInductorParams,
  type InductorParamFields,
  type InductorTypedContext,
  type InductorTypedProjection
} from './projection'
