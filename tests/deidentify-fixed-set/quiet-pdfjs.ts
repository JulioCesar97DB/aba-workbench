/*
 * PDF.js's Node build prints, once per thread, that it cannot load its optional canvas package and cannot polyfill DOMMatrix
 * and Path2D: harmless for reading text (docs/deidentification.md, "PDF text"), but the fixed set loads it in every worker
 * thread. Imported before PDF.js, this drops exactly those lines (review round 1 of PR 3, M2); every other line is printed.
 */
const NOISE = /^Warning: (?:Cannot load "@napi-rs\/canvas" package|Cannot polyfill \x60(?:DOMMatrix|Path2D|ImageData)\x60)/u;

for (const method of ["log", "warn", "info"] as const) {
  const original = console[method].bind(console);
  console[method] = (...args: unknown[]) => {
    if (typeof args[0] === "string" && NOISE.test(args[0])) return;
    original(...args);
  };
}
