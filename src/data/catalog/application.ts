/** Existing consumers share the Catalog feature singleton during the directory migration. */
export {
  CatalogApplication, disposeCatalogApplication, getCatalogApplication, hasNativeCatalog,
  type CatalogApplicationState
} from '@/features/catalog'
