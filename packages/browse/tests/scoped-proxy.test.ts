import { expect, test } from "bun:test";
import http from "node:http";
import net from "node:net";
import { startScopedProxy } from "../index";

const get = (proxy: string, url: string) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    const { hostname, port } = new URL(proxy);
    http
      .get({ hostname, port, path: url }, (response) => {
        let body = "";
        response.on("data", (chunk) => (body += chunk));
        response.on("end", () =>
          resolve({ status: response.statusCode!, body }),
        );
      })
      .on("error", reject);
  });

/** Opens a tunnel, as a browser does for HTTPS and WebSockets. */
const connect = (proxy: string, destination: string) =>
  new Promise<string>((resolve, reject) => {
    const socket = net.connect(Number(new URL(proxy).port), "127.0.0.1", () =>
      socket.write(`CONNECT ${destination} HTTP/1.1\r\n\r\n`),
    );
    socket.once("data", (data) => {
      resolve(data.toString().split("\r\n")[0]!);
      socket.destroy();
    });
    socket.on("error", reject);
  });

test("only the declared origins are reachable, by request or tunnel", async () => {
  using app = Bun.serve({ port: 0, fetch: () => new Response("shop") });
  using other = Bun.serve({ port: 0, fetch: () => new Response("secret") });
  const proxy = await startScopedProxy([`http://127.0.0.1:${app.port}`]);
  try {
    expect(await get(proxy.url, `http://127.0.0.1:${app.port}/`)).toEqual({
      status: 200,
      body: "shop",
    });
    const refused = await get(
      proxy.url,
      `http://127.0.0.1:${other.port}/a?token=abc`,
    );
    expect(refused.status).toBe(403);
    expect(refused.body).not.toContain("secret");
    // Same port under another name is another destination.
    expect((await get(proxy.url, `http://localhost:${app.port}/`)).status).toBe(
      403,
    );
    expect(await connect(proxy.url, `127.0.0.1:${app.port}`)).toContain("200");
    expect(await connect(proxy.url, "169.254.169.254:80")).toContain("403");
    expect(proxy.refused).toEqual([
      `127.0.0.1:${other.port}`,
      `localhost:${app.port}`,
      "169.254.169.254:80",
    ]);
  } finally {
    proxy.close();
  }
});
