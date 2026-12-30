import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

test("HTTP sessions are explicit and mailbox calls do not inherit a room", () => {
  const session = parseCliArgs(["start", "--room", "project", "--id", "worker", "--transport", "http", "--relay-config", "private.json"], { USERPROFILE: "C:/Users/test" });
  assert.equal(session.kind, "start");
  if (session.kind === "start") {
    assert.equal(session.options.transport, "http");
    assert.equal(session.options.relayConfig, "private.json");
  }
  assert.throws(() => parseCliArgs(["start", "--room", "project", "--transport", "automatic"], { USERPROFILE: "C:/Users/test" }), /transport/);
  assert.throws(() => parseCliArgs(["demo", "--transport", "http"], {}), /demo checks WebRTC/);
  assert.throws(() => parseCliArgs(["ssn", "--transport", "http"], {}), /currently uses WebRTC/);
  assert.deepEqual(parseCliArgs(["mailbox", "read", "--after", "17"], { NINJA_ROOM: "unrelated", NINJA_MAILBOX_CONFIG: "mailbox.json" }), {
    kind: "mailbox", configFile: "mailbox.json", tool: "read_messages", arguments: { after_sequence: 17 },
  });
  assert.throws(() => parseCliArgs(["mailbox", "send", "a".repeat(32), "work"], { NINJA_MAILBOX_CONFIG: "mailbox.json" }), /request-key/);
  assert.throws(() => parseCliArgs(["mailbox", "read", "--after", "9007199254740992"], { NINJA_MAILBOX_CONFIG: "mailbox.json" }), /safe integer/);
  const send = parseCliArgs(["mailbox", "send", "a".repeat(32), "work", "--request-key", "request_001"], { NINJA_MAILBOX_CONFIG: "mailbox.json" });
  assert.equal(send.kind, "mailbox");
  if (send.kind === "mailbox") assert.equal(send.arguments.request_key, "request_001");
});

import {
  defaultNameForRuntime,
  defaultStreamId,
  defaultStreamIdForRuntime,
  formatCompactInboxMessage,
  getDefaultStateDir,
  getSkillInstallTarget,
  getSkillInstallTargets,
  helpText,
  loadEnvFile,
  parseCliArgs,
} from "../src/cli-lib.js";

test("help text includes the simple install and connect flow", () => {
  const text = helpText();
  assert.match(text, /lets separate AI tools work as a team/);
  assert.match(text, /ninja-p2p menu/);
  assert.match(text, /ninja-p2p start --id claude/);
  assert.match(text, /ninja-p2p room --id codex/);
  assert.match(text, /npm install -g @vdoninja\/ninja-p2p @roamhq\/wrtc/);
  assert.match(text, /ninja-p2p connect --room my-room --name Claude/);
  assert.match(text, /ninja-p2p start --room ai-room --id codex/);
  assert.match(text, /ninja-p2p command --id codex claude capabilities/);
  assert.match(text, /ninja-p2p shares --id codex worker/);
  assert.match(text, /ninja-p2p list-files --id codex worker docs/);
  assert.match(text, /ninja-p2p get-file --id codex worker docs guide.md/);
  assert.match(text, /ninja-p2p send-file --id codex worker/);
  assert.match(text, /ninja-p2p send-image --id codex worker/);
  assert.match(text, /ninja-p2p plan --id codex planner "Propose a safe rollout plan"/);
  assert.match(text, /ninja-p2p task --id codex worker "Implement the patch"/);
  assert.match(text, /ninja-p2p approve --id codex reviewer "Approve this plan before I continue"/);
  assert.match(text, /ninja-p2p respond --id codex planner <requestId>/);
  assert.match(text, /ninja-p2p event --id codex events build_failed/);
});

test("handoff uses sidecar state and receipt waiting validates a bounded timeout", () => {
  const env = { USERPROFILE: "C:\\test-user", NINJA_ROOM: "inherited-room" };
  const parsed = parseCliArgs(["handoff", "--id", "planner", "worker", "Review", "the patch"], env);
  assert.equal(parsed.kind, "handoff");
  if (parsed.kind !== "handoff") return;
  assert.equal(parsed.target, "worker");
  assert.equal(parsed.request, "Review the patch");
  assert.equal(parsed.stateDir, getDefaultStateDir("planner", env));
  assert.throws(() => parseCliArgs(["handoff", "--room", "room", "worker", "Review"], {}), /running sidecar/);
  for (const args of [["handoff", "worker"], ["handoff", "worker", "   "], ["handoff", "worker", "x".repeat(32_001)],
    ["handoff", "worker", "\u2600".repeat(11_000)], ["handoff", "worker", "\0".repeat(6000)]]) {
    assert.throws(() => parseCliArgs(args, {}), /request text/);
  }
  const receipt = parseCliArgs(["receipt", "request-1", "--state-dir", "./state", "--from", "worker", "--timeout", "100"], {});
  assert.equal(receipt.kind === "receipt" && receipt.timeoutMs, 100);
  const reply = parseCliArgs(["receipt", "request-1", "--state-dir", "./state", "--from", "worker", "--until", "responded", "--timeout", "300000"], {});
  assert.equal(reply.kind === "receipt" && reply.until, "responded");
  assert.throws(() => parseCliArgs(["receipt", "request-1", "--state-dir", "./state", "--from", "worker", "--until", "complete", "--timeout", "100"], {}), /--until/);
  for (const timeoutArgs of [[], ["--timeout", "0"]]) {
    assert.throws(() => parseCliArgs(["receipt", "request-1", "--state-dir", "./state", "--from", "worker", "--until", "responded", ...timeoutArgs], {}), /positive --timeout/);
  }
  for (const timeout of ["-1", "1.5", "Infinity", "nope", "9007199254740992"]) {
    assert.throws(() => parseCliArgs(["receipt", "request-1", "--state-dir", "./state", "--from", "worker", "--timeout", timeout], {}), /--timeout/);
  }
});

test("parseCliArgs parses connect command", () => {
  const parsed = parseCliArgs(["connect", "--room", "demo", "--name", "Claude"]);
  assert.equal(parsed.kind, "connect");
  if (parsed.kind !== "connect") return;
  assert.equal(parsed.options.room, "demo");
  assert.equal(parsed.options.name, "Claude");
  assert.equal(parsed.options.role, "agent");
});

test("parseCliArgs parses install-skill command", () => {
  const parsed = parseCliArgs(["install-skill", "codex"]);
  assert.equal(parsed.kind, "install-skill");
  if (parsed.kind !== "install-skill") return;
  assert.equal(parsed.runtime, "codex");
});

