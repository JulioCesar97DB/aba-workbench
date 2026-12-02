/*
 * When the screen announcer (RouteAnnouncer in AppShell.tsx) speaks. Plain numbers, with no
 * DOM or React, so the e2e tests can read them too.
 */

/** After a navigation: once the new screen's header has set the title and any panel has closed. */
export const ANNOUNCE_DELAY_MS = 100;

/**
 * A case still opening after this long (a read that stalls on a network or synced folder: the
 * main process sets no time limit) has its loading screen announced and focused, so the
 * announcer is never silent. The case's own screen is announced once it opens.
 */
export const SLOW_OPEN_ANNOUNCE_MS = 1500;
