// What a failure in the Logs panel's own script may say about itself. Kept apart from the usage schema so the panel
// can name them without bundling what the schema imports.

/** The error's built-in type, never its message. */
export const PANEL_ERROR_KINDS = [
  'TypeError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'DOMException',
  'Error',
  'other',
] as const;
export type PanelErrorKind = (typeof PANEL_ERROR_KINDS)[number];

/** The largest line or column of a place in the panel's bundled script: the script is far smaller. */
export const MAX_POSITION = 1_000_000;
