import { createMaterialCatalogHarness } from './material-business'
import { partDatabase } from './historical-reference-catalog'

export * from './material-business'
export const {
  classifyMaterialInput,
  materialBundledLibraryFacts,
  runMaterialLibraryInput,
  evaluateMaterialLibraryRequest,
  evaluateMaterialLibraryText,
  evaluateMaterialLibraryBom,
  evaluateMaterialLibrarySpec
} = createMaterialCatalogHarness(partDatabase)
