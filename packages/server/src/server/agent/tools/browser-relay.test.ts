import { EventEmitter } from "node:events";
import { runInNewContext } from "node:vm";
import { beforeEach, expect, test, vi } from "vitest";
import { BrowserRelayService } from "./browser-relay.js";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  spawn: vi.fn(),
  connect: vi.fn(),
  send: vi.fn(),
  terminate: vi.fn(),
  resolveSdk: vi.fn(),
}));
vi.mock("node:http", () => ({ get: mocks.get }));
vi.mock("node:child_process", () => ({ spawn: mocks.spawn }));
vi.mock("../providers/omp/sdk-installation.js", () => ({
  resolveOmpSdkInstallation: mocks.resolveSdk,
}));
vi.mock("ws", async () => {
  // The mock factory runs before ordinary imports are initialized.
  const { EventEmitter: MockEmitter } = await vi.importActual<{
    EventEmitter: typeof EventEmitter;
  }>("node:events");
  return {
    WebSocket: class extends MockEmitter {
      static OPEN = 1;
      readyState = 1;
      constructor(url: string, options: object) {
        super();
        mocks.connect(url, options);
        queueMicrotask(() => this.emit("open"));
      }
      send(message: string, done: () => void) {
        const command = JSON.parse(message);
        done();
        void Promise.resolve(mocks.send(command)).then((result) => {
          if (result === undefined) return;
          return this.emit(
            "message",
            Buffer.from(
              JSON.stringify({ id: command.id, sessionId: command.sessionId, ...result }),
            ),
          );
        });
      }
      terminate() {
        mocks.terminate();
        this.readyState = 3;
        this.emit("close");
      }
    },
  };
});

const target = { origin: "https://example.com", pathPrefix: "/app" };
const row = {
  id: "internal-id",
  type: "page",
  url: "https://example.com/app/detail?token=secret#private",
  title: "Example",
  active: "true",
  discarded: "false",
};
const publicTab = { url: "https://example.com/app/detail", title: "Example", active: true };
const status = {
  status: 200,
  body: {
    ompRelayVersion: "1.0.0",
    ompRelayDiscardedTabsProtocol: "1",
    ompExtensionDiscardedTabsProtocol: "1",
    "Protocol-Version": "1.3",
    webSocketDebuggerUrl: "ws://127.0.0.1:9224/cdp",
  },
};
let version: typeof status | null;
let rows: (typeof row)[];
let liveHref: string;
let enabled: boolean;
let relay: BrowserRelayService;

beforeEach(() => {
  vi.resetAllMocks();
  enabled = true;
  version = status;
  rows = [row];
  liveHref = row.url;
  relay = new BrowserRelayService({ getRuntimeSettings: () => ({ browserAccess: enabled }) });
  mocks.get.mockImplementation(
    (url: string, _options, callback: (response: EventEmitter) => void) => {
      const request = Object.assign(new EventEmitter(), { destroy: vi.fn() });
      queueMicrotask(() => {
        const reply = url.endsWith("/json/version") ? version : { status: 200, body: rows };
        if (!reply) {
          request.emit("error", Object.assign(new Error("absent"), { code: "ECONNREFUSED" }));
          return;
        }
        const response = Object.assign(new EventEmitter(), { statusCode: reply.status });
        callback(response);
        response.emit("data", Buffer.from(JSON.stringify(reply.body)));
        response.emit("end");
      });
      return request;
    },
  );
  mocks.send.mockImplementation(async ({ method, params }) => {
    switch (method) {
      case "Target.attachToTarget":
        return { result: { sessionId: "internal-session" } };
      case "Page.getFrameTree":
        return { result: { frameTree: { frame: { id: "internal-frame" } } } };
      case "Page.createIsolatedWorld":
        return { result: { executionContextId: 4 } };
      case "Runtime.evaluate": {
        const window: { top?: object } = {};
        window.top = window;
        const value = await runInNewContext(params.expression, {
          window,
          location: { href: liveHref },
          document: { title: row.title },
        });
        return { result: { result: { value } } };
      }
      case "Target.detachFromTarget":
        return { result: {} };
      default:
        throw new Error(`Unexpected CDP method: ${method}`);
    }
  });
});

test("returns public metadata only and excludes non-attachable tabs", async () => {
  rows.push(
    { ...row, url: "chrome://extensions" },
    { ...row, url: "https://user:pass@example.com/app" },
    { ...row, discarded: "true" },
    { ...row, type: "iframe" },
  );
  await expect(relay.listTabs()).resolves.toEqual([publicTab]);
  expect(mocks.connect).not.toHaveBeenCalled();
  expect(mocks.spawn).not.toHaveBeenCalled();
});

test("requires exact canonical origin, a path boundary, and a unique match", async () => {
  const approve = vi.fn(async () => true);
  rows = [{ ...row, url: "https://example.com/application" }];
  await expect(relay.runScript({ target, script: "return 1", approve })).rejects.toThrow(
    "No attachable tab",
  );
  rows = [row, { ...row, id: "duplicate" }];
  await expect(relay.runScript({ target, script: "return 1", approve })).rejects.toThrow(
    "More than one tab",
  );
  await expect(
    relay.readTab({ target: { ...target, origin: "https://EXAMPLE.com" } }),
  ).rejects.toThrow("canonical");
  expect(approve).not.toHaveBeenCalled();
  expect(mocks.connect).not.toHaveBeenCalled();
});