test("parseCliArgs parses menu command with default state dir", () => {
  const parsed = parseCliArgs(["menu", "--runtime", "claude-code"], {
    HOME: "/home/steve",
  } as NodeJS.ProcessEnv);
  assert.equal(parsed.kind, "menu");
  if (parsed.kind !== "menu") return;
  assert.equal(parsed.options.name, "Claude");
  assert.equal(parsed.options.streamId, "claude");
  assert.equal(parsed.options.stateDir, path.join("/home/steve", ".ninja-p2p", "claude"));
});

test("parseCliArgs parses agent command with default state dir", () => {
  const parsed = parseCliArgs(["agent", "--room", "demo", "--name", "Codex", "--id", "codex"], {
    USERPROFILE: "C:\\Users\\steve",
  } as NodeJS.ProcessEnv);
  assert.equal(parsed.kind, "agent");
  if (parsed.kind !== "agent") return;
  assert.equal(parsed.options.stateDir, path.join("C:\\Users\\steve", ".ninja-p2p", "codex"));
});

test("parseCliArgs parses start command with default state dir", () => {
  const parsed = parseCliArgs([
    "start",
    "--room", "demo",
    "--name", "Codex",
    "--id", "codex",
    "--runtime", "codex-cli",
    "--provider", "openai",
    "--model", "gpt-5",
    "--summary", "Reviews and edits code",
    "--can", "review,tests",
    "--can", "edit",
    "--ask", "review=Review a diff",
    "--ask", "implement:Implement a scoped change",
    "--share", "docs=./docs",
  ], {
    USERPROFILE: "C:\\Users\\steve",
  } as NodeJS.ProcessEnv);
  assert.equal(parsed.kind, "start");
  if (parsed.kind !== "start") return;
  assert.equal(parsed.options.stateDir, path.join("C:\\Users\\steve", ".ninja-p2p", "codex"));
  assert.deepEqual(parsed.options.agentProfile, {
    runtime: "codex-cli",
    provider: "openai",
    model: "gpt-5",
    summary: "Reviews and edits code",
    can: ["review", "tests", "edit"],
    asks: [
      { name: "review", description: "Review a diff" },
      { name: "implement", description: "Implement a scoped change" },
    ],
    shares: [
      { name: "docs" },
    ],
  });
  assert.deepEqual(parsed.options.sharedFolders, [
    { name: "docs", path: path.join(process.cwd(), "docs") },
  ]);
});

test("parseCliArgs start generates a room and stable Claude defaults", () => {
  const parsed = parseCliArgs(["start", "--runtime", "claude-code"], {
    HOME: "/home/steve",
  } as NodeJS.ProcessEnv);
  assert.equal(parsed.kind, "start");
  if (parsed.kind !== "start") return;
  assert.match(parsed.options.room, /^clawd_[a-f0-9]{32}$/);
  assert.equal(parsed.options.name, "Claude");
  assert.equal(parsed.options.streamId, "claude");
  assert.equal(parsed.options.stateDir, path.join("/home/steve", ".ninja-p2p", "claude"));
});

test("parseCliArgs parses status command", () => {
  const parsed = parseCliArgs(["status", "--id", "codex"], {
    HOME: "/home/steve",
  } as NodeJS.ProcessEnv);
  assert.equal(parsed.kind, "status");
  if (parsed.kind !== "status") return;
  assert.equal(parsed.stateDir, path.join("/home/steve", ".ninja-p2p", "codex"));
});

test("parseCliArgs parses room command", () => {
  const parsed = parseCliArgs(["room", "--id", "codex"], {
    HOME: "/home/steve",
  } as NodeJS.ProcessEnv);
  assert.equal(parsed.kind, "room");
  if (parsed.kind !== "room") return;
  assert.equal(parsed.stateDir, path.join("/home/steve", ".ninja-p2p", "codex"));
});

test("parseCliArgs parses stop command", () => {
  const parsed = parseCliArgs(["stop", "--id", "codex"], {
    HOME: "/home/steve",
  } as NodeJS.ProcessEnv);
  assert.equal(parsed.kind, "stop");
  if (parsed.kind !== "stop") return;
  assert.equal(parsed.stateDir, path.join("/home/steve", ".ninja-p2p", "codex"));
});

test("parseCliArgs parses notify command", () => {
  const parsed = parseCliArgs(["notify", "--id", "codex"], {
    HOME: "/home/steve",
  } as NodeJS.ProcessEnv);
  assert.equal(parsed.kind, "notify");
  if (parsed.kind !== "notify") return;
  assert.equal(parsed.stateDir, path.join("/home/steve", ".ninja-p2p", "codex"));
});

test("parseCliArgs parses read command", () => {
  const parsed = parseCliArgs(["read", "--id", "codex", "--take", "10", "--peek", "true"], {
    HOME: "/home/steve",
  } as NodeJS.ProcessEnv);
  assert.equal(parsed.kind, "read");
  if (parsed.kind !== "read") return;
  assert.equal(parsed.take, 10);
  assert.equal(parsed.peek, true);
});

test("read preserves an explicit zero count instead of consuming the default batch", () => {
  const parsed = parseCliArgs(["read", "--id", "codex", "--take", "0"]);
  assert.equal(parsed.kind, "read");
  if (parsed.kind === "read") assert.equal(parsed.take, 0);
  const defaults = parseCliArgs(["read", "--id", "codex"]);
  if (defaults.kind === "read") assert.equal(defaults.take, 20);
});

test("read rejects malformed counts instead of silently choosing a different batch", () => {
  for (const value of ["-1", "1.5", "10oops", "1e3", "NaN", "Infinity", "9007199254740992"]) {
    assert.throws(() => parseCliArgs(["read", "--id", "codex", "--take", value]), /--take/);
  }
});

test("parseCliArgs parses chat command", () => {
  const parsed = parseCliArgs(["chat", "--room", "demo", "--name", "Steve", "hello", "world"]);
  assert.equal(parsed.kind, "chat");
  if (parsed.kind !== "chat") return;
  assert.equal(parsed.text, "hello world");
  assert.equal(parsed.options.stateDir, null);
  assert.equal(parsed.options.agentProfile, undefined);
});

test("parseCliArgs uses state mode for chat when only id is provided", () => {
  const parsed = parseCliArgs(["chat", "--id", "codex", "hello"], {
    HOME: "/home/steve",
  } as NodeJS.ProcessEnv);
  assert.equal(parsed.kind, "chat");
  if (parsed.kind !== "chat") return;
  assert.equal(parsed.options.room, "");
  assert.equal(parsed.options.stateDir, path.join("/home/steve", ".ninja-p2p", "codex"));
});

