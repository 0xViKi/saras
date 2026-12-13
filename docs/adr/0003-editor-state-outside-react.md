# 0003: Editor state lives outside React

**Status:** Accepted

## Context

Holding document text in React state re-renders on every keystroke and
copies large strings. Mounting one CodeMirror view per tab costs memory
and DOM for hidden tabs.

## Decision

- Each open document's CodeMirror `EditorState` is kept in a plain
  `DocRegistry` map, outside React.
- React stores (zustand) hold only metadata: path, title, dirty flag,
  encoding, line ending, language, stamps and banners.
- A single `EditorView` is mounted, and tab switches call
  `view.setState()`, restoring the selection and scroll position saved per
  document.
- Options (tab size, wrap, line numbers, theme) are CodeMirror
  compartments, reconfigured in place.

## Consequences

- Typing does not re-render the React tree.
- Undo history is kept per document across tab switches.
- Split editor groups (Phase 2) will add a view per group; the registry
  design already allows several views of one document.
- Code that needs document text must go through the registry, not React
  props.