test("passes exact source to approval, attaches one tab, evaluates, and detaches", async () => {
  const script = "  return { title: document.title };\n";
  const approve = vi.fn(async () => true);
  await expect(relay.runScript({ target, script, approve })).resolves.toEqual({ title: "Example" });
  expect(approve).toHaveBeenCalledWith({ tab: publicTab, script }, expect.any(AbortSignal));
  expect(mocks.connect).toHaveBeenCalledWith(
    "ws://127.0.0.1:9224/cdp",
    expect.objectContaining({ followRedirects: false }),
  );
  expect(mocks.send.mock.calls.map(([command]) => command.method)).toEqual([
    "Target.attachToTarget",
    "Page.getFrameTree",
    "Page.createIsolatedWorld",
    "Runtime.evaluate",
    "Target.detachFromTarget",
  ]);
  expect(mocks.send.mock.calls[0]?.[0].params).toEqual({ targetId: row.id, flatten: true });
  expect(mocks.terminate).toHaveBeenCalledOnce();
});

test("does not attach after denial, revocation, or a hidden URL change during approval", async () => {
  const script = "return 1";
  await expect(relay.runScript({ target, script, approve: async () => false })).rejects.toThrow(
    "not approved",
  );
  await expect(
    relay.runScript({
      target,
      script,
      approve: async () => {
        enabled = false;
        return true;
      },
    }),
  ).rejects.toThrow("disabled");
  enabled = true;
  await expect(
    relay.runScript({
      target,
      script,
      approve: async () => {
        rows = [{ ...row, url: `${row.url}-changed` }];
        return true;
      },
    }),
  ).rejects.toThrow("changed after approval");
  expect(mocks.connect).not.toHaveBeenCalled();
});

test("guards in the actual evaluation, unbinds after failure, and bounds output", async () => {
  const approve = async () => true;
  liveHref = `${row.url}-changed`;
  await expect(relay.runScript({ target, script: "return 1", approve })).rejects.toThrow(
    "changed before evaluation",
  );
  expect(mocks.send.mock.lastCall?.[0].method).toBe("Target.detachFromTarget");
  liveHref = row.url;
  await expect(
    relay.runScript({ target, script: "return 'x'.repeat(70000)", approve }),
  ).rejects.toThrow("too large");
  await expect(
    relay.runScript({ target, script: "})(); return 1; (async function () {", approve }),
  ).rejects.toThrow("evaluation failed");
  expect(mocks.terminate).toHaveBeenCalledTimes(3);
});

test("does not follow or reuse an incorrect relay endpoint and does not spawn over it", async () => {
  version = { ...status, status: 302 };
  await expect(relay.listTabs()).rejects.toThrow("expected OMP Browser Relay");
  version = {
    ...status,
    body: { ...status.body, webSocketDebuggerUrl: "ws://localhost:9224/cdp" },
  };
  await expect(relay.listTabs()).rejects.toThrow("expected OMP Browser Relay");
  expect(mocks.spawn).not.toHaveBeenCalled();
  expect(mocks.connect).not.toHaveBeenCalled();
});

test("holds the spawned SDK child until the last lease releases, including revocation", async () => {
  version = null;
  mocks.resolveSdk.mockResolvedValue({ root: "/sdk", workerEntry: "/sdk/start.mjs" });
  const child = Object.assign(new EventEmitter(), {
    pid: 123,
    kill: vi.fn(() => {
      child.emit("close");
      return true;
    }),
  });
  mocks.spawn.mockImplementation(() => {
    version = status;
    return child;
  });
  const firstApproval = Promise.withResolvers<void>();
  const allow = Promise.withResolvers<boolean>();
  const approvalAborted = Promise.withResolvers<void>();
  const first = relay.runScript({
    target,
    script: "return 1",
    approve: async (_, signal) => {
      signal.addEventListener("abort", () => approvalAborted.resolve(), { once: true });
      firstApproval.resolve();
      return allow.promise;
    },
  });
  await firstApproval.promise;
  await expect(relay.listTabs()).resolves.toEqual([publicTab]);
  expect(child.kill).not.toHaveBeenCalled();
  expect(mocks.spawn).toHaveBeenCalledExactlyOnceWith(
    process.execPath,
    ["/sdk/start.mjs", "browser-relay", "serve", "--port", "9224", "--no-group"],
    expect.objectContaining({ env: expect.objectContaining({ ELECTRON_RUN_AS_NODE: "1" }) }),
  );
  enabled = false;
  relay.revokeAccess();
  await expect(first).rejects.toThrow("disabled");
  await approvalAborted.promise;
  await expect(relay.listTabs()).rejects.toThrow("disabled");
  expect(child.kill).toHaveBeenCalledExactlyOnceWith("SIGTERM");
  allow.resolve(true);
  expect(mocks.connect).not.toHaveBeenCalled();
});
