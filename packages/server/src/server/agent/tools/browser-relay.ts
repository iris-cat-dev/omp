import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { get } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocket } from "ws";
import type { ProviderRuntimeSettings } from "../provider-launch-config.js";
import { resolveOmpSdkInstallation } from "../providers/omp/sdk-installation.js";

const HTTP_URL = "http://127.0.0.1:9224";
const CDP_URL = "ws://127.0.0.1:9224/cdp";
// The SDK's discarded-tab discovery protocol, not the Chrome CDP version.
const RELAY_PROTOCOL = "1";
const DISCOVERY_BYTES = 512 * 1024;
const RESULT_BYTES = 64 * 1024;
const SCRIPT_LENGTH = 12_000;
const TEXT_LENGTH = 8_000;
const APPROVAL_MS = 5 * 60_000;
const EXTENSION_DIAL_MS = 35_000; // One Chrome MV3 keepalive/reconnect cycle plus margin.
const CDP_MS = 5_000;

export interface BrowserRelayTarget {
  origin: string;
  pathPrefix: string;
  title?: string;
}

interface BrowserRelayTab {
  url: string;
  title: string;
  active: boolean;
}

export interface BrowserRelaySettings {
  browserAccess: boolean;
  omp?: Pick<ProviderRuntimeSettings, "ompSdkPath" | "env">;
}

export interface BrowserRelayApproval {
  tab: BrowserRelayTab;
  script: string;
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Fields = Record<string, unknown>;
interface Tab {
  publicTab: BrowserRelayTab;
  id: string;
  href: string;
  origin: string;
  pathname: string;
}

class RelayError extends Error {}

function fields(value: unknown): Fields {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new RelayError("Browser Relay returned an invalid response.");
  }
  return value as Fields;
}

function check(signal: AbortSignal): void {
  if (signal.aborted) throw new RelayError("Browser Relay operation was cancelled or timed out.");
}

function waitFor<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  const { promise: result, resolve, reject } = Promise.withResolvers<T>();
  const abort = () => {
    signal.removeEventListener("abort", abort);
    reject(new RelayError("Browser Relay operation was cancelled or timed out."));
  };
  signal.addEventListener("abort", abort, { once: true });
  void promise.then(
    (value) => {
      signal.removeEventListener("abort", abort);
      return signal.aborted ? abort() : resolve(value);
    },
    (error: unknown) => {
      signal.removeEventListener("abort", abort);
      return reject(error);
    },
  );
  if (signal.aborted) abort();
  return result;
}

// Native HTTP sends only to the literal endpoint, never follows redirects, never uses a proxy,
// and exposes ECONNREFUSED separately from a listener that fails to answer valid HTTP.
function request(path: "/json/version" | "/json/list", signal: AbortSignal) {
  check(signal);
  const { promise, resolve, reject } = Promise.withResolvers<
    { status: number; body: unknown } | undefined
  >();
  const req = get(
    `${HTTP_URL}${path}`,
    { agent: false, signal: AbortSignal.any([signal, AbortSignal.timeout(2_000)]) },
    (res) => {
      let size = 0;
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > DISCOVERY_BYTES) {
          reject(new RelayError("Browser Relay discovery response is too large."));
          req.destroy();
        } else chunks.push(chunk);
      });
      res.on("error", () => reject(new RelayError("Browser Relay discovery was interrupted.")));
      res.on("end", () => {
        try {
          resolve({
            status: res.statusCode ?? 0,
            body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
          });
        } catch {
          reject(new RelayError("Port 9224 did not return a valid OMP Browser Relay response."));
        }
      });
    },
  );
  req.on("error", (error: NodeJS.ErrnoException) => {
    if (!signal.aborted && error.code === "ECONNREFUSED") resolve(undefined);
    else reject(new RelayError("Could not contact OMP Browser Relay on port 9224."));
  });
  return promise;
}

