import type { PeekDetachedClosedEvent, PeekViewMode } from '@/core/contracts/generated';
import { isSameFsPath } from '@/core/utils';

export type PeekPresentation = 'overlay' | 'pinned' | 'expanded';

export type PeekDockSide = 'left' | 'right' | 'bottom';

export interface FloatingRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type GlassTabKind =
  | 'code'
  | 'diff'
  | 'preview'
  | 'db-table'
  | 'db-console'
  | 'db-redis'
  | 'db-designer'
  | 'db-er';

export interface DetachedPeekSnapshot {
  sourceViewId: string | null;
  projectRoot: string;
  relPath: string;
  viewMode: PeekViewMode;
  targetLine: number | null;
  presentation: PeekPresentation;
}

export interface ReattachPlan {
  projectRoot: string;
  relPath: string;
  viewMode: PeekViewMode;
  targetLine: number | null;
  presentation: PeekPresentation;
}

export function resolveReattachPlan(
  detachedWindowLabel: string | null,
  snapshot: DetachedPeekSnapshot | null,
  event: PeekDetachedClosedEvent,
  currentProjectRoot: string | null,
): ReattachPlan | null {
  if (!detachedWindowLabel || detachedWindowLabel !== event.windowLabel || !snapshot) {
    return null;
  }
  if (!currentProjectRoot || !isSameFsPath(snapshot.projectRoot, currentProjectRoot)) {
    return null;
  }
  const relPath = event.relPath ?? snapshot.relPath;
  if (!relPath) return null;
  const sameFile = relPath === snapshot.relPath;
  return {
    projectRoot: snapshot.projectRoot,
    relPath,
    viewMode: event.mode ?? snapshot.viewMode,
    targetLine: sameFile ? snapshot.targetLine : null,
    presentation: snapshot.presentation,
  };
}
