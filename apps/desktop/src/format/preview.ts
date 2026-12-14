import { create } from "zustand";

export interface PreviewRequest {
  title: string;
  detail: string;
  original: string;
  modified: string;
  languageId: string;
  resolve: (apply: boolean) => void;
}

/** The before/after preview shown before a transform is applied. */
export const useFormatPreview = create<{ request: PreviewRequest | null }>(() => ({ request: null }));

export function showPreview(req: Omit<PreviewRequest, "resolve">): Promise<boolean> {
  return new Promise((resolve) => {
    useFormatPreview.getState().request?.resolve(false);
    useFormatPreview.setState({
      request: {
        ...req,
        resolve: (apply) => {
          useFormatPreview.setState({ request: null });
          resolve(apply);
        },
      },
    });
  });
}
