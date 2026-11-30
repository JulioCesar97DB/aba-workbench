import type { CasesFolderInfo, SyncService } from "../../shared/api.ts";

/**
 * The synced-folder notice Home shows (owner's decision 8 of the T9 plan): the one the main
 * process gave, only while the folder Home lists is still synced. A folder chosen on Home
 * that is not synced takes it away at once, although the notice's own answer for that folder
 * is null, which Home ignores so a second asking (React's StrictMode) cannot hide it.
 */
export function visibleSyncNotice(notice: SyncService | null, folder: Pick<CasesFolderInfo, "syncedWith"> | null): SyncService | null {
  if (!notice) return null;
  // Until the list is loaded, the notice the main process gave stands.
  if (folder && !folder.syncedWith) return null;
  return notice;
}