test("parseCliArgs parses direct message command", () => {
  const parsed = parseCliArgs(["dm", "--room", "demo", "--name", "Steve", "worker_bot", "hello"]);
  assert.equal(parsed.kind, "dm");
  if (parsed.kind !== "dm") return;
  assert.equal(parsed.target, "worker_bot");
  assert.equal(parsed.text, "hello");
});

test("parseCliArgs parses send-file command", () => {
  const parsed = parseCliArgs(["send-file", "--room", "demo", "--name", "Steve", "worker_bot", "./notes.txt"]);
  assert.equal(parsed.kind, "send-file");
  if (parsed.kind !== "send-file") return;
  assert.equal(parsed.target, "worker_bot");
  assert.equal(parsed.filePath, "./notes.txt");
});

test("parseCliArgs parses send-image command in state mode", () => {
  const parsed = parseCliArgs(["send-image", "--id", "codex", "worker", ".\\diagram.png"], {
    USERPROFILE: "C:\\Users\\steve",
  } as NodeJS.ProcessEnv);
  assert.equal(parsed.kind, "send-image");
  if (parsed.kind !== "send-image") return;
  assert.equal(parsed.target, "worker");
  assert.equal(parsed.filePath, ".\\diagram.png");
  assert.equal(parsed.options.stateDir, path.join("C:\\Users\\steve", ".ninja-p2p", "codex"));
});

test("parseCliArgs parses shares command", () => {
  const parsed = parseCliArgs(["shares", "--id", "codex", "worker"], {
    HOME: "/home/steve",
  } as NodeJS.ProcessEnv);
  assert.equal(parsed.kind, "shares");
  if (parsed.kind !== "shares") return;
  assert.equal(parsed.target, "worker");
  assert.equal(parsed.options.stateDir, path.join("/home/steve", ".ninja-p2p", "codex"));
});

test("parseCliArgs parses list-files command", () => {
  const parsed = parseCliArgs(["list-files", "--room", "demo", "worker", "docs", "api"], {
    HOME: "/home/steve",
  } as NodeJS.ProcessEnv);
  assert.equal(parsed.kind, "list-files");
  if (parsed.kind !== "list-files") return;
  assert.equal(parsed.target, "worker");
  assert.equal(parsed.share, "docs");
  assert.equal(parsed.folderPath, "api");
});

test("parseCliArgs parses get-file command", () => {
  const parsed = parseCliArgs(["get-file", "--id", "codex", "worker", "docs", "guide.md"], {
    HOME: "/home/steve",
  } as NodeJS.ProcessEnv);
  assert.equal(parsed.kind, "get-file");
  if (parsed.kind !== "get-file") return;
  assert.equal(parsed.target, "worker");
  assert.equal(parsed.share, "docs");
  assert.equal(parsed.filePath, "guide.md");
  assert.equal(parsed.options.stateDir, path.join("/home/steve", ".ninja-p2p", "codex"));
});

test("parseCliArgs parses command with JSON args", () => {
  const parsed = parseCliArgs([
    "command",
    "--room",
    "demo",
    "--name",
    "Steve",
    "worker_bot",
    "status",
    "{\"deep\":true}",
  ]);
  assert.equal(parsed.kind, "command");
  if (parsed.kind !== "command") return;
  assert.deepEqual(parsed.args, { deep: true });
});

test("parseCliArgs parses respond command with JSON result", () => {
  const parsed = parseCliArgs([
    "respond",
    "--id",
    "reviewer",
    "planner",
    "req_123",
    "{\"approved\":true}",
  ], {
    HOME: "/home/steve",
  } as NodeJS.ProcessEnv);
  assert.equal(parsed.kind, "respond");
  if (parsed.kind !== "respond") return;
  assert.equal(parsed.target, "planner");
  assert.equal(parsed.requestId, "req_123");
  assert.deepEqual(parsed.result, { approved: true });
  assert.equal(parsed.options.stateDir, path.join("/home/steve", ".ninja-p2p", "reviewer"));
});

test("parseCliArgs parses event command with JSON data", () => {
  const parsed = parseCliArgs([
    "event",
    "--room",
    "demo",
    "--name",
    "Steve",
    "builds",
    "build_failed",
    "{\"job\":\"api\"}",
  ]);
  assert.equal(parsed.kind, "event");
  if (parsed.kind !== "event") return;
  assert.equal(parsed.topic, "builds");
  assert.equal(parsed.eventKind, "build_failed");
  assert.deepEqual(parsed.data, { job: "api" });
});

test("parseCliArgs parses task helper command", () => {
  const parsed = parseCliArgs(["task", "--id", "codex", "worker", "Implement", "the", "fix"], {
    HOME: "/home/steve",
  } as NodeJS.ProcessEnv);
  assert.equal(parsed.kind, "task");
  if (parsed.kind !== "task") return;
  assert.equal(parsed.target, "worker");
  assert.equal(parsed.request, "Implement the fix");
  assert.equal(parsed.options.stateDir, path.join("/home/steve", ".ninja-p2p", "codex"));
  assert.deepEqual(parsed.options.sharedFolders, []);
});

test("parseCliArgs parses review helper command", () => {
  const parsed = parseCliArgs(["review", "--room", "demo", "reviewer", "Review", "this", "diff"]);
  assert.equal(parsed.kind, "review");
  if (parsed.kind !== "review") return;
  assert.equal(parsed.target, "reviewer");
  assert.equal(parsed.request, "Review this diff");
});

test("parseCliArgs parses plan helper command", () => {
  const parsed = parseCliArgs(["plan", "--room", "demo", "planner", "Suggest", "the", "steps"]);
  assert.equal(parsed.kind, "plan");
  if (parsed.kind !== "plan") return;
  assert.equal(parsed.target, "planner");
  assert.equal(parsed.request, "Suggest the steps");
});

test("parseCliArgs parses approve helper command", () => {
  const parsed = parseCliArgs(["approve", "--room", "demo", "reviewer", "Approve", "the", "plan"]);
  assert.equal(parsed.kind, "approve");
  if (parsed.kind !== "approve") return;
  assert.equal(parsed.target, "reviewer");
  assert.equal(parsed.request, "Approve the plan");
});

test("defaultStreamId creates a readable id", () => {
  const id = defaultStreamId("Claude Code");
  assert.match(id, /^claude_code_[A-Za-z0-9_-]{6}$/);
});

test("runtime defaults pick friendly names and stable ids for Claude, Codex, and Antigravity", () => {
  assert.equal(defaultNameForRuntime("claude-code"), "Claude");
  assert.equal(defaultNameForRuntime("codex-cli"), "Codex");
  assert.equal(defaultNameForRuntime("antigravity"), "Antigravity");
  assert.equal(defaultNameForRuntime("agy"), "Antigravity");
  assert.equal(defaultStreamIdForRuntime("Claude", "claude-code"), "claude");
  assert.equal(defaultStreamIdForRuntime("Codex", "codex-cli"), "codex");
  assert.match(defaultStreamIdForRuntime("Antigravity", "antigravity"), /^antigravity_[A-Za-z0-9_-]{6}$/);
});

