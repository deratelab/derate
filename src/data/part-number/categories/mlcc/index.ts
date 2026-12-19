/**
 * MLCC 品类模块公开出口。
 *
 * 提供规格提取（`spec.ts`）与 typed 投影（`projection.ts`）的统一导出入口。
 */
export type { MlccFormFields, MlccSpec } from './spec'
export { extractMlccSpec, normalizeMlccDielectric, specFromMlccFormFields } from './spec'
export {
  projectMlccParams,
  projectMlccRequest,
  projectMlccTypedSpec,
  readMlccParamSequence,
  readMlccParams,
  type MlccParamFields,
  type MlccTypedProjection
} from './projection'
