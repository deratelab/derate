function httpsUrl(raw: unknown): string {
  if (typeof raw !== 'string' || !raw) return ''
  try {
    const url = new URL(raw)
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : ''
  } catch {
    return ''
  }
}

export const releaseConfig = {
  get remoteAdminUrl() { return httpsUrl(import.meta.env.VITE_REMOTE_ADMIN_URL) },
  get feedbackUrl() { return httpsUrl(import.meta.env.VITE_FEEDBACK_ENDPOINT) },
  get updaterEnabled() { return import.meta.env.VITE_UPDATER_ENABLED === 'true' }
}

export const DERATE_RELEASES_URL = 'https://github.com/deratelab/derate/releases'