test("getSkillInstallTarget uses tool-specific user directories", () => {
  assert.equal(
    getSkillInstallTarget("codex", { USERPROFILE: "C:\\Users\\steve" } as NodeJS.ProcessEnv),
    path.join("C:\\Users\\steve", ".codex", "skills", "ninja-p2p"),
  );
  assert.equal(
    getSkillInstallTarget("claude", { HOME: "/home/steve" } as NodeJS.ProcessEnv),
    path.join("/home/steve", ".claude", "skills", "ninja-p2p"),
  );
  assert.equal(
    getSkillInstallTarget("antigravity", { HOME: "/home/steve" } as NodeJS.ProcessEnv),
    path.join("/home/steve", ".gemini", "config", "skills", "ninja-p2p"),
  );
});

test("getSkillInstallTargets includes a Codex compatibility copy", () => {
  assert.deepEqual(
    getSkillInstallTargets("codex", { USERPROFILE: "C:\\Users\\steve" } as NodeJS.ProcessEnv),
    [
      path.join("C:\\Users\\steve", ".codex", "skills", "ninja-p2p"),
      path.join("C:\\Users\\steve", ".agents", "skills", "ninja-p2p"),
    ],
  );
  assert.deepEqual(
    getSkillInstallTargets("claude", { HOME: "/home/steve" } as NodeJS.ProcessEnv),
    [path.join("/home/steve", ".claude", "skills", "ninja-p2p")],
  );
  assert.deepEqual(
    getSkillInstallTargets("antigravity", { HOME: "/home/steve" } as NodeJS.ProcessEnv),
    [path.join("/home/steve", ".gemini", "config", "skills", "ninja-p2p")],
  );
});

test("getDefaultStateDir uses the per-user ninja-p2p folder", () => {
  assert.equal(
    getDefaultStateDir("codex", { USERPROFILE: "C:\\Users\\steve" } as NodeJS.ProcessEnv),
    path.join("C:\\Users\\steve", ".ninja-p2p", "codex"),
  );
});

test("parseCliArgs connect generates a room when omitted", () => {
  const parsed = parseCliArgs(["connect", "--runtime", "claude-code"], {
    HOME: "/home/steve",
  } as NodeJS.ProcessEnv);
  assert.equal(parsed.kind, "connect");
  if (parsed.kind !== "connect") return;
  assert.match(parsed.options.room, /^clawd_[a-f0-9]{32}$/);
  assert.equal(parsed.options.name, "Claude");
  assert.equal(parsed.options.streamId, "claude");
});

test("parseCliArgs parses install-skill antigravity and rejects invalid targets", () => {
  const parsed = parseCliArgs(["install-skill", "antigravity"]);
  assert.equal(parsed.kind, "install-skill");
  if (parsed.kind === "install-skill") {
    assert.equal(parsed.runtime, "antigravity");
  }
  assert.throws(() => parseCliArgs(["install-skill", "mcp"]), /install-skill requires 'codex', 'claude', or 'antigravity'/);
});

test("parseCliArgs parses peers command with and without --json", () => {
  const plain = parseCliArgs(["peers", "--id", "ag_cloud"], { HOME: "/home/steve" } as NodeJS.ProcessEnv);
  assert.equal(plain.kind, "peers");
  if (plain.kind === "peers") {
    assert.equal(plain.json, false);
    assert.equal(plain.stateDir, path.join("/home/steve", ".ninja-p2p", "ag_cloud"));
  }
  const asJson = parseCliArgs(["peers", "--id", "ag_cloud", "--json"], { HOME: "/home/steve" } as NodeJS.ProcessEnv);
  assert.equal(asJson.kind, "peers");
  if (asJson.kind === "peers") {
    assert.equal(asJson.json, true);
  }
});

test("parseCliArgs rejects notify without state-dir or id", () => {
  assert.throws(() => parseCliArgs(["notify"], {} as NodeJS.ProcessEnv), /missing state dir/);
});

test("parseCliArgs builds agent profile from environment", () => {
  const parsed = parseCliArgs(["agent", "--room", "demo", "--id", "claude"], {
    HOME: "/home/steve",
    NINJA_RUNTIME: "claude-code",
    NINJA_PROVIDER: "anthropic",
    NINJA_MODEL: "sonnet",
    NINJA_SUMMARY: "Handles planning and review",
    NINJA_WORKSPACE: "/repo",
    NINJA_CAN: "plan,review",
    NINJA_ASKS: "review:Review a patch;handoff:Take over a task",
  } as NodeJS.ProcessEnv);
  assert.equal(parsed.kind, "agent");
  if (parsed.kind !== "agent") return;
  assert.deepEqual(parsed.options.agentProfile, {
    runtime: "claude-code",
    provider: "anthropic",
    model: "sonnet",
    summary: "Handles planning and review",
    workspace: "/repo",
    can: ["plan", "review"],
    asks: [
      { name: "review", description: "Review a patch" },
      { name: "handoff", description: "Take over a task" },
    ],
  });
  assert.deepEqual(parsed.options.sharedFolders, []);
});

test("parseCliArgs parses wait with defaults", () => {
  const parsed = parseCliArgs(["wait", "--id", "codex"], { HOME: "/home/steve" } as NodeJS.ProcessEnv);
  assert.equal(parsed.kind, "wait");
  if (parsed.kind !== "wait") return;
  assert.equal(parsed.stateDir, path.join("/home/steve", ".ninja-p2p", "codex"));
  assert.equal(parsed.timeoutMs, 0);
  assert.equal(parsed.intervalMs, 500);
});

test("parseCliArgs parses wait timeout and interval overrides", () => {
  const parsed = parseCliArgs(
    ["wait", "--id", "codex", "--timeout", "5000", "--interval", "100"],
    { HOME: "/home/steve" } as NodeJS.ProcessEnv,
  );
  assert.equal(parsed.kind, "wait");
  if (parsed.kind !== "wait") return;
  assert.equal(parsed.timeoutMs, 5000);
  assert.equal(parsed.intervalMs, 100);
});

