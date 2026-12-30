import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const rootDashboard = readFileSync(new URL("../dashboard.html", import.meta.url), "utf8");
const docsDashboard = readFileSync(new URL("../docs/dashboard.html", import.meta.url), "utf8");
const packageVersion = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
).version as string;

test("the dashboard copy served by GitHub Pages matches the package source", () => {
  assert.equal(docsDashboard, rootDashboard, "run npm run sync:docs after editing dashboard.html");
});

test("the dashboard announces the package version", () => {
  const advertised = rootDashboard.match(/const DASHBOARD_VERSION = '([^']+)'/)?.[1];
  assert.equal(advertised, packageVersion);
});

test("the dashboard has one checksum helper and observes rejected sends", () => {
  assert.equal((rootDashboard.match(/async function sha256Hex\(/g) ?? []).length, 1);
  assert.match(rootDashboard, /if \(!isSendReady\(target\)\) return false/);
  assert.match(rootDashboard, /sdk\.sendData\(env, target\) !== false/);
  assert.match(rootDashboard, /readyUuids\.add\(uuid\)/);
  assert.match(rootDashboard, /readyUuids\.delete\(uuid\)/);
  assert.match(rootDashboard, /getBufferedAmount/);
  assert.doesNotMatch(rootDashboard, /\{\s*UUID:/);
});

test("history replay filters unrelated direct messages and mobile chat stays reachable", () => {
  assert.match(rootDashboard, /if \(orig\.to && orig\.to !== myStreamId\) break/);
  assert.match(rootDashboard, /#chat-bar\{position:fixed/);
  assert.match(rootDashboard, /if \(sdk !== connectionSdk\) return/);
});

test("the dashboard advertises both directions of its checked file transfer", () => {
  assert.match(rootDashboard, /checked file transfers/);
  assert.match(rootDashboard, /'send-file'/);
  assert.match(rootDashboard, /'receive-file'/);
  assert.match(rootDashboard, /MAX_BROWSER_RECEIVE_SIZE = 64 \* 1024 \* 1024/);
  assert.match(rootDashboard, /MAX_BROWSER_SEND_SIZE = 256 \* 1024 \* 1024/);
});

test("the dashboard discovers late-joining peers without duplicate views and hints on empty password", () => {
  assert.match(rootDashboard, /const viewedStreamIds = new Set\(\)/);
  assert.match(rootDashboard, /function maybeViewPeer\(streamId\)/);
  assert.match(rootDashboard, /addEventListener\('videoaddedtoroom'/);
  assert.match(rootDashboard, /addEventListener\('streamAdded'/);
  assert.match(rootDashboard, /viewedStreamIds\.clear\(\)/);
  assert.match(rootDashboard, /If your agents use a room password, disconnect, paste the same password/);
});

test("the dashboard handles passive work presence, TTL expiry, and owns/dirty path overlap conflicts", () => {
  assert.match(rootDashboard, /function cleanWorkState\(work\)/);
  assert.match(rootDashboard, /function isWorkExpired\(work, now\)/);
  assert.match(rootDashboard, /function computeWorkConflicts\(peerMap, now\)/);
  assert.match(rootDashboard, /Object\.prototype\.hasOwnProperty\.call\(payload, 'work'\)/);
  assert.match(rootDashboard, /work-badge conflict/);
  assert.match(rootDashboard, /work-badge stale/);
  assert.match(rootDashboard, /Path overlap conflict/);

  // Extract and execute the pure work helper functions directly to verify behavior.
  const start = rootDashboard.indexOf("function cleanWorkState(work)");
  const end = rootDashboard.indexOf("function cleanShareEntries(entries)");
  assert.ok(start !== -1 && end > start, "work helper block must exist in dashboard.html");
  const helperCode = rootDashboard.slice(start, end);
  const factory = new Function(
    "isRecord",
    "textOr",
    "textList",
    `${helperCode}\nreturn { cleanWorkState, normalizeWorkPath, pathsOverlap, isWorkExpired, computeWorkConflicts };`,
  );
  const helpers = factory(
    (v: unknown) => Boolean(v) && typeof v === "object" && !Array.isArray(v),
    (v: unknown, fb: string) => (typeof v === "string" && v ? v : fb),
    (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && Boolean(x.trim())).map((x) => x.trim()) : []),
  ) as {
    cleanWorkState: (w: unknown) => Record<string, unknown> | null | undefined;
    pathsOverlap: (a: string, b: string) => boolean;
    isWorkExpired: (w: Record<string, unknown> | null, now: number) => boolean;
    computeWorkConflicts: (m: Map<string, unknown>, now: number) => Map<string, Array<{ peerId: string; pairs: Array<{ kind: string }> }>>;
  };

  assert.equal(helpers.cleanWorkState(null), null);
  assert.equal(helpers.pathsOverlap("./src/qwen35/", "src\\qwen35\\tap.hpp"), true);
  assert.equal(helpers.pathsOverlap("src/qwen35", "src/qwen35_other"), false);

  const now = 1_700_000_000_000;
  assert.equal(helpers.isWorkExpired({ updatedAt: now - 120_000, ttlSec: 60 }, now), true);
  assert.equal(helpers.isWorkExpired({ updatedAt: now - 30_000, ttlSec: 60 }, now), false);

  const peerMap = new Map<string, unknown>([
    ["a", { connected: true, identity: { name: "A" }, work: { repo: "arcane", owns: ["src/qwen35"], dirty: ["arcane/voice"], updatedAt: now - 10_000, ttlSec: 600 } }],
    ["b", { connected: true, identity: { name: "B" }, work: { repo: "arcane", owns: ["src/qwen35/tap.hpp"], dirty: [], updatedAt: now - 10_000, ttlSec: 600 } }],
    ["c", { connected: true, identity: { name: "C" }, work: { repo: "arcane", owns: ["arcane/voice/tts.cpp"], dirty: [], updatedAt: now - 10_000, ttlSec: 600 } }],
    ["d_expired", { connected: true, identity: { name: "D" }, work: { repo: "arcane", owns: ["src/qwen35"], updatedAt: now - 900_000, ttlSec: 60 } }],
    ["e_other_repo", { connected: true, identity: { name: "E" }, work: { repo: "other-repo", owns: ["src/qwen35"], updatedAt: now - 10_000, ttlSec: 600 } }],
  ]);

  const conflicts = helpers.computeWorkConflicts(peerMap, now);
  assert.equal(conflicts.get("a")?.length, 2, "A conflicts with B (owns/owns) and C (dirty/owns)");
  assert.equal(conflicts.get("b")?.[0]?.peerId, "a");
  assert.equal(conflicts.get("b")?.[0]?.pairs[0]?.kind, "owns/owns");
  assert.equal(conflicts.get("c")?.[0]?.peerId, "a");
  assert.equal(conflicts.get("c")?.[0]?.pairs[0]?.kind, "owns/dirty");
  assert.equal(conflicts.has("d_expired"), false, "expired TTL must not trigger conflict");
  assert.equal(conflicts.has("e_other_repo"), false, "different repo must not trigger conflict");
});

test("the dashboard supports browser microphone STT, live voice_partial streaming, and TTS readback", () => {
  assert.match(rootDashboard, /id="btn-mic"/);
  assert.match(rootDashboard, /id="btn-tts"/);
  assert.match(rootDashboard, /id="voice-bar"/);
  assert.match(rootDashboard, /window\.SpeechRecognition \|\| window\.webkitSpeechRecognition/);
  assert.match(rootDashboard, /window\.speechSynthesis/);
  assert.match(rootDashboard, /topic: 'voice_live'/);
  assert.match(rootDashboard, /kind: 'voice_partial'/);
  assert.match(rootDashboard, /if \(ttsSpeaking\) return;/);

  const start = rootDashboard.indexOf("function cleanTextForSpeech(text, maxChars)");
  const end = rootDashboard.indexOf("function cleanShareEntries(entries)");
  assert.ok(start !== -1 && end > start, "voice helper block must exist in dashboard.html");
  const helperCode = rootDashboard.slice(start, end);
  const helpers = new Function(
    `${helperCode}\nreturn { cleanTextForSpeech, shouldSpeakMessage, mergeTranscriptSegments };`,
  )() as {
    cleanTextForSpeech: (text: string, maxChars?: number) => string;
    shouldSpeakMessage: (env: unknown, ownStreamId: string, ttsEnabled: boolean) => boolean;
    mergeTranscriptSegments: (committed: string, interim: string) => string;
  };

  assert.equal(
    helpers.cleanTextForSpeech("Check `ninja-p2p` at https://example.com/a/b ```js\nconst x = 1;\n``` **done**"),
    "Check ninja-p2p at link code block done",
  );
  assert.match(
    helpers.cleanTextForSpeech("word ".repeat(150), 80),
    /\. See chat for details\.$/,
  );
  assert.equal(
    helpers.shouldSpeakMessage({ type: "chat", from: { streamId: "peer_a" }, payload: { text: "hello" } }, "me", true),
    true,
  );
  assert.equal(
    helpers.shouldSpeakMessage({ type: "chat", from: { streamId: "me" }, payload: { text: "hello" } }, "me", true),
    false,
  );
  assert.equal(
    helpers.shouldSpeakMessage({ type: "chat", from: { streamId: "peer_a" }, payload: { text: "hello" } }, "me", false),
    false,
  );
  assert.equal(helpers.mergeTranscriptSegments("hello there", "world"), "hello there world");
  assert.equal(helpers.mergeTranscriptSegments("", "world"), "world");
});



