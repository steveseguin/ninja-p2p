import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readdirSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import test from "node:test";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { callMailbox } from "../src/mailbox.js";

import {
  getInboxSummary,
  listQueuedAgentActions,
  queueAgentAction,
  prepareQueuedAgentEnvelope,
  writePeersSnapshot,
  readPeersSnapshot,
  storeInboxMessage,
  takeInboxMessages,
  writeAgentSession,
  readAgentSession,
} from "../src/agent-state.js";
import { createEnvelope, parseEnvelope, type PeerIdentity } from "../src/protocol.js";
import { HANDOFF_TTL_MS, listHandoffInbox, storeHandoff } from "../src/handoff.js";

const identity: PeerIdentity = {
  streamId: "worker_bot",
  role: "agent",
  name: "Worker",
  instanceId: "abcd1234",
};

test("reading a session leaves folders that are not sidecars untouched", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "ninja-p2p-session-"));
  try {
    const workers = path.join(root, "workers");
    mkdirSync(workers);
    assert.equal(readAgentSession(workers), null);
    assert.deepEqual(readdirSync(workers), []);
    assert.equal(readAgentSession(path.join(root, "missing")), null);
    assert.deepEqual(readdirSync(root), ["workers"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("cached outbox envelopes must match the action recipient, type, and identity", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ninja-outbox-envelope-"));
  try {
    const valid = queueAgentAction(dir, { kind: "command", target: "worker", command: "status" });
    const validPath = listQueuedAgentActions(dir)[0].path;
    const envelope = prepareQueuedAgentEnvelope(validPath, valid, identity)!;
    for (const [index, change] of [{ to: "different-peer" }, { type: "chat" }, { id: "different-message" }].entries()) {
      writeFileSync(path.join(dir, "outbox", `inconsistent-${index}.json`), JSON.stringify({
        ...valid, envelope: { ...envelope, ...change },
      }));
    }
    assert.deepEqual(listQueuedAgentActions(dir).map(item => item.path), [validPath]);
    assert.equal(readdirSync(path.join(dir, "outbox")).length, 4, "inconsistent work remains available for inspection");
    // Persisted sender identity survives a restart; only action/envelope agreement matters.
    assert.deepEqual(prepareQueuedAgentEnvelope(validPath, { ...valid, envelope }, { ...identity, instanceId: "restarted" }), envelope);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a malformed peer snapshot does not prevent inbox and outbox summaries", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ninja-peers-invalid-"));
  try {
    storeInboxMessage(dir, createEnvelope(identity, "chat", { text: "waiting" }));
    queueAgentAction(dir, { kind: "dm", target: "peer", text: "queued" });
    for (const snapshot of [{ peers: [] }, "invalid", 42, true]) {
      writePeersSnapshot(dir, snapshot);
      const summary = getInboxSummary(dir);
      assert.equal(summary.pending, 1);
      assert.equal(summary.queued, 1);
      assert.equal(summary.peersKnown, 0);
      assert.deepEqual(summary.peers, []);
      assert.deepEqual(readPeersSnapshot(dir), snapshot, "reading must not rewrite the damaged snapshot");
    }
    writePeersSnapshot(dir, [null, { streamId: "peer", connected: true }]);
    assert.equal(getInboxSummary(dir).peersConnected, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("malformed saved inbox records do not block valid mail or get consumed", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ninja-inbox-invalid-"));
  try {
    const valid = createEnvelope(identity, "chat", { text: "valid mail" });
    storeInboxMessage(dir, valid);
    const inbox = path.join(dir, "inbox");
    const malformed = [{}, [], 42, { envelope: {} }, { envelope: { ...valid, from: null } }];
    malformed.forEach((item, index) => writeFileSync(path.join(inbox, `invalid-${index}.json`), JSON.stringify(item)));
    assert.equal(getInboxSummary(dir).pending, 1);
    assert.deepEqual(takeInboxMessages(dir, 20).map(item => item.envelope.id), [valid.id]);
    assert.equal(getInboxSummary(dir).pending, 0);
    assert.equal(readdirSync(inbox).length, malformed.length);
    assert.equal(readdirSync(path.join(dir, "archive")).length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("invalid inbox counts cannot archive an unintended batch of messages", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ninja-inbox-count-"));
  try {
    for (const ts of [1, 2, 3]) storeInboxMessage(dir, { ...createEnvelope(identity, "chat", "mail"), ts });
    for (const count of [-1, -20, NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      for (const peek of [false, true]) {
        assert.throws(() => takeInboxMessages(dir, count, peek), /count/);
        assert.equal(getInboxSummary(dir).pending, 3);
        assert.equal(readdirSync(path.join(dir, "archive")).length, 0);
      }
    }
    assert.deepEqual(takeInboxMessages(dir, 0), []);
    assert.equal(takeInboxMessages(dir, 2).length, 2);
    assert.equal(getInboxSummary(dir).pending, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("valid legacy inbox filenames remain readable", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ninja-inbox-legacy-"));
  try {
    const envelope = createEnvelope(identity, "chat", { text: "old mail" });
    mkdirSync(path.join(dir, "inbox"), { recursive: true });
    writeFileSync(path.join(dir, "inbox", "legacy-message-id.json"), JSON.stringify({ envelope, receivedAt: 123 }));
    const [item] = takeInboxMessages(dir, 1);
    assert.deepEqual(item.envelope, envelope);
    assert.equal(item.receivedAt, 123);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("concurrent inbox readers only return messages they successfully claim", (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ninja-inbox-read-"));
  const rename = fs.renameSync;
  try {
    const messages = [1, 2, 3].map(ts => ({ ...createEnvelope(identity, "chat", { text: `mail ${ts}` }), ts }));
    for (const message of messages) storeInboxMessage(dir, message);
    let raced = false;
    t.mock.method(fs, "renameSync", (...args: Parameters<typeof fs.renameSync>) => {
      if (!raced) {
        raced = true;
        rename(...args); // Another reader claims this record after our listing.
      }
      return rename(...args);
    });
    syncBuiltinESMExports();
    const taken = takeInboxMessages(dir, 1);
    assert.deepEqual(taken.map(item => item.envelope.id), [messages[1].id]);
    assert.deepEqual(takeInboxMessages(dir, 10, true).map(item => item.envelope.id), [messages[2].id]);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("inbox reads preserve mail when archiving is denied, and zero reads claim nothing", (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ninja-inbox-read-"));
  try {
    storeInboxMessage(dir, createEnvelope(identity, "chat", { text: "keep me" }));
    const failure = Object.assign(new Error("archive denied"), { code: "EACCES" });
    t.mock.method(fs, "renameSync", () => { throw failure; });
    syncBuiltinESMExports();
    assert.deepEqual(takeInboxMessages(dir, 0), []);
    assert.throws(() => takeInboxMessages(dir, 1), error => error === failure);
    assert.equal(takeInboxMessages(dir, 1, true).length, 1);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("atomic state replacement retries a temporary Windows sharing violation", { skip: process.platform !== "win32" }, (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ninja-state-lock-"));
  const rename = fs.renameSync;
  try {
    writePeersSnapshot(dir, ["old"]);
    let attempts = 0;
    t.mock.method(fs, "renameSync", (...args: Parameters<typeof fs.renameSync>) => {
      if (++attempts < 3) throw Object.assign(new Error("sharing violation"), { code: "EPERM" });
      return rename(...args);
    });
    syncBuiltinESMExports();
    writePeersSnapshot(dir, ["new"]);
    assert.equal(attempts, 3);
    assert.deepEqual(readPeersSnapshot(dir), ["new"]);
    assert.equal(readdirSync(dir).some(name => name.endsWith(".tmp")), false);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("failed atomic replacement preserves old state and removes its temporary file", (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ninja-state-lock-"));
  try {
    writePeersSnapshot(dir, ["old"]);
    const failure = Object.assign(new Error("permission denied"), { code: "EPERM" });
    let attempts = 0;
    t.mock.method(fs, "renameSync", () => { attempts++; throw failure; });
    syncBuiltinESMExports();
    assert.throws(() => writePeersSnapshot(dir, ["new"]), error => error === failure);
    assert.ok(attempts <= 6, "retry must be bounded");
    assert.deepEqual(readPeersSnapshot(dir), ["old"]);
    assert.equal(readdirSync(dir).some(name => name.endsWith(".tmp")), false);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("inbox filenames isolate peer-controlled IDs and sender collisions", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ninja-p2p-state-"));
  try {
    for (const id of ["../escape", "..\\escape", "name:stream", "normal-id"]) {
      const message = createEnvelope(identity, "chat", { text: "hello" });
      message.id = id;
      assert.ok(parseEnvelope(message), "IDs are opaque protocol strings");
      const stored = storeInboxMessage(dir, message);
      assert.equal(path.dirname(stored.path), path.join(dir, "inbox"));
      assert.match(path.basename(stored.path), /^[A-Za-z0-9_.-]+$/);
      storeInboxMessage(dir, message);
      storeInboxMessage(dir, { ...message, from: { ...identity, streamId: "another" } });
    }
    assert.equal(readdirSync(path.join(dir, "inbox")).length, 8);
    assert.equal(takeInboxMessages(dir, 20, true).length, 8);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("handoff storage rejects invalid, expired, conflicting, and damaged records without losing pending work", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ninja-handoff-storage-"));
  try {
    const now = Date.now();
    const message = { ...createEnvelope(identity, "handoff", { request: "Review", expiresAt: now + HANDOFF_TTL_MS }, { to: "reviewer" }), ts: now };
    const invalid = [
      { ...message, to: null }, { ...message, topic: "broadcast" },
      { ...message, payload: { request: "", expiresAt: now + 1000 } },
      { ...message, payload: { request: "Review", expiresAt: now } },
      { ...message, payload: { request: "Review", expiresAt: now + HANDOFF_TTL_MS + 1 } },
      { ...message, ts: now + 60_001, payload: { request: "Review", expiresAt: now + 61_001 } },
    ];
    for (const item of invalid) assert.equal(storeHandoff(dir, item, now), "rejected");
    assert.deepEqual(listHandoffInbox(dir), []);
    assert.equal(storeHandoff(dir, message, now), "new");
    writeFileSync(path.join(dir, "handoffs", "mismatched-name.json"), JSON.stringify({ envelope: message, receivedAt: now }));
    assert.equal(listHandoffInbox(dir).length, 1, "inconsistent record filenames must not block consumption");
    assert.equal(storeHandoff(dir, { ...message, payload: { request: "Different work", expiresAt: now + HANDOFF_TTL_MS } }, now), "rejected");
    assert.equal(storeHandoff(dir, message, now + HANDOFF_TTL_MS + 1), "duplicate", "late delivery can still confirm an already stored request");
    assert.equal(takeInboxMessages(dir, 0).length, 0);
    assert.equal(takeInboxMessages(dir, 10, true).length, 1);
    assert.equal(takeInboxMessages(dir, 10).length, 1);
    assert.equal(storeHandoff(dir, message, now), "duplicate");
    assert.equal(takeInboxMessages(dir, 10).length, 0);
    const file = readdirSync(path.join(dir, "handoffs")).find(name => /^[a-f0-9]{64}\.json$/.test(name))!;
    writeFileSync(path.join(dir, "handoffs", file), "broken JSON");
    assert.throws(() => storeHandoff(dir, message, now), /invalid stored handoff/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("handoff IDs stay inside state and distinguish sender instances and identical text", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ninja-handoff-ids-"));
  try {
    const message = createEnvelope(identity, "handoff", { request: "same text", expiresAt: Date.now() + 60_000 }, { to: "reviewer" });
    const messages = [
      { ...message, id: "../escape" }, { ...message, id: "..\\escape" },
      { ...message, id: "../escape", from: { ...identity, instanceId: "another-instance" } },
      { ...message, id: "../escape", from: { ...identity, streamId: "another-peer" } },
    ];
    for (const item of messages) assert.equal(storeHandoff(dir, item), "new");
    const stored = listHandoffInbox(dir);
    assert.equal(stored.length, messages.length);
    for (const item of stored) assert.equal(path.dirname(item.path), path.join(dir, "handoffs"));
    assert.equal(takeInboxMessages(dir, 10).length, messages.length);
    for (const item of messages) assert.equal(storeHandoff(dir, item), "duplicate");
    assert.deepEqual(listHandoffInbox(dir), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("queueAgentAction writes sortable outbox files", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ninja-p2p-state-"));
  try {
    queueAgentAction(dir, { kind: "chat", text: "hello" });
    queueAgentAction(dir, { kind: "dm", target: "human", text: "ping" });
    queueAgentAction(dir, { kind: "response", target: "planner", requestId: "req_123", result: { ok: true } });
    queueAgentAction(dir, { kind: "send_file", target: "worker", filePath: "C:\\temp\\notes.txt", transferKind: "file" });
    queueAgentAction(dir, { kind: "event", topic: "events", eventKind: "task_done", data: { ticket: 1 } });
    const queued = listQueuedAgentActions(dir);
    assert.equal(queued.length, 5);
    assert.equal(queued[0].action.kind, "chat");
    assert.equal(queued[1].action.kind, "dm");
    assert.equal(queued[2].action.kind, "response");
    assert.equal(queued[3].action.kind, "send_file");
    assert.equal(queued[4].action.kind, "event");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("storeInboxMessage and takeInboxMessages round-trip envelopes", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ninja-p2p-state-"));
  try {
    const message = createEnvelope(identity, "chat", { text: "hello" });
    storeInboxMessage(dir, message);
    const read = takeInboxMessages(dir, 10, false);
    assert.equal(read.length, 1);
    assert.deepEqual(read[0].envelope, message);
    assert.equal(takeInboxMessages(dir, 10, true).length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("existing inbox filenames remain readable and can be archived", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ninja-p2p-state-"));
  try {
    const message = createEnvelope(identity, "chat", { text: "existing mail" });
    mkdirSync(path.join(dir, "inbox"));
    writeFileSync(path.join(dir, "inbox", `${message.ts}_${message.id}.json`),
      JSON.stringify({ envelope: message, receivedAt: Date.now() }));
    const items = takeInboxMessages(dir);
    assert.equal(items.length, 1);
    assert.deepEqual(items[0].envelope, message);
    assert.equal(path.dirname(items[0].path), path.join(dir, "archive"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("getInboxSummary reports senders and stale sessions", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ninja-p2p-state-"));
  try {
    writeAgentSession(dir, {
      room: "demo",
      streamId: "codex",
      name: "Codex",
      role: "agent",
      stateDir: dir,
      pid: process.pid,
      connected: true,
      skills: ["cli", "command"],
      topics: ["events"],
      agentProfile: {
        runtime: "codex-cli",
        asks: [{ name: "review", description: "Review a patch" }],
      },
      sharedFolders: [],
      startedAt: Date.now() - 1_000,
      updatedAt: Date.now(),
    });
    writePeersSnapshot(dir, [
      {
        streamId: "worker",
        name: "Worker",
        role: "agent",
        connected: true,
        status: "idle",
        statusDetail: "",
        agentProfile: {
          summary: "Implements small patches",
          can: ["edit", "tests"],
          asks: [{ name: "implement", description: "Implement a scoped change" }],
          shares: [{ name: "docs" }],
        },
      },
      { streamId: "human", connected: false },
    ]);

    storeInboxMessage(dir, createEnvelope(identity, "chat", { text: "hello" }));
    storeInboxMessage(dir, createEnvelope(identity, "command", { command: "status" }));
    storeInboxMessage(dir, createEnvelope(identity, "event", { kind: "peer_discovered" }));

    const summary = getInboxSummary(dir);
    assert.equal(summary.connected, true);
    assert.equal(summary.pending, 3);
    assert.equal(summary.peersKnown, 2);
    assert.equal(summary.peersConnected, 1);
    assert.equal(summary.senders[0]?.streamId, "worker_bot");
    assert.equal(summary.senders[0]?.count, 3);
    assert.deepEqual(summary.types, [
      { type: "chat", count: 1 },
      { type: "command", count: 1 },
      { type: "event", count: 1 },
    ]);
    assert.deepEqual(summary.commands, [{ name: "status", count: 1 }]);
    assert.deepEqual(summary.events, [{ kind: "peer_discovered", count: 1 }]);
    assert.deepEqual(summary.peers, [
      {
        streamId: "worker",
        name: "Worker",
        role: "agent",
        connected: true,
        status: "idle",
        statusDetail: "",
        summary: "Implements small patches",
        can: ["edit", "tests"],
        asks: [{ name: "implement", description: "Implement a scoped change" }],
        shares: [{ name: "docs" }],
      },
      {
        streamId: "human",
        name: "human",
        role: "unknown",
        connected: false,
        status: "unknown",
        statusDetail: "",
        summary: null,
        can: [],
        asks: [],
        shares: [],
      },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("takeInboxMessages with excludeNotices respects zero count without archiving notices", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ninja-p2p-notices-"));
  try {
    const notice1 = { ...createEnvelope(identity, "event", { kind: "peer_discovered" }), ts: 1 };
    const chat1 = { ...createEnvelope(identity, "chat", { text: "first" }), ts: 2 };
    const notice2 = { ...createEnvelope(identity, "event", { kind: "peer_updated" }), ts: 3 };
    for (const msg of [notice1, chat1, notice2]) storeInboxMessage(dir, msg);

    assert.deepEqual(takeInboxMessages(dir, 0, false, { excludeNotices: true }), []);
    assert.equal(readdirSync(path.join(dir, "inbox")).length, 3, "zero read must not archive notices");
    assert.equal(readdirSync(path.join(dir, "archive")).length, 0);

    const first = takeInboxMessages(dir, 1, false, { excludeNotices: true });
    assert.deepEqual(first.map((item) => item.envelope.id), [chat1.id]);
    assert.equal(readdirSync(path.join(dir, "inbox")).length, 0, "positive count read still archives skipped notices");
    assert.equal(readdirSync(path.join(dir, "archive")).length, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("callMailbox preserves response-too-large errors instead of suggesting retry", async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end("x".repeat(2 * 1024 * 1024 + 64));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  try {
    await assert.rejects(
      callMailbox({ url: `http://127.0.0.1:${address.port}`, token: "a".repeat(43) }, "get_mailbox", {}),
      /Mailbox response too large/,
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("HttpRelayTransport re-announce clears prior heartbeat and relay close clears long-poll waiters", async () => {
  const requireHere = createRequire(import.meta.url);
  const { HttpRelayTransport } = requireHere("../runtime/http-relay.cjs");
  const { startRelayServer } = requireHere("../runtime/relay-server.cjs");
  const token = "t".repeat(32);
  const key = "b".repeat(64);
  const relay = await startRelayServer({ port: 0, token });
  const transport = new HttpRelayTransport({
    room: "announce_guard_room",
    relayUrl: `http://127.0.0.1:${relay.port}`,
    relayToken: token,
    relayKey: key,
  });
  transport.on("error", () => {});
  try {
    await transport.connect();
    await transport.announce({ streamID: "peer_1" });
    const firstHb = transport.heartbeat;
    assert.ok(firstHb);
    await transport.announce({ streamID: "peer_1" });
    const secondHb = transport.heartbeat;
    assert.notEqual(firstHb, secondHb);
    assert.equal(firstHb._destroyed, true, "re-announce must clear previous heartbeat timer");
    assert.equal(transport.reading, true);

    const room = "a".repeat(64);
    const init = await fetch(`http://127.0.0.1:${relay.port}/v1/rooms/${room}/events`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const { cursor } = (await init.json()) as { cursor: string };
    const poll = fetch(
      `http://127.0.0.1:${relay.port}/v1/rooms/${room}/events?after=${encodeURIComponent(cursor)}&wait_ms=25000`,
      { headers: { authorization: `Bearer ${token}` } },
    ).catch(() => "closed");
    await new Promise((resolve) => setTimeout(resolve, 30));
    transport.disconnect();
    await relay.close();
    await poll;
  } finally {
    transport.disconnect();
    await relay.close().catch(() => {});
  }
});

test("readJsonFile retries transient Windows sharing violations instead of returning null", { skip: process.platform !== "win32" }, (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ninja-state-readlock-"));
  const readFile = fs.readFileSync;
  try {
    writePeersSnapshot(dir, [{ streamId: "peer_a", connected: true }]);
    let attempts = 0;
    t.mock.method(fs, "readFileSync", (...args: Parameters<typeof fs.readFileSync>) => {
      if (++attempts < 3) throw Object.assign(new Error("sharing violation"), { code: "EBUSY" });
      return readFile(...args);
    });
    syncBuiltinESMExports();
    const peers = readPeersSnapshot(dir);
    assert.equal(attempts, 3);
    assert.deepEqual(peers, [{ streamId: "peer_a", connected: true }]);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("HttpRelayTransport.sendData preserves Uint8Array and sliced ArrayBufferView as binary frames", () => {
  const requireHere = createRequire(import.meta.url);
  const { HttpRelayTransport } = requireHere("../runtime/http-relay.cjs");
  const token = "t".repeat(32);
  const key = "c".repeat(64);
  const sender = new HttpRelayTransport({
    room: "binary_view_room",
    relayUrl: "http://127.0.0.1:8790",
    relayToken: token,
    relayKey: key,
  });
  const receiver = new HttpRelayTransport({
    room: "binary_view_room",
    relayUrl: "http://127.0.0.1:8790",
    relayToken: token,
    relayKey: key,
  });
  try {
    sender.connected = true;
    sender.streamID = "peer_send";
    sender.peers.set(receiver.uuid, { streamID: "peer_recv", seen: Date.now() });
    // Prevent network flush while inspecting sealed wire events.
    sender.sending = true;

    const backing = new Uint8Array([0xaa, 0xbb, 0x01, 0x02, 0x03, 0x04, 0xcc]);
    const slice = backing.subarray(2, 6);
    assert.equal(sender.sendData(slice, receiver.uuid), true);
    assert.equal(sender.pending.length, 1);

    const opened = receiver.open(sender.pending[0].event);
    assert.equal(opened.kind, "binary");
    assert.deepEqual(Buffer.from(opened.data, "base64"), Buffer.from([0x01, 0x02, 0x03, 0x04]));
  } finally {
    sender.disconnect();
    receiver.disconnect();
  }
});

test("relay server closes keep-alive connection cleanly on 413 event_too_large", async () => {
  const requireHere = createRequire(import.meta.url);
  const { startRelayServer } = requireHere("../runtime/relay-server.cjs");
  const token = "t".repeat(32);
  const relay = await startRelayServer({ port: 0, token });
  try {
    const room = "d".repeat(64);
    const oversized = "x".repeat(768 * 1024 + 1024);
    const res = await new Promise<{ status: number; connection: string | undefined; body: string }>((resolve, reject) => {
      const req = http.request({
        host: "127.0.0.1",
        port: relay.port,
        path: `/v1/rooms/${room}/events`,
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "content-length": Buffer.byteLength(oversized),
          connection: "keep-alive",
        },
      }, (resp) => {
        const chunks: Buffer[] = [];
        resp.on("data", (c) => chunks.push(c));
        resp.on("end", () => resolve({
          status: resp.statusCode ?? 0,
          connection: resp.headers.connection,
          body: Buffer.concat(chunks).toString("utf8"),
        }));
      });
      req.on("error", () => {
        // ECONNRESET after 413 response on write is acceptable if response already arrived.
      });
      req.end(oversized);
    });
    assert.equal(res.status, 413);
    assert.equal(res.connection, "close");
    assert.deepEqual(JSON.parse(res.body), { error: "event_too_large" });
  } finally {
    await relay.close();
  }
});
