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

test("the dashboard remembers room passwords per room in localStorage and clears them when unchecked", () => {
  assert.match(rootDashboard, /id="chk-remember-password" checked/);
  assert.match(rootDashboard, /saveRoomPassword\(room, pw, chkRememberPassword\.checked, getStorage\(\)\)/);
  assert.match(rootDashboard, /clearSavedRoomPasswords\(storage\)/);

  const start = rootDashboard.indexOf("const ROOM_PASSWORDS_KEY = 'ninja_room_passwords';");
  const end = rootDashboard.indexOf("if (!inpRoom.value) inpRoom.value = loadSetting('ninja_room');");
  assert.ok(start !== -1 && end > start, "room password helper block must exist in dashboard.html");
  const helperCode = rootDashboard.slice(start, end);
  const helpers = new Function(
    `${helperCode}\nreturn { ROOM_PASSWORDS_KEY, REMEMBER_PASSWORD_KEY, readRoomPasswordMap, loadSavedRoomPassword, saveRoomPassword, clearSavedRoomPasswords };`,
  )() as {
    ROOM_PASSWORDS_KEY: string;
    REMEMBER_PASSWORD_KEY: string;
    readRoomPasswordMap: (storage: unknown) => Record<string, string | false>;
    loadSavedRoomPassword: (room: string, storage: unknown) => string | false;
    saveRoomPassword: (room: string, password: string, remember: boolean, storage: unknown) => void;
    clearSavedRoomPasswords: (storage: unknown) => void;
  };

  const store = new Map<string, string>([["ninja_password", "legacy-secret"]]);
  const mockStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => { store.set(k, String(v)); },
    removeItem: (k: string) => { store.delete(k); },
  };

  helpers.saveRoomPassword("room_alpha", "pw-alpha", true, mockStorage);
  helpers.saveRoomPassword("room_beta", "pw-beta", true, mockStorage);
  assert.equal(store.has("ninja_password"), false, "legacy single-key password is cleaned up");
  assert.equal(helpers.loadSavedRoomPassword("room_alpha", mockStorage), "pw-alpha");
  assert.equal(helpers.loadSavedRoomPassword("room_beta", mockStorage), "pw-beta");
  assert.equal(helpers.loadSavedRoomPassword("room_other", mockStorage), "");

  // A remembered open room is distinct from a room the user hasn't visited.
  helpers.saveRoomPassword("room_alpha", "", true, mockStorage);
  assert.equal(helpers.loadSavedRoomPassword("room_alpha", mockStorage), false);
  assert.equal(helpers.loadSavedRoomPassword("room_other", mockStorage), "");
  assert.equal(helpers.loadSavedRoomPassword("room_beta", mockStorage), "pw-beta");
  helpers.saveRoomPassword("room_alpha", "changed", true, mockStorage);
  assert.equal(helpers.loadSavedRoomPassword("room_alpha", mockStorage), "changed");
  helpers.saveRoomPassword("room_alpha", "false", true, mockStorage);
  assert.equal(helpers.loadSavedRoomPassword("room_alpha", mockStorage), false);

  // Unchecking Remember password removes all saved room passwords and records opt-out.
  helpers.saveRoomPassword("room_beta", "pw-beta", false, mockStorage);
  assert.equal(helpers.loadSavedRoomPassword("room_beta", mockStorage), "");
  assert.equal(helpers.loadSavedRoomPassword("room_alpha", mockStorage), "");
  assert.equal(store.get(helpers.REMEMBER_PASSWORD_KEY), "false");
  assert.equal(store.has(helpers.ROOM_PASSWORDS_KEY), false);

  // Corrupted storage JSON degrades safely to empty map.
  store.set(helpers.ROOM_PASSWORDS_KEY, "{not-valid-json");
  assert.deepEqual(helpers.readRoomPasswordMap(mockStorage), {});
  helpers.clearSavedRoomPasswords(mockStorage);
  assert.equal(store.has(helpers.ROOM_PASSWORDS_KEY), false);
});

