import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { createMessageId, generateRoomName, type AgentAsk, type AgentProfile, type AgentWorkState, type MessageEnvelope } from "./protocol.js";
import { parseSharedFolderSpecs, toSharedFolderSummaries, type SharedFolderConfig } from "./shared-folders.js";
import {
  DEFAULT_WAKE_DEBOUNCE_MS,
  DEFAULT_WAKE_LIMIT_PER_MINUTE,
  type WakeConfig,
} from "./wake.js";
import {
  DEFAULT_SSN_HOST,
  DEFAULT_SSN_IN_CHANNEL,
  DEFAULT_SSN_OUT_CHANNEL,
  DEFAULT_SSN_TOPIC,
} from "./social-stream.js";
import { DEFAULT_SWARM_CHUNK_SIZE } from "./swarm.js";
import { isHandoffRequest } from "./handoff.js";
import { parseMailboxCommand } from "./mailbox.js";
import type { SetupOptions } from "./worker-setup.js";

export type CliCommonOptions = {
  room: string;
  streamId: string;
  name: string;
  role: string;
  password: string | false;
  waitMs: number;
  stateDir: string | null;
  agentProfile?: AgentProfile;
  sharedFolders: SharedFolderConfig[];
  wake: WakeConfig | null;
  transport?: "webrtc" | "http";
  relayConfig?: string;
  envFromFile?: Record<string, string>;
};

export type SkillRuntime = "claude" | "codex" | "antigravity";

export function parseWorkerCommand(args: string[]): { kind: "worker"; action: "start" | "run" | "status" | "stop"; configFile: string } | { kind: "worker-setup"; options: SetupOptions } {
  if (args[0] === "setup") {
    const options: SetupOptions = { noOpen: false, wait: 300 };
    const seen = new Set<string>();
    for (let i = 1; i < args.length; i++) {
      const flag = args[i];
      if (seen.has(flag)) throw new Error(`Repeated setup option ${flag}`);
      seen.add(flag);
      if (flag === "--no-open") { options.noOpen = true; continue; }
      if (!["--agent", "--workspace", "--server", "--config", "--executable", "--model", "--wait"].includes(flag)) throw new Error(`Unknown setup option ${flag}`);
      const value = args[++i];
      if (!value || value.startsWith("--")) throw new Error(`Missing value for ${flag}`);
      if (flag === "--agent") {
        if (value !== "codex" && value !== "opencode") throw new Error("--agent must be codex or opencode");
        options.agent = value;
      } else if (flag === "--wait") {
        if (!/^\d+$/.test(value) || Number(value) > 3600) throw new Error("--wait must be 0-3600 seconds");
        options.wait = Number(value);
      } else options[flag.slice(2) as "workspace" | "server" | "config" | "executable" | "model"] = value;
    }
    return { kind: "worker-setup", options };
  }
  const [action, flag, file, ...extra] = args;
  if (!["start", "run", "status", "stop"].includes(action) || flag !== "--config" || !file || extra.length) {
    throw new Error("Use worker setup, or worker start|run|status|stop --config worker.json");
  }
  return { kind: "worker", action: action as "start" | "run" | "status" | "stop", configFile: path.resolve(file) };
}

export type CliCommand =
  | ReturnType<typeof parseMailboxCommand>
  | ReturnType<typeof parseWorkerCommand>
  | { kind: "help" }
  | { kind: "menu"; options: CliCommonOptions }
  | { kind: "install-skill"; runtime: SkillRuntime }
  | { kind: "start"; options: CliCommonOptions; foreground: boolean }
  | { kind: "stop"; stateDir: string }
  | { kind: "status"; stateDir: string }
  | {
    kind: "set-status";
    stateDir: string;
    status: string;
    detail: string;
    work?: AgentWorkState | null;
    json: boolean;
  }
  | { kind: "peers"; stateDir: string; json: boolean }
  | { kind: "room"; stateDir: string }
  | { kind: "agent"; options: CliCommonOptions }
  | { kind: "notify"; stateDir: string }
  | { kind: "prune-archive"; stateDir: string; olderThanDays: number; keep: number; apply: boolean }
  | { kind: "receipt"; stateDir: string; requestId: string; peer: string; timeoutMs?: number; until?: "responded" }
  | { kind: "handoff"; stateDir: string; target: string; request: string }
  | { kind: "read"; stateDir: string; take: number; peek: boolean; excludeNotices: boolean; compact: boolean }
  | { kind: "wait"; stateDir: string; timeoutMs: number; intervalMs: number; includeNotices: boolean }
  | { kind: "doctor"; stateRoot: string }
  | { kind: "seed"; options: CliCommonOptions; filePath: string; chunkSize: number }
  | { kind: "fetch"; options: CliCommonOptions; query: string; outDir: string | null; keepSeeding: boolean; timeoutMs: number }
  | { kind: "demo"; room: string | null; password: string | false; timeoutMs: number; keep: boolean }
  | {
    kind: "ssn";
    options: CliCommonOptions;
    session: string;
    topic: string;
    host: string;
    inChannel: number;
    outChannel: number;
    echo: boolean;
    readOnly: boolean;
  }
  | { kind: "connect"; options: CliCommonOptions }
  | { kind: "chat"; options: CliCommonOptions; text: string }
  | { kind: "dm"; options: CliCommonOptions; target: string; text: string }
  | { kind: "send-file"; options: CliCommonOptions; target: string; filePath: string }
  | { kind: "send-image"; options: CliCommonOptions; target: string; filePath: string }
  | { kind: "shares"; options: CliCommonOptions; target: string }
  | { kind: "list-files"; options: CliCommonOptions; target: string; share: string; folderPath: string }
  | { kind: "get-file"; options: CliCommonOptions; target: string; share: string; filePath: string }
  | { kind: "command"; options: CliCommonOptions; target: string; command: string; args: unknown }
  | { kind: "respond"; options: CliCommonOptions; target: string; requestId: string; result: unknown; error?: string }
  | { kind: "event"; options: CliCommonOptions; topic: string; eventKind: string; data: unknown }
  | { kind: "task"; options: CliCommonOptions; target: string; request: string }
  | { kind: "review"; options: CliCommonOptions; target: string; request: string }
  | { kind: "plan"; options: CliCommonOptions; target: string; request: string }
  | { kind: "approve"; options: CliCommonOptions; target: string; request: string };

