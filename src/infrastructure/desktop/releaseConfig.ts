export const releaseConfig = {
  get updaterEnabled() { return import.meta.env.VITE_UPDATER_ENABLED === 'true' }
}

export const DERATE_RELEASES_URL = 'https://github.com/deratelab/derate/releases'
