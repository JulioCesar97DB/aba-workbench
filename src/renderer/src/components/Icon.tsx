import { cn } from "./cn.ts";

/*
 * The app's own icons (owner's decision T5): a handful of inline SVGs, no icon library.
 * Each is drawn on a 16x16 grid in the current text color, so it follows the button or the
 * chip it sits in. An icon never carries meaning alone: the words beside it do, so it is
 * hidden from screen readers.
 */

const PATHS = {
  // "A mano": what she writes herself.
  pencil: <path d="M11.2 2.3a1.5 1.5 0 0 1 2.1 0l.4.4a1.5 1.5 0 0 1 0 2.1L5.5 13 2.5 13.5 3 10.5z M9.8 3.7l2.5 2.5" />,
  // "Con la IA": what the AI does or proposes. A four-point star and a small one.
  sparkle: <path d="M6.5 1.5 7.6 5.4 11.5 6.5 7.6 7.6 6.5 11.5 5.4 7.6 1.5 6.5 5.4 5.4z M12.5 10.5v4 M10.5 12.5h4" />,
  check: <path d="M2.8 8.4 6.3 11.8 13.2 4.6" />,
  arrow: <path d="M2.5 8h11 M9 3.5 13.5 8 9 12.5" />,
  chevron: <path d="M4 6 8 10 12 6" />,
  // "›": the case's name in the sidebar, which opens its summary (UX-5).
  forward: <path d="M6 3.5 10.5 8 6 12.5" />,
  copy: <path d="M5.5 5.5h8v8h-8z M10.5 5.5v-3h-8v8h3" />,
  upload: <path d="M8 10.5v-8 M4.5 6 8 2.5 11.5 6 M2.5 10.5v3h11v-3" />,
  // A new version of the app to download or install (the update notice).
  download: <path d="M8 2.5v8 M4.5 7 8 10.5 11.5 7 M2.5 10.5v3h11v-3" />,
  stop: <rect x="4" y="4" width="8" height="8" rx="1" fill="currentColor" stroke="none" />,
  panel: <path d="M2.5 3h11v10h-11z M10 3v10" />,
  // The client sheet: kept only on her computer.
  lock: <path d="M3.5 7.5h9v6h-9z M5.5 7.5v-2a2.5 2.5 0 0 1 5 0v2" />,
  // Open items (item 155): a question you can answer now and something to check outside the app (a missing document uses "document").
  question: <path d="M2.5 3.5h11v7.5H8.5L5.5 13.5v-2.5h-3z M6.3 5.8a1.7 1.7 0 1 1 2.3 1.6c-.4.2-.6.5-.6.9 M8 9.6v.1" />,
  external: <path d="M9 2.5h4.5V7 M13.5 2.5 7.5 8.5 M11.5 9.5v4h-9v-9h4" />,
  // "Más tarde": something kept for later.
  clock: <path d="M8 2.5a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11z M8 5v3.2l2.2 1.4" />,
  // "No aplica".
  close: <path d="M4 4l8 8 M12 4l-8 8" />,
  // "Try again" (a part of the map's AI run that failed).
  retry: <path d="M12.8 6.2A5 5 0 1 0 13 9.5 M13 2.8v3.6H9.4" />,
  // "Agregar": a new row (a person, an address).
  plus: <path d="M8 3v10 M3 8h10" />,
  // "Paste or import your table" (item 153): a table, and the clipboard she pastes it from.
  table: <path d="M2.5 3h11v10h-11z M2.5 6.5h11 M2.5 9.75h11 M6.5 3v10" />,
  paste: <path d="M5.5 2.5h5v2h-5z M5.5 3.5h-2v10h9v-10h-2 M5.75 8h4.5 M5.75 10.5h3" />,
  // A document of hers (a Word document or a PDF).
  document: <path d="M4 2.5h5.5L12 5v8.5H4z M9.5 2.5V5H12 M6 8h4 M6 10.5h4" />,
  // The parts of the case map, one each (item 153).
  person: <path d="M8 7.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z M3 13.5c0-2.6 2.2-4 5-4s5 1.4 5 4" />,
  people: <path d="M6 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4z M2 13c0-2.3 1.8-3.5 4-3.5s4 1.2 4 3.5 M10.5 3.2a1.9 1.9 0 0 1 0 3.6 M11.5 9.6c1.5.4 2.5 1.5 2.5 3.4" />,
  place: <path d="M8 14s4.5-4.2 4.5-7.5a4.5 4.5 0 0 0-9 0C3.5 9.8 8 14 8 14z M8 8a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z" />,
  growth: <path d="M2.5 13.5h11 M4.5 11V9 M8 11V6.5 M11.5 11V3.5" />,
  star: <path d="M8 2.2 9.8 5.9l4 .6-2.9 2.8.7 4L8 11.4l-3.6 1.9.7-4-2.9-2.8 4-.6z" />,
  pulse: <path d="M1.5 8.5h2.8l1.6-4.5 3.2 8.5 1.6-4h3.8" />,
  layers: <path d="M8 2.5 13.5 5.5 8 8.5 2.5 5.5z M2.5 8.5 8 11.5l5.5-3 M2.5 11 8 14l5.5-3" />,
  alert: <path d="M8 2.5 14 13H2z M8 6.5v3 M8 11.4v.1" />,
  note: <path d="M3.5 2.5h9v11h-9z M5.75 5.5h4.5 M5.75 8h4.5 M5.75 10.5h2.5" />,
  flag: <path d="M3.5 14V2.5 M3.5 3h8.5l-1.75 3 1.75 3H3.5" />,
  report: <path d="M5.5 2.5h5v2h-5z M5.5 3.5h-2v10h9v-10h-2 M5.75 9l1.5 1.5 3-3" />,
  // "Exportar a PDF": a page with an arrow down, saved to the computer.
  export: <path d="M4 2.5h5.5L12 5v8.5H4z M9.5 2.5V5H12 M8 7v4.5 M6.25 9.75 8 11.5l1.75-1.75" />,
  // "⋯": a row's other actions (layout rule 5).
  more: (
    <g fill="currentColor" stroke="none">
      <circle cx="3.5" cy="8" r="1.25" />
      <circle cx="8" cy="8" r="1.25" />
      <circle cx="12.5" cy="8" r="1.25" />
    </g>
  ),
} as const;

export type IconName = keyof typeof PATHS;

/** An icon at the size of the text around it (1em), or `size` in px. */
export function Icon({ name, size, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      data-icon={name}
      viewBox="0 0 16 16"
      width={size ?? "1em"}
      height={size ?? "1em"}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn("shrink-0", className)}
    >
      {PATHS[name]}
    </svg>
  );
}