test("the dashboard keeps saved name over default URL placeholder and avoids resetting auto-send on unchanged speech events", () => {
  assert.match(rootDashboard, /const savedName = loadSetting\('ninja_name'\)\.trim\(\)/);
  assert.match(rootDashboard, /urlName === 'You' \|\| urlName === 'Dashboard'/);
  assert.match(rootDashboard, /inpName\.addEventListener\('change'/);
  assert.match(rootDashboard, /combined !== lastHeardText \|\| finalizedNow/);
  assert.match(rootDashboard, /VOICE_FINAL_PAUSE_MS/);
});

test("the dashboard renders XSS-safe Markdown, assigns distinct per-peer colors, and supports offline cleanup + jump-to-bottom", () => {
  assert.match(rootDashboard, /id="btn-clear-offline"/);
  assert.match(rootDashboard, /id="btn-jump-bottom"/);
  assert.match(rootDashboard, /div\.dataset\.pcolor = String\(peerColorIndex\(peerColorKey\(/);
  assert.match(rootDashboard, /renderSafeMarkdown\(msg\.body\)/);

  const start = rootDashboard.indexOf("function escHtml(s)");
  const end = rootDashboard.indexOf("const isRecord =");
  assert.ok(start !== -1 && end > start, "markdown and peer-color helper block must exist in dashboard.html");
  const helperCode = rootDashboard.slice(start, end);
  const helpers = new Function(
    `${helperCode}\nreturn { escHtml, peerColorKey, peerColorIndex, renderSafeMarkdown };`,
  )() as {
    escHtml: (s: unknown) => string;
    peerColorKey: (senderId: unknown, senderName: unknown) => string;
    peerColorIndex: (key: unknown) => number;
    renderSafeMarkdown: (raw: unknown) => string;
  };

  // Operator dashboard tabs rotate random dashboard_xxxxxxxx IDs on reload but keep one color by name.
  assert.equal(helpers.peerColorKey("dashboard_1111aaaa", "Steve → ag_ai5090_main"), "Steve");
  assert.equal(helpers.peerColorKey("dashboard_2222bbbb", "Steve"), "Steve");
  assert.equal(helpers.peerColorKey("ag_ai5090_main", "Antigravity (AI-5090)"), "ag_ai5090_main");

  const fleetColors = [
    helpers.peerColorIndex(helpers.peerColorKey("ag_cloud_coordinator", "AG Cloud Coordinator")),
    helpers.peerColorIndex(helpers.peerColorKey("ag_ai5090_main", "Antigravity (AI-5090)")),
    helpers.peerColorIndex(helpers.peerColorKey("ag_steve_b70s_arcane", "Antigravity steve-b70s")),
    helpers.peerColorIndex(helpers.peerColorKey("ag_turind8_arcane", "TurinD8 Arcane")),
    helpers.peerColorIndex(helpers.peerColorKey("dashboard_885a143a", "Steve")),
  ];
  for (const idx of fleetColors) assert.ok(idx >= 0 && idx < 8);
  assert.equal(new Set(fleetColors).size, 5, "active fleet members should map to distinct color buckets");

  // Markdown formatting preserves snake_case & math and neutralizes HTML/XSS payloads.
  const formatted = helpers.renderSafeMarkdown(
    "**#743 (Studio P0):** Fix `ag_ai5090_main` & *fast* path at https://example.com/docs. Ping @ag_ai5090_main (2 * 3 = 6).",
  );
  assert.match(formatted, /<strong>#743 \(Studio P0\):<\/strong>/);
  assert.match(formatted, /<code>ag_ai5090_main<\/code>/);
  assert.match(formatted, /<em>fast<\/em>/);
  assert.match(formatted, /<a href="https:\/\/example\.com\/docs" target="_blank" rel="noopener noreferrer">https:\/\/example\.com\/docs<\/a>\./);
  assert.match(formatted, /<span class="mention">@ag_ai5090_main<\/span>/);
  assert.match(formatted, /\(2 \* 3 = 6\)\./);

  const fenced = helpers.renderSafeMarkdown("Example:\n```js\nconst x = '<script>**nope**</script>';\n```");
  assert.match(fenced, /<pre class="md-pre"><code>const x = &#39;&lt;script&gt;\*\*nope\*\*&lt;\/script&gt;&#39;;<\/code><\/pre>/);

  const xss = helpers.renderSafeMarkdown(
    `<script>alert(1)</script><img src=x onerror=alert(1)>[click](javascript:alert(1))\u0000B0\u0000`,
  );
  assert.doesNotMatch(xss, /<script|<img|<a\b/i);
  assert.match(xss, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(xss, /\[click\]\(javascript:alert\(1\)\)/);
});

test("the dashboard supports All/Chat/Direct message filtering, search, unread title badge, and code block Copy", () => {
  assert.match(rootDashboard, /id="feed-toolbar"/);
  assert.match(rootDashboard, /id="inp-filter"/);
  assert.match(rootDashboard, /className = 'code-copy-btn'/);
  assert.match(rootDashboard, /function updateDocumentTitle\(\)/);
  assert.match(rootDashboard, /addEventListener\('visibilitychange'/);

  const start = rootDashboard.indexOf("function messageMatchesFilter(");
  const end = rootDashboard.indexOf("const isRecord =");
  assert.ok(start !== -1 && end > start, "messageMatchesFilter helper must exist in dashboard.html");
  const helperCode = rootDashboard.slice(start, end);
  const helpers = new Function(
    `${helperCode}\nreturn { messageMatchesFilter };`,
  )() as {
    messageMatchesFilter: (msg: unknown, mode: string, query: string, ownName: string, ownStreamId: string) => boolean;
  };

  const roomChat = { type: "chat", sender: "AI-5090", body: "Wave C pushed!", direct: false };
  const mentionChat = { type: "chat", sender: "AI-5090", body: "Hey @Steve check this", direct: false };
  const dmChat = { type: "chat", sender: "AI-5090", body: "Private update", direct: true };
  const statusEvent = { type: "event", sender: "AI-5090", body: "status: busy" };
  const attachment = { ...dmChat, attachments: [{ name: "Screenshot.png" }] };
  const download = { ...statusEvent, downloadUrl: "blob:local", download: { name: "Report.pdf" } };

  assert.equal(helpers.messageMatchesFilter(roomChat, "files", "", "Steve", "dashboard_1"), false);
  assert.equal(helpers.messageMatchesFilter(attachment, "files", "screen", "Steve", "dashboard_1"), true);
  assert.equal(helpers.messageMatchesFilter(attachment, "direct", ".png", "Steve", "dashboard_1"), true);
  assert.equal(helpers.messageMatchesFilter(download, "files", "report", "Steve", "dashboard_1"), true);
  assert.equal(helpers.messageMatchesFilter(download, "files", "missing", "Steve", "dashboard_1"), false);
  assert.equal(helpers.messageMatchesFilter(statusEvent, "all", "", "Steve", "dashboard_1"), true);
  assert.equal(helpers.messageMatchesFilter(statusEvent, "chat", "", "Steve", "dashboard_1"), false);
  assert.equal(helpers.messageMatchesFilter(roomChat, "chat", "", "Steve", "dashboard_1"), true);
  assert.equal(helpers.messageMatchesFilter(roomChat, "direct", "", "Steve", "dashboard_1"), false);
  assert.equal(helpers.messageMatchesFilter(mentionChat, "direct", "", "Steve", "dashboard_1"), true);
  assert.equal(helpers.messageMatchesFilter(dmChat, "direct", "", "Steve", "dashboard_1"), true);
  assert.equal(helpers.messageMatchesFilter(roomChat, "all", "wave c", "Steve", "dashboard_1"), true);
  assert.equal(helpers.messageMatchesFilter(roomChat, "all", "missing", "Steve", "dashboard_1"), false);
});

test("the dashboard supports multi-line Shift+Enter chat composition and opt-in desktop Alerts", () => {
  assert.match(rootDashboard, /<textarea id="chat-input" rows="1"/);
  assert.match(rootDashboard, /e\.key === 'Enter' && !e\.shiftKey && !e\.isComposing/);
  assert.match(rootDashboard, /function resizeChatInput\(\)/);
  assert.match(rootDashboard, /id="btn-notify"/);
  assert.match(rootDashboard, /function maybeSendDesktopNotification\(senderName, bodyText\)/);
  assert.match(rootDashboard, /Notification\.requestPermission\(\)/);
});

test("the dashboard asks before joining an unknown room and keeps passwords out of links and prompts", () => {
  assert.match(rootDashboard, /id="pw-modal"/);
  assert.match(rootDashboard, /id="btn-copy-link"/);
  assert.match(rootDashboard, /id="btn-copy-prompt"/);
  assert.match(rootDashboard, /btnModalNoPw\.hidden = required/);
  assert.match(rootDashboard, /if \(!room \|\| isRoomPlaceholder\(room\)\)/);

  const start = rootDashboard.indexOf("function parseUrlPasswordParams(searchParams)");
  const end = rootDashboard.indexOf("const params = new URLSearchParams(window.location.search);");
  assert.ok(start !== -1 && end > start, "URL password and share helpers must exist in dashboard.html");
  const helperCode = rootDashboard.slice(start, end);
  const helpers = new Function(
    `${helperCode}\nreturn { parseUrlPasswordParams, isRoomPlaceholder, buildRoomShareUrl, buildAgentJoinPrompt };`,
  )() as {
    isRoomPlaceholder: (room: string) => boolean;
    parseUrlPasswordParams: (p: URLSearchParams) => { promptPassword: boolean; explicitPassword: string; noPassword: boolean };
    buildRoomShareUrl: (base: string, room: string, hasPassword: boolean) => string;
    buildAgentJoinPrompt: (room: string, hasPassword: boolean) => string;
  };

  for (const query of ["room=r&pswd=true", "room=r&pswd=1", "room=r&pswd", "room=r&password=true", "room=r&password=1", "room=r&password"]) {
    const parsed = helpers.parseUrlPasswordParams(new URLSearchParams(query));
    assert.deepEqual(parsed, { promptPassword: true, explicitPassword: "", noPassword: false }, query);
  }
  assert.deepEqual(
    helpers.parseUrlPasswordParams(new URLSearchParams("room=r&password=false")),
    { promptPassword: false, explicitPassword: "", noPassword: true },
  );
  assert.deepEqual(
    helpers.parseUrlPasswordParams(new URLSearchParams("room=r&pswd=0")),
    { promptPassword: false, explicitPassword: "", noPassword: true },
  );
  assert.deepEqual(
    helpers.parseUrlPasswordParams(new URLSearchParams("room=r")),
    { promptPassword: false, explicitPassword: "", noPassword: false },
  );

  assert.equal(helpers.isRoomPlaceholder(" <NINJA_ROOM> "), true);
  assert.equal(helpers.isRoomPlaceholder(new URLSearchParams("room=%3CNINJA_ROOM%3E").get("room")!), true);
  assert.equal(helpers.isRoomPlaceholder("my_ninja_room"), false);

  const protectedLink = helpers.buildRoomShareUrl("https://ninjap2p.com/dashboard.html?room=old&password=leak", "ag_fleet_123", true);
  assert.equal(protectedLink, "https://ninjap2p.com/dashboard.html?room=ag_fleet_123&pswd=true");
  const openLink = helpers.buildRoomShareUrl("https://ninjap2p.com/dashboard.html", "ag_fleet_123", false);
  assert.equal(openLink, "https://ninjap2p.com/dashboard.html?room=ag_fleet_123");

  const joinPrompt = helpers.buildAgentJoinPrompt("ag_fleet_123", true);
  assert.match(joinPrompt, /ag_fleet_123/);
  assert.match(joinPrompt, /<ROOM_PASSWORD>/);
  assert.match(joinPrompt, /--env-file/);
  const freshPrompt = helpers.buildAgentJoinPrompt("", true);
  assert.match(freshPrompt, /dashboard\.html\?room=/);
  assert.doesNotMatch(freshPrompt, /pswd=|<NINJA_ROOM>/);
});



