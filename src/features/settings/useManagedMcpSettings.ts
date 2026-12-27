import { computed, onMounted, ref } from 'vue'
import { t, type PlainLocaleMessageKey } from '@/composables/useLocale'
import { writeTextToClipboard } from '@/infrastructure/desktop/clipboard'
import {
  chooseManagedNode,
  detectManagedNodes,
  disableManagedMcpCatalog,
  enableManagedMcpCatalog,
  formatManagedMcpTemplate,
  managedMcpStatus,
  managedMcpTemplate,
  selectDetectedManagedNode,
  unavailableManagedMcp,
  type DetectedManagedNode,
  type ManagedMcpState,
  type ManagedMcpStatus,
  type ManagedMcpTemplate
} from '@/infrastructure/desktop/managedMcp'
import { managedMcpGuideCopy } from './managedMcpGuide'

export function useManagedMcpSettings() {
  const status = ref<ManagedMcpStatus>(unavailableManagedMcp())
  const busy = ref(false)
  const notice = ref<PlainLocaleMessageKey>()
  const copyNotice = computed(
    () =>
      notice.value === 'settings.mcp-template-copied' ||
      notice.value === 'settings.mcp-try-copied' ||
      notice.value === 'settings.mcp-copy-failed'
  )
  const template = ref<ManagedMcpTemplate | null>(null)
  const format = ref<'json' | 'toml'>('json')
  const detected = ref<DetectedManagedNode[]>([])
  const detectedChecked = ref(false)
  const confirmingCatalog = ref(false)

  const preview = computed(() =>
    template.value ? formatManagedMcpTemplate(template.value, format.value) : ''
  )
  const catalogSharingActive = computed(
    () =>
      status.value.supported &&
      status.value.catalogAvailable &&
      status.value.state === 'enabled' &&
      status.value.catalogMode === 'active'
  )
  const guideCopy = computed(() => managedMcpGuideCopy(catalogSharingActive.value))
  const tryPrompt = computed(() => t(guideCopy.value.tryPromptKey))
  const catalogStatusKey = computed<PlainLocaleMessageKey>(() => {
    if (!status.value.supported || !status.value.catalogAvailable) {
      return 'settings.mcp-catalog-unavailable'
    }
    return catalogSharingActive.value ? 'settings.mcp-catalog-active' : 'settings.mcp-catalog-off'
  })
  const catalogDescKey = computed<PlainLocaleMessageKey>(() => {
    if (!status.value.supported || !status.value.catalogAvailable) {
      return 'settings.mcp-catalog-desc-unavailable'
    }
    if (status.value.state !== 'enabled') return 'settings.mcp-catalog-desc-requires-mcp'
    return catalogSharingActive.value
      ? 'settings.mcp-catalog-desc-active'
      : 'settings.mcp-catalog-desc-off'
  })
  const canChoose = computed(
    () =>
      status.value.supported &&
      (['unconfigured', 'disabled'].includes(status.value.state) ||
        (status.value.state === 'unavailable' &&
          status.value.code === 'managed-materials-unavailable'))
  )
  const canDetect = computed(
    () =>
      status.value.supported &&
      ['unconfigured', 'disabled', 'unavailable'].includes(status.value.state) &&
      status.value.code !== 'managed-platform-unavailable'
  )
  const canRecheck = computed(
    () =>
      status.value.supported &&
      status.value.nodeSelected &&
      ['disabled', 'enabled'].includes(status.value.state)
  )
  const canDisable = computed(
    () => status.value.supported && ['enabled', 'stopping'].includes(status.value.state)
  )
  const canTemplate = computed(
    () => status.value.supported && (status.value.state === 'enabled' || status.value.canEnable)
  )
  const runtimeBadgeText = computed(() => {
    if (status.value.version && status.value.architecture) {
      return `v${status.value.version} · ${status.value.architecture}`
    }
    if (status.value.nodePath && !status.value.nodeSelected) return t('settings.mcp-node-preview')
    if (status.value.nodeSelected) return t('settings.mcp-node-recheck-badge')
    return t('settings.mcp-node-not-selected')
  })

  const stateKeys: Record<ManagedMcpState, PlainLocaleMessageKey> = {
    unconfigured: 'settings.mcp-unconfigured',
    disabled: 'settings.mcp-disabled',
    enabled: 'settings.mcp-enabled',
    stopping: 'settings.mcp-stopping',
    unavailable: 'settings.mcp-offline'
  }
  const errorKeys: Readonly<Record<string, PlainLocaleMessageKey>> = {
    'managed-unavailable': 'settings.mcp-unavailable',
    'managed-platform-unavailable': 'settings.mcp-platform-unavailable',
    'managed-dialog-busy': 'settings.mcp-dialog-busy',
    'managed-observation-unavailable': 'settings.mcp-observation-unavailable',
    'runtime-node-not-selected': 'settings.mcp-node-not-selected',
    'runtime-recheck-required': 'settings.mcp-recheck-required',
    'managed-disabled': 'settings.mcp-disabled',
    'managed-child-stop-incomplete': 'settings.mcp-stop-incomplete',
    'managed-materials-unavailable': 'settings.mcp-materials',
    'managed-materials-integrity-invalid': 'settings.mcp-materials',
    'runtime-file-unavailable': 'settings.mcp-node-missing',
    'runtime-path-invalid': 'settings.mcp-permission',
    'runtime-architecture-invalid': 'settings.mcp-unsupported',
    'runtime-version-invalid': 'settings.mcp-unsupported',
    'runtime-integrity-invalid': 'settings.mcp-integrity',
    'runtime-self-check-timeout': 'settings.mcp-timeout',
    'runtime-self-check-failed': 'settings.mcp-check-failed',
    'runtime-start-failed': 'settings.mcp-check-failed',
    'runtime-environment-invalid': 'settings.mcp-check-failed',
    'catalog-permit-denied': 'settings.mcp-catalog-enable-failed',
    'query-unavailable': 'settings.mcp-catalog-enable-failed',
    'database-unavailable': 'settings.mcp-catalog-enable-failed',
    'catalog-profile-in-use': 'settings.mcp-catalog-enable-failed',
    'database-recovery-required': 'settings.mcp-catalog-enable-failed'
  }
  function messageForCode(code?: string): string {
    return code ? t(errorKeys[code] ?? 'settings.mcp-unavailable') : ''
  }
  const reason = computed(() => messageForCode(status.value.code))

  async function act(action: () => Promise<ManagedMcpStatus>): Promise<void> {
    if (busy.value) return
    busy.value = true
    notice.value = undefined
    confirmingCatalog.value = false
    if (action === chooseManagedNode) {
      detected.value = []
      detectedChecked.value = false
    }
    try {
      const result = await action()
      if (result.cancelled) {
        const next = { ...result }
        delete next.cancelled
        status.value = next
        if (!next.canEnable && next.state !== 'enabled') template.value = null
        notice.value = 'settings.mcp-choose-cancelled'
        return
      }
      status.value = result
      template.value = null
      if (result.state === 'enabled') {
        template.value = await managedMcpTemplate()
        if (!template.value) notice.value = 'settings.mcp-template-unavailable'
      }
    } finally {
      busy.value = false
    }
  }
  onMounted(() => {
    void act(managedMcpStatus)
  })

  async function detectNodes(): Promise<void> {
    if (busy.value || !canDetect.value) return
    busy.value = true
    notice.value = undefined
    try {
      detected.value = []
      detectedChecked.value = false
      const list = await detectManagedNodes()
      if (list === null) {
        notice.value = 'settings.mcp-detect-failed'
        return
      }
      detected.value = list
      detectedChecked.value = true
      notice.value = list.length ? 'settings.mcp-detect-done' : 'settings.mcp-detect-empty'
    } finally {
      busy.value = false
    }
  }

  async function useDetected(item: DetectedManagedNode): Promise<void> {
    if (
      busy.value ||
      !item.eligible ||
      !item.token ||
      !canChoose.value ||
      !detected.value.includes(item)
    )
      return
    const token = item.token
    detected.value = []
    detectedChecked.value = false
    await act(() => selectDetectedManagedNode(token))
  }

  async function loadTemplate(): Promise<void> {
    if (busy.value || !canTemplate.value) return
    busy.value = true
    notice.value = undefined
    try {
      template.value = await managedMcpTemplate()
      if (!template.value) notice.value = 'settings.mcp-template-unavailable'
    } finally {
      busy.value = false
    }
  }

  async function copyTemplate(): Promise<void> {
    if (busy.value || !preview.value) return
    busy.value = true
    notice.value = undefined
    try {
      const result = await writeTextToClipboard(preview.value)
      notice.value = result.ok ? 'settings.mcp-template-copied' : 'settings.mcp-copy-failed'
    } finally {
      busy.value = false
    }
  }

  async function copyTryPrompt(): Promise<void> {
    if (busy.value || !tryPrompt.value) return
    busy.value = true
    notice.value = undefined
    try {
      const result = await writeTextToClipboard(tryPrompt.value)
      notice.value = result.ok ? 'settings.mcp-try-copied' : 'settings.mcp-copy-failed'
    } finally {
      busy.value = false
    }
  }

  function onCatalogToggle(): void {
    if (busy.value) return
    if (catalogSharingActive.value) {
      confirmingCatalog.value = false
      void act(disableManagedMcpCatalog)
      return
    }
    if (!status.value.canEnableCatalog) return
    confirmingCatalog.value = !confirmingCatalog.value
  }

  function confirmEnableCatalog(): void {
    if (busy.value || !status.value.canEnableCatalog) return
    confirmingCatalog.value = false
    void act(enableManagedMcpCatalog)
  }

  function selectFormat(next: 'json' | 'toml'): void {
    if (busy.value) return
    format.value = next
  }

  function onFormatKeydown(event: KeyboardEvent): void {
    if (busy.value) return
    if (!['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
    event.preventDefault()
    format.value = format.value === 'json' ? 'toml' : 'json'
    const group = event.currentTarget
    if (group instanceof HTMLElement)
      group
        .querySelectorAll<HTMLButtonElement>('[role="radio"]')
        [format.value === 'json' ? 0 : 1]?.focus()
  }
  return {
    status,
    busy,
    notice,
    copyNotice,
    template,
    format,
    detected,
    detectedChecked,
    confirmingCatalog,
    preview,
    catalogSharingActive,
    guideCopy,
    tryPrompt,
    catalogStatusKey,
    catalogDescKey,
    canChoose,
    canDetect,
    canRecheck,
    canDisable,
    canTemplate,
    runtimeBadgeText,
    stateKeys,
    messageForCode,
    reason,
    act,
    detectNodes,
    useDetected,
    loadTemplate,
    copyTemplate,
    copyTryPrompt,
    onCatalogToggle,
    confirmEnableCatalog,
    selectFormat,
    onFormatKeydown
  }
}
