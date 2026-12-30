import { type LookupAddress, type LookupOptions, lookup } from "node:dns";
import { BlockList, isIP } from "node:net";
import { Agent, fetch, Pool, ProxyAgent, type Response } from "undici";
import { own } from "./untrusted-fence.ts";

const reserved = new BlockList();
for (const [network, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const)
  reserved.addSubnet(network, bits, "ipv4");
for (const [network, bits] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const) {
  reserved.addSubnet(network, bits, "ipv6");
}
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  return family === 4
    ? !reserved.check(address, "ipv4")
    : family === 6 && globalV6.check(address, "ipv6") && !reserved.check(address, "ipv6");
}

/** The host as an address or a lowercase name, without IPv6 brackets or a closing dot. */
const bareHost = (url: URL) =>
  url.hostname
    .replace(/^\[|\]$/g, "")
    .toLowerCase()
    .replace(/\.$/, "");

const allPublic = (addresses: LookupAddress[]) =>
  addresses.length > 0 && addresses.every(({ address }) => isPublicAddress(address));

export function publicUrl(raw: string | URL): URL {
  const url = new URL(raw);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw own(new Error("Use a public HTTP or HTTPS URL without credentials."));
  }
  const hostname = bareHost(url);
  if (
    isIP(hostname)
      ? !isPublicAddress(hostname)
      : !hostname.includes(".") ||
        hostname.endsWith(".localhost") ||
        hostname.endsWith(".local") ||
        hostname.endsWith(".internal") ||
        hostname.endsWith(".home.arpa")
  ) {
    throw own(new Error("The URL does not name a public address."));
  }
  url.hash = "";
  return url;
}

// The checked address list is the one handed to the connecting socket.
export function publicLookup(resolve = lookup): typeof lookup {
  return ((
    host: string,
    options: LookupOptions,
    callback: (error: NodeJS.ErrnoException | null, addresses?: string | LookupAddress[], family?: number) => void,
  ) => {
    resolve(host, { all: true }, (error, addresses) => {
      if (error) return callback(error);
      if (!allPublic(addresses)) {
        return callback(
          Object.assign(new Error("The URL does not resolve only to public addresses."), { code: "ENOTFOUND" }),
        );
      }
      const family = typeof options.family === "number" ? options.family : 0;
      const selected = addresses.filter((entry) => !family || entry.family === family);
      if (!selected.length)
        return callback(Object.assign(new Error("No address for the requested IP family."), { code: "ENOTFOUND" }));
      if (options.all) callback(null, selected);
      else callback(null, selected[0].address, selected[0].family);
    });
  }) as typeof lookup;
}

export type Request = (url: URL, init: Parameters<typeof fetch>[1]) => Promise<Response>;

/** The configured time for one search or page read, in milliseconds. */
function networkTimeout(): number {
  const millis = Number(process.env.PI_WEB_SOURCES_TIMEOUT_MS ?? 30_000);
  // Node fires a timer longer than this after 1 ms.
  if (!Number.isInteger(millis) || millis < 1 || millis > 2 ** 31 - 1) {
    throw own(new Error("Set PI_WEB_SOURCES_TIMEOUT_MS to a whole number of milliseconds from 1 to 2147483647."));
  }
  return millis;
}

// The library has time limits of its own. Each gets the configured time, so that only the setting counts.
const timeLimits = () => {
  const millis = networkTimeout();
  return { connectTimeout: millis, headersTimeout: millis, bodyTimeout: millis };
};
export const publicAgent = (resolve = lookup) =>
  new Agent({ ...timeLimits(), connect: { lookup: publicLookup(resolve) } });
function proxyAgent(uri: string): ProxyAgent {
  const limits = timeLimits();
  // The library passes its options on to neither the proxy's own connection nor a plain HTTP request.
  const pool = (origin: string | URL, options: object) => new Pool(origin, { ...options, ...limits });
  return new ProxyAgent({ uri, ...limits, clientFactory: pool, factory: pool });
}
const redirectCodes = new Set([301, 302, 303, 307, 308]);
const userAgent = "pi-web-sources";

export async function readBody(response: Response): Promise<Uint8Array> {
  const setting = "PI_WEB_SOURCES_MAX_RESPONSE_MIB";
  const maxMiB = Number(process.env[setting] ?? 20);
  if (!Number.isSafeInteger(maxMiB) || maxMiB < 1) throw own(new Error(`Set ${setting} to a positive integer.`));
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  const limit = maxMiB * 1024 * 1024;
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > limit) throw own(new Error(`Response exceeds ${setting} (${maxMiB} MiB).`));
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

export async function withNetworkTimeout<T>(
  caller: AbortSignal | undefined,
  fn: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const millis = networkTimeout();
  const timeout = AbortSignal.timeout(millis);
  try {
    return await fn(caller ? AbortSignal.any([caller, timeout]) : timeout);
  } catch (error) {
    caller?.throwIfAborted();
    if (timeout.aborted) throw own(new Error(`Request timed out at PI_WEB_SOURCES_TIMEOUT_MS (${millis} ms).`));
    throw error;
  }
}

/** A configured proxy refused the direct tunnel to a public destination with HTTP 403. */
export class ProxyBlockedError extends Error {
  readonly status = 403;
  constructor() {
    super("The proxy refused the direct connection (HTTP 403).");
    own(this);
  }
}

function parseProxy(raw: string, setting: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw own(new Error(`Set ${setting} to an HTTP or HTTPS proxy URL.`));
  }
  if (
    !["http:", "https:"].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== "/" ||
    parsed.search ||
    parsed.hash
  ) {
    throw own(new Error(`Set ${setting} to an HTTP or HTTPS proxy URL without credentials.`));
  }
  return parsed.origin;
}

