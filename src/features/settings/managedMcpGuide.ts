import type { PlainLocaleMessageKey } from '@/composables/useLocale'
import type { ManagedMcpState } from '@/infrastructure/desktop/managedMcp'

export type ManagedMcpStepState = 'done' | 'current' | 'upcoming' | 'blocked'

export interface ManagedMcpStep {
  readonly id: 'runtime' | 'service' | 'client'
  readonly state: ManagedMcpStepState
  readonly labelKey: PlainLocaleMessageKey
}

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

export function managedMcpSteps(input: {
  readonly supported: boolean
  readonly state: ManagedMcpState
  readonly nodeSelected: boolean
  readonly canEnable: boolean
  readonly templateLoaded: boolean
}): readonly ManagedMcpStep[] {
  if (!input.supported || input.state === 'unavailable') {
    return [
      { id: 'runtime', state: 'blocked', labelKey: 'settings.mcp-step-runtime' },
      { id: 'service', state: 'upcoming', labelKey: 'settings.mcp-step-service' },
      { id: 'client', state: 'upcoming', labelKey: 'settings.mcp-step-client' }
    ]
  }
  const runtimeReady =
    input.state === 'enabled' ||
    (input.state === 'stopping' && input.nodeSelected) ||
    input.canEnable
  const serviceActive = input.state === 'enabled'
  const runtimeState: ManagedMcpStepState = runtimeReady
    ? 'done'
    : input.nodeSelected && input.state === 'disabled'
      ? 'blocked'
      : 'current'
  const serviceState: ManagedMcpStepState = serviceActive
    ? 'done'
    : input.state === 'stopping'
      ? 'blocked'
      : runtimeReady
        ? 'current'
        : 'upcoming'
  const clientState: ManagedMcpStepState =
    serviceActive && input.templateLoaded ? 'done' : serviceActive ? 'current' : 'upcoming'
  return [
    { id: 'runtime', state: runtimeState, labelKey: 'settings.mcp-step-runtime' },
    { id: 'service', state: serviceState, labelKey: 'settings.mcp-step-service' },
    { id: 'client', state: clientState, labelKey: 'settings.mcp-step-client' }
  ]
}
