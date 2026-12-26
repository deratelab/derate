import type { PlainLocaleMessageKey } from '@/composables/useLocale'

export interface ManagedMcpGuideCopy {
  readonly valuePropositionKey: PlainLocaleMessageKey
  readonly tryPromptKey: PlainLocaleMessageKey
  readonly tryNoteKey: PlainLocaleMessageKey
}

/**
 * Pure presentation mapping from real native capability state to honest
 * single-page guide copy. Never relaxes fail-closed DTO decoding or grants
 * local Catalog access.
 */
export function managedMcpGuideCopy(catalogAvailable: boolean): ManagedMcpGuideCopy {
  return catalogAvailable
    ? {
        valuePropositionKey: 'settings.mcp-value-with-catalog',
        tryPromptKey: 'settings.mcp-try-prompt-with-catalog',
        tryNoteKey: 'settings.mcp-try-note-with-catalog'
      }
    : {
        valuePropositionKey: 'settings.mcp-value-offline-only',
        tryPromptKey: 'settings.mcp-try-prompt-offline-only',
        tryNoteKey: 'settings.mcp-try-note-offline-only'
      }
}