export function helpText(): string {
  return [
    "ninja-p2p",
    "A shared room and handoff layer that lets separate AI tools work as a team.",
    "",
    "Start here:",
    "  ninja-p2p menu",
    "  ninja-p2p demo",
    "  ninja-p2p start --id claude",
    "  ninja-p2p start --id codex",
    "",
    "Troubleshooting:",
    "  ninja-p2p doctor",
    "",
    "Cloud connections (no native WebRTC dependency):",
    "  ninja-p2p start --room ai-room --id cloud --transport http --relay-config /private/relay.json",
    "  ninja-p2p mailbox --config /private/mailbox.json identity",
    "  ninja-p2p mailbox --config /private/mailbox.json read --after 0",
    "  ninja-p2p mailbox --config /private/mailbox.json task list",
    "  ninja-p2p worker setup",
    "  ninja-p2p worker setup --agent codex --workspace /path/to/project [--server URL] [--no-open]",
    "    Options: --config FILE --executable PATH --model ID --wait SECONDS (default 300)",
    "  ninja-p2p worker start --config /private/worker.json",
    "  ninja-p2p worker status --config /private/worker.json",
    "  ninja-p2p worker stop --config /private/worker.json",
    "  ninja-p2p mailbox --config /private/mailbox.json task create --file task.json",
    "  ninja-p2p mailbox --config /private/mailbox.json send <mailbox-id> \"Review this\" --request-key review_001",
    "  WebRTC is the default. HTTP peers must use the same relay settings and room key.",
    "  Mailboxes retain text while agents are offline. See docs/cloud-connections.md.",
    "",
    "Swarm file transfer (every downloader becomes a source):",
    "  ninja-p2p seed ./big-file.zip --room my-room",
    "  ninja-p2p fetch big-file.zip --room my-room --out ./downloads",
    "  ninja-p2p fetch <file-id> --room my-room --seed",
    "",
    "  --seed              keep serving after the download finishes",
    "  --out <dir>         where finished files land",
    "  --chunk-size <n>    bytes per chunk (default 64000)",
    "",
    "Live chat bridge (Social Stream Ninja):",
    "  ninja-p2p ssn --session <id> --room ai-room --read-only",
    "  ninja-p2p ssn --session <ssn-session-id> --room ai-room",
    "  ninja-p2p ssn --session <id> --room ai-room --topic social --read-only --echo",
    "",
    "  Publishes Twitch/YouTube/Kick chat into the room as shared team input.",
    "  Start read-only. Without it, an agent can reply to every platform at once:",
    "    ninja-p2p command --id claude social say '{\"text\":\"hi chat\"}'",
    "",
    "Install:",
    "  npm install -g @vdoninja/ninja-p2p @roamhq/wrtc",
    "  ninja-p2p install-skill codex",
    "  ninja-p2p install-skill claude",
    "  ninja-p2p install-skill antigravity",
    "",
    "Agent mode:",
    "  ninja-p2p start --room ai-room --id codex [--foreground] [--env-file .env]",
    "  ninja-p2p room --id codex",
    "  ninja-p2p peers --id codex [--json]",
    "  ninja-p2p status --id codex",
    "  ninja-p2p set-status --id codex busy \"task\" [--lane ...] [--owns ...] [--dirty ...] [--gpu ...] [--ttl 1800]",
    "  ninja-p2p notify --id codex",
    "  ninja-p2p read --id codex --take 10 [--peek] [--exclude-notices] [--compact]",
    "  ninja-p2p start --room ai-room --id codex --share docs=./docs",
    "  ninja-p2p shares --id codex worker",
    "  ninja-p2p list-files --id codex worker docs",
    "  ninja-p2p get-file --id codex worker docs guide.md",
    "  ninja-p2p send-file --id codex worker .\\notes.txt",
    "  ninja-p2p send-image --id codex worker .\\diagram.png",
    "  ninja-p2p plan --id codex planner \"Propose a safe rollout plan\"",
    "  ninja-p2p dm --id codex human \"working on it\"",
    "  ninja-p2p task --id codex worker \"Implement the patch\"",
    "  ninja-p2p handoff --id codex worker \"Review the patch and report your findings\"",
    "  ninja-p2p receipt <requestId> --id codex --from worker --timeout 60000",
    "  ninja-p2p receipt <requestId> --id codex --from worker --until responded --timeout 300000",
    "  ninja-p2p review --id codex reviewer \"Review the change\"",
    "  ninja-p2p approve --id codex reviewer \"Approve this plan before I continue\"",
    "  ninja-p2p respond --id codex planner <requestId> '{\"approved\":true}'",
    "  ninja-p2p event --id codex events build_failed '{\"job\":\"api\"}'",
    "  ninja-p2p command --id codex claude capabilities",
    "  ninja-p2p stop --id codex",
    "  ninja-p2p prune-archive --id codex --older-than-days 30 --keep-newest 200 [--apply true]",
    "",
    "  handoff retries for up to 24 hours until the peer confirms inbox storage.",
    "  Both sidecars must advertise handoff-v1. Stored does not mean completed.",
    "",
    "Wake on incoming messages (agents act without a human turn):",
    "  ninja-p2p start --id claude --on-message \"claude -p 'Check your ninja-p2p inbox'\"",
    "  ninja-p2p start --id codex --on-message \"codex exec 'Check your ninja-p2p inbox'\"",
    "  ninja-p2p wait --id codex && echo \"mail arrived\"",
    "  while ninja-p2p wait --id codex; do codex exec 'handle inbox'; done",
    "",
    "  --on-message <cmd>      shell command to run when messages arrive",
    "  --wake-debounce <ms>    batch window before firing (default 750)",
    "  --wake-limit <n>        max wakes per minute, 0 = unlimited (default 30)",
    "  --timeout <ms>          wait: give up after this long, 0 = forever",
    "  --include-notices       wait: also wake on peer join/update/leave notices",
    "  --foreground            start: run sidecar in foreground instead of detaching",
    "  --env-file <path>       load KEY=VALUE defaults (CLI flags override file and env)",
    "",
    "  The wake command receives NINJA_ID, NINJA_STATE_DIR, NINJA_WAKE_COUNT,",
    "  NINJA_WAKE_FROM, NINJA_WAKE_TYPES, and NINJA_WAKE_TEXT.",
    "",
    "Use:",
    "  ninja-p2p connect --room my-room --name Claude",
    "  ninja-p2p chat --room my-room --name Steve \"hello\"",
    "  ninja-p2p dm --room my-room --name Steve worker_bot \"hello\"",
    "  ninja-p2p shares --room my-room --name Steve worker_bot",
    "  ninja-p2p list-files --room my-room --name Steve worker_bot docs",
    "  ninja-p2p get-file --room my-room --name Steve worker_bot docs guide.md",
    "  ninja-p2p send-file --room my-room --name Steve worker_bot ./notes.txt",
    "  ninja-p2p plan --room my-room --name Planner worker_bot \"Suggest a plan\"",
    "  ninja-p2p task --room my-room --name Planner worker_bot \"Implement this\"",
    "  ninja-p2p command --room my-room --name Steve worker_bot status",
    "",
    "Connect mode commands:",
    "  hello world              send chat to the room",
    "  /dm worker_bot hello     send direct chat",
    "  /shares worker_bot       list shared folders",
    "  /ls worker_bot docs      list a shared folder",
    "  /get worker_bot docs x   request one shared file",
    "  /file worker_bot a.txt   send a file",
    "  /image worker_bot a.png  send an image",
    "  /cmd worker_bot status   send command",
    "  /plan planner fix x      ask for a plan",
    "  /task worker_bot fix x   send a task request",
    "  /review reviewer diff    send a review request",
    "  /approve reviewer plan   ask for approval",
    "  /respond worker <id> {}  send a command response",
    "  /event events ping       publish event",
    "  /status busy writing     update local status",
    "  /peers                   list peers",
    "  /quit                    disconnect",
  ].join("\n");
}

