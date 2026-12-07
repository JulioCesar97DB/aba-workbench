/*
 * Windows CI only (scripts/windows-standard-user-check.ps1 runs it as a standard local
 * user, not an administrator, not elevated): the credentials file's save path as the
 * clinician's own laptop runs it. Exits 1 when a save fails or the saved file is not
 * owner-only. No real credential is involved: an invented Claude key only.
 *
 * It also runs, as a diagnostic, the way 0.4.0 set the access list (icacls /restore) and
 * says whether this user could do it; that never fails the check.
 */
import { execFileSync } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { userInfo } from "node:os";
import path from "node:path";
import { CREDENTIALS_FILE_NAME, CredentialsStore } from "../src/main/credentials.ts";
import { accessEntries, currentUserSid, describeAccess, ownerOnlyProblem } from "../src/main/owner-only.ts";

if (process.platform !== "win32") {
  console.log("Windows only; nothing to do here.");
  process.exit(0);
}

const failures: string[] = [];
const fail = (message: string) => {
  failures.push(message);
  console.log(`FAIL: ${message}`);
};

// Who runs this: a standard user, without the backup and restore privileges.
const groups = execFileSync("whoami.exe", ["/groups", "/fo", "csv", "/nh"], { encoding: "utf8" });
const privileges = execFileSync("whoami.exe", ["/priv", "/fo", "csv", "/nh"], { encoding: "utf8" });
const name = execFileSync("whoami.exe", { encoding: "utf8" }).trim().toLowerCase();
console.log(`Running as ${name}.`);
if (groups.includes('"S-1-5-32-544"')) fail("this user is in Administrators: the check must run as a standard user");
if (/SeRestorePrivilege|SeBackupPrivilege/.test(privileges)) fail("this user holds the backup or restore privilege");

// The user's own profile, from its token (the environment may still name the parent's).
const roaming = path.join(userInfo().homedir, "AppData", "Roaming");
const root = path.join(roaming, "ABA Workbench Check", "Ana María Pérez");
await rm(path.join(roaming, "ABA Workbench Check"), { recursive: true, force: true });
await mkdir(root, { recursive: true });

function checkOwnerOnly(access: string, what: string): void {
  const problem = ownerOnlyProblem(access);
  if (problem) fail(`${what}: ${problem}\n${access}`);
  else if (!accessEntries(access)[0].toLowerCase().includes(`${name}:(f)`)) fail(`${what}: the one entry is not this user's\n${access}`);
  else console.log(`ok: ${what}: one entry, this user's, full control, nothing inherited.`);
}

const logged: string[] = [];
const log = (message: string) => {
  logged.push(message);
  console.log(`app log: ${message}`);
};

// 1. The first save (the host id, as "Continue with ChatGPT" does), then a second one over it.
const file = path.join(root, CREDENTIALS_FILE_NAME);
try {
  const store = new CredentialsStore(file, { log });
  await store.hostId();
  checkOwnerOnly(await describeAccess(file), "first save");
  await store.update((current) => ({ ...current, claude: { apiKey: "sk-ant-invented-for-ci", savedAt: new Date().toISOString() } }));
  checkOwnerOnly(await describeAccess(file), "second save, renamed over the first file");
} catch (error) {
  fail(`a save failed (${(error as { code?: unknown }).code ?? "error"})`);
}

// 2. Start over: a damaged file is set aside and made owner-only.
const damagedFolder = path.join(root, "start over");
await mkdir(damagedFolder, { recursive: true });
await writeFile(path.join(damagedFolder, CREDENTIALS_FILE_NAME), "not json");
const before = logged.length;
const startOver = new CredentialsStore(path.join(damagedFolder, CREDENTIALS_FILE_NAME), { log });
if (!(await startOver.startOver())) fail("Start over did not set the damaged file aside");
if (logged.slice(before).some((line) => line.includes("owner-only"))) fail("Start over could not make the file set aside owner-only");
else console.log("ok: Start over set the damaged file aside, owner-only.");

// 3. A credentials file an elevated run of 0.4.0 wrote (the BCBA's workaround): owned by the
//    Administrators group, one entry for this user. The ps1 made it, elevated, in the folder
//    it passes here. A read, two saves over it and Start over must work as a standard user.
const elevated = process.argv[2];
if (elevated) {
  const elevatedFile = path.join(elevated, "valid", CREDENTIALS_FILE_NAME);
  const startBefore = logged.length;
  try {
    const store = new CredentialsStore(elevatedFile, { log });
    const read = await store.read();
    if (!read.ok || !read.credentials) fail("the file an elevated run wrote could not be read");
    await store.update((current) => ({ ...current, claude: { apiKey: "sk-ant-invented-for-ci", savedAt: new Date().toISOString() } }));
    await store.update((current) => ({ ...current, claude: null }));
    checkOwnerOnly(await describeAccess(elevatedFile), "saves over a file an elevated run wrote");
  } catch (error) {
    fail(`a save over a file an elevated run wrote failed (${(error as { code?: unknown }).code ?? "error"})`);
  }
  const elevatedDamaged = new CredentialsStore(path.join(elevated, "damaged", CREDENTIALS_FILE_NAME), { log });
  if (!(await elevatedDamaged.startOver())) fail("Start over did not set aside a damaged file an elevated run wrote");
  if (logged.slice(startBefore).some((line) => line.includes("owner-only"))) fail("a file an elevated run wrote could not be made owner-only");
  else console.log("ok: a file an elevated run wrote: read, saved over twice, and set aside by Start over.");
} else {
  fail("no folder with a file an elevated run wrote was given");
}

// 4. Diagnostic: 0.4.0's icacls /restore, as this user. Never fails the check.
const probeFolder = path.join(root, "restore probe");
await mkdir(probeFolder, { recursive: true });
await writeFile(path.join(probeFolder, "probe.tmp"), "");
const aclFile = path.join(root, "acl.txt");
await writeFile(aclFile, Buffer.from(`probe.tmp\r\nD:P(A;;FA;;;${await currentUserSid()})\r\n`, "utf16le"));
try {
  execFileSync(path.win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "icacls.exe"), [probeFolder, "/restore", aclFile], { encoding: "utf8", stdio: "pipe" });
  const entries = accessEntries(await describeAccess(path.join(probeFolder, "probe.tmp"))).length;
  console.log(`diagnostic: 0.4.0's icacls /restore worked for this user (${entries} entries after it).`);
} catch (error) {
  const status = (error as { status?: number }).status;
  const output = String((error as { stdout?: string }).stdout ?? "").replaceAll(probeFolder, "<folder>").trim();
  console.log(`diagnostic: 0.4.0's icacls /restore failed for this user (exit ${status}): ${output}`);
}

await rm(path.join(roaming, "ABA Workbench Check"), { recursive: true, force: true });
console.log(failures.length === 0 ? "The credentials save path works for a standard user." : `${failures.length} problem(s).`);
process.exit(failures.length === 0 ? 0 : 1);
