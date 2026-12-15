import { BrowserWindow, session } from "electron";
import sansLatin400 from "@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-400-normal.woff2?inline";
import sansLatinExt400 from "@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-ext-400-normal.woff2?inline";
import sansLatin500 from "@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-500-normal.woff2?inline";
import sansLatinExt500 from "@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-ext-500-normal.woff2?inline";
import sansLatin600 from "@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-600-normal.woff2?inline";
import sansLatinExt600 from "@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-ext-600-normal.woff2?inline";
import sansLatin400Italic from "@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-400-italic.woff2?inline";
import sansLatinExt400Italic from "@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-ext-400-italic.woff2?inline";
import monoLatin400 from "@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2?inline";
import monoLatinExt400 from "@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-ext-400-normal.woff2?inline";
import monoLatin500 from "@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff2?inline";
import monoLatinExt500 from "@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-ext-500-normal.woff2?inline";

/*
 * The PDF of the assessment, made by Electron's printToPDF (owner's decision of 2026-12-15: no PDF library) in a
 * window that is never shown: show false, never focusable, not in the taskbar (a hidden window has no dock icon of
 * its own). Its page is the HTML of src/main/assessment-html.ts and nothing else:
 *
 * - no preload, no Node, context isolation, Chromium's sandbox, no JavaScript;
 * - its own in-memory session, which refuses every request but the page itself and the fonts in it (data: URLs),
 *   and every permission; the page's content security policy says the same;
 * - the window is destroyed once the PDF is made, or after a minute at most.
 *
 * The fonts are the app's own IBM Plex, bundled into the main process (Vite's ?inline), so nothing is fetched.
 */

/** Latin and Latin Extended, as the interface ships them (src/renderer/src/styles/fonts.ts). */
const LATIN = "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD";
const LATIN_EXT = "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF";

const FACES: ReadonlyArray<{ family: string; weight: number; style: "normal" | "italic"; latin: string; ext: string }> = [
  { family: "IBM Plex Sans", weight: 400, style: "normal", latin: sansLatin400, ext: sansLatinExt400 },
  { family: "IBM Plex Sans", weight: 500, style: "normal", latin: sansLatin500, ext: sansLatinExt500 },
  { family: "IBM Plex Sans", weight: 600, style: "normal", latin: sansLatin600, ext: sansLatinExt600 },
  { family: "IBM Plex Sans", weight: 400, style: "italic", latin: sansLatin400Italic, ext: sansLatinExt400Italic },
  { family: "IBM Plex Mono", weight: 400, style: "normal", latin: monoLatin400, ext: monoLatinExt400 },
  { family: "IBM Plex Mono", weight: 500, style: "normal", latin: monoLatin500, ext: monoLatinExt500 },
];

/** The @font-face rules, each font inline. */
export function exportFontFaces(): string {
  const face = (family: string, weight: number, style: string, url: string, range: string) =>
    `@font-face{font-family:"${family}";font-style:${style};font-weight:${weight};src:url(${url}) format("woff2");unicode-range:${range};}`;
  return FACES.map((item) => face(item.family, item.weight, item.style, item.ext, LATIN_EXT) + face(item.family, item.weight, item.style, item.latin, LATIN)).join("");
}

const PARTITION = "aba-pdf-export";
const SCHEME = "aba-export";
const PAGE_URL = `${SCHEME}://assessment/`;
const TIMEOUT_MS = 60_000;

/** The pages waiting to be printed, by id: the session's handler answers with each one's HTML. */
const pages = new Map<string, string>();
let ready = false;

function exportSession(): Electron.Session {
  const ses = session.fromPartition(PARTITION);
  if (!ready) {
    ses.protocol.handle(SCHEME, (request) => {
      const html = pages.get(new URL(request.url).pathname.slice(1));
      return html === undefined ? new Response("Not found", { status: 404 }) : new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
    });
    // Nothing but the page and what it holds inline.
    ses.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !(details.url.startsWith(`${SCHEME}:`) || details.url.startsWith("data:")) }));
    ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    // Only once all is registered: a failure here is tried again by the next export.
    ready = true;
  }
  return ses;
}

/** The PDF of the page's HTML: Letter, readable margins, the header and footer given. */
export async function renderPdf(html: string, templates: { headerTemplate: string; footerTemplate: string }): Promise<Uint8Array> {
  const id = crypto.randomUUID();
  pages.set(id, html);
  const window = new BrowserWindow({
    show: false,
    focusable: false,
    skipTaskbar: true,
    paintWhenInitiallyHidden: true,
    width: 816,
    height: 1056,
    webPreferences: {
      session: exportSession(),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      javascript: false,
      webgl: false,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const work = (async () => {
      await window.loadURL(PAGE_URL + id);
      return window.webContents.printToPDF({
        pageSize: "Letter",
        printBackground: true,
        margins: { top: 0.8, bottom: 0.75, left: 0.75, right: 0.75 },
        displayHeaderFooter: true,
        ...templates,
        generateDocumentOutline: true,
        generateTaggedPDF: true,
      });
    })();
    // When the timeout wins, the window is destroyed and the work then fails: nothing is left unhandled.
    work.catch(() => undefined);
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error("The PDF took too long.")), TIMEOUT_MS);
    });
    return new Uint8Array(await Promise.race([work, timeout]));
  } finally {
    clearTimeout(timer);
    pages.delete(id);
    if (!window.isDestroyed()) window.destroy();
  }
}
