import http from "node:http";
import net from "node:net";

/** `host:port` of an origin, with the default port written out. */
const endpoint = (url: URL) =>
  `${url.hostname}:${url.port || (url.protocol === "https:" ? 443 : 80)}`;

export interface ScopedProxy {
  url: string;
  /** Destinations that were refused, oldest first and without paths. */
  refused: string[];
  close(): void;
}

/**
 * The browser reaches the network only through here. Checking at the
 * connection covers redirects, frames, workers and WebSockets, which request
 * interception inside the page can miss.
 */
export async function startScopedProxy(
  origins: readonly string[],
): Promise<ScopedProxy> {
  const allowed = new Set(origins.map((origin) => endpoint(new URL(origin))));
  const refused: string[] = [];
  const refuse = (destination: string) => {
    if (!refused.includes(destination)) refused.push(destination);
    return `destination ${destination} is outside the project's browse scope`;
  };

  const server = http.createServer((request, response) => {
    let url: URL;
    try {
      url = new URL(request.url ?? "");
    } catch {
      response.writeHead(400).end();
      return;
    }
    if (!allowed.has(endpoint(url))) {
      response.writeHead(403).end(refuse(endpoint(url)));
      return;
    }
    const upstream = http.request(
      url,
      { method: request.method, headers: request.headers },
      (answer) => {
        response.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(response);
      },
    );
    upstream.on("error", () => {
      if (!response.headersSent) response.writeHead(502);
      response.end();
    });
    request.pipe(upstream);
  });
  server.on("connect", (request, client: net.Socket, head: Buffer) => {
    const destination = request.url ?? "";
    client.on("error", () => client.destroy());
    if (!allowed.has(destination)) {
      refuse(destination);
      client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const at = destination.lastIndexOf(":");
    const upstream = net.connect(
      Number(destination.slice(at + 1)),
      destination.slice(0, at),
      () => {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length > 0) upstream.write(head);
        upstream.pipe(client);
        client.pipe(upstream);
      },
    );
    upstream.on("error", () => client.destroy());
    client.on("close", () => upstream.destroy());
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  const { port } = server.address() as net.AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    refused,
    close: () => {
      server.close();
      server.closeAllConnections?.();
    },
  };
}
