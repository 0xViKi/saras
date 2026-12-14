/**
 * Language server support, built on @codemirror/lsp-client. The desktop
 * app supplies the transport (native stdio) and the workspace (Saras
 * documents); this module bundles the editor-side pieces.
 */
import {
  hoverTooltips,
  serverCompletionSource,
  serverDiagnostics,
  signatureHelp,
  type LSPClientExtension,
} from "@codemirror/lsp-client";
import { EditorState } from "@codemirror/state";
import { lintGutter } from "@codemirror/lint";

export {
  LSPClient,
  LSPPlugin,
  Workspace,
  findReferences,
  closeReferencePanel,
  formatDocument,
  jumpToDeclaration,
  jumpToDefinition,
  jumpToImplementation,
  jumpToTypeDefinition,
  showSignatureHelp,
  type LSPClientConfig,
  type LSPClientExtension,
  type Transport,
  type WorkspaceFile,
} from "@codemirror/lsp-client";
export { forceLinting, nextDiagnostic, previousDiagnostic, setDiagnostics, type Diagnostic } from "@codemirror/lint";

/** Extensions for every client: completion as a language-data source (so
 *  the editor's own autocompletion settings stay in charge), hover,
 *  signature help, diagnostics with a gutter. */
export function lspClientExtensions(): (LSPClientExtension | ReturnType<typeof lintGutter>)[] {
  return [
    EditorState.languageData.of(() => [{ autocomplete: serverCompletionSource }]),
    hoverTooltips(),
    signatureHelp(),
    serverDiagnostics(),
    lintGutter(),
  ];
}
