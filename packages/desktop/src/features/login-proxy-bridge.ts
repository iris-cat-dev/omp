import http from "node:http";
import net from "node:net";
import type { Duplex } from "node:stream";
import tls from "node:tls";

export interface LoginProxyBridge {
  readonly port: number;
  readonly proxyServerUrl: string;
  close(): Promise<void>;
}

interface ParsedUpstreamProxy {
  protocol: "http:" | "https:";
  host: string;
  port: number;
  proxyAuthorization?: string;
}

export function parseUpstreamHttpProxyUrl(rawUrl: string): ParsedUpstreamProxy {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch (error) {
    throw new Error(
      `Invalid upstream proxy URL: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || !url.hostname) {
    throw new Error("Login proxy bridge only supports HTTP or HTTPS proxy URLs");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const port = url.port ? Number.parseInt(url.port, 10) : url.protocol === "https:" ? 443 : 80;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error("Invalid upstream proxy port");
  }
  let proxyAuthorization: string | undefined;
  if (url.username || url.password) {
    const username = decodeURIComponent(url.username);
    const password = decodeURIComponent(url.password);
    const encoded = Buffer.from(`${username}:${password}`, "utf8").toString("base64");
    proxyAuthorization = `Basic ${encoded}`;
  }
  return {
    protocol: url.protocol,
    host,
    port,
    proxyAuthorization,
  };
}

function connectToUpstreamProxy(upstream: ParsedUpstreamProxy): net.Socket {
  if (upstream.protocol === "https:") {
    return tls.connect({
      host: upstream.host,
      port: upstream.port,
      servername: net.isIP(upstream.host) ? undefined : upstream.host,
    });
  }
  return net.connect({
    host: upstream.host,
    port: upstream.port,
  });
}

function writeSocketError(socket: Duplex, statusLine: string): void {
  if (!socket.destroyed && socket.writable) {
    socket.end(`HTTP/1.1 ${statusLine}\r\nConnection: close\r\n\r\n`);
  }
}

/**
 * Start a loopback-only HTTP/CONNECT forwarding bridge bound to `127.0.0.1:0`
 * that injects `Proxy-Authorization` toward an upstream HTTP/HTTPS ISP proxy.
 * Credentials remain strictly in memory and never appear in browser CLI args or disk files.
 */
export async function startLoginProxyBridge(upstreamProxyUrl: string): Promise<LoginProxyBridge> {
  const upstream = parseUpstreamHttpProxyUrl(upstreamProxyUrl);
  const sockets = new Set<Duplex>();
  let closed = false;

  const trackSocket = (socket: Duplex): void => {
    sockets.add(socket);
    socket.once("close", () => {
      sockets.delete(socket);
    });
  };

  const server = http.createServer((clientReq, clientRes) => {
    if (closed || !clientReq.url) {
      clientRes.writeHead(502);
      clientRes.end("Proxy bridge unavailable");
      return;
    }

    const headers: http.OutgoingHttpHeaders = { ...clientReq.headers };
    delete headers["proxy-connection"];
    if (upstream.proxyAuthorization) {
      headers["proxy-authorization"] = upstream.proxyAuthorization;
    } else {
      delete headers["proxy-authorization"];
    }

    const requestOptions: http.RequestOptions = {
      host: upstream.host,
      port: upstream.port,
      method: clientReq.method,
      path: clientReq.url,
      headers,
    };

    const proxyReq =
      upstream.protocol === "https:"
        ? http.request({
            ...requestOptions,
            createConnection: () => {
              const socket = connectToUpstreamProxy(upstream);
              trackSocket(socket);
              return socket;
            },
          })
        : http.request(requestOptions);

    proxyReq.on("response", (proxyRes) => {
      if (!clientRes.headersSent) {
        clientRes.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
      }
      proxyRes.pipe(clientRes);
    });

    proxyReq.on("error", () => {
      if (!clientRes.headersSent) {
        clientRes.writeHead(502);
      }
      clientRes.end("Upstream proxy request failed");
    });

    clientReq.on("error", () => {
      proxyReq.destroy();
    });

    clientReq.pipe(proxyReq);
  });

  server.on("connection", (socket) => {
    trackSocket(socket);
  });

  server.on("connect", (req, clientSocket, head) => {
    trackSocket(clientSocket);
    if (closed || !req.url) {
      writeSocketError(clientSocket, "502 Bad Gateway");
      return;
    }

    const targetAuthority = req.url;
    if (/[\r\n]/u.test(targetAuthority)) {
      writeSocketError(clientSocket, "400 Bad Request");
      return;
    }

    const upstreamSocket = connectToUpstreamProxy(upstream);
    trackSocket(upstreamSocket);

    let established = false;
    let responseBuffer = Buffer.alloc(0);

    const teardown = (): void => {
      if (!clientSocket.destroyed) clientSocket.destroy();
      if (!upstreamSocket.destroyed) upstreamSocket.destroy();
    };

    upstreamSocket.on("error", () => {
      if (!established) {
        writeSocketError(clientSocket, "502 Bad Gateway");
      }
      teardown();
    });

    clientSocket.on("error", () => {
      teardown();
    });

    const sendConnect = (): void => {
      const lines = [
        `CONNECT ${targetAuthority} HTTP/1.1`,
        `Host: ${targetAuthority}`,
        "Proxy-Connection: Keep-Alive",
      ];
      if (upstream.proxyAuthorization) {
        lines.push(`Proxy-Authorization: ${upstream.proxyAuthorization}`);
      }
      upstreamSocket.write(`${lines.join("\r\n")}\r\n\r\n`);
    };

    const onUpstreamData = (chunk: Buffer): void => {
      if (established) return;
      responseBuffer = Buffer.concat([responseBuffer, chunk]);
      if (responseBuffer.length > 16_384) {
        writeSocketError(clientSocket, "502 Bad Gateway");
        teardown();
        return;
      }
      const headerEnd = responseBuffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) return;

      upstreamSocket.off("data", onUpstreamData);
      const headerText = responseBuffer.subarray(0, headerEnd).toString("latin1");
      const statusLine = headerText.split("\r\n")[0] ?? "";
      const match = /^HTTP\/\d+\.\d+\s+(\d{3})/i.exec(statusLine);
      const statusCode = match ? Number.parseInt(match[1]!, 10) : 502;
      if (statusCode < 200 || statusCode >= 300) {
        writeSocketError(clientSocket, `${statusCode} Proxy Tunnel Rejected`);
        teardown();
        return;
      }

      established = true;
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      const remaining = responseBuffer.subarray(headerEnd + 4);
      if (remaining.length > 0) {
        clientSocket.write(remaining);
      }
      if (head.length > 0) {
        upstreamSocket.write(head);
      }
      upstreamSocket.pipe(clientSocket);
      clientSocket.pipe(upstreamSocket);
    };

    upstreamSocket.on("data", onUpstreamData);
    upstreamSocket.once(upstream.protocol === "https:" ? "secureConnect" : "connect", sendConnect);
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      reject(error);
    };
    server.once("error", onError);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", onError);
      resolve();
    });
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Failed to bind local login proxy bridge");
  }

  return {
    port: address.port,
    proxyServerUrl: `http://127.0.0.1:${address.port}`,
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      for (const socket of Array.from(sockets)) {
        socket.destroy();
      }
      sockets.clear();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}
