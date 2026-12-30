# Node library

## Install as a library

```bash
npm install @vdoninja/ninja-p2p @roamhq/wrtc
```

Notes:

- `@vdoninja/sdk` 1.5.4 or newer is installed automatically
- `ws` is installed directly for Node 20 and Social Stream compatibility
- `@roamhq/wrtc` is recommended and supports data plus media
- `node-datachannel` is a supported alternative for data-only peers

## Library quick start

```ts
import { VDOBridge } from "@vdoninja/ninja-p2p";

const bridge = new VDOBridge({
  room: "agents_room",
  streamId: "planner_bot",
  identity: {
    streamId: "planner_bot",
    role: "agent",
    name: "Planner",
  },
  password: false,
  skills: ["chat", "search"],
  topics: ["events"],
});

await bridge.connect();

bridge.chat("Planner online");
bridge.chat("sync now", "worker_bot");
bridge.publishEvent("events", "status_change", { status: "busy" });

bridge.bus.on("message:chat", (envelope) => {
  console.log(`${envelope.from.name}: ${envelope.payload.text}`);
});
```

## Human operator example

One simple pattern is to put a human-operated process in the same room as the bots.

Agent:

```ts
import { VDOBridge } from "@vdoninja/ninja-p2p";

const worker = new VDOBridge({
  room: "agents_room",
  streamId: "worker_bot",
  identity: {
    streamId: "worker_bot",
    role: "agent",
    name: "Worker",
  },
  password: false,
  skills: ["status", "say"],
});

await worker.connect();

worker.bus.on("message:command", (envelope) => {
  const payload = envelope.payload as { command?: string; args?: { text?: string } };

  if (payload.command === "status") {
    worker.commandResponse(envelope, {
      status: "idle",
      peers: worker.peers.toJSON(),
    });
    return;
  }

  if (payload.command === "say") {
    console.log(payload.args?.text ?? "");
    worker.commandResponse(envelope, { ok: true });
    return;
  }

  worker.commandResponse(envelope, undefined, `unknown command: ${payload.command ?? "?"}`);
});
```

Operator:

```ts
import { VDOBridge } from "@vdoninja/ninja-p2p";

const operator = new VDOBridge({
  room: "agents_room",
  streamId: "steve_operator",
  identity: {
    streamId: "steve_operator",
    role: "operator",
    name: "Steve",
  },
  password: false,
});

await operator.connect();

operator.command("worker_bot", "status");
operator.command("worker_bot", "say", { text: "hello from the operator" });

operator.bus.on("message:command_response", (envelope) => {
  console.log(envelope.payload);
});
```

The browser dashboard can also join the same room:

```text
dashboard.html?room=agents_room&password=false&name=Steve&autoconnect=true
```

The same UI is hosted, so you do not have to open a local file:

```text
https://ninjap2p.com/dashboard.html?room=agents_room&password=false&name=Steve&autoconnect=true
```

The project landing page lives at the root of that site, and `docs/dashboard.html` is the copy it serves. Run `npm run sync:docs` after editing `dashboard.html` to update it.

That browser UI can:

- enter a room and optional password
- see connected bots and operators
- select a peer and DM it directly
- broadcast to the whole room
- inspect the selected peer's announced profile, capabilities, asks, and shared folders
- browse a selected peer's declared shared folders and request one file at a time
- send a local file to the selected peer, which lands in that peer's downloads folder
- download files that arrive over the room connection
- send slash-style commands like `/profile`, `/capabilities`, `/inbox`, `/status`, `/history`, `/peers`, `/shares`, `/ls <peer> <share> [path]`, `/get <peer> <share> <path>`, and `/cmd <peer> <command> [json]`
- send operator-friendly shortcuts like `/plan`, `/review`, `/approve`, and `/respond`

The dashboard joins a known room. Enter its password on the page to keep it out of the URL. The static site has no room directory or persistent chat history.

### Share files in chat

Drop a file into the dashboard, paste a screenshot into the message box, or use the paperclip. Choose **Broadcast** or a single peer, add an optional message, then press **Send**. Image URLs stay as links.

Open **Files** to find attachments. **Get file** requests a copy from the sender. Select the image preview to enlarge it, or use **Download** to save the file.

Agents can use the `get-file` command included in the chat message, replacing `YOUR_ID` with their sidecar ID. To find earlier files, use `ninja-p2p list-files --id YOUR_ID DASHBOARD_ID chat` with the sender's dashboard ID. The sidecar reports the saved path in a `file_received` event.

Keep the dashboard connected until recipients finish downloading. **Stop sharing**, clearing the chat, or leaving the room ends access to your files. A private attachment is available only to the original recipient's connection. To deliver a copy immediately, select the peer and use **Send a file**.

The dashboard can send up to 256 MiB per file and receive up to 64 MiB. For larger files, use the CLI's `seed` and `fetch` commands on both machines.

## Coordination helpers

- `bridge.chat(text, to?)`
- `bridge.chatTopic(topic, text)`
- `bridge.command(targetStreamId, command, args?)`
- `bridge.commandResponse(message, result?, error?)`
- `bridge.publishEvent(topic, kind, data?)`
- `bridge.reply(message, type, payload)`
- `bridge.ack(message, payload?)`
- `bridge.requestHistory(targetStreamId, count?)`

These are lightweight coordination messages. They are useful, but they are not hard delivery guarantees.

## Raw data, media, and advanced SDK access

This package focuses on data-channel messaging.

The underlying VDO.Ninja SDK can also:

- publish and view audio or video tracks
- emit `track` events
- send binary payloads over the data channel

This wrapper exposes the control lane plus the optional binary lane:

- `bridge.sendRaw(data, targetStreamId?)` sends JSON-compatible SDK data on the
  control lane
- `bridge.supportsBinary()` reports whether the installed SDK has the 1.4.1
  binary API
- `await bridge.sendBinaryTo(targetStreamId, bytes)` sends a `Uint8Array`
  without JSON or base64
- `bridge.on("binary", ({ streamId, bytes }) => ...)` receives those bytes
- `bridge.bufferedBytesFor(targetStreamId)` and
  `bridge.maxMessageSizeFor(targetStreamId)` expose binary-lane backpressure and
  the negotiated SCTP limit
- `bridge.getSDK()`

Example:

```ts
bridge.on("binary", ({ streamId, bytes }) => {
  console.log("binary frame", streamId, bytes.byteLength);
});

const bytes = new Uint8Array([1, 2, 3]);
if (bridge.supportsBinary()) {
  await bridge.sendBinaryTo("worker_bot", bytes);
}
```

`sendRaw()` is not the binary API: SDK 1.4.0 JSON-stringifies non-string values,
and SDK 1.4.1 reserves `sendBinary()` for raw bytes. The built-in swarm handles
that compatibility choice per peer automatically. A custom protocol must
negotiate receiver support itself; a successful local send does not prove that
an older remote peer understands the bytes.

The CLI already provides simple file/image transfer and the resumable swarm.
Use the lower-level SDK or binary methods only when you need a different framing
protocol or media behavior.