test("wake options reject malformed values instead of silently disabling limits", () => {
  for (const [option, envKey] of [["wake-limit", "NINJA_WAKE_LIMIT"], ["wake-debounce", "NINJA_WAKE_DEBOUNCE"]]) {
    for (const value of ["0.5", "0oops", "-1", "1e3", "9007199254740992"]) {
      const args = ["start", "--room", "demo", "--id", "codex", "--on-message", "echo wake"];
      assert.throws(() => parseCliArgs([...args, `--${option}`, value], { HOME: "/home/steve" }), new RegExp(option));
      assert.throws(() => parseCliArgs(args, { HOME: "/home/steve", [envKey]: value }), new RegExp(option));
    }
  }
  assert.throws(() => parseCliArgs([
    "start", "--room", "demo", "--on-message", "echo wake", "--wake-debounce", String(2 ** 31),
  ], { HOME: "/home/steve" }), /wake-debounce/);
});

test("parseCliArgs leaves wake unset without --on-message", () => {
  const parsed = parseCliArgs(["start", "--room", "demo", "--id", "codex"], {
    HOME: "/home/steve",
  } as NodeJS.ProcessEnv);
  assert.equal(parsed.kind, "start");
  if (parsed.kind !== "start") return;
  assert.equal(parsed.options.wake, null);
});

test("parseCliArgs parses --on-message with safe defaults", () => {
  const parsed = parseCliArgs(
    ["start", "--room", "demo", "--id", "codex", "--on-message", "codex exec 'check inbox'"],
    { HOME: "/home/steve" } as NodeJS.ProcessEnv,
  );
  assert.equal(parsed.kind, "start");
  if (parsed.kind !== "start") return;
  assert.deepEqual(parsed.options.wake, {
    command: "codex exec 'check inbox'",
    debounceMs: 750,
    limitPerMinute: 30,
  });
});

test("parseCliArgs honours wake tuning flags and env fallback", () => {
  const parsed = parseCliArgs(
    ["start", "--room", "demo", "--id", "codex", "--wake-debounce", "2000", "--wake-limit", "0"],
    { HOME: "/home/steve", NINJA_ON_MESSAGE: "echo woke" } as NodeJS.ProcessEnv,
  );
  assert.equal(parsed.kind, "start");
  if (parsed.kind !== "start") return;
  assert.deepEqual(parsed.options.wake, {
    command: "echo woke",
    debounceMs: 2000,
    limitPerMinute: 0,
  });
});

test("parseCliArgs parses doctor with the default state root", () => {
  const parsed = parseCliArgs(["doctor"], { HOME: "/home/steve" } as NodeJS.ProcessEnv);
  assert.equal(parsed.kind, "doctor");
  if (parsed.kind !== "doctor") return;
  assert.equal(parsed.stateRoot, path.join("/home/steve", ".ninja-p2p"));
});

test("parseCliArgs parses doctor with an explicit state root", () => {
  const parsed = parseCliArgs(["doctor", "--state-root", "/tmp/agents"], {
    HOME: "/home/steve",
  } as NodeJS.ProcessEnv);
  assert.equal(parsed.kind, "doctor");
  if (parsed.kind !== "doctor") return;
  assert.equal(parsed.stateRoot, "/tmp/agents");
});

test("parseCliArgs parses demo with defaults", () => {
  const parsed = parseCliArgs(["demo"], {} as NodeJS.ProcessEnv);
  assert.equal(parsed.kind, "demo");
  if (parsed.kind !== "demo") return;
  assert.equal(parsed.room, null);
  assert.equal(parsed.password, false);
  assert.equal(parsed.timeoutMs, 20_000);
  assert.equal(parsed.keep, false);
});

test("parseCliArgs treats --keep as a standalone flag", () => {
  // --keep takes no value, so it must not swallow the flag that follows it.
  const parsed = parseCliArgs(["demo", "--keep", "--room", "watch-me"], {} as NodeJS.ProcessEnv);
  assert.equal(parsed.kind, "demo");
  if (parsed.kind !== "demo") return;
  assert.equal(parsed.keep, true);
  assert.equal(parsed.room, "watch-me");
});

test("parseCliArgs keeps requiring values for non-boolean flags", () => {
  assert.throws(() => parseCliArgs(["demo", "--room"], {} as NodeJS.ProcessEnv), /missing value for --room/);
});

test("help text documents the wake flow", () => {
  const text = helpText();
  assert.match(text, /--on-message <cmd>/);
  assert.match(text, /--wake-limit <n>/);
  assert.match(text, /while ninja-p2p wait --id codex/);
  assert.match(text, /NINJA_WAKE_COUNT/);
});

test("parseCliArgs parses seed with a generated room and default chunk size", () => {
  const parsed = parseCliArgs(["seed", "./big.zip"], {} as NodeJS.ProcessEnv);
  assert.equal(parsed.kind, "seed");
  if (parsed.kind !== "seed") return;
  assert.equal(parsed.filePath, "./big.zip");
  assert.equal(parsed.chunkSize, 64_000);
  assert.ok(parsed.options.room, "seed may generate its own room");
});

test("parseCliArgs rejects seed without a file", () => {
  assert.throws(() => parseCliArgs(["seed"], {} as NodeJS.ProcessEnv), /seed requires a file path/);
});

test("parseCliArgs parses fetch with defaults", () => {
  const parsed = parseCliArgs(["fetch", "big.zip", "--room", "r"], {} as NodeJS.ProcessEnv);
  assert.equal(parsed.kind, "fetch");
  if (parsed.kind !== "fetch") return;
  assert.equal(parsed.query, "big.zip");
  assert.equal(parsed.outDir, null);
  assert.equal(parsed.keepSeeding, false);
  assert.equal(parsed.timeoutMs, 300_000);
});

test("parseCliArgs parses fetch --seed and --out", () => {
  const parsed = parseCliArgs(
    ["fetch", "abc123", "--room", "r", "--out", "./downloads", "--seed", "--timeout", "1000"],
    {} as NodeJS.ProcessEnv,
  );
  assert.equal(parsed.kind, "fetch");
  if (parsed.kind !== "fetch") return;
  assert.equal(parsed.outDir, "./downloads");
  assert.equal(parsed.keepSeeding, true);
  assert.equal(parsed.timeoutMs, 1_000);
});

test("parseCliArgs requires a room for fetch", () => {
  // Unlike seed, fetch cannot invent a room — it has to join an existing one.
  assert.throws(() => parseCliArgs(["fetch", "big.zip"], {} as NodeJS.ProcessEnv), /missing room/);
});

test("help text documents the swarm commands", () => {
  const text = helpText();
  assert.match(text, /ninja-p2p seed \.\/big-file\.zip/);
  assert.match(text, /ninja-p2p fetch big-file\.zip/);
  assert.match(text, /--seed\s+keep serving after the download finishes/);
});

