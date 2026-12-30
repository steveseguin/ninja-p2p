import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const callJsSource = readFileSync(new URL("../runtime/call.js", import.meta.url), "utf8");

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface FakeElement {
  id: string;
  value: string;
  checked: boolean;
  disabled: boolean;
  hidden: boolean;
  textContent: string;
  scrollTop: number;
  scrollHeight: number;
  src: string;
  srcObject: unknown;
  files: unknown[];
  onclick: (() => unknown) | null;
  onchange: (() => unknown) | null;
  listeners: Map<string, Array<(...args: unknown[]) => void>>;
  addEventListener: (type: string, fn: (...args: unknown[]) => void) => void;
  dispatch: (type: string) => void;
  removeAttribute: (name: string) => void;
  play: () => Promise<void>;
}

function createFakeElement(id: string): FakeElement {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  return {
    id,
    value: "",
    checked: false,
    disabled: false,
    hidden: false,
    textContent: "",
    scrollTop: 0,
    scrollHeight: 100,
    src: "",
    srcObject: null,
    files: [],
    onclick: null,
    onchange: null,
    listeners,
    addEventListener(type, fn) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    dispatch(type) {
      for (const fn of listeners.get(type) ?? []) fn();
    },
    removeAttribute(name) {
      if (name === "src") this.src = "";
    },
    play: () => Promise.resolve(),
  };
}

interface Harness {
  elements: Record<string, FakeElement>;
  apiCalls: Array<{ route: string; body: Record<string, unknown>; result: Deferred<{ ok: boolean; json: unknown }> }>;
  sentEvents: Array<Record<string, unknown>>;
  setInput: (value: string, emitInput?: boolean) => void;
  clickSend: () => Promise<void>;
  connectVoice: () => Promise<void>;
  flushMicrotasks: () => Promise<void>;
}

async function createCallHarness(): Promise<Harness> {
  const ids = [
    "text",
    "send",
    "text-mode",
    "share-task",
    "transcript",
    "error",
    "status",
    "model",
    "refresh",
    "task-preview",
    "task-status",
    "start",
    "stop",
    "interrupt",
    "mic",
    "camera",
    "screen",
    "unshare",
    "image",
    "sharing",
    "preview",
    "snapshot",
    "frames",
    "speaker",
  ];
  const elements: Record<string, FakeElement> = {};
  for (const id of ids) elements[id] = createFakeElement(id);

  const apiCalls: Harness["apiCalls"] = [];
  const sentEvents: Array<Record<string, unknown>> = [];
  let dataChannel: {
    readyState: string;
    bufferedAmount: number;
    onmessage: ((evt: { data: string }) => void) | null;
    onclose: (() => void) | null;
    send: (raw: string) => void;
    close: () => void;
  } | null = null;

  class FakeRTCPeerConnection {
    connectionState = "new";
    ontrack: ((evt: unknown) => void) | null = null;
    onconnectionstatechange: (() => void) | null = null;
    addTransceiver() {
      return { sender: { replaceTrack: () => Promise.resolve() } };
    }
    createDataChannel() {
      dataChannel = {
        readyState: "open",
        bufferedAmount: 0,
        onmessage: null,
        onclose: null,
        send(raw: string) {
          sentEvents.push(JSON.parse(raw) as Record<string, unknown>);
        },
        close() {
          this.readyState = "closed";
        },
      };
      return dataChannel;
    }
    async createOffer() {
      return { sdp: "v=0-offer" };
    }
    async setLocalDescription() {}
    async setRemoteDescription() {}
    close() {
      this.connectionState = "closed";
    }
  }

  const fetchStub = (url: string, init?: { body?: string }) => {
    const route = url.replace(/^\/api\//, "");
    const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    if (route === "status") {
      return Promise.resolve({
        ok: true,
        json: async () => ({
          provider: "openai",
          model: "gpt-realtime-2.1",
          task_available: true,
          key_available: true,
        }),
      });
    }
    if (route === "session") {
      return Promise.resolve({
        ok: true,
        json: async () => ({ sdp: "v=0-answer", session_seconds: 600 }),
      });
    }
    if (route === "stop") {
      return Promise.resolve({ ok: true, json: async () => ({ ok: true }) });
    }
    const result = deferred<{ ok: boolean; json: unknown }>();
    apiCalls.push({ route, body, result });
    return result.promise.then((res) => ({
      ok: res.ok,
      json: async () => res.json,
    }));
  };

  const sandbox = {
    document: {
      getElementById: (id: string) => {
        if (!elements[id]) elements[id] = createFakeElement(id);
        return elements[id];
      },
      createElement: () => ({}),
    },
    location: { hash: "#test-token", pathname: "/" },
    history: { replaceState: () => {} },
    window: { addEventListener: () => {} },
    fetch: fetchStub,
    RTCPeerConnection: FakeRTCPeerConnection,
    MediaStream: class {},
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    Promise,
    JSON,
    Object,
    Set,
    Error,
    String,
    Math,
    Date,
  };

  const context = vm.createContext(sandbox);
  vm.runInContext(callJsSource, context, { filename: "runtime/call.js" });

  // Resolve initial api('context') triggered by startup status check.
  const flushMicrotasks = async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  };
  await flushMicrotasks();
  if (apiCalls.length === 1 && apiCalls[0].route === "context") {
    apiCalls.shift()!.result.resolve({ ok: true, json: { task: { title: "Demo", status: "open" } } });
    await flushMicrotasks();
  }

  return {
    elements,
    apiCalls,
    sentEvents,
    setInput(value: string, emitInput = true) {
      elements.text.value = value;
      if (emitInput) elements.text.dispatch("input");
    },
    clickSend() {
      const handler = elements.send.onclick;
      assert.ok(handler, "send onclick must be registered");
      return Promise.resolve(handler()).then(() => undefined);
    },
    async connectVoice() {
      const startHandler = elements.start.onclick;
      assert.ok(startHandler, "start onclick must be registered");
      await startHandler();
      await flushMicrotasks();
      assert.ok(dataChannel?.onmessage, "voice data channel must exist");
      dataChannel.onmessage({ data: JSON.stringify({ type: "session.created" }) });
      await flushMicrotasks();
    },
    flushMicrotasks,
  };
}

