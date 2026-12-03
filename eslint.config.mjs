import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

export default defineConfig([
  globalIgnores(["out/**", "dist/**", "tmp/**"]),
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    // Main process, preload, provider layer, scripts and tests run on Node.
    files: ["**/*.{ts,mts,mjs}"],
    languageOptions: { globals: globals.node },
  },
  {
    files: ["src/renderer/**/*.{ts,tsx}"],
    extends: [reactHooks.configs.flat.recommended],
    languageOptions: { globals: globals.browser },
    rules: {
      // The interface reaches the main process only through window.aba (src/shared/api.ts).
      // Types may be shared; code from Node, Electron or the main-process side may not.
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          paths: [{ name: "electron", message: "The interface uses window.aba, never Electron directly." }],
          patterns: [
            { group: ["node:*"], message: "The interface has no Node.js." },
            { group: ["**/main/**", "**/preload/**", "**/lib/**"], allowTypeImports: true, message: "Only types may come from the main-process side." },
          ],
        },
      ],
    },
  },
  {
    // PDF.js runs only in the PDF reading process (owner's decision, 2026-11-22): main-process code reads a PDF through
    // extractPdfTextIsolated (src/main/pdf-text/isolated.ts), never PDF.js itself. mammoth likewise runs only in the Word
    // reading process (task 6 of the stable 1.0): main-process code reads a .docx through extractDocxTextIsolated.
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/main/pdf-text/child.ts", "src/main/pdf-text/pdfjs-reader.ts", "src/main/docx-text/child.ts", "src/main/docx-text/extract.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["**/pdfjs-reader*", "pdfjs-dist", "pdfjs-dist/*"], message: "PDF.js runs only in the PDF reading process: use extractPdfTextIsolated." },
            { group: ["**/docx-text/extract*", "mammoth", "mammoth/*"], message: "mammoth runs only in the Word reading process: use extractDocxTextIsolated." },
          ],
        },
      ],
      // The same for a dynamic import("pdfjs-dist/…") or import("./pdfjs-reader.ts").
      "no-restricted-syntax": [
        "error",
        { selector: "ImportExpression[source.value=/pdfjs-dist|pdfjs-reader/]", message: "PDF.js runs only in the PDF reading process: use extractPdfTextIsolated." },
        { selector: "ImportExpression[source.value=/mammoth|docx-text\\/extract/]", message: "mammoth runs only in the Word reading process: use extractDocxTextIsolated." },
      ],
    },
  },
  {
    // The preload is sandboxed: Electron's renderer modules only, no Node.js modules.
    files: ["src/preload/**/*.ts"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["node:*"], message: "A sandboxed preload has no Node.js modules." },
            { group: ["**/main/**", "**/lib/**"], allowTypeImports: true, message: "Only types may come from the main-process side." },
          ],
        },
      ],
    },
  },
]);