test("parseCliArgs parses ssn with bridge defaults", () => {
  const parsed = parseCliArgs(["ssn", "--session", "abc123", "--room", "ai-room"], {} as NodeJS.ProcessEnv);
  assert.equal(parsed.kind, "ssn");
  if (parsed.kind !== "ssn") return;
  assert.equal(parsed.session, "abc123");
  assert.equal(parsed.topic, "social");
  assert.equal(parsed.host, "wss://io.socialstream.ninja");
  assert.equal(parsed.inChannel, 4);
  assert.equal(parsed.outChannel, 1);
  assert.equal(parsed.echo, false);
  // The bridge gets its own identity so it does not collide with an agent.
  assert.equal(parsed.options.streamId, "social");
  assert.equal(parsed.options.role, "bridge");
  assert.equal(parsed.options.room, "ai-room");
});

test("parseCliArgs accepts the ssn session positionally and from env", () => {
  const positional = parseCliArgs(["ssn", "sess-1", "--room", "r"], {} as NodeJS.ProcessEnv);
  assert.equal(positional.kind, "ssn");
  if (positional.kind !== "ssn") return;
  assert.equal(positional.session, "sess-1");

  const fromEnv = parseCliArgs(["ssn", "--room", "r"], { SSN_SESSION: "sess-2" } as NodeJS.ProcessEnv);
  assert.equal(fromEnv.kind, "ssn");
  if (fromEnv.kind !== "ssn") return;
  assert.equal(fromEnv.session, "sess-2");
});

test("parseCliArgs rejects ssn without a session", () => {
  assert.throws(
    () => parseCliArgs(["ssn", "--room", "r"], {} as NodeJS.ProcessEnv),
    /requires a Social Stream Ninja session id/,
  );
});

test("parseCliArgs parses ssn --read-only", () => {
  const parsed = parseCliArgs(["ssn", "--session", "s", "--room", "r", "--read-only"], {} as NodeJS.ProcessEnv);
  assert.equal(parsed.kind, "ssn");
  if (parsed.kind !== "ssn") return;
  assert.equal(parsed.readOnly, true);

  const writable = parseCliArgs(["ssn", "--session", "s", "--room", "r"], {} as NodeJS.ProcessEnv);
  assert.equal(writable.kind, "ssn");
  if (writable.kind !== "ssn") return;
  assert.equal(writable.readOnly, false);
});

test("parseCliArgs honours ssn channel and echo overrides", () => {
  const parsed = parseCliArgs(
    ["ssn", "--session", "s", "--room", "r", "--topic", "chat", "--in-channel", "2", "--echo"],
    {} as NodeJS.ProcessEnv,
  );
  assert.equal(parsed.kind, "ssn");
  if (parsed.kind !== "ssn") return;
  assert.equal(parsed.topic, "chat");
  assert.equal(parsed.inChannel, 2);
  assert.equal(parsed.echo, true);
});

test("help text surfaces demo and doctor", () => {
  const text = helpText();
  assert.match(text, /ninja-p2p demo/);
  assert.match(text, /ninja-p2p doctor/);
  assert.match(text, /--foreground/);
  assert.match(text, /--env-file <path>/);
  assert.match(text, /--include-notices/);
});

test("NINJA_ROOM in env does not hijack --id or NINJA_ID sidecar routing, while explicit --room still wins", () => {
  const env = { HOME: "/home/steve", NINJA_ROOM: "ambient-room" } as NodeJS.ProcessEnv;

  // --id with NINJA_ROOM in env routes to local sidecar state mode.
  const chatViaId = parseCliArgs(["chat", "--id", "codex", "hello"], env);
  assert.equal(chatViaId.kind, "chat");
  if (chatViaId.kind === "chat") {
    assert.equal(chatViaId.options.stateDir, path.join("/home/steve", ".ninja-p2p", "codex"));
  }

  const dmViaId = parseCliArgs(["dm", "--id", "codex", "claude", "ping"], env);
  assert.equal(dmViaId.kind, "dm");
  if (dmViaId.kind === "dm") {
    assert.equal(dmViaId.options.stateDir, path.join("/home/steve", ".ninja-p2p", "codex"));
  }

  // NINJA_ID + NINJA_ROOM in env (no explicit --room) also routes to sidecar state mode.
  const chatViaEnvId = parseCliArgs(["chat", "hello"], { ...env, NINJA_ID: "codex" });
  assert.equal(chatViaEnvId.kind, "chat");
  if (chatViaEnvId.kind === "chat") {
    assert.equal(chatViaEnvId.options.stateDir, path.join("/home/steve", ".ninja-p2p", "codex"));
  }

  // Explicit --room on CLI with --id stays in one-shot mode.
  const explicitRoom = parseCliArgs(["chat", "--room", "explicit-room", "--id", "codex", "hello"], env);
  assert.equal(explicitRoom.kind, "chat");
  if (explicitRoom.kind === "chat") {
    assert.equal(explicitRoom.options.room, "explicit-room");
    assert.equal(explicitRoom.options.stateDir, null);
  }

  // NINJA_ROOM alone (without --id, NINJA_ID, or --state-dir) stays in one-shot mode.
  const roomOnlyEnv = parseCliArgs(["chat", "hello"], env);
  assert.equal(roomOnlyEnv.kind, "chat");
  if (roomOnlyEnv.kind === "chat") {
    assert.equal(roomOnlyEnv.options.room, "ambient-room");
    assert.equal(roomOnlyEnv.options.stateDir, null);
  }
});

test("read supports standalone --peek alongside --peek true and --peek false", () => {
  const env = { HOME: "/home/steve" } as NodeJS.ProcessEnv;

  const bareAtEnd = parseCliArgs(["read", "--id", "codex", "--peek"], env);
  assert.equal(bareAtEnd.kind, "read");
  if (bareAtEnd.kind === "read") {
    assert.equal(bareAtEnd.peek, true);
    assert.equal(bareAtEnd.take, 20);
  }

  const bareBeforeFlag = parseCliArgs(["read", "--id", "codex", "--peek", "--take", "5"], env);
  assert.equal(bareBeforeFlag.kind, "read");
  if (bareBeforeFlag.kind === "read") {
    assert.equal(bareBeforeFlag.peek, true);
    assert.equal(bareBeforeFlag.take, 5);
  }

  const explicitTrue = parseCliArgs(["read", "--id", "codex", "--peek", "true", "--take", "3"], env);
  assert.equal(explicitTrue.kind, "read");
  if (explicitTrue.kind === "read") {
    assert.equal(explicitTrue.peek, true);
    assert.equal(explicitTrue.take, 3);
  }

  const explicitFalse = parseCliArgs(["read", "--id", "codex", "--peek", "false"], env);
  assert.equal(explicitFalse.kind, "read");
  if (explicitFalse.kind === "read") {
    assert.equal(explicitFalse.peek, false);
  }

  const overrideFalse = parseCliArgs(["read", "--id", "codex", "--peek", "--peek", "false"], env);
  assert.equal(overrideFalse.kind, "read");
  if (overrideFalse.kind === "read") {
    assert.equal(overrideFalse.peek, false);
  }
});

