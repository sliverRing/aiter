import { ACTION_SHORTCUTS, type ActionId, type FocusScope } from './registry';

export interface FocusScopeContext {
  activeElement: { closest?: (selector: string) => unknown } | null | undefined;
  hasBlockingModal: boolean;
  terminalHidden?: boolean;
  peekOpen: boolean;
  peekPresentation: 'overlay' | 'pinned' | 'expanded' | 'detached';
}

export function resolveActiveFocusScope(ctx: FocusScopeContext): FocusScope {
  if (ctx.hasBlockingModal) return 'modal';

  const el = ctx.activeElement;
  const closestFn = el?.closest;
  if (el && typeof closestFn === 'function') {
    if (closestFn.call(el, '.cm-editor') || closestFn.call(el, '[data-focus-scope="editor"]')) {
      return 'editor';
    }
    if (closestFn.call(el, '[data-focus-scope="grid"]')) {
      return 'grid';
    }
    if (closestFn.call(el, '[data-focus-scope="sidebar"]')) {
      return 'sidebar';
    }
  }

  if (ctx.terminalHidden || (ctx.peekOpen && ctx.peekPresentation === 'expanded')) {
    return 'editor';
  }
  return 'terminal';
}

export function isActionAllowedInScope(actionId: ActionId, scope: FocusScope): boolean {
  return ACTION_SHORTCUTS[actionId].scopes.includes(scope);
}
