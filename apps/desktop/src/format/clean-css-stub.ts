/**
 * Stand-in for clean-css, which html-minifier-terser imports but Saras
 * never uses (it passes csso as the CSS minifier). clean-css needs Node's
 * fs, path and http, so the real one is not bundled.
 */
export default class CleanCSS {
  constructor() {
    throw new Error("clean-css is not available; Saras minifies CSS with csso.");
  }
}
