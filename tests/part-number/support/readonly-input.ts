/**
 * 仅用于夹具自己解析或准备的普通数据，不冻结模块缓存或生产单例。
 * 变异案例用 structuredClone 复制需要改写的子树。
 */
export function freezeInput(value: unknown): void {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return
  Object.freeze(value)
  for (const child of Object.values(value)) freezeInput(child)
}