async function probe(signal: AbortSignal): Promise<"absent" | "ready" | "waiting"> {
  const response = await request("/json/version", signal);
  if (!response) return "absent";
  const body = fields(response.body);
  if (
    typeof body.ompRelayVersion !== "string" ||
    !body.ompRelayVersion ||
    body.ompRelayDiscardedTabsProtocol !== RELAY_PROTOCOL
  ) {
    throw new RelayError("Port 9224 is not serving a compatible OMP Browser Relay.");
  }
  if (
    response.status === 503 &&
    body.ompExtensionDiscardedTabsProtocol === "0" &&
    body.error === "relay extension is not connected" &&
    typeof body.extensionSeen === "boolean"
  ) {
    return "waiting";
  }
  if (
    response.status !== 200 ||
    body["Protocol-Version"] !== "1.3" ||
    body.webSocketDebuggerUrl !== CDP_URL
  ) {
    throw new RelayError("Port 9224 is not serving the expected OMP Browser Relay endpoint.");
  }
  if (body.ompExtensionDiscardedTabsProtocol !== RELAY_PROTOCOL) {
    throw new RelayError(
      "The Chrome Browser Relay extension is incompatible. Reinstall or reload the extension.",
    );
  }
  return "ready";
}

interface Lease {
  users: number;
  startup: AbortController;
  ready: Promise<void>;
  owned?: { child: ChildProcess; closed: Promise<void>; exited: boolean };
}

// The port and child are shared even if multiple catalogs instantiate the service.
let currentLease: Lease | undefined;
let reaping: Promise<void> = Promise.resolve();

async function start(lease: Lease, settings: BrowserRelaySettings): Promise<void> {
  const signal = AbortSignal.any([
    lease.startup.signal,
    AbortSignal.timeout(EXTENSION_DIAL_MS + 5_000),
  ]);
  let state = await probe(signal);
  if (state === "absent") {
    const installation = await waitFor(resolveOmpSdkInstallation(settings.omp), signal);
    state = await probe(signal); // Resolution can race a manually started listener.
    if (state === "absent") {
      check(signal);
      const child = spawn(
        process.execPath,
        [installation.workerEntry, "browser-relay", "serve", "--port", "9224", "--no-group"],
        {
          stdio: "ignore",
          windowsHide: true,
          env: {
            ...process.env,
            ...settings.omp?.env,
            ELECTRON_RUN_AS_NODE: "1",
            OMP_DESKTOP_SDK_ROOT: installation.root,
          },
        },
      );
      const closed = Promise.withResolvers<void>();
      const owned = { child, closed: closed.promise, exited: false };
      child.on("error", () => {}); // A failed spawn still emits close.
      child.once("exit", () => {
        owned.exited = true;
      });
      child.once("close", () => {
        owned.exited = true;
        closed.resolve();
      });
      lease.owned = owned;
    }
  }
  if (state === "ready") return;
  try {
    do {
      await delay(150, undefined, { signal });
      state = await probe(signal);
      if (state === "absent" && (!lease.owned || lease.owned.exited)) {
        throw new RelayError("OMP Browser Relay is no longer listening on port 9224.");
      }
    } while (state !== "ready");
  } catch (error) {
    if (signal.aborted && !lease.startup.signal.aborted && state === "waiting") {
      throw new RelayError(
        "Chrome did not connect to OMP Browser Relay. Check that the extension is installed and enabled.",
      );
    }
    throw error;
  }
}

async function stopOwned(owned: NonNullable<Lease["owned"]>): Promise<void> {
  if (owned.child.pid && !owned.exited) owned.child.kill("SIGTERM");
  try {
    await waitFor(owned.closed, AbortSignal.timeout(1_000));
  } catch {
    if (owned.child.pid && !owned.exited) owned.child.kill("SIGKILL");
    await owned.closed;
  }
}

async function withLease<T>(
  settings: BrowserRelaySettings,
  signal: AbortSignal,
  operation: () => Promise<T>,
): Promise<T> {
  let lease = currentLease;
  while (!lease) {
    const previous = reaping;
    await waitFor(previous, signal);
    check(signal);
    if (previous !== reaping) {
      lease = currentLease;
      continue;
    }
    lease = currentLease;
    if (!lease) {
      lease = { users: 0, startup: new AbortController(), ready: Promise.resolve() };
      currentLease = lease;
      lease.ready = start(lease, settings);
    }
  }
  lease.users++;
  try {
    await waitFor(lease.ready, signal);
    return await operation();
  } finally {
    if (--lease.users === 0) {
      lease.startup.abort();
      currentLease = undefined;
      if (lease.owned) reaping = stopOwned(lease.owned);
      await reaping;
    }
  }
}

