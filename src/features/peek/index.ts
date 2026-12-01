export { DetachedPeekView } from './DetachedPeekView';
export { EmbeddedWorkbenchPane } from './EmbeddedWorkbenchPane';
export { GlassPeekPanel } from './GlassPeekPanel';
export { MarkdownPreview } from './MarkdownPreview';
export { StructuredPreview } from './StructuredPreview';
export { buildCodemirrorTheme } from './cmTheme';
export { sqlLanguage } from './cmStreamModes';
export type { FloatingRect, GlassTabKind, PeekDockSide, PeekPresentation } from './detachHelpers';
export { clampFloatingRect, detectDropZone } from './floatingLayout';
export type { DropZone, SplitSnapSide } from './floatingLayout';
export type { DbGlassTabKind, DbGlassTabMeta, GlassTabState } from './tabHelpers';
export { usePeekStore } from './store';
export { openWorkspaceFile } from './openWorkspaceFile';
export type { OpenDbTabRequest, PeekSelection } from './store';
export {
  setActiveWorkbenchSurface,
  useActiveWorkbenchSurface,
  useActiveWorkbenchTab,
} from './useActiveWorkbenchTab';
export type { WorkbenchSurfaceKind } from './useActiveWorkbenchTab';
export { useIdeBridgeContextSync } from './useIdeBridgeContextSync';
export { useWorkbenchPanesStore } from './workbenchPanesStore';
export { lspClient } from './lspClient';
export { extractDocumentSymbols } from './symbolOutline';
export type { DocumentSymbol, DocumentSymbolKind } from './symbolOutline';
