import type { LocationQuery, LocationQueryRaw } from 'vue-router'

export type MaterialWorkspaceView = 'smart' | 'resistor' | 'mlcc' | 'inductor' | 'bom'
export type MaterialWorkspaceAction = 'auto' | 'match' | 'parse' | 'bom'
export type MaterialMainMode = 'smart' | 'spec' | 'bom'
export type PassiveWorkspaceCategory = 'resistor' | 'mlcc' | 'inductor'

export interface MaterialWorkspaceRoute {
  view: MaterialWorkspaceView
  action: MaterialWorkspaceAction
}

export type MaterialWorkspaceTarget = MaterialWorkspaceRoute

export interface MaterialModeProjection {
  mainMode: MaterialMainMode
  specCategory?: PassiveWorkspaceCategory
  smartParseCategory?: PassiveWorkspaceCategory
}

const VIEWS: readonly MaterialWorkspaceView[] = ['smart', 'resistor', 'mlcc', 'inductor', 'bom']

function singleString(value: LocationQuery[string]): string | null {
  return typeof value === 'string' ? value : null
}

function isView(value: string | null): value is MaterialWorkspaceView {
  return value !== null && VIEWS.includes(value as MaterialWorkspaceView)
}

/**
 * 解析物料 Workspace query；非法/重复自有参数不取首项，也不触发导航或业务动作。
 *
 * 查询参数边界：
 * - `fn=match`/`fn=parse` 不再是 Smart 动作；没有合法专业上下文时按普通 Smart auto fallback；
 * - 合法 `fn=bom` 保持最高优先级；
 * - 专业 `view=resistor/mlcc/inductor&fn=parse` 仍是该专业页的解析动作；
 * - 旧 URL 不保留别名、提示或过渡宿主，落到普通页面不构成兼容承诺。
 */
export function decodeMaterialWorkspaceRoute(query: LocationQuery): MaterialWorkspaceRoute {
  const rawView = singleString(query.view)
  const rawFn = singleString(query.fn)
  const view = isView(rawView) ? rawView : null

  if (rawFn === 'bom') return { view: 'bom', action: 'bom' }

  if (view === 'bom') return { view: 'bom', action: 'bom' }

  if (view === 'smart') return { view: 'smart', action: 'auto' }

  if (view === 'resistor' || view === 'mlcc' || view === 'inductor') {
    return { view, action: rawFn === 'parse' ? 'parse' : 'match' }
  }

  return { view: 'smart', action: 'auto' }
}

/** 用户导航统一 replace query，保留无关参数并移除不兼容的 view/fn。 */
export function encodeMaterialWorkspaceQuery(
  current: LocationQuery,
  target: MaterialWorkspaceTarget
): LocationQueryRaw {
  const query: LocationQueryRaw = { ...current }
  delete query.view
  delete query.fn

  if (target.view === 'bom') {
    query.view = 'bom'
  } else if (target.view === 'smart') {
    // Smart 只有 auto 视图；即使类型层仍能表示旧动作，也不得重新产出 fn=match/parse。
    query.view = 'smart'
  } else {
    query.view = target.view
    if (target.action === 'parse') query.fn = 'parse'
  }

  return query
}

export function sameMaterialWorkspaceRoute(
  current: MaterialWorkspaceRoute,
  target: MaterialWorkspaceTarget
): boolean {
  return current.view === target.view && current.action === target.action
}

/**
 * 将既有 URL 查询参数路由投影到三主模式（智能选型 / 规格匹配 / BOM 批量匹配）：
 * - BOM 保持最高优先级；
 * - 无源品类默认落至「规格匹配」对应品类；
 * - 无源品类 + `fn=parse` 落至「智能选型」的显式料号解析；
 * - 其余与非法/重复参数安全回退至「智能选型」。
 */
export function projectMaterialWorkspaceMode(
  route: MaterialWorkspaceRoute
): MaterialModeProjection {
  if (route.view === 'bom') return { mainMode: 'bom' }
  if (route.view === 'resistor' || route.view === 'mlcc' || route.view === 'inductor') {
    if (route.action === 'parse') {
      return { mainMode: 'smart', smartParseCategory: route.view }
    }
    return { mainMode: 'spec', specCategory: route.view }
  }
  return { mainMode: 'smart' }
}
