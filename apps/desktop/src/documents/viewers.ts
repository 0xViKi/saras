/**
 * Hooks through which viewer modules (large-file mode, hex viewer) take part
 * in the document lifecycle without the documents layer importing them.
 */
export interface ViewerHooks {
  /** Save a large-file document. Resolves to true if it was written. */
  save?: (id: string, opts: { saveAs?: boolean; quiet?: boolean }) => Promise<boolean>;
  /** A viewer document is being removed. */
  close?: (id: string) => void;
}

export const viewerHooks: ViewerHooks = {};
