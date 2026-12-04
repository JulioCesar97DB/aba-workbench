import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { CREDENTIALS_FILE_NAME, CredentialsStore, parseCredentials, serializeCredentials, unreadableFileName, type StoredCredentials } from "../src/main/credentials.ts";
import { renameRetryingOnWindows, writeFileDurably } from "../src/main/durable-write.ts";
import { accessEntries, describeAccess, OTHER_PRINCIPALS, OwnerOnlyError, ownerOnlyCommands, ownerOnlyProblem, parseLogonSid, parseWhoamiSid, processFailure, restrictToOwner } from "../src/main/owner-only.ts";

const HOST_ID = "urn:uuid:5b6f0f8e-2d7a-4c1e-9b3a-7e2f4d6c8a10";
const SIGNED_IN = {
  issuer: "https://auth.openai.com",
  clientId: "oaiapp_test",
  subject: "sub-1",
  email: "clinician@example.invalid",
  name: "Test Clinician",
  idToken: "id-token",
  accessToken: "access-token",
  refreshToken: "refresh-token",
  tokenType: "Bearer",
  expiresAt: "2026-11-22T19:00:00.000Z",
  earliestRefreshAt: null,
  scopes: ["openid", "chatgpt.tokens.use.direct"],
  savedAt: "2026-11-22T18:00:00.000Z",
};

