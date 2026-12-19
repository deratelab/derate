/**
 * 共享 DOM 基础装配。
 *
 * 只收敛真正同构的浏览器 API 桩（ResizeObserver）；matchMedia、Pinia、预置存储等
 * 特殊前置仍保留在各 spec 本地，避免用全局 mock 覆盖行为。
 * 各 spec 仍自行负责挂载实例的卸载与监听器/timer 清理。
 */
export class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

/** 仅在宿主未提供时安装；不覆盖已有实现。 */
export function installResizeObserver(): void {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver
  }
}