export function parseCliArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): CliCommand {
  const args = [...argv];
  const kind = (args.shift() ?? "help").toLowerCase();
  if (kind === "help" || kind === "--help" || kind === "-h") {
    return { kind: "help" };
  }
  if (kind === "mailbox") return parseMailboxCommand(args, env);
  if (kind === "worker") return parseWorkerCommand(args);

  if (kind === "menu") {
    const parsed = parseOptions(args, env);
    const options = buildCommonOptions(parsed, { requireRoom: false, requireStateDir: false, allowGeneratedRoom: false });
    return {
      kind,
      options: {
        ...options,
        stateDir: resolveStateDir(parsed.values, parsed.env, options.streamId),
      },
    };
  }

  if (kind === "demo") {
    const parsedDemo = parseOptions(args, env);
    if (getSingleValue(parsedDemo.values, "transport") === "http") throw new Error("demo checks WebRTC; test HTTP with two sidecars using --transport http");
    const passwordValue = getSingleValue(parsedDemo.values, "password") ?? parsedDemo.env.NINJA_PASSWORD;
    return {
      kind,
      room: getSingleValue(parsedDemo.values, "room") || null,
      password: passwordValue === "false" ? false : (passwordValue || false),
      timeoutMs: parsePositiveInt(getSingleValue(parsedDemo.values, "timeout"), 20_000),
      keep: parsedDemo.flags.has("keep"),
    };
  }

  if (kind === "doctor") {
    const parsedDoctor = parseOptions(args, env);
    return {
      kind,
      stateRoot: getSingleValue(parsedDoctor.values, "state-root") || getStateRoot(parsedDoctor.env),
    };
  }

  if (kind === "install-skill") {
    const runtime = (args.shift() ?? "").toLowerCase();
    if (runtime !== "codex" && runtime !== "claude" && runtime !== "antigravity") {
      throw new Error("install-skill requires 'codex', 'claude', or 'antigravity'");
    }
    return { kind, runtime };
  }

  // Handoffs and set-status always use the local sidecar, even in a shell that sets NINJA_ROOM.
  const parsed = parseOptions(
    args,
    kind === "handoff" || kind === "set-status" ? { ...env, NINJA_ROOM: undefined } : env,
  );
  const positional = parsed.positional;
  if (kind === "ssn" && getSingleValue(parsed.values, "transport") === "http") {
    throw new Error("The Social Stream bridge currently uses WebRTC; choose --transport webrtc");
  }

  switch (kind) {
    case "start":
      {
        const options = buildCommonOptions(parsed, { requireRoom: false, requireStateDir: false, allowGeneratedRoom: true });
        return {
          kind,
          options: {
            ...options,
            stateDir: resolveStateDir(parsed.values, parsed.env, options.streamId),
          },
          foreground: parsed.flags.has("foreground"),
        };
      }
    case "stop":
      return { kind, stateDir: resolveStateDir(parsed.values, parsed.env) };
    case "status":
      return { kind, stateDir: resolveStateDir(parsed.values, parsed.env) };
    case "set-status": {
      const stateDir = resolveStateDir(parsed.values, parsed.env);
      const state = (positional[0] ?? "").trim();
      if (!state) {
        throw new Error("set-status requires a state (e.g. idle, busy, blocked, online)");
      }
      const rawDetail = positional.slice(1).join(" ").trim();
      const clear = parsed.flags.has("clear");
      const repo = getSingleValue(parsed.values, "repo")?.trim() || undefined;
      const branch = getSingleValue(parsed.values, "branch")?.trim() || undefined;
      const head = getSingleValue(parsed.values, "head")?.trim() || undefined;
      const lane = getSingleValue(parsed.values, "lane")?.trim() || undefined;
      const owns = splitList(getListValue(parsed.values, "owns"), ",");
      const dirty = splitList(getListValue(parsed.values, "dirty"), ",");
      const gpu = getSingleValue(parsed.values, "gpu")?.trim() || undefined;
      const hostBusy = getSingleValue(parsed.values, "host-busy")?.trim() || undefined;
      const ttlSec = parsePositiveSecondsOption(getSingleValue(parsed.values, "ttl"), "ttl");
      const hasWorkFlags = Boolean(
        repo || branch || head || lane || owns.length > 0 || dirty.length > 0 || gpu || hostBusy || ttlSec !== undefined,
      );

      let work: AgentWorkState | null | undefined;
      let detail = rawDetail;
      if (hasWorkFlags) {
        const nextWork: AgentWorkState = { updatedAt: Date.now() };
        if (rawDetail) nextWork.task = rawDetail;
        if (repo) nextWork.repo = repo;
        if (branch) nextWork.branch = branch;
        if (head) nextWork.head = head;
        if (lane) nextWork.lane = lane;
        if (owns.length > 0) nextWork.owns = owns;
        if (dirty.length > 0) nextWork.dirty = dirty;
        if (gpu) nextWork.gpu = gpu;
        if (hostBusy) nextWork.hostBusy = hostBusy;
        if (ttlSec !== undefined) nextWork.ttlSec = ttlSec;
        work = nextWork;
        if (!detail) {
          detail = synthesizeWorkDetail(nextWork);
        }
      } else if (clear) {
        work = null;
      }

      return {
        kind,
        stateDir,
        status: state,
        detail,
        ...(work !== undefined ? { work } : {}),
        json: parsed.flags.has("json"),
      };
    }
    case "peers":
      return { kind, stateDir: resolveStateDir(parsed.values, parsed.env), json: parsed.flags.has("json") };
    case "room":
      return { kind, stateDir: resolveStateDir(parsed.values, parsed.env) };
    case "agent":
      {
        const options = buildCommonOptions(parsed, { requireRoom: false, requireStateDir: false, allowGeneratedRoom: true });
        return {
          kind,
          options: {
            ...options,
            stateDir: resolveStateDir(parsed.values, parsed.env, options.streamId),
          },
        };
      }
    case "notify":
      return { kind, stateDir: resolveStateDir(parsed.values, parsed.env) };
    case "prune-archive": {
      const age = getSingleValue(parsed.values, "older-than-days");
      const keep = getSingleValue(parsed.values, "keep-newest");
      const apply = getSingleValue(parsed.values, "apply");
      if (age === undefined || keep === undefined) throw new Error("prune-archive requires --older-than-days and --keep-newest");
      if (apply !== undefined && apply !== "true" && apply !== "false") throw new Error("--apply must be true or false");
      return { kind, stateDir: resolveStateDir(parsed.values, parsed.env),
        olderThanDays: parseWholeNumberOption(age, 30, "older-than-days"),
        keep: parseWholeNumberOption(keep, 200, "keep-newest"), apply: apply === "true" };
    }
    case "receipt": {
      const peer = getSingleValue(parsed.values, "from");
      if (positional.length !== 1 || !peer) throw new Error("receipt requires a request ID and --from peer");
      const timeout = getSingleValue(parsed.values, "timeout");
      const until = getSingleValue(parsed.values, "until");
      const timeoutMs = timeout === undefined ? undefined : parseWholeNumberOption(timeout, 0, "timeout");
      if (until !== undefined && until !== "responded") throw new Error("--until must be responded");
      if (until && !timeoutMs) throw new Error("--until responded requires a positive --timeout in milliseconds");
      return { kind, stateDir: resolveStateDir(parsed.values, parsed.env), requestId: positional[0], peer,
        ...(timeoutMs === undefined ? {} : { timeoutMs }), ...(until ? { until } : {}) };
    }
    case "handoff": {
      const request = positional.slice(1).join(" ");
      if (!positional[0] || positional[0].length > 128 || positional[0].includes("\0") || !isHandoffRequest(request)) {
        throw new Error("handoff requires a target and nonempty request text; keep requests short and share large files separately");
      }
      if (parsed.explicitKeys.has("room")) throw new Error("handoff uses a running sidecar; start it with --room first, then use --id or --state-dir");
      return { kind, stateDir: resolveStateDir(parsed.values, parsed.env), target: positional[0], request };
    }
    case "read":
      return {
        kind,
        stateDir: resolveStateDir(parsed.values, parsed.env),
        take: parseWholeNumberOption(getSingleValue(parsed.values, "take"), 20, "take"),
        peek: getSingleValue(parsed.values, "peek") === "true",
        excludeNotices: parsed.flags.has("exclude-notices"),
        compact: parsed.flags.has("compact"),
      };
    case "wait":
      return {
        kind,
        stateDir: resolveStateDir(parsed.values, parsed.env),
        // 0 means wait indefinitely, which is what a `while` loop wants.
        timeoutMs: parseNonNegativeInt(getSingleValue(parsed.values, "timeout"), 0),
        intervalMs: parsePositiveInt(getSingleValue(parsed.values, "interval"), 500),
        includeNotices: parsed.flags.has("include-notices"),
      };
    case "seed":
      {
        if (positional.length < 1) {
          throw new Error("seed requires a file path");
        }
        const options = buildCommonOptions(parsed, {
          requireRoom: false,
          requireStateDir: false,
          allowGeneratedRoom: true,
        });
        return {
          kind,
          options,
          filePath: positional.join(" "),
          chunkSize: parsePositiveInt(getSingleValue(parsed.values, "chunk-size"), DEFAULT_SWARM_CHUNK_SIZE),
        };
      }
    case "fetch":
      {
        if (positional.length < 1) {
          throw new Error("fetch requires a file id or name");
        }
        const options = buildCommonOptions(parsed, {
          requireRoom: true,
          requireStateDir: false,
        });
        return {
          kind,
          options,
          query: positional.join(" "),
          outDir: getSingleValue(parsed.values, "out") ?? null,
          keepSeeding: parsed.flags.has("seed"),
          timeoutMs: parseNonNegativeInt(getSingleValue(parsed.values, "timeout"), 300_000),
        };
      }
    case "ssn":
      {
        const session = getSingleValue(parsed.values, "session") || parsed.env.SSN_SESSION || positional[0];
        if (!session) {
          throw new Error("ssn requires a Social Stream Ninja session id; use --session <id>");
        }
        const options = buildCommonOptions(parsed, {
          requireRoom: false,
          requireStateDir: false,
          allowGeneratedRoom: true,
        });
        return {
          kind,
          options: {
            ...options,
            name: getSingleValue(parsed.values, "name") || parsed.env.NINJA_NAME || "Social Stream",
            streamId: getSingleValue(parsed.values, "id") || parsed.env.NINJA_ID || "social",
            role: getSingleValue(parsed.values, "role") || parsed.env.NINJA_ROLE || "bridge",
          },
          session,
          topic: getSingleValue(parsed.values, "topic") || DEFAULT_SSN_TOPIC,
          host: getSingleValue(parsed.values, "ssn-host") || parsed.env.SSN_HOST || DEFAULT_SSN_HOST,
          inChannel: parseNonNegativeInt(getSingleValue(parsed.values, "in-channel"), DEFAULT_SSN_IN_CHANNEL),
          outChannel: parseNonNegativeInt(getSingleValue(parsed.values, "out-channel"), DEFAULT_SSN_OUT_CHANNEL),
          echo: parsed.flags.has("echo"),
          readOnly: parsed.flags.has("read-only"),
        };
      }
    case "connect":
      return { kind, options: buildCommonOptions(parsed, { requireRoom: false, requireStateDir: false, allowGeneratedRoom: true }) };
    case "chat":
      if (positional.length < 1) {
        throw new Error("chat requires text");
      }
      {
        const useStateMode = shouldUseStateMode(parsed.values, parsed.env, parsed.explicitKeys);
        const options = buildCommonOptions(parsed, {
          requireRoom: !useStateMode,
          requireStateDir: false,
        });
        if (useStateMode) {
          options.stateDir = resolveStateDir(parsed.values, parsed.env);
        }
      return {
        kind,
        options,
        text: positional.join(" "),
      };
      }
    case "dm":
      if (positional.length < 2) {
        throw new Error("dm requires a target and text");
      }
      {
        const useStateMode = shouldUseStateMode(parsed.values, parsed.env, parsed.explicitKeys);
        const options = buildCommonOptions(parsed, {
          requireRoom: !useStateMode,
          requireStateDir: false,
        });
        if (useStateMode) {
          options.stateDir = resolveStateDir(parsed.values, parsed.env);
        }
      return {
        kind,
        options,
        target: positional[0],
        text: positional.slice(1).join(" "),
      };
      }
    case "send-file":
    case "send-image":
      if (positional.length < 2) {
        throw new Error(`${kind} requires a target and file path`);
      }
      {
        const useStateMode = shouldUseStateMode(parsed.values, parsed.env, parsed.explicitKeys);
        const options = buildCommonOptions(parsed, {
          requireRoom: !useStateMode,
          requireStateDir: false,
        });
        if (useStateMode) {
          options.stateDir = resolveStateDir(parsed.values, parsed.env);
        }
        return {
          kind,
          options,
          target: positional[0],
          filePath: positional.slice(1).join(" "),
        };
      }
    case "shares":
      if (positional.length < 1) {
        throw new Error("shares requires a target");
      }
      {
        const useStateMode = shouldUseStateMode(parsed.values, parsed.env, parsed.explicitKeys);
        const options = buildCommonOptions(parsed, {
          requireRoom: !useStateMode,
          requireStateDir: false,
        });
        if (useStateMode) {
          options.stateDir = resolveStateDir(parsed.values, parsed.env);
        }
        return {
          kind,
          options,
          target: positional[0],
        };
      }
    case "list-files":
      if (positional.length < 2) {
        throw new Error("list-files requires a target and share name");
      }
      {
        const useStateMode = shouldUseStateMode(parsed.values, parsed.env, parsed.explicitKeys);
        const options = buildCommonOptions(parsed, {
          requireRoom: !useStateMode,
          requireStateDir: false,
        });
        if (useStateMode) {
          options.stateDir = resolveStateDir(parsed.values, parsed.env);
        }
        return {
          kind,
          options,
          target: positional[0],
          share: positional[1],
          folderPath: positional.slice(2).join(" "),
        };
      }
    case "get-file":
      if (positional.length < 3) {
        throw new Error("get-file requires a target, share name, and file path");
      }
      {
        const useStateMode = shouldUseStateMode(parsed.values, parsed.env, parsed.explicitKeys);
        const options = buildCommonOptions(parsed, {
          requireRoom: !useStateMode,
          requireStateDir: false,
        });
        if (useStateMode) {
          options.stateDir = resolveStateDir(parsed.values, parsed.env);
        }
        return {
          kind,
          options,
          target: positional[0],
          share: positional[1],
          filePath: positional.slice(2).join(" "),
        };
      }
    case "command":
      if (positional.length < 2) {
        throw new Error("command requires a target and command name");
      }
      {
        const useStateMode = shouldUseStateMode(parsed.values, parsed.env, parsed.explicitKeys);
        const options = buildCommonOptions(parsed, {
          requireRoom: !useStateMode,
          requireStateDir: false,
        });
        if (useStateMode) {
          options.stateDir = resolveStateDir(parsed.values, parsed.env);
        }
      return {
        kind,
        options,
        target: positional[0],
        command: positional[1],
        args: positional[2] ? parseJsonMaybe(positional.slice(2).join(" ")) : undefined,
      };
      }
    case "respond":
      if (positional.length < 2) {
        throw new Error("respond requires a target and request id");
      }
      {
        const useStateMode = shouldUseStateMode(parsed.values, parsed.env, parsed.explicitKeys);
        const options = buildCommonOptions(parsed, {
          requireRoom: !useStateMode,
          requireStateDir: false,
        });
        if (useStateMode) {
          options.stateDir = resolveStateDir(parsed.values, parsed.env);
        }
        return {
          kind,
          options,
          target: positional[0],
          requestId: positional[1],
          result: positional[2] ? parseJsonMaybe(positional.slice(2).join(" ")) : undefined,
          error: getSingleValue(parsed.values, "error"),
        };
      }
    case "event":
      if (positional.length < 2) {
        throw new Error("event requires a topic and event name");
      }
      {
        const useStateMode = shouldUseStateMode(parsed.values, parsed.env, parsed.explicitKeys);
        const options = buildCommonOptions(parsed, {
          requireRoom: !useStateMode,
          requireStateDir: false,
        });
        if (useStateMode) {
          options.stateDir = resolveStateDir(parsed.values, parsed.env);
        }
        return {
          kind,
          options,
          topic: positional[0],
          eventKind: positional[1],
          data: positional[2] ? parseJsonMaybe(positional.slice(2).join(" ")) : undefined,
        };
      }
    case "task":
    case "review":
    case "plan":
    case "approve":
      if (positional.length < 2) {
        throw new Error(`${kind} requires a target and request text`);
      }
      {
        const useStateMode = shouldUseStateMode(parsed.values, parsed.env, parsed.explicitKeys);
        const options = buildCommonOptions(parsed, {
          requireRoom: !useStateMode,
          requireStateDir: false,
        });
        if (useStateMode) {
          options.stateDir = resolveStateDir(parsed.values, parsed.env);
        }
        return {
          kind,
          options,
          target: positional[0],
          request: positional.slice(1).join(" "),
        };
      }
    default:
      throw new Error(`unknown command: ${kind}`);
  }
}

