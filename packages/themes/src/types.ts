/** Colour roles for the application chrome. */
export interface UiColors {
  /** Outermost chrome: activity bar, title areas. */
  chrome: string;
  /** Side panels and the status bar. */
  panel: string;
  /** Editor and other primary content surfaces. */
  surface: string;
  /** Floating layers: menus, palette, dialogs. */
  elevated: string;
  /** Subtle fill for hovered rows and inputs. */
  hover: string;
  border: string;
  borderStrong: string;
  text: string;
  textMuted: string;
  textFaint: string;
  accent: string;
  /** Second accent stop, used sparingly in gradients. */
  accentAlt: string;
  /** Text drawn on top of `accent`. */
  accentText: string;
  accentSoft: string;
  focusRing: string;
  danger: string;
  warning: string;
  success: string;
  info: string;
  shadow: string;
  scrollbar: string;
}

export interface EditorColors {
  background: string;
  foreground: string;
  gutterText: string;
  gutterActiveText: string;
  activeLine: string;
  selection: string;
  selectionInactive: string;
  cursor: string;
  matchingBracket: string;
  searchMatch: string;
  indentGuide: string;
  whitespace: string;
}

export interface SyntaxColors {
  keyword: string;
  string: string;
  number: string;
  comment: string;
  function: string;
  type: string;
  variable: string;
  property: string;
  operator: string;
  punctuation: string;
  tag: string;
  attribute: string;
  constant: string;
  regexp: string;
  heading: string;
  link: string;
  invalid: string;
}

export interface Theme {
  id: string;
  name: string;
  kind: "dark" | "light";
  ui: UiColors;
  editor: EditorColors;
  syntax: SyntaxColors;
}
