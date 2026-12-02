import {
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from '@codemirror/autocomplete';
import { lintGutter, setDiagnostics } from '@codemirror/lint';
import type { Extension } from '@codemirror/state';
import { EditorView, hoverTooltip, keymap, ViewPlugin, type ViewUpdate } from '@codemirror/view';

import { createLexicalCompletionSource } from './cmAutocomplete';
import {
  detectLspServerForPath,
  type LspUiStatus,
  lspClient,
  mapLspDiagnosticsToCm,
  offsetToPosition,
} from './lspClient';

export interface LspExtensionOptions {
  projectRoot?: string | undefined;
  relPath: string;
  readOnly: boolean;
  lspEnabled: boolean;
  onGoToDefinition?: ((relPath: string, line: number) => void) | undefined;
  onLspStatusChange?: ((status: LspUiStatus) => void) | undefined;
}

function mergeCompletions(
  primary: readonly Completion[],
  fallback: readonly Completion[],
): Completion[] {
  const seen = new Set<string>();
  const merged: Completion[] = [];
  for (const item of primary) {
    if (!item.label || seen.has(item.label)) continue;
    seen.add(item.label);
    merged.push(item);
  }
  for (const item of fallback) {
    if (!item.label || seen.has(item.label)) continue;
    seen.add(item.label);
    merged.push(item);
  }
  return merged;
}

function createCombinedCompletionSource(opts: LspExtensionOptions) {
  const lexicalSource = createLexicalCompletionSource(opts.relPath);
  return async (context: CompletionContext): Promise<CompletionResult | null> => {
    const lexicalResult = lexicalSource(context);
    const serverId = opts.projectRoot ? detectLspServerForPath(opts.relPath) : null;
    if (!opts.lspEnabled || opts.readOnly || !opts.projectRoot || !serverId) {
      return lexicalResult;
    }

    const pos = offsetToPosition(context.state.doc, context.pos);
    const lspItems = await Promise.race([
      lspClient.requestCompletion(opts.projectRoot, opts.relPath, pos.line, pos.character),
      new Promise<Completion[]>((resolve) => setTimeout(() => resolve([]), 600)),
    ]);

    if (lspItems.length === 0) return lexicalResult;
    const word = context.matchBefore(/[\w$]+/);
    const from = lexicalResult?.from ?? (word ? word.from : context.pos);
    const options = mergeCompletions(lspItems, lexicalResult?.options ?? []);
    return {
      from,
      options,
      validFor: /^[\w$]*$/,
    };
  };
}

function createLspSyncPlugin(projectRoot: string, opts: LspExtensionOptions): Extension {
  if (!opts.lspEnabled || opts.readOnly) return [];
  const serverId = detectLspServerForPath(opts.relPath);
  if (!serverId) {
    opts.onLspStatusChange?.({ state: 'unavailable' });
    return [];
  }

  return ViewPlugin.fromClass(
    class {
      private unsubDiag: () => void = () => {};
      private unsubStatus: () => void = () => {};
      private destroyed = false;

      constructor(private view: EditorView) {
        this.unsubStatus = lspClient.subscribeStatus(projectRoot, opts.relPath, (st) => {
          if (!this.destroyed) opts.onLspStatusChange?.(st);
        });
        this.unsubDiag = lspClient.subscribeDiagnostics(projectRoot, opts.relPath, (items) => {
          if (this.destroyed) return;
          const diags = mapLspDiagnosticsToCm(this.view.state.doc, items);
          queueMicrotask(() => {
            if (!this.destroyed) {
              this.view.dispatch(setDiagnostics(this.view.state, diags));
            }
          });
        });
        void lspClient.openDocument(projectRoot, opts.relPath, this.view.state.doc.toString());
      }

      update(update: ViewUpdate): void {
        if (update.docChanged) {
          lspClient.changeDocument(projectRoot, opts.relPath, update.state.doc.toString());
        }
      }

      destroy(): void {
        this.destroyed = true;
        this.unsubDiag();
        this.unsubStatus();
        lspClient.closeDocument(projectRoot, opts.relPath);
      }
    },
  );
}

export function buildLspAndCompletionExtensions(opts: LspExtensionOptions): Extension {
  const canUseLsp = Boolean(
    opts.lspEnabled && !opts.readOnly && opts.projectRoot && detectLspServerForPath(opts.relPath),
  );

  const extensions: Extension[] = [
    closeBrackets(),
    autocompletion({
      override: [createCombinedCompletionSource(opts)],
      activateOnTyping: true,
      maxRenderedOptions: 40,
    }),
    keymap.of([...closeBracketsKeymap, ...completionKeymap]),
  ];

  if (!canUseLsp || !opts.projectRoot) {
    opts.onLspStatusChange?.({ state: opts.lspEnabled ? 'unavailable' : 'off' });
    return extensions;
  }

  const projectRoot = opts.projectRoot;
  const triggerDefinition = (view: EditorView, offset: number): boolean => {
    const pos = offsetToPosition(view.state.doc, offset);
    void lspClient
      .requestDefinition(projectRoot, opts.relPath, pos.line, pos.character)
      .then((target) => {
        if (target && opts.onGoToDefinition) {
          opts.onGoToDefinition(target.relPath, target.line);
        }
      });
    return true;
  };

  extensions.push(
    lintGutter(),
    createLspSyncPlugin(projectRoot, opts),
    hoverTooltip(async (view, pos) => {
      const lspPos = offsetToPosition(view.state.doc, pos);
      const text = await lspClient.requestHover(
        projectRoot,
        opts.relPath,
        lspPos.line,
        lspPos.character,
      );
      if (!text) return null;
      return {
        pos,
        above: true,
        create() {
          const dom = document.createElement('div');
          dom.className = 'cm-aiter-hover-card';
          dom.textContent = text;
          return { dom };
        },
      };
    }),
    keymap.of([
      {
        key: 'F12',
        run: (view) => triggerDefinition(view, view.state.selection.main.head),
      },
    ]),
    EditorView.domEventHandlers({
      mousedown(event, view) {
        if (!(event.metaKey || event.ctrlKey) || event.button !== 0) return false;
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
        if (pos === null) return false;
        return triggerDefinition(view, pos);
      },
    }),
  );

  return extensions;
}
