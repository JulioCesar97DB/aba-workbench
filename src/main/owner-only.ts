import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

/*
 * Keeping the credentials file readable by its owner only (owner's decision, 2026-11-22).
 * macOS and Linux: the file is created with mode 0600 (src/main/durable-write.ts).
 * Windows: the closest equivalent, an access list with one entry, full control for the
 * current user's security identifier (SID), and nothing inherited from the folder, set
 * with Windows' own icacls on the empty temporary file before any secret is written to it;
 * the rename that replaces the file keeps it. Nothing here imports Electron.
 *
 * Every step works for an ordinary, un-elevated user on a file they created, because it
 * needs only the right to change the file's access list, which its owner always has:
 *   1. "/inheritance:r /grant:r *<SID>:(F)": nothing inherited, full control for the user.
 *   2. "/remove:g" of the well-known accounts a new file can start with as explicit
 *      entries of its own (SYSTEM and Administrators, from the process's default access
 *      list, when its folder passes nothing down).
 *   3. The list is read back: exactly one entry, full control, not inherited, or the step
 *      fails and so does the save (fails closed: a secret is never written to a file others
 *      may read). The one entry left is the user's: step 1 granted it.
 * Version 0.4.0 set the whole list at once with "icacls /restore" instead, which CI only
 * ever ran as an elevated administrator; on a user's own laptop every save failed. CI now
 * runs these steps as a standard local user (scripts/windows-standard-user-check.ps1).
 */

const run = promisify(execFile);

/** Runs a Windows tool from System32 by its full path, so a program of the same name elsewhere on PATH is never run. */
function system32(tool: string): string {
  return path.win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", tool);
}

/**
 * Why making a file owner-only failed: the step and the system's code, never a path, a
 * name or the file's content. `code` is what the app's log lines show.
 */
export class OwnerOnlyError extends Error {
  readonly code: string;
  readonly step: "whoami" | "grant" | "remove" | "verify";
  constructor(step: OwnerOnlyError["step"], detail: string) {
    super(`The file could not be made owner-only (${step}: ${detail}).`);
    this.name = "OwnerOnlyError";
    this.step = step;
    this.code = `owner-only ${step}: ${detail}`;
  }
}

/** A child process's failure as a short code: its exit code, or the system's error code when it did not start. */
export function processFailure(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "number") return `exit ${code}`;
  if (typeof code === "string") return code;
  return "error";
}

let currentSid: Promise<string> | null = null;

/** The current user's SID ("S-1-5-21-..."), from whoami. Asked once per run. */
export function currentUserSid(): Promise<string> {
  currentSid ??= run(system32("whoami.exe"), ["/user", "/fo", "csv", "/nh"], { windowsHide: true }).then(
    ({ stdout }) => {
      const sid = parseWhoamiSid(stdout);
      if (!sid) throw new OwnerOnlyError("whoami", "no SID in its answer");
      return sid;
    },
    (error: unknown) => {
      throw new OwnerOnlyError("whoami", processFailure(error));
    },
  );
  currentSid.catch(() => (currentSid = null));
  return currentSid;
}

/** The SID in whoami /user /fo csv /nh's answer: "desktop\\ana","S-1-5-21-...". */
export function parseWhoamiSid(stdout: string): string | null {
  const match = /"(S-1-[0-9]+(?:-[0-9]+)+)"\s*$/m.exec(stdout.trim());
  return match ? match[1] : null;
}

/**
 * The well-known accounts a new file can hold explicit entries for: SYSTEM,
 * Administrators, Users, Authenticated Users, Everyone, CREATOR OWNER, OWNER RIGHTS and
 * INTERACTIVE. Removing one that is not there changes nothing.
 */
export const OTHER_PRINCIPALS = ["S-1-5-18", "S-1-5-32-544", "S-1-5-32-545", "S-1-5-11", "S-1-1-0", "S-1-3-0", "S-1-3-4", "S-1-5-4"] as const;

/**
 * The icacls arguments that leave `file` with one entry, full control for `sid`, in the
 * order they run. Each is passed to icacls as it is, never through a shell.
 */
export function ownerOnlyCommands(file: string, sid: string): { step: "grant" | "remove"; args: string[] }[] {
  return [
    { step: "grant", args: [file, "/inheritance:r", "/grant:r", `*${sid}:(F)`] },
    { step: "remove", args: [file, "/remove:g", ...OTHER_PRINCIPALS.filter((other) => other !== sid).map((other) => `*${other}`)] },
  ];
}

/**
 * What is wrong with an access list, as icacls shows it, for an owner-only file: null when
 * it has exactly one entry, full control, not inherited; otherwise a short reason, with
 * no name or path in it.
 */
export function ownerOnlyProblem(icaclsOutput: string): string | null {
  const entries = accessEntries(icaclsOutput);
  if (entries.length !== 1) return `${entries.length} entries`;
  if (/\(I\)/.test(entries[0])) return "the entry is inherited";
  if (!/:\(F\)\s*$/.test(entries[0].trim())) return "the entry is not full control";
  return null;
}

/**
 * Makes `file` readable and writable by the current user only. On Windows it sets the
 * access list with icacls, reads it back, and throws an OwnerOnlyError if any step fails
 * (the save then fails: a secret is never written to a file others may read). Elsewhere
 * the file's mode already does it.
 */
export async function restrictToOwner(file: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (platform !== "win32") return;
  const sid = await currentUserSid();
  for (const { step, args } of ownerOnlyCommands(file, sid)) {
    try {
      await run(system32("icacls.exe"), args, { windowsHide: true });
    } catch (error) {
      throw new OwnerOnlyError(step, processFailure(error));
    }
  }
  let access: string;
  try {
    access = await describeAccess(file);
  } catch (error) {
    throw new OwnerOnlyError("verify", processFailure(error));
  }
  const problem = ownerOnlyProblem(access);
  if (problem) throw new OwnerOnlyError("verify", problem);
}

/** Windows only: the access list's entries as icacls shows them, for the check above, tests and diagnostics. */
export async function describeAccess(file: string): Promise<string> {
  const { stdout } = await run(system32("icacls.exe"), [file], { windowsHide: true });
  return stdout;
}

/** The access entries in describeAccess's answer: one per "name:(rights)". */
export function accessEntries(icaclsOutput: string): string[] {
  return icaclsOutput.split(/\r?\n/).filter((line) => /:\([A-Z,()]+\)\s*$/.test(line.trim()) || /:\(F\)/.test(line));
}