function parseHttpUrl(raw: string): URL | undefined {
  try {
    const url = new URL(raw);
    if ((url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password)
      return url;
  } catch {
    // Ignore non-web tabs and malformed URLs.
  }
  return undefined;
}

async function discover(signal: AbortSignal): Promise<Tab[]> {
  const response = await request("/json/list", signal);
  if (response?.status !== 200 || !Array.isArray(response.body)) {
    throw new RelayError("Browser Relay tab discovery failed.");
  }
  const tabs: Tab[] = [];
  for (const entry of response.body) {
    const row = fields(entry);
    if (
      row.type !== "page" ||
      row.discarded !== "false" ||
      typeof row.id !== "string" ||
      !row.id ||
      typeof row.title !== "string" ||
      typeof row.url !== "string" ||
      (row.active !== "true" && row.active !== "false")
    )
      continue;
    const url = parseHttpUrl(row.url);
    if (!url) continue;
    tabs.push({
      id: row.id,
      href: url.href,
      origin: url.origin,
      pathname: url.pathname,
      publicTab: {
        url: url.origin + url.pathname,
        title: row.title,
        active: row.active === "true",
      },
    });
  }
  return tabs;
}

function canonicalTarget(target: BrowserRelayTarget): BrowserRelayTarget {
  const url = parseHttpUrl(target.origin);
  const { pathPrefix, title } = target;
  if (
    !url ||
    url.origin !== target.origin ||
    !pathPrefix.startsWith("/") ||
    /[?#\\]/.test(pathPrefix) ||
    new URL(url.origin + pathPrefix).pathname !== pathPrefix
  ) {
    throw new RelayError(
      "Supply a canonical HTTP(S) origin and pathname prefix without a query or fragment.",
    );
  }
  return { origin: url.origin, pathPrefix, title };
}

function select(tabs: Tab[], { origin, pathPrefix, title }: BrowserRelayTarget): Tab {
  const boundary = pathPrefix.endsWith("/") ? pathPrefix : `${pathPrefix}/`;
  const matches = tabs.filter(
    (tab) =>
      tab.origin === origin &&
      (tab.pathname === pathPrefix || tab.pathname.startsWith(boundary)) &&
      (title === undefined || tab.publicTab.title === title),
  );
  if (matches.length !== 1)
    throw new RelayError(
      matches.length === 0
        ? "No attachable tab matches the supplied origin, pathname prefix, and title."
        : "More than one tab matches the target. Narrow the pathname prefix or supply an exact title.",
    );
  return matches[0]!;
}

class CdpConnection {
  readonly socket = new WebSocket(CDP_URL, {
    followRedirects: false,
    handshakeTimeout: CDP_MS,
    maxPayload: DISCOVERY_BYTES,
  });
  private id = 0;

  constructor() {
    // Errors may arrive after termination, when no command is awaiting a response.
    this.socket.on("error", () => {});
  }

  async open(signal: AbortSignal): Promise<void> {
    const socket = this.socket;
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    socket.once("open", resolve);
    socket.once("close", () =>
      reject(new RelayError("Could not open the OMP Browser Relay CDP connection.")),
    );
    await waitFor(promise, signal);
  }

  async send(
    method: string,
    params: Fields,
    signal: AbortSignal,
    sessionId?: string,
  ): Promise<Fields> {
    const socket = this.socket;
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(CDP_MS)]);
    check(deadline);
    if (socket.readyState !== WebSocket.OPEN)
      throw new RelayError("The Browser Relay connection was closed.");
    const id = ++this.id;
    const failed = new RelayError("Browser Relay could not complete the browser operation.");
    const { promise, resolve, reject } = Promise.withResolvers<Fields>();
    const close = () => reject(failed);
    const message = (raw: Buffer) => {
      try {
        const reply = fields(JSON.parse(raw.toString("utf8")));
        if (reply.id !== id) return; // Unsolicited CDP events stay private.
        if (reply.error || reply.sessionId !== sessionId) reject(failed);
        else resolve(fields(reply.result));
      } catch {
        reject(failed);
      }
    };
    socket.on("message", message);
    socket.once("close", close);
    try {
      socket.send(JSON.stringify({ id, method, params, sessionId }), (error) => {
        if (error) close();
      });
      return await waitFor(promise, deadline);
    } finally {
      socket.off("message", message);
      socket.off("close", close);
    }
  }
}