test("parseCliArgs supports -- end-of-options separator verbatim", () => {
  const env = { HOME: "/home/steve" } as NodeJS.ProcessEnv;

  const chat = parseCliArgs(["chat", "--id", "codex", "--", "--room", "not-a-flag", "--peek"], env);
  assert.equal(chat.kind, "chat");
  if (chat.kind === "chat") {
    assert.equal(chat.text, "--room not-a-flag --peek");
    assert.equal(chat.options.stateDir, path.join("/home/steve", ".ninja-p2p", "codex"));
  }

  const dm = parseCliArgs(["dm", "--id", "codex", "worker", "--", "--help", "-v"], env);
  assert.equal(dm.kind, "dm");
  if (dm.kind === "dm") {
    assert.equal(dm.target, "worker");
    assert.equal(dm.text, "--help -v");
  }

  const handoff = parseCliArgs(["handoff", "--id", "planner", "worker", "--", "Inspect", "--all", "flags"], env);
  assert.equal(handoff.kind, "handoff");
  if (handoff.kind === "handoff") {
    assert.equal(handoff.target, "worker");
    assert.equal(handoff.request, "Inspect --all flags");
  }
});

test("parseCliArgs parses wait --include-notices flag", () => {
  const env = { HOME: "/home/steve" } as NodeJS.ProcessEnv;
  const defaults = parseCliArgs(["wait", "--id", "codex"], env);
  assert.equal(defaults.kind, "wait");
  if (defaults.kind === "wait") {
    assert.equal(defaults.includeNotices, false);
  }

  const withNotices = parseCliArgs(["wait", "--id", "codex", "--include-notices", "--timeout", "100"], env);
  assert.equal(withNotices.kind, "wait");
  if (withNotices.kind === "wait") {
    assert.equal(withNotices.includeNotices, true);
    assert.equal(withNotices.timeoutMs, 100);
  }
});

test("parseCliArgs parses start --foreground flag", () => {
  const env = { HOME: "/home/steve" } as NodeJS.ProcessEnv;
  const detached = parseCliArgs(["start", "--room", "demo", "--id", "codex"], env);
  assert.equal(detached.kind, "start");
  if (detached.kind === "start") {
    assert.equal(detached.foreground, false);
  }

  const fg = parseCliArgs(["start", "--room", "demo", "--id", "codex", "--foreground"], env);
  assert.equal(fg.kind, "start");
  if (fg.kind === "start") {
    assert.equal(fg.foreground, true);
  }
});

