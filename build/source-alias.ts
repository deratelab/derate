import { resolve } from 'node:path'

/** One runtime/test alias; TypeScript's equivalent paths stay in tsconfig. */
export const sourceAlias = (root: string) => ({
  find: /^@\//,
  replacement: `${resolve(root, 'src')}/`
})