// Runs in a fresh isolated world, so page-provided overrides of JS/DOM prototypes
// cannot substitute the identity guard or DOM extraction. There is no await between
// the guard and the start of the approved function body.
function evaluation(tab: Tab, script?: string): string {
  const readBody = `
    const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        return node.nodeType === Node.TEXT_NODE ? NodeFilter.FILTER_ACCEPT :
          (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|INPUT|TEXTAREA|SELECT)$/i.test(node.tagName) || node.hidden)
            ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
      }
    });
    let text = '';
    for (let i = 0; i < 10000 && text.length < ${TEXT_LENGTH}; ++i) {
      const node = walker.nextNode();
      if (!node) break;
      if (node.nodeType !== Node.TEXT_NODE) continue;
      const part = node.substringData(0, ${TEXT_LENGTH} - text.length).trim();
      if (part) text = (text ? text + '\\n' : '') + part;
    }
    return text.slice(0, ${TEXT_LENGTH});`;
  // Treat submitted source as a function body, not as syntax concatenated into the guard.
  const run =
    script === undefined
      ? `(function () {${readBody}})()`
      : `await new ((async function () {}).constructor)(${JSON.stringify(script)})()`;
  return `(async () => {
    if (window !== window.top || location.href !== ${JSON.stringify(tab.href)} || document.title !== ${JSON.stringify(tab.publicTab.title)})
      return { state: 'changed' };
    const stringify = JSON.stringify;
    try {
      const value = ${run};
      const json = stringify(value === undefined ? null : value);
      if (typeof json !== 'string' || json.length > ${RESULT_BYTES}) return { state: 'unrepresentable' };
      return { state: 'ok', json };
    } catch {
      return { state: 'failed' };
    }
  })()`;
}

export class BrowserRelayService {
  private access = new AbortController();

  revokeAccess(): void {
    this.access.abort(new RelayError("Browser access is disabled on this host."));
    this.access = new AbortController();
  }
  constructor(private readonly options: { getRuntimeSettings: () => BrowserRelaySettings }) {}

  listTabs({ signal }: { signal?: AbortSignal } = {}): Promise<BrowserRelayTab[]> {
    return this.operate(signal, async (deadline) => {
      const tabs = (await discover(deadline)).map((tab) => tab.publicTab);
      if (Buffer.byteLength(JSON.stringify(tabs)) > RESULT_BYTES) {
        throw new RelayError("Browser Relay tab list is too large.");
      }
      return tabs;
    });
  }

  readTab({ target, signal }: { target: BrowserRelayTarget; signal?: AbortSignal }) {
    return this.operate(signal, async (deadline) => {
      const tab = select(await discover(deadline), canonicalTarget(target));
      const text = await this.evaluate(tab, deadline);
      if (typeof text !== "string")
        throw new RelayError("Browser Relay returned invalid page text.");
      const result = { ...tab.publicTab, text };
      if (Buffer.byteLength(JSON.stringify(result)) > RESULT_BYTES)
        throw new RelayError("Browser Relay page text is too large.");
      return result;
    });
  }

  runScript({
    target,
    script,
    signal,
    approve,
  }: {
    target: BrowserRelayTarget;
    script: string;
    signal?: AbortSignal;
    approve: (request: BrowserRelayApproval, signal: AbortSignal) => Promise<boolean>;
  }): Promise<Json> {
    if (!script.trim() || script.length > SCRIPT_LENGTH) {
      return Promise.reject(new RelayError("Provide a script body of at most 12000 characters."));
    }
    return this.operate(
      signal,
      async (deadline) => {
        const selector = canonicalTarget(target);
        const tab = select(await discover(deadline), selector);
        this.checkAccess();
        check(deadline);
        const approvalSignal = AbortSignal.any([deadline, AbortSignal.timeout(APPROVAL_MS)]);
        if (
          (await waitFor(
            approve({ tab: { ...tab.publicTab }, script }, approvalSignal),
            approvalSignal,
          )) !== true
        ) {
          throw new RelayError("The browser script was not approved.");
        }
        this.checkAccess();
        const current = select(await discover(deadline), selector);
        if (
          current.id !== tab.id ||
          current.href !== tab.href ||
          current.publicTab.title !== tab.publicTab.title
        ) {
          throw new RelayError(
            "The selected tab changed after approval. Discover it again before requesting another approval.",
          );
        }
        return this.evaluate(current, deadline, script);
      },
      APPROVAL_MS,
    );
  }