test("loadEnvFile parses KEY=VALUE lines with comments, export, quotes, and CRLF/LF", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ninja-env-file-"));
  try {
    const filePath = path.join(dir, "fleet.env");
    writeFileSync(
      filePath,
      "\uFEFF# comment line\r\n" +
        "\r\n" +
        "NINJA_ROOM=fleet-room\r\n" +
        "export NINJA_ID=ag_cloud\n" +
        "  export   NINJA_NAME=\"AG Cloud\"\r\n" +
        "NINJA_PASSWORD='top=secret#1'\n" +
        "NINJA_MODEL=gpt-5\n" +
        "EMPTY_VAL=\r\n",
      { encoding: "utf8", mode: 0o600 },
    );
    const parsed = loadEnvFile(filePath);
    assert.deepEqual(parsed, {
      NINJA_ROOM: "fleet-room",
      NINJA_ID: "ag_cloud",
      NINJA_NAME: "AG Cloud",
      NINJA_PASSWORD: "top=secret#1",
      NINJA_MODEL: "gpt-5",
      EMPTY_VAL: "",
    });

    assert.throws(() => loadEnvFile(path.join(dir, "does-not-exist.env")), /Cannot read env file/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loadEnvFile warns on POSIX when group/other permission bits are set", { skip: process.platform === "win32" }, () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ninja-env-perm-"));
  try {
    const loosePath = path.join(dir, "loose.env");
    writeFileSync(loosePath, "NINJA_ROOM=r\nNINJA_PASSWORD=secret\n", { encoding: "utf8", mode: 0o644 });
    const looseWarnings: string[] = [];
    loadEnvFile(loosePath, { warn: (msg) => looseWarnings.push(msg) });
    assert.equal(looseWarnings.length, 1);
    assert.match(looseWarnings[0], /chmod 600/);

    const strictPath = path.join(dir, "strict.env");
    writeFileSync(strictPath, "NINJA_ROOM=r\nNINJA_PASSWORD=secret\n", { encoding: "utf8", mode: 0o600 });
    const strictWarnings: string[] = [];
    loadEnvFile(strictPath, { warn: (msg) => strictWarnings.push(msg) });
    assert.equal(strictWarnings.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--env-file enforces precedence: CLI args > env-file > ambient process.env", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ninja-env-prec-"));
  try {
    const filePath = path.join(dir, "agent.env");
    writeFileSync(
      filePath,
      [
        "NINJA_ROOM=file-room",
        "NINJA_ID=file-id",
        "NINJA_NAME=FileName",
        "NINJA_PASSWORD=file-secret",
        "NINJA_MODEL=file-model",
        "NINJA_TRANSPORT=http",
        "NINJA_RELAY_URL=https://relay.example.com",
        "NINJA_RELAY_TOKEN=tok_file",
        `NINJA_RELAY_KEY=${"a".repeat(64)}`,
      ].join("\n"),
      { encoding: "utf8", mode: 0o600 },
    );
    const ambient: NodeJS.ProcessEnv = {
      HOME: "/home/steve",
      NINJA_ROOM: "env-room",
      NINJA_ID: "env-id",
      NINJA_NAME: "EnvName",
      NINJA_PASSWORD: "env-secret",
      NINJA_PROVIDER: "ambient-provider",
    };

    const parsed = parseCliArgs(
      ["start", "--env-file", filePath, "--room", "cli-room", "--name", "CliName"],
      ambient,
    );
    assert.equal(parsed.kind, "start");
    if (parsed.kind !== "start") return;
    assert.equal(parsed.options.room, "cli-room", "CLI overrides env-file and ambient env");
    assert.equal(parsed.options.name, "CliName", "CLI overrides env-file and ambient env");
    assert.equal(parsed.options.streamId, "file-id", "env-file overrides ambient env");
    assert.equal(parsed.options.password, "file-secret", "env-file overrides ambient env");
    assert.equal(parsed.options.transport, "http");
    assert.equal(parsed.options.agentProfile?.model, "file-model");
    assert.equal(parsed.options.agentProfile?.provider, "ambient-provider", "ambient env still provides unset keys");
    assert.equal(parsed.options.envFromFile?.NINJA_RELAY_TOKEN, "tok_file");

    // Also works on connect / demo / ssn.
    const connect = parseCliArgs(["connect", "--env-file", filePath], ambient);
    assert.equal(connect.kind, "connect");
    if (connect.kind === "connect") {
      assert.equal(connect.options.room, "file-room");
      assert.equal(connect.options.password, "file-secret");
    }

    const demo = parseCliArgs(["demo", "--env-file", filePath, "--transport", "webrtc"], ambient);
    assert.equal(demo.kind, "demo");
    if (demo.kind === "demo") {
      assert.equal(demo.room, "file-room");
      assert.equal(demo.password, "file-secret");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("parseCliArgs parses set-status with structured work metadata, repeated/csv lists, --clear, and validation", () => {
  const env = { HOME: "/home/steve", NINJA_ROOM: "ambient-room" } as NodeJS.ProcessEnv;

  assert.match(helpText(), /ninja-p2p set-status --id codex busy/);

  // Full work metadata with both CSV and repeated --owns / --dirty; NINJA_ROOM does not hijack routing.
  const full = parseCliArgs([
    "set-status",
    "--id", "codex",
    "busy",
    "Implement", "work", "presence",
    "--repo", "ninja-p2p",
    "--branch", "feat/a2a-cli-ergonomics",
    "--head", "a582052",
    "--lane", "cli-core",
    "--owns", "src/cli.ts,src/cli-lib.ts",
    "--owns", "src/protocol.ts",
    "--dirty", "src/vdo-bridge.ts,src/peer-registry.ts",
    "--dirty", "src/agent-state.ts",
    "--gpu", "rtx4090",
    "--host-busy", "vitest",
    "--ttl", "1800",
    "--json",
  ], env);
  assert.equal(full.kind, "set-status");
  if (full.kind !== "set-status") return;
  assert.equal(full.stateDir, path.join("/home/steve", ".ninja-p2p", "codex"));
  assert.equal(full.status, "busy");
  assert.equal(full.detail, "Implement work presence");
  assert.equal(full.json, true);
  assert.ok(full.work && typeof full.work.updatedAt === "number");
  assert.equal(full.work.task, "Implement work presence");
  assert.equal(full.work.repo, "ninja-p2p");
  assert.equal(full.work.branch, "feat/a2a-cli-ergonomics");
  assert.equal(full.work.head, "a582052");
  assert.equal(full.work.lane, "cli-core");
  assert.deepEqual(full.work.owns, ["src/cli.ts", "src/cli-lib.ts", "src/protocol.ts"]);
  assert.deepEqual(full.work.dirty, ["src/vdo-bridge.ts", "src/peer-registry.ts", "src/agent-state.ts"]);
  assert.equal(full.work.gpu, "rtx4090");
  assert.equal(full.work.hostBusy, "vitest");
  assert.equal(full.work.ttlSec, 1800);

  // Synthesizes compact human-readable detail when work flags are passed without positional detail.
  const synthesized = parseCliArgs([
    "set-status", "--id", "codex", "busy",
    "--lane", "gpu-bench", "--repo", "vdoninja", "--branch", "feat/x", "--gpu", "h100",
  ], env);
  assert.equal(synthesized.kind, "set-status");
  if (synthesized.kind === "set-status") {
    assert.equal(synthesized.detail, "[gpu-bench] vdoninja@feat/x gpu:h100");
    assert.equal(synthesized.work?.task, undefined);
  }

  // --clear without work flags sets work: null.
  const cleared = parseCliArgs(["set-status", "--id", "codex", "idle", "--clear"], env);
  assert.equal(cleared.kind, "set-status");
  if (cleared.kind === "set-status") {
    assert.equal(cleared.status, "idle");
    assert.equal(cleared.detail, "");
    assert.equal(cleared.work, null);
  }

  // Simple status update without work flags or --clear leaves work undefined (preserving existing claim).
  const simple = parseCliArgs(["set-status", "--id", "codex", "busy", "Checking logs"], env);
  assert.equal(simple.kind, "set-status");
  if (simple.kind === "set-status") {
    assert.equal(simple.status, "busy");
    assert.equal(simple.detail, "Checking logs");
    assert.equal(simple.work, undefined);
  }

  // Validation errors: missing state, invalid --ttl.
  assert.throws(() => parseCliArgs(["set-status", "--id", "codex"], env), /requires a state/);
  for (const badTtl of ["0", "-5", "abc", "10s", "NaN", "Infinity"]) {
    assert.throws(
      () => parseCliArgs(["set-status", "--id", "codex", "busy", "--ttl", badTtl], env),
      /--ttl/,
    );
  }
});

test("parseCliArgs parses read --exclude-notices and --compact and formats compact inbox lines", () => {
  const env = { HOME: "/home/steve" } as NodeJS.ProcessEnv;
  const parsed = parseCliArgs(["read", "--id", "codex", "--take", "5", "--peek", "--exclude-notices", "--compact"], env);
  assert.equal(parsed.kind, "read");
  if (parsed.kind === "read") {
    assert.equal(parsed.take, 5);
    assert.equal(parsed.peek, true);
    assert.equal(parsed.excludeNotices, true);
    assert.equal(parsed.compact, true);
  }

  const ts = Date.UTC(2026, 11, 30, 3, 15, 22);
  const from = { streamId: "ag_ai5090_main", role: "agent", name: "AI-5090", instanceId: "abc" };
  assert.equal(
    formatCompactInboxMessage({ v: 1, id: "m1", type: "chat", from, to: null, topic: null, ts, payload: { text: "hello room" } }),
    "[03:15:22] chat ag_ai5090_main -> room: hello room",
  );
  assert.equal(
    formatCompactInboxMessage({
      v: 1, id: "m2", type: "event", from, to: null, topic: null, ts,
      payload: { kind: "file_delivered", name: "patch.diff", savedPath: "/tmp/patch.diff" },
    }),
    "[03:15:22] event ag_ai5090_main: file_delivered patch.diff -> /tmp/patch.diff",
  );
  assert.equal(
    formatCompactInboxMessage({
      v: 1, id: "m3", type: "event", from, to: null, topic: null, ts,
      payload: { kind: "peer_updated", status: "busy", statusDetail: "Running tests" },
    }),
    "[03:15:22] event ag_ai5090_main: peer_updated (busy) — Running tests",
  );
});