test("HTTPS text route preserves newer, cleared, retyped, whitespace-edited, and failed drafts", async () => {
  // 1. Unchanged draft clears on success
  {
    const h = await createCallHarness();
    h.setInput("first message");
    const sending = h.clickSend();
    await h.flushMicrotasks();
    assert.equal(h.elements.send.disabled, true);
    assert.equal(h.apiCalls.length, 1);
    assert.equal(h.apiCalls[0].route, "text");
    assert.equal(h.apiCalls[0].body.text, "first message");
    h.apiCalls[0].result.resolve({ ok: true, json: { text: "ok" } });
    await sending;
    assert.equal(h.elements.text.value, "");
    assert.equal(h.elements.send.disabled, false);
  }

  // 2. New draft typed while awaiting is preserved
  {
    const h = await createCallHarness();
    h.setInput("first message");
    const sending = h.clickSend();
    await h.flushMicrotasks();
    h.setInput("second draft in progress");
    h.apiCalls[0].result.resolve({ ok: true, json: { text: "reply 1" } });
    await sending;
    assert.equal(h.elements.text.value, "second draft in progress");
    assert.equal(h.elements.send.disabled, false);
  }

  // 3. Draft manually cleared while awaiting stays empty without error
  {
    const h = await createCallHarness();
    h.setInput("first message");
    const sending = h.clickSend();
    await h.flushMicrotasks();
    h.setInput("");
    h.apiCalls[0].result.resolve({ ok: true, json: { text: "reply 1" } });
    await sending;
    assert.equal(h.elements.text.value, "");
    assert.equal(h.elements.send.disabled, false);
  }

  // 4. Identical raw text cleared & retyped while awaiting is preserved via revision check
  {
    const h = await createCallHarness();
    h.setInput("repeat me");
    const sending = h.clickSend();
    await h.flushMicrotasks();
    h.setInput("");
    h.setInput("repeat me");
    h.apiCalls[0].result.resolve({ ok: true, json: { text: "reply 1" } });
    await sending;
    assert.equal(h.elements.text.value, "repeat me");
    assert.equal(h.elements.send.disabled, false);
  }

  // 5. Raw whitespace/tabs: untouched clears while submitting trimmed; edited whitespace preserves
  {
    const h = await createCallHarness();
    h.setInput(" \thello world\t ");
    const sending = h.clickSend();
    await h.flushMicrotasks();
    assert.equal(h.apiCalls[0].body.text, "hello world");
    h.apiCalls[0].result.resolve({ ok: true, json: { text: "trimmed ok" } });
    await sending;
    assert.equal(h.elements.text.value, "");

    h.setInput(" \thello world\t ");
    const sending2 = h.clickSend();
    await h.flushMicrotasks();
    h.setInput(" \thello world\t  ");
    h.apiCalls[1].result.resolve({ ok: true, json: { text: "preserved" } });
    await sending2;
    assert.equal(h.elements.text.value, " \thello world\t  ");
  }

  // 6. Rejected response preserves draft and restores Send button
  {
    const h = await createCallHarness();
    h.setInput("will fail");
    const sending = h.clickSend();
    await h.flushMicrotasks();
    h.apiCalls[0].result.resolve({ ok: false, json: { error: "Upstream 500" } });
    await sending;
    assert.equal(h.elements.text.value, "will fail");
    assert.equal(h.elements.error.textContent, "Upstream 500");
    assert.equal(h.elements.send.disabled, false);
  }
});