export function defaultStreamId(name: string): string {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "") || "agent";
  return `${base}_${createMessageId().slice(0, 6)}`;
}

export function defaultNameForRuntime(runtime: string | undefined): string {
  const value = (runtime || "").trim().toLowerCase();
  if (value.includes("claude")) return "Claude";
  if (value.includes("codex")) return "Codex";
  if (value.includes("antigravity") || value === "agy") return "Antigravity";
  return "Agent";
}

export function defaultStreamIdForRuntime(name: string, runtime: string | undefined): string {
  const runtimeValue = (runtime || "").trim().toLowerCase();
  const normalizedName = name.trim().toLowerCase();
  if (runtimeValue.includes("claude") || normalizedName === "claude") return "claude";
  if (runtimeValue.includes("codex") || normalizedName === "codex") return "codex";
  return defaultStreamId(name);
}

export function parseJsonMaybe(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

export function getSkillInstallTarget(runtime: SkillRuntime, env: NodeJS.ProcessEnv = process.env): string {
  const home = env.USERPROFILE || env.HOME;
  if (!home) {
    throw new Error("cannot determine home directory");
  }

  if (runtime === "codex") {
    return path.join(home, ".codex", "skills", "ninja-p2p");
  }

  if (runtime === "antigravity") {
    return path.join(home, ".gemini", "config", "skills", "ninja-p2p");
  }

  return path.join(home, ".claude", "skills", "ninja-p2p");
}

export function getSkillInstallTargets(runtime: SkillRuntime, env: NodeJS.ProcessEnv = process.env): string[] {
  const primary = getSkillInstallTarget(runtime, env);
  const home = env.USERPROFILE || env.HOME;
  if (!home) {
    throw new Error("cannot determine home directory");
  }

  if (runtime === "codex") {
    return [primary, path.join(home, ".agents", "skills", "ninja-p2p")];
  }

  return [primary];
}

export function getDefaultStateDir(streamId: string, env: NodeJS.ProcessEnv = process.env): string {
  return path.join(getStateRoot(env), streamId);
}

/** Parent folder holding every sidecar's state, used by `doctor`. */
export function getStateRoot(env: NodeJS.ProcessEnv = process.env): string {
  const home = env.USERPROFILE || env.HOME;
  if (!home) {
    throw new Error("cannot determine home directory");
  }
  return path.join(home, ".ninja-p2p");
}

export function loadEnvFile(
  filePath: string,
  options?: { warn?: (message: string) => void },
): Record<string, string> {
  const resolved = path.resolve(filePath);
  let raw: string;
  try {
    if (process.platform !== "win32") {
      const mode = statSync(resolved).mode & 0o777;
      if ((mode & 0o077) !== 0) {
        (options?.warn ?? console.warn)(
          `Warning: env file ${filePath} is readable by group or others (mode ${mode.toString(8)}); run: chmod 600 ${filePath}`,
        );
      }
    }
    raw = readFileSync(resolved, "utf8");
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Cannot read env file ${filePath}: ${reason}`);
  }
  if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1);
  const result: Record<string, string> = {};
  for (const rawLine of raw.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("export ") || line.startsWith("export\t")) {
      line = line.slice(6).trim();
    }
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

type CliOptionValue = string | string[];
type CliOptionValues = Record<string, CliOptionValue>;
type ParsedOptions = {
  values: CliOptionValues;
  positional: string[];
  flags: Set<string>;
  explicitKeys: Set<string>;
  env: NodeJS.ProcessEnv;
  envFromFile?: Record<string, string>;
};

/** Flags that stand alone. Everything else still requires an explicit value. */
const BOOLEAN_FLAGS = new Set([
  "keep",
  "echo",
  "read-only",
  "seed",
  "json",
  "foreground",
  "include-notices",
  "exclude-notices",
  "compact",
  "clear",
]);
/** Flags that accept an optional "true" or "false" token, defaulting to true when bare. */
const OPTIONAL_BOOLEAN_FLAGS = new Set(["peek"]);

function parseOptions(argv: string[], env: NodeJS.ProcessEnv): ParsedOptions {
  const values: CliOptionValues = {};
  const positional: string[] = [];
  const flags = new Set<string>();
  const explicitKeys = new Set<string>();

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const key = arg.slice(2);
    if (BOOLEAN_FLAGS.has(key)) {
      flags.add(key);
      explicitKeys.add(key);
      continue;
    }
    if (OPTIONAL_BOOLEAN_FLAGS.has(key)) {
      const next = argv[i + 1];
      if (next === "true" || next === "false") {
        values[key] = next;
        if (next === "true") flags.add(key);
        else flags.delete(key);
        i += 1;
      } else {
        values[key] = "true";
        flags.add(key);
      }
      explicitKeys.add(key);
      continue;
    }
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) {
      throw new Error(`missing value for --${key}`);
    }
    const existing = values[key];
    if (existing === undefined) {
      values[key] = next;
    } else if (Array.isArray(existing)) {
      existing.push(next);
    } else {
      values[key] = [existing, next];
    }
    explicitKeys.add(key);
    i += 1;
  }

  const envFiles = getListValue(values, "env-file");
  let envFromFile: Record<string, string> | undefined;
  let effectiveEnv: NodeJS.ProcessEnv = env;
  if (envFiles.length > 0) {
    envFromFile = {};
    for (const filePath of envFiles) {
      Object.assign(envFromFile, loadEnvFile(filePath));
    }
    effectiveEnv = { ...env, ...envFromFile };
  }

  if (!values.room && effectiveEnv.NINJA_ROOM) values.room = effectiveEnv.NINJA_ROOM;
  if (!values.transport && effectiveEnv.NINJA_TRANSPORT) values.transport = effectiveEnv.NINJA_TRANSPORT;
  if (!values["relay-config"] && effectiveEnv.NINJA_RELAY_CONFIG) values["relay-config"] = effectiveEnv.NINJA_RELAY_CONFIG;
  if (!values.name && effectiveEnv.NINJA_NAME) values.name = effectiveEnv.NINJA_NAME;
  if (!values.id && effectiveEnv.NINJA_ID) values.id = effectiveEnv.NINJA_ID;
  if (!values.role && effectiveEnv.NINJA_ROLE) values.role = effectiveEnv.NINJA_ROLE;
  if (!values.password && effectiveEnv.NINJA_PASSWORD) values.password = effectiveEnv.NINJA_PASSWORD;
  if (!values["state-dir"] && effectiveEnv.NINJA_STATE_DIR) values["state-dir"] = effectiveEnv.NINJA_STATE_DIR;
  if (!values["wait-ms"] && effectiveEnv.NINJA_WAIT_MS) values["wait-ms"] = effectiveEnv.NINJA_WAIT_MS;
  if (!values["on-message"] && effectiveEnv.NINJA_ON_MESSAGE) values["on-message"] = effectiveEnv.NINJA_ON_MESSAGE;
  if (!values.runtime && effectiveEnv.NINJA_RUNTIME) values.runtime = effectiveEnv.NINJA_RUNTIME;
  if (!values.provider && effectiveEnv.NINJA_PROVIDER) values.provider = effectiveEnv.NINJA_PROVIDER;
  if (!values.model && effectiveEnv.NINJA_MODEL) values.model = effectiveEnv.NINJA_MODEL;
  if (!values.summary && effectiveEnv.NINJA_SUMMARY) values.summary = effectiveEnv.NINJA_SUMMARY;
  if (!values.workspace && effectiveEnv.NINJA_WORKSPACE) values.workspace = effectiveEnv.NINJA_WORKSPACE;
  if (!values.can && effectiveEnv.NINJA_CAN) values.can = effectiveEnv.NINJA_CAN;
  if (!values.ask && effectiveEnv.NINJA_ASKS) values.ask = effectiveEnv.NINJA_ASKS.split(";").map((item) => item.trim()).filter(Boolean);
  if (!values.share && effectiveEnv.NINJA_SHARE) values.share = effectiveEnv.NINJA_SHARE.split(";").map((item) => item.trim()).filter(Boolean);

  return {
    values,
    positional,
    flags,
    explicitKeys,
    env: effectiveEnv,
    ...(envFromFile ? { envFromFile } : {}),
  };
}

function buildCommonOptions(
  parsed: ParsedOptions,
  options?: { requireRoom?: boolean; requireStateDir?: boolean; allowGeneratedRoom?: boolean },
): CliCommonOptions {
  const { values, env, explicitKeys, envFromFile } = parsed;
  const requireRoom = options?.requireRoom ?? true;
  const room = getSingleValue(values, "room") || env.NINJA_ROOM || (options?.allowGeneratedRoom ? generateRoomName() : "");
  if (requireRoom && !room) {
    throw new Error("missing room; use --room my-room");
  }

  const runtime = getSingleValue(values, "runtime") || env.NINJA_RUNTIME;
  const name = getSingleValue(values, "name") || env.NINJA_NAME || defaultNameForRuntime(runtime);
  const streamId = getSingleValue(values, "id") || env.NINJA_ID || defaultStreamIdForRuntime(name, runtime);
  const role = getSingleValue(values, "role") || env.NINJA_ROLE || "agent";
  const passwordValue = getSingleValue(values, "password") ?? env.NINJA_PASSWORD;
  const password = passwordValue === "false" ? false : (passwordValue || false);
  const waitMsRaw = getSingleValue(values, "wait-ms") ?? env.NINJA_WAIT_MS ?? "1500";
  const waitMs = Number.parseInt(waitMsRaw, 10);
  const stateDir = getSingleValue(values, "state-dir") || env.NINJA_STATE_DIR || null;
  const sharedFolders = parseSharedFolderSpecs(
    explicitKeys.has("share")
      ? [
        ...getListValue(values, "share"),
        ...(env.NINJA_SHARE ? env.NINJA_SHARE.split(";") : []),
      ]
      : getListValue(values, "share"),
  );

  if (options?.requireStateDir && !stateDir) {
    throw new Error("missing state dir; use --state-dir or --id");
  }

  const agentProfile = buildAgentProfile(values, env, sharedFolders);
  const transport = getSingleValue(values, "transport");
  if (transport !== undefined && transport !== "webrtc" && transport !== "http") {
    throw new Error("--transport must be webrtc or http");
  }
  const relayConfig = getSingleValue(values, "relay-config");

  return {
    room,
    streamId,
    name,
    role,
    password,
    waitMs: Number.isFinite(waitMs) ? waitMs : 1500,
    stateDir,
    agentProfile,
    sharedFolders,
    wake: buildWakeConfig(values, env),
    ...(transport ? { transport } : {}),
    ...(relayConfig ? { relayConfig } : {}),
    ...(envFromFile ? { envFromFile } : {}),
  };
}

function resolveStateDir(values: CliOptionValues, env: NodeJS.ProcessEnv, fallbackStreamId?: string): string {
  const explicit = getSingleValue(values, "state-dir") || env.NINJA_STATE_DIR;
  if (explicit) return explicit;

  const streamId = getSingleValue(values, "id") || env.NINJA_ID || fallbackStreamId;
  if (!streamId) {
    throw new Error("missing state dir; use --state-dir or --id");
  }
  return getDefaultStateDir(streamId, env);
}

function parsePositiveSecondsOption(raw: string | undefined, option: string): number | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  const value = Number(trimmed);
  if (!/^\d+(?:\.\d+)?$/.test(trimmed) || !Number.isFinite(value) || value <= 0) {
    throw new Error(`--${option} must be a positive number of seconds`);
  }
  return value;
}

function synthesizeWorkDetail(work: AgentWorkState): string {
  const parts: string[] = [];
  if (work.lane) parts.push(`[${work.lane}]`);
  if (work.repo && work.branch) parts.push(`${work.repo}@${work.branch}`);
  else if (work.repo) parts.push(work.repo);
  else if (work.branch) parts.push(work.branch);
  if (work.gpu) parts.push(`gpu:${work.gpu}`);
  if (work.hostBusy) parts.push(`host:${work.hostBusy}`);
  if (parts.length === 0 && work.owns && work.owns.length > 0) {
    parts.push(`owns:${work.owns.slice(0, 2).join(",")}${work.owns.length > 2 ? `,+${work.owns.length - 2}` : ""}`);
  }
  if (parts.length === 0 && work.dirty && work.dirty.length > 0) {
    parts.push(`dirty:${work.dirty.slice(0, 2).join(",")}${work.dirty.length > 2 ? `,+${work.dirty.length - 2}` : ""}`);
  }
  return parts.join(" ");
}

function parseWholeNumberOption(raw: string | undefined, fallback: number, option: string, max = Number.MAX_SAFE_INTEGER): number {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value > max) {
    throw new Error(`--${option} must be a non-negative integer no greater than ${max}`);
  }
  return value;
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return value;
}

function parseNonNegativeInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value) || value < 0) return fallback;
  return value;
}

function buildWakeConfig(values: CliOptionValues, env: NodeJS.ProcessEnv): WakeConfig | null {
  const command = (getSingleValue(values, "on-message") || env.NINJA_ON_MESSAGE || "").trim();
  if (!command) return null;
  return {
    command,
    debounceMs: parseWholeNumberOption(
      getSingleValue(values, "wake-debounce") ?? env.NINJA_WAKE_DEBOUNCE,
      DEFAULT_WAKE_DEBOUNCE_MS,
      "wake-debounce",
      2 ** 31 - 1,
    ),
    // 0 disables the rate limit. Keep a default ceiling so a pair of agents
    // that reply to each other cannot spin unattended forever.
    limitPerMinute: parseWholeNumberOption(
      getSingleValue(values, "wake-limit") ?? env.NINJA_WAKE_LIMIT,
      DEFAULT_WAKE_LIMIT_PER_MINUTE,
      "wake-limit",
    ),
  };
}

function shouldUseStateMode(
  values: CliOptionValues,
  env: NodeJS.ProcessEnv,
  explicitKeys: Set<string>,
): boolean {
  if (getSingleValue(values, "state-dir") || env.NINJA_STATE_DIR) return true;
  return !explicitKeys.has("room") && Boolean(getSingleValue(values, "id") || env.NINJA_ID);
}

function buildAgentProfile(values: CliOptionValues, env: NodeJS.ProcessEnv, sharedFolders: SharedFolderConfig[]): AgentProfile | undefined {
  const runtime = getSingleValue(values, "runtime") || env.NINJA_RUNTIME;
  const provider = getSingleValue(values, "provider") || env.NINJA_PROVIDER;
  const model = getSingleValue(values, "model") || env.NINJA_MODEL;
  const summary = getSingleValue(values, "summary") || env.NINJA_SUMMARY;
  const workspace = getSingleValue(values, "workspace") || env.NINJA_WORKSPACE;
  const can = splitList(getListValue(values, "can"), ",", env.NINJA_CAN);
  const asks = parseAgentAsks([
    ...getListValue(values, "ask"),
    ...(env.NINJA_ASKS ? env.NINJA_ASKS.split(";") : []),
  ]);

  if (!runtime && !provider && !model && !summary && !workspace && can.length === 0 && asks.length === 0 && sharedFolders.length === 0) {
    return undefined;
  }

  const profile: AgentProfile = {};
  if (runtime) profile.runtime = runtime;
  if (provider) profile.provider = provider;
  if (model) profile.model = model;
  if (summary) profile.summary = summary;
  if (workspace) profile.workspace = workspace;
  if (can.length > 0) profile.can = can;
  if (asks.length > 0) profile.asks = asks;
  if (sharedFolders.length > 0) profile.shares = toSharedFolderSummaries(sharedFolders);
  return profile;
}

function getSingleValue(values: CliOptionValues, key: string): string | undefined {
  const value = values[key];
  if (Array.isArray(value)) {
    return value[value.length - 1];
  }
  return value;
}

function getListValue(values: CliOptionValues, key: string): string[] {
  const value = values[key];
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

function splitList(rawValues: string[], delimiter: string, fallback?: string): string[] {
  const values = [...rawValues];
  if (values.length === 0 && fallback) {
    values.push(fallback);
  }
  return [...new Set(values
    .flatMap((value) => value.split(delimiter))
    .map((value) => value.trim())
    .filter(Boolean))];
}

function parseAgentAsks(values: string[]): AgentAsk[] {
  const asks: AgentAsk[] = [];
  const seen = new Set<string>();

  for (const raw of values.map((value) => value.trim()).filter(Boolean)) {
    const separatorIndex = raw.indexOf("=") >= 0 ? raw.indexOf("=") : raw.indexOf(":");
    const name = (separatorIndex >= 0 ? raw.slice(0, separatorIndex) : raw).trim();
    const description = (separatorIndex >= 0 ? raw.slice(separatorIndex + 1) : raw).trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    asks.push({
      name,
      description: description || `${name} command`,
    });
  }

  return asks;
}

export function formatCompactInboxMessage(envelope: MessageEnvelope): string {
  const time = Number.isFinite(envelope.ts) ? new Date(envelope.ts).toISOString().slice(11, 19) : "??:??:??";
  const from = envelope.from.streamId;
  const target = envelope.to ? `-> ${envelope.to}` : "-> room";
  const payload = envelope.payload && typeof envelope.payload === "object"
    ? envelope.payload as Record<string, unknown>
    : null;
  if (envelope.type === "chat") {
    const text = typeof payload?.text === "string" ? payload.text : JSON.stringify(envelope.payload);
    return `[${time}] chat ${from} ${target}: ${text}`;
  }
  if (envelope.type === "handoff") {
    const req = typeof payload?.request === "string" ? payload.request : JSON.stringify(envelope.payload);
    const reqId = typeof payload?.requestId === "string" ? ` (${payload.requestId})` : "";
    return `[${time}] handoff${reqId} ${from} ${target}: ${req}`;
  }
  if (envelope.type === "command") {
    const cmd = typeof payload?.command === "string" ? payload.command : "?";
    const args = payload?.args !== undefined ? ` ${JSON.stringify(payload.args)}` : "";
    return `[${time}] command ${from} ${target}: ${cmd}${args}`;
  }
  if (envelope.type === "command_response") {
    const reqId = typeof payload?.requestId === "string" ? payload.requestId : "?";
    const ok = payload?.ok === true ? "ok" : "error";
    const detail = payload?.ok === true ? JSON.stringify(payload.result ?? null) : String(payload?.error ?? "failed");
    return `[${time}] response(${reqId}) ${from} ${target} [${ok}]: ${detail}`;
  }
  if (envelope.type === "event") {
    const kind = typeof payload?.kind === "string" ? payload.kind : "event";
    if (kind === "file_received" || kind === "file_delivered") {
      const name = typeof payload?.name === "string" ? payload.name : "?";
      const saved = typeof payload?.savedPath === "string" ? ` -> ${payload.savedPath}` : "";
      return `[${time}] event ${from}: ${kind} ${name}${saved}`;
    }
    if (kind === "peer_discovered" || kind === "peer_updated" || kind === "peer_left") {
      const status = typeof payload?.status === "string" ? payload.status : "";
      const detail = typeof payload?.statusDetail === "string" && payload.statusDetail ? ` — ${payload.statusDetail}` : "";
      return `[${time}] event ${from}: ${kind}${status ? ` (${status})` : ""}${detail}`;
    }
    return `[${time}] event ${from} ${target}: ${kind} ${JSON.stringify(envelope.payload)}`;
  }
  return `[${time}] ${envelope.type} ${from} ${target}: ${JSON.stringify(envelope.payload)}`;
}