function noProxyMatch(url: URL, raw: string | undefined): boolean {
  if (!raw) return false;
  const host = bareHost(url);
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  for (const part of raw.split(",")) {
    const entry = part.trim().toLowerCase();
    if (!entry) continue;
    if (entry === "*") return true;
    let entryHost = entry;
    let entryPort: string | undefined;
    if (entry.startsWith("[")) {
      const end = entry.indexOf("]");
      if (end < 0) continue;
      entryHost = entry.slice(1, end);
      if (entry[end + 1] === ":") entryPort = entry.slice(end + 2);
    } else {
      const colon = entry.lastIndexOf(":");
      if (colon > 0 && entry.indexOf(":") === colon) {
        entryHost = entry.slice(0, colon);
        entryPort = entry.slice(colon + 1);
      }
    }
    if (entryPort && entryPort !== port) continue;
    const normalized = entryHost.replace(/^\*?\./, "").replace(/\.$/, "");
    if (!normalized) continue;
    if (host === normalized || host.endsWith(`.${normalized}`)) return true;
  }
  return false;
}

export function proxyForUrl(
  url: URL,
  explicitProxy?: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  if (explicitProxy) return parseProxy(explicitProxy, "PI_WEB_SOURCES_SEARCH_PROXY");
  if (env.NODE_USE_ENV_PROXY !== "1") return undefined;
  if (noProxyMatch(url, env.NO_PROXY?.trim() || env.no_proxy?.trim())) return undefined;
  const candidates: readonly (readonly [string, string | undefined])[] =
    url.protocol === "https:"
      ? [
          ["HTTPS_PROXY", env.HTTPS_PROXY],
          ["https_proxy", env.https_proxy],
        ]
      : [
          ["HTTP_PROXY", env.HTTP_PROXY],
          ["http_proxy", env.http_proxy],
        ];
  for (const [setting, value] of candidates) {
    const trimmed = value?.trim();
    if (trimmed) return parseProxy(trimmed, setting);
  }
  return undefined;
}

function isProxyBlockedError(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    const record = current as { message?: unknown; statusCode?: unknown; cause?: unknown };
    const message = typeof record.message === "string" ? record.message : "";
    if (/Proxy response \(403\) !== 200 when HTTP Tunneling/i.test(message)) return true;
    if (record.statusCode === 403 && /proxy|tunnel/i.test(message)) return true;
    current = record.cause;
  }
  return false;
}

// A proxy resolves the name itself, so check what this computer's DNS says first, when it answers.
async function verifyPublicHost(url: URL, signal: AbortSignal | undefined, resolve = lookup): Promise<void> {
  // publicUrl has already checked an address given as numbers.
  if (isIP(bareHost(url))) return;
  signal?.throwIfAborted();
  let stop = () => {};
  let addresses: LookupAddress[];
  try {
    addresses = await new Promise<LookupAddress[]>((done, fail) => {
      // A lookup cannot be canceled, so stop waiting for it.
      stop = () => fail(signal?.reason);
      signal?.addEventListener("abort", stop);
      resolve(url.hostname, { all: true }, (error, result) => {
        if (error) fail(error);
        else done(result);
      });
    });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOTFOUND" || code === "EAI_AGAIN") return;
    throw error;
  } finally {
    signal?.removeEventListener("abort", stop);
  }
  if (!allPublic(addresses)) {
    throw own(new Error("The URL does not resolve only to public addresses."));
  }
}

export async function readPublic<T>(
  input: string,
  signal: AbortSignal | undefined,
  read: (response: Response, url: URL) => Promise<T>,
  request: Request = fetch,
  resolve: typeof lookup = lookup,
): Promise<T> {
  let url = publicUrl(input);
  for (let redirects = 0; ; redirects++) {
    const proxyOrigin = proxyForUrl(url);
    if (proxyOrigin) await verifyPublicHost(url, signal, resolve);
    const dispatcher = proxyOrigin ? proxyAgent(proxyOrigin) : publicAgent(resolve);
    try {
      let response: Response;
      try {
        response = await request(url, {
          dispatcher,
          redirect: "manual",
          credentials: "omit",
          signal,
          headers: { "user-agent": userAgent },
        });
      } catch (error) {
        if (proxyOrigin && isProxyBlockedError(error)) {
          throw new ProxyBlockedError();
        }
        throw error;
      }
      try {
        const location = response.headers.get("location");
        if (!redirectCodes.has(response.status) || !location) return await read(response, url);
        if (redirects >= 5) throw own(new Error("Stopped after five redirects. Fetch the final public URL directly."));
        url = publicUrl(new URL(location, url));
      } finally {
        if (!response.bodyUsed) await response.body?.cancel();
      }
    } finally {
      await dispatcher.destroy();
    }
  }
}

export async function readSearch<T>(
  url: URL,
  proxy: string | undefined,
  signal: AbortSignal | undefined,
  read: (response: Response) => Promise<T>,
  request: Request = fetch,
  post?: { body: string; headers: Record<string, string> },
): Promise<T> {
  const proxyOrigin = proxyForUrl(url, proxy);
  const dispatcher = proxyOrigin ? proxyAgent(proxyOrigin) : publicAgent();
  try {
    const response = await request(url, {
      dispatcher,
      redirect: "manual",
      credentials: "omit",
      signal,
      headers: { ...post?.headers, "user-agent": userAgent },
      ...(post ? { method: "POST", body: post.body } : {}),
    });
    try {
      return await read(response);
    } finally {
      if (!response.bodyUsed) await response.body?.cancel();
    }
  } finally {
    await dispatcher.destroy();
  }
}
