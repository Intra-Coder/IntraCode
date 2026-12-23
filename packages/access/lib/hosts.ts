import { isIP } from "node:net";

const bare = (hostname: string): string =>
  hostname.toLowerCase().replace(/^\[|\]$/g, "");

export function isLoopbackHost(hostname: string): boolean {
  return ["127.0.0.1", "localhost", "::1"].includes(bare(hostname));
}

/** A Tailscale address (100.64.0.0/10, fd7a:115c:a1e0::/48) or MagicDNS name. */
export function isTailnetHost(hostname: string): boolean {
  const host = bare(hostname);
  if (isIP(host) === 4) {
    const [first, second] = host.split(".").map(Number);
    return first === 100 && second! >= 64 && second! <= 127;
  }
  if (isIP(host) === 6) return host.startsWith("fd7a:115c:a1e0:");
  return /^[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net$/.test(host);
}