  private checkAccess(): BrowserRelaySettings {
    const settings = this.options.getRuntimeSettings();
    if (!settings.browserAccess) throw new RelayError("Browser access is disabled on this host.");
    return settings;
  }

  private async operate<T>(
    signal: AbortSignal | undefined,
    operation: (deadline: AbortSignal) => Promise<T>,
    extraMs = 0,
  ): Promise<T> {
    const timeout = AbortSignal.timeout(EXTENSION_DIAL_MS + 35_000 + extraMs);
    const access = this.access.signal;
    const deadline = AbortSignal.any(signal ? [timeout, access, signal] : [timeout, access]);
    try {
      check(deadline);
      const settings = this.checkAccess();
      return await withLease(settings, deadline, async () => {
        this.checkAccess();
        return operation(deadline);
      });
    } catch (error) {
      if (access.aborted) throw access.reason;
      check(deadline);
      if (error instanceof RelayError) throw error;
      throw new RelayError("OMP Browser Relay could not complete the requested operation.");
    }
  }

  private async evaluate(tab: Tab, signal: AbortSignal, script?: string): Promise<Json> {
    if ((await probe(signal)) !== "ready")
      throw new RelayError("The OMP Browser Relay extension is no longer connected.");
    const cdp = new CdpConnection();
    let sessionId: string | undefined;
    try {
      await cdp.open(signal);
      this.checkAccess();
      const attached = await cdp.send(
        "Target.attachToTarget",
        { targetId: tab.id, flatten: true },
        signal,
      );
      if (typeof attached.sessionId !== "string" || !attached.sessionId)
        throw new RelayError("Could not attach to the selected tab.");
      sessionId = attached.sessionId;
      const tree = await cdp.send("Page.getFrameTree", {}, signal, sessionId);
      const frame = fields(fields(tree.frameTree).frame);
      if (typeof frame.id !== "string" || !frame.id)
        throw new RelayError("Could not identify the selected page frame.");
      const world = await cdp.send(
        "Page.createIsolatedWorld",
        {
          frameId: frame.id,
          worldName: `omp-desktop-browser-relay-${randomUUID()}`,
        },
        signal,
        sessionId,
      );
      if (!Number.isInteger(world.executionContextId))
        throw new RelayError("Could not bind the selected page's execution context.");
      this.checkAccess();
      const reply = await cdp.send(
        "Runtime.evaluate",
        {
          expression: evaluation(tab, script),
          contextId: world.executionContextId,
          awaitPromise: true,
          allowUnsafeEvalBlockedByCSP: true,
          returnByValue: true,
          timeout: CDP_MS - 500,
          userGesture: false,
        },
        signal,
        sessionId,
      );
      if (reply.exceptionDetails) throw new RelayError("The browser evaluation failed.");
      const result = fields(fields(reply.result).value);
      if (result.state === "changed")
        throw new RelayError("The selected tab changed before evaluation.");
      if (result.state === "failed") throw new RelayError("The browser evaluation failed.");
      if (
        result.state !== "ok" ||
        typeof result.json !== "string" ||
        Buffer.byteLength(result.json) > RESULT_BYTES
      ) {
        throw new RelayError("The browser result is too large or is not JSON-serializable.");
      }
      this.checkAccess();
      return JSON.parse(result.json) as Json;
    } finally {
      if (sessionId) {
        await cdp
          .send("Target.detachFromTarget", { sessionId }, AbortSignal.timeout(750))
          .catch(() => {});
      }
      // Socket closure also releases sessions if attach completed before its response arrived.
      cdp.socket.terminate();
    }
  }
}
