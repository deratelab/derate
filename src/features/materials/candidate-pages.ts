import type { BusinessRunView } from './engine'
import type { BusinessComputationPort } from './worker-client'

/** Probe a small ordered prefix, then use the established transport limit.
 * The application keeps no cache of candidate data when a scan ends.
 */
export async function* readCandidatePages(
  computation: Pick<BusinessComputationPort, 'page'>,
  view: Pick<BusinessRunView, 'id' | 'availableCount'>,
  assertCurrent: () => void
) {
  for (let offset = 0; offset < view.availableCount; ) {
    const limit = Math.min(offset === 0 ? 64 : 1000, view.availableCount - offset)
    const page = await computation.page(view.id, offset, limit)
    assertCurrent()
    if (page.length === 0 || page.length > limit) throw new Error('page-invalid')
    yield page
    offset += page.length
  }
}
