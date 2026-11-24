export { Dec2026FrameGate, registerDec2026Handler } from './dec2026';
export { parseOsc52ClipboardPayload } from './osc52';
export { formatOscColorReply, resolveColorFgBg } from './oscColor';
export {
  abbreviatePath,
  decodeEscapeSequence,
  expandSnippetBody,
  formatCodeSnippet,
  formatFileRef,
  formatImagePasteRef,
  formatLineRef,
  inferCodeFenceLang,
  quoteFilePathForCli,
  trimSelectionTrailingSpaces,
  wrapBracketedPaste,
} from './templates';
export type { SnippetExpandContext } from './templates';
export { findTerminalLinksInLine } from './terminalLinks';
export type { ParsedTerminalLink } from './terminalLinks';
