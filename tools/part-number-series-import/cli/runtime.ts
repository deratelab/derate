/**
 * CLI 单一模块图入口：一次加载供全部子命令共享同一份模块实例。
 * `series-import.cjs` 只加载本模块一次，不得再按子命令拆成多个 esbuild bundle。
 */
export { buildScienticCatalogProposal, SCIENTIC_PROFILE_ID } from '../scientic-catalog-proposal'
export { assertSupplementVerified, loadSupplement, resolvePartFields } from '../field-defaults-override'
export { buildCatalogProposal } from '../catalog-proposal'
export { adapterBySeriesKey } from '../adapters/index'
export { prepareSeriesImport, readManifestFile } from '../prepare'
export { sourceBatchAdapterByProfile } from '../source-batch'
export { runWorkflow } from '../workflow/run'