async function folder(t: { after: (fn: () => Promise<void>) => void }) {
  const dir = await mkdtemp(path.join(tmpdir(), "aba-credentials-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** Windows only: the current user's name as whoami gives it ("desktop-1\\ana"), to find their entry in icacls' answer. */
function currentUserName(): string {
  return execFileSync("whoami.exe", { encoding: "utf8" }).trim().toLowerCase();
}

/** Windows only: the one access entry is the current user's, full control, nothing inherited. */
function assertOwnerOnly(access: string, what: string): void {
  assert.equal(ownerOnlyProblem(access), null, `${what}:\n${access}`);
  assert.ok(accessEntries(access)[0].toLowerCase().includes(`${currentUserName()}:(f)`), `${what}, the entry is the current user's:\n${access}`);
}

const quiet = { log: () => undefined, restrict: async () => undefined };
const bytes = (value: unknown) => new TextEncoder().encode(typeof value === "string" ? value : JSON.stringify(value));

test("credentials file: version 1 reads back as written, unknown keys kept", () => {
  const credentials: StoredCredentials = { hostId: HOST_ID, claude: { apiKey: "sk-ant-x", savedAt: "2026-11-22T18:00:00.000Z" }, chatgpt: SIGNED_IN as never, later: { kept: true } };
  const text = serializeCredentials(credentials);
  assert.ok(text.startsWith('{\n  "version": 1,\n  "hostId"'), text);
  assert.deepEqual(parseCredentials(bytes(text)), { ok: true, credentials });
  const signedOut = { version: 1, hostId: HOST_ID, claude: null, chatgpt: { issuer: "https://auth.openai.com", clientId: "oaiapp_test", subject: "sub-1", signedOut: true } };
  assert.equal(parseCredentials(bytes(signedOut)).ok, true);
});

test("credentials file: damaged and newer files are recognized, never guessed at", () => {
  const good = { version: 1, hostId: HOST_ID, claude: null, chatgpt: null };
  const damaged: unknown[] = [
    "not json",
    "[]",
    { ...good, version: 0 },
    { ...good, version: "1" },
    { ...good, hostId: "laptop-1" },
    { ...good, hostId: "urn:uuid:5B6F0F8E-2D7A-4C1E-9B3A-7E2F4D6C8A10" },
    { ...good, claude: { apiKey: "" , savedAt: "2026-11-22T18:00:00.000Z" } },
    { ...good, chatgpt: { ...SIGNED_IN, issuer: "https://attacker.invalid" } },
    { ...good, chatgpt: { ...SIGNED_IN, tokenType: "mac" } },
    { ...good, chatgpt: { ...SIGNED_IN, accessToken: undefined } },
    '{"version":1,"version":1,"hostId":"' + HOST_ID + '","claude":null,"chatgpt":null}',
    '{"__proto__":{},"version":1,"hostId":"' + HOST_ID + '","claude":null,"chatgpt":null}',
  ];
  for (const value of damaged) assert.deepEqual(parseCredentials(bytes(value)), { ok: false, problem: "damaged" }, JSON.stringify(value));
  assert.deepEqual(parseCredentials(new Uint8Array([0x7b, 0xff, 0x7d])), { ok: false, problem: "damaged" }, "not UTF-8");
  assert.deepEqual(parseCredentials(bytes({ ...good, version: 2 })), { ok: false, problem: "newer-version" });
});

test("credentials store: no file is no credentials; the first save makes a host id and the file, owner-only", async (t) => {
  const dir = await folder(t);
  const file = path.join(dir, CREDENTIALS_FILE_NAME);
  const restricted: string[] = [];
  const store = new CredentialsStore(file, { log: () => undefined, restrict: async (target) => void restricted.push(target) });
  assert.deepEqual(await store.read(), { ok: true, credentials: null });
  const hostId = await store.hostId();
  assert.match(hostId, /^urn:uuid:[0-9a-f-]{36}$/);
  assert.equal(await store.hostId(), hostId, "never changes");
  await store.update((c) => ({ ...c, claude: { apiKey: "sk-ant-test", savedAt: "2026-11-22T18:00:00.000Z" } }));
  const onDisk = JSON.parse(await readFile(file, "utf8"));
  assert.equal(onDisk.hostId, hostId, "the host id survives later saves");
  assert.equal(onDisk.claude.apiKey, "sk-ant-test");
  assert.equal(restricted.length, 2, "owner-only access is set on every temporary file before it is written");
  assert.ok(restricted.every((target) => /credentials\.json\.\d+\.tmp$/.test(target)));
  if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.deepEqual((await readdir(dir)).sort(), [CREDENTIALS_FILE_NAME], "no temporary file left");
  // A new store (a restart) reads what was saved.
  const again = new CredentialsStore(file, quiet);
  const read = await again.read();
  assert.ok(read.ok && read.credentials);
  assert.equal(read.credentials.claude?.apiKey, "sk-ant-test");
});

test("credentials store: a damaged, newer or linked file shows the problem and is never written", async (t) => {
  const dir = await folder(t);
  const cases: Array<[string, (file: string) => Promise<void>, string]> = [
    ["damaged", (file) => writeFile(file, "{ half a file"), "damaged"],
    ["newer", (file) => writeFile(file, JSON.stringify({ version: 9, hostId: HOST_ID, claude: null, chatgpt: null })), "newer-version"],
    ["folder", (file) => mkdir(file), "damaged"],
  ];
  if (process.platform !== "win32") cases.push(["link", (file) => symlink(path.join(dir, "elsewhere.json"), file), "damaged"]);
  for (const [name, make, problem] of cases) {
    const sub = path.join(dir, name);
    await mkdir(sub);
    const file = path.join(sub, CREDENTIALS_FILE_NAME);
    await make(file);
    const before = await readdir(sub);
    const store = new CredentialsStore(file, quiet);
    assert.deepEqual(await store.read(), { ok: false, problem }, name);
    await assert.rejects(store.update((c) => c), /^Error: Refused: the credentials file cannot be used/, name);
    await assert.rejects(store.hostId(), /Refused/, name);
    assert.deepEqual(await readdir(sub), before, `${name}: nothing written`);
  }
});

test("credentials store: Start over renames the file aside, never deletes it, then starts empty", async (t) => {
  const dir = await folder(t);
  const file = path.join(dir, CREDENTIALS_FILE_NAME);
  await writeFile(file, "{ damaged", { mode: 0o600 });
  const store = new CredentialsStore(file, quiet);
  const now = new Date("2026-11-22T18:05:48.123Z");
  assert.equal(await store.startOver(now), true);
  const aside = path.join(dir, "credentials.json.unreadable-2026-11-22T18-05-48Z");
  assert.equal(await readFile(aside, "utf8"), "{ damaged", "kept as it was");
  if (process.platform !== "win32") assert.equal((await stat(aside)).mode & 0o777, 0o600, "still owner-only");
  assert.deepEqual(await store.read(), { ok: true, credentials: null });
  assert.equal(await store.startOver(now), false, "a usable file is never set aside");
  // A second unreadable file in the same second gets its own name.
  await writeFile(file, "{ again");
  const second = new CredentialsStore(file, quiet);
  assert.equal(await second.startOver(now), true);
  assert.equal(await readFile(path.join(dir, unreadableFileName(now, 1)), "utf8"), "{ again");
});

test("credentials store: Start over makes the set-aside file owner-only, and a damaged file others can read is made owner-only when read", { skip: process.platform === "win32" }, async (t) => {
  const dir = await folder(t);
  const file = path.join(dir, CREDENTIALS_FILE_NAME);
  await writeFile(file, '{ "claude": { "apiKey": "sk-ant-in-a-damaged-file"', { mode: 0o644 });
  await chmod(file, 0o644);
  const store = new CredentialsStore(file, quiet);
  assert.deepEqual(await store.read(), { ok: false, problem: "damaged" });
  assert.equal((await stat(file)).mode & 0o777, 0o600, "made owner-only although it cannot be read");
  await chmod(file, 0o644);
  const now = new Date("2026-11-22T18:00:00.000Z");
  assert.equal(await store.startOver(now), true);
  assert.equal((await stat(path.join(dir, unreadableFileName(now)))).mode & 0o777, 0o600);
});

test("credentials store: a file others can read is made owner-only again (macOS and Linux)", { skip: process.platform === "win32" }, async (t) => {
  const dir = await folder(t);
  const file = path.join(dir, CREDENTIALS_FILE_NAME);
  await writeFile(file, JSON.stringify({ version: 1, hostId: HOST_ID, claude: null, chatgpt: null }));
  await chmod(file, 0o644);
  const store = new CredentialsStore(file, quiet);
  assert.equal((await store.read()).ok, true);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
});

test("credentials store: a save that cannot be written throws and leaves the credentials as they were", async (t) => {
  const dir = await folder(t);
  const file = path.join(dir, CREDENTIALS_FILE_NAME);
  const store = new CredentialsStore(file, { log: () => undefined, restrict: async () => Promise.reject(new Error("icacls failed")) });
  await assert.rejects(store.update((c) => ({ ...c, claude: { apiKey: "sk-ant-x", savedAt: "2026-11-22T18:00:00.000Z" } })), /icacls failed/);
  assert.deepEqual(await store.read(), { ok: true, credentials: null });
  assert.deepEqual(await readdir(dir), [], "no file and no temporary file: a secret is never written without owner-only access");
});

test("credentials store: on Windows the access list is set again when the file is first read", async (t) => {
  const dir = await folder(t);
  const file = path.join(dir, CREDENTIALS_FILE_NAME);
  await writeFile(file, serializeCredentials({ hostId: HOST_ID, claude: null, chatgpt: null }));
  const restricted: string[] = [];
  const store = new CredentialsStore(file, { platform: "win32", log: () => undefined, restrict: async (target) => void restricted.push(target) });
  assert.equal((await store.read()).ok, true);
  await store.read();
  assert.deepEqual(restricted, [file], "once, on the first read");
  // A failure is logged by its code and the file is still read.
  const logged: string[] = [];
  const failing = new CredentialsStore(file, { platform: "win32", log: (line) => void logged.push(line), restrict: async () => Promise.reject(new OwnerOnlyError("grant", "exit 5")) });
  assert.equal((await failing.read()).ok, true);
  assert.deepEqual(logged, ["A credentials file could not be made owner-only (owner-only grant: exit 5)."]);
});

test("credentials store: leftover temporary files of a crashed save are removed at start", async (t) => {
  const dir = await folder(t);
  const file = path.join(dir, CREDENTIALS_FILE_NAME);
  await writeFile(`${file}.12345.tmp`, "partial secrets");
  await new CredentialsStore(file, quiet).read();
  assert.deepEqual(await readdir(dir), []);
});

test("Windows owner-only: whoami's SID and the icacls commands, none of which needs a privilege", () => {
  assert.equal(parseWhoamiSid('"desktop-1\\ana","S-1-5-21-1004336348-1177238915-682003330-1001"\r\n'), "S-1-5-21-1004336348-1177238915-682003330-1001");
  assert.equal(parseWhoamiSid("nothing useful"), null);
  const file = "C:\\Users\\Ana María Pérez\\AppData\\Roaming\\ABA Workbench\\credentials.json.1.tmp";
  const commands = ownerOnlyCommands(file, "S-1-5-21-1-2-3-1001");
  assert.deepEqual(commands, [
    // Nothing inherited; full control for the user, by SID (no name, so no language or spelling matters).
    { step: "grant", args: [file, "/inheritance:r", "/grant:r", "*S-1-5-21-1-2-3-1001:(F)"] },
    // The explicit entries a new file can start with.
    { step: "remove", args: [file, "/remove:g", "*S-1-5-18", "*S-1-5-32-544", "*S-1-5-32-545", "*S-1-5-11", "*S-1-1-0", "*S-1-3-0", "*S-1-3-4", "*S-1-5-4"] },
  ]);
  // /restore, /setowner and /save are the ones that can need the backup, restore or security privileges.
  for (const { args } of commands) for (const arg of args) assert.doesNotMatch(arg, /^\/(restore|setowner|save|setintegritylevel)/i);
  // The path is one argument, spaces and accents as they are; nothing goes through a shell.
  assert.equal(commands.every(({ args }) => args[0] === file), true);
  // The user's own SID is never removed, even when it is one of the well-known ones.
  assert.ok(!ownerOnlyCommands(file, "S-1-5-18")[1].args.includes("*S-1-5-18"));
  assert.equal(OTHER_PRINCIPALS.length, 8);
  // The logon session's SID, which a token's default access list can name, is removed too.
  assert.equal(parseLogonSid("S-1-5-5-0-153297\r\n"), "S-1-5-5-0-153297");
  assert.equal(parseLogonSid("ERROR: something"), null);
  assert.deepEqual(ownerOnlyCommands(file, "S-1-5-21-1-2-3-1001", "S-1-5-5-0-153297")[1].args.slice(-1), ["*S-1-5-5-0-153297"]);
});

test("Windows owner-only: the access list read back must be one full-control entry, not inherited", () => {
  const one = "C:\\x\\credentials.json.1.tmp DESKTOP-1\\ana:(F)\r\n\r\nSuccessfully processed 1 files; Failed processing 0 files\r\n";
  assert.equal(ownerOnlyProblem(one), null);
  // Another language's summary line is not an entry.
  assert.equal(ownerOnlyProblem("C:\\x\\a.tmp DESKTOP-1\\ana:(F)\r\n\r\nSe procesaron correctamente 1 archivos; error al procesar 0 archivos\r\n"), null);
  const three = "C:\\x\\a.tmp NT AUTHORITY\\SYSTEM:(F)\r\n         BUILTIN\\Administrators:(F)\r\n         DESKTOP-1\\ana:(F)\r\n\r\nSuccessfully processed 1 files; Failed processing 0 files\r\n";
  assert.equal(ownerOnlyProblem(three), "3 entries");
  assert.equal(ownerOnlyProblem("C:\\x\\a.tmp DESKTOP-1\\ana:(I)(F)\r\n"), "the entry is inherited");
  assert.equal(ownerOnlyProblem("C:\\x\\a.tmp DESKTOP-1\\ana:(R)\r\n"), "the entry is not full control");
  assert.equal(ownerOnlyProblem("Successfully processed 0 files; Failed processing 1 files\r\n"), "0 entries");
  // An integrity label grants nothing: not an entry. Several rights groups are one entry.
  assert.equal(ownerOnlyProblem("C:\\x\\a.tmp DESKTOP-1\\ana:(F)\r\n         Mandatory Label\\Medium Mandatory Level:(NW)\r\n"), null);
  assert.deepEqual(accessEntries("C:\\x\\d DESKTOP-1\\ana:(OI)(CI)(F)\r\n   Etiqueta obligatoria\\Nivel:(NW,NR)\r\n"), ["C:\\x\\d DESKTOP-1\\ana:(OI)(CI)(F)"]);
  assert.equal(ownerOnlyProblem("C:\\x\\a.tmp DESKTOP-1\\ana:(F)\r\n         DESKTOP-1\\otro:(Rc,S,RD)\r\n"), "2 entries");
});

test("Windows owner-only: a failure names its step and the system's code, never a path", () => {
  assert.equal(processFailure(Object.assign(new Error("Command failed: icacls C:\\Users\\ana\\x"), { code: 5 })), "exit 5");
  assert.equal(processFailure(Object.assign(new Error("spawn"), { code: "ENOENT" })), "ENOENT");
  assert.equal(processFailure(null), "error");
  const error = new OwnerOnlyError("grant", "exit 5");
  assert.equal(error.code, "owner-only grant: exit 5");
  assert.equal(error.step, "grant");
});

test("durable write: on Windows a rename another program holds for a moment is tried again", { skip: process.platform === "win32" || process.getuid?.() === 0 }, async (t) => {
  const dir = await folder(t);
  const from = path.join(dir, "a.tmp");
  const to = path.join(dir, "a.json");
  await writeFile(from, "{}");
  // A folder that cannot be written refuses the rename (EACCES), as a held file does on Windows.
  await chmod(dir, 0o500);
  try {
    await assert.rejects(renameRetryingOnWindows(from, to, "linux", [1]), { code: "EACCES" }, "never tried again elsewhere");
    await assert.rejects(renameRetryingOnWindows(from, to, "win32", [1, 1]), { code: "EACCES" }, "given up after the last try");
    const release = setTimeout(() => void chmod(dir, 0o700), 20);
    await renameRetryingOnWindows(from, to, "win32", [200]);
    clearTimeout(release);
  } finally {
    await chmod(dir, 0o700);
  }
  assert.equal(await readFile(to, "utf8"), "{}");
});

test("Windows owner-only: icacls leaves an empty file with one access entry, the current user's", { skip: process.platform !== "win32" }, async (t) => {
  const dir = await folder(t);
  const file = path.join(dir, "probe.json");
  await writeFile(file, "");
  await restrictToOwner(file);
  assertOwnerOnly(await describeAccess(file), "after icacls");
});

test("Windows owner-only: a durable save keeps the temporary file's access list", { skip: process.platform !== "win32" }, async (t) => {
  const dir = await folder(t);
  const file = path.join(dir, "probe.json");
  let afterPrepare = "";
  await writeFileDurably(file, "{}", {
    mode: 0o600,
    prepare: async (temporary) => {
      await restrictToOwner(temporary);
      afterPrepare = await describeAccess(temporary);
    },
  });
  const access = await describeAccess(file);
  assertOwnerOnly(afterPrepare, "temporary file, after icacls");
  assertOwnerOnly(access, "saved file, after the rename");
});

test("Windows owner-only: the saved file has one access entry, the current user's, nothing inherited", { skip: process.platform !== "win32" }, async (t) => {
  const dir = await folder(t);
  const file = path.join(dir, CREDENTIALS_FILE_NAME);
  const store = new CredentialsStore(file, { log: () => undefined });
  await store.hostId();
  assertOwnerOnly(await describeAccess(file), "first save");
  // A second save renames a new file over the first one, as every later save does.
  await store.update((c) => ({ ...c, claude: { apiKey: "sk-ant-test", savedAt: "2026-11-22T18:00:00.000Z" } }));
  assertOwnerOnly(await describeAccess(file), "second save, over the first file");
});

test("Windows owner-only: the access list is set under a folder whose name has spaces and accents, as a user name can", { skip: process.platform !== "win32" }, async (t) => {
  const dir = path.join(await folder(t), "Ana María Pérez", "AppData", "Roaming", "ABA Workbench");
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, CREDENTIALS_FILE_NAME);
  const store = new CredentialsStore(file, { log: () => undefined });
  await store.hostId();
  assertOwnerOnly(await describeAccess(file), "first save");
  // A second save renames a new file over the first one, as every later save does.
  await store.update((c) => ({ ...c, claude: { apiKey: "sk-ant-test", savedAt: "2026-11-22T18:00:00.000Z" } }));
  assertOwnerOnly(await describeAccess(file), "second save, over the first file");
});