test("Voice route preserves newer, cleared, retyped, whitespace-edited, and failed drafts across refreshTask", async () => {
  // 1. Unchanged draft clears after share-task refresh completes
  {
    const h = await createCallHarness();
    await h.connectVoice();
    h.elements["share-task"].checked = true;
    h.setInput("voice hello");
    const sending = h.clickSend();
    await h.flushMicrotasks();
    assert.equal(h.elements.send.disabled, true);
    assert.equal(h.apiCalls.length, 1);
    assert.equal(h.apiCalls[0].route, "context");
    h.apiCalls[0].result.resolve({ ok: true, json: { task: { title: "Demo", status: "open" } } });
    await sending;
    assert.equal(h.elements.text.value, "");
    assert.equal(h.elements.send.disabled, false);
    assert.ok(h.sentEvents.some((e) => e.type === "response.create"));
  }

  // 2. New draft typed during refreshTask await is preserved
  {
    const h = await createCallHarness();
    await h.connectVoice();
    h.elements["share-task"].checked = true;
    h.setInput("voice first");
    const sending = h.clickSend();
    await h.flushMicrotasks();
    h.setInput("voice next draft");
    h.apiCalls[0].result.resolve({ ok: true, json: { task: { title: "Demo", status: "open" } } });
    await sending;
    assert.equal(h.elements.text.value, "voice next draft");
    assert.equal(h.elements.send.disabled, false);
  }

  // 3. Draft cleared during refreshTask await stays empty
  {
    const h = await createCallHarness();
    await h.connectVoice();
    h.elements["share-task"].checked = true;
    h.setInput("voice first");
    const sending = h.clickSend();
    await h.flushMicrotasks();
    h.setInput("");
    h.apiCalls[0].result.resolve({ ok: true, json: { task: { title: "Demo", status: "open" } } });
    await sending;
    assert.equal(h.elements.text.value, "");
    assert.equal(h.elements.send.disabled, false);
  }

  // 4. Identical raw text retyped during refreshTask await is preserved
  {
    const h = await createCallHarness();
    await h.connectVoice();
    h.elements["share-task"].checked = true;
    h.setInput("same voice text");
    const sending = h.clickSend();
    await h.flushMicrotasks();
    h.setInput("");
    h.setInput("same voice text");
    h.apiCalls[0].result.resolve({ ok: true, json: { task: { title: "Demo", status: "open" } } });
    await sending;
    assert.equal(h.elements.text.value, "same voice text");
    assert.equal(h.elements.send.disabled, false);
  }

  // 5. Raw whitespace/tabs trimmed on send, untouched clears, edited preserves
  {
    const h = await createCallHarness();
    await h.connectVoice();
    h.elements["share-task"].checked = true;
    h.setInput("\t  voice spaced \t");
    const sending = h.clickSend();
    await h.flushMicrotasks();
    h.apiCalls[0].result.resolve({ ok: true, json: { task: null } });
    await sending;
    assert.equal(h.elements.text.value, "");
    const userItem = h.sentEvents.find(
      (e) =>
        e.type === "conversation.item.create" &&
        Array.isArray((e.item as { content?: Array<{ text?: string }> })?.content) &&
        (e.item as { content: Array<{ text?: string }> }).content.some((c) => c.text === "voice spaced"),
    );
    assert.ok(userItem, "trimmed message should be sent to realtime voice channel");

    h.setInput("\t  voice spaced \t");
    const sending2 = h.clickSend();
    await h.flushMicrotasks();
    h.setInput("\t  voice spaced \t ");
    h.apiCalls[1].result.resolve({ ok: true, json: { task: null } });
    await sending2;
    assert.equal(h.elements.text.value, "\t  voice spaced \t ");
  }

  // 6. Rejected refreshTask preserves draft and restores Send button
  {
    const h = await createCallHarness();
    await h.connectVoice();
    h.elements["share-task"].checked = true;
    h.setInput("voice failure draft");
    const sending = h.clickSend();
    await h.flushMicrotasks();
    h.apiCalls[0].result.resolve({ ok: false, json: { error: "Context fetch failed" } });
    await sending;
    assert.equal(h.elements.text.value, "voice failure draft");
    assert.equal(h.elements.error.textContent, "Context fetch failed");
    assert.equal(h.elements.send.disabled, false);
  }
});
