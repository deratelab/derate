import { afterEach } from 'vitest'

// Yield one macrotask between synchronous CLI/Git subprocess tests so Vitest 3
// worker IPC acknowledgements (onTaskUpdate) drain before the 60s birpc timeout.
afterEach(
  () =>
    new Promise<void>((resolve) => {
      setImmediate(resolve)
    })
)
