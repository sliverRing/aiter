import { ACTION_SHORTCUTS, type ActionId, type FocusScope } from './registry';

export interface FocusScopeContext {
  activeElement: { closest?: (selector: string) => unknown } | null | undefined;
  hasBlockingModal: boolean;
  peekOpen: boolean;
  peekPresentation: 'overlay' | 'pinned' | 'detached';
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

  // Note: when Glass Peek is open in detached/pinned/overlay mode without explicit DOM focus inside
  // editor, keyboard shortcuts keep routing to terminal unless editor actually holds focus.
  void ctx.peekOpen;
  void ctx.peekPresentation;
  return 'terminal';
}

export function isActionAllowedInScope(actionId: ActionId, scope: FocusScope): boolean {
  return ACTION_SHORTCUTS[actionId].scopes.includes(scope);
}
