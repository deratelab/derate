// Inject only into the workbook bundle; never modify the Worker global object.
export { Buffer } from 'buffer/'
export { default as process } from 'process/browser'
export const global = globalThis
