import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { Agent, fetch, ProxyAgent, Response } from "undici";

const globalFetch = globalThis.fetch;
// A proxy in the caller's environment must not route the requests these tests make.
const proxyKeys = [
  "NODE_USE_ENV_PROXY",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "https_proxy",
  "http_proxy",
  "NO_PROXY",
  "no_proxy",
];
for (const key of proxyKeys) delete process.env[key];
const {
  isPublicAddress,
  ProxyBlockedError,
  proxyForUrl,
  publicAgent,
  publicLookup,
  publicUrl,
  readBody,
  readPublic,
  readSearch,
  withNetworkTimeout,
} = await import("../../lib/transport.ts");

test("only public addresses reach the connecting socket", async () => {
  for (const address of [
    "127.0.0.1",
    "10.0.0.1",
    "100.100.100.100",
    "169.254.169.254",
    "::1",
    "fe80::1",
    "::ffff:127.0.0.1",
    "64:ff9b::1",
    "2002::1",
  ]) {
    assert.equal(isPublicAddress(address), false, address);
  }
  for (const address of ["8.8.8.8", "2001:4860:4860::8888"]) assert.ok(isPublicAddress(address));
  for (const url of [
    "file:///tmp/fixture",
    "https://user:pass@example.org",
    "http://localhost",
    "http://app.localhost.",
    "http://127.1",
  ]) {
    assert.throws(() => publicUrl(url));
  }
  const addresses = [{ address: "8.8.8.8", family: 4 }];
  const resolve = (_host, _opts, done) => done(null, addresses);
  const checked = publicLookup(resolve);
  await new Promise((ok, fail) =>
    checked("example.org", { all: true }, (err, result) => {
      if (err) fail(err);
      else {
        assert.deepEqual(result, addresses);
        ok();
      }
    }),
  );
  addresses.push({ address: "192.168.0.1", family: 4 });
  await new Promise((ok) =>
    checked("example.org", { all: true }, (err, result) => {
      assert.ok(err);
      assert.equal(result, undefined);
      ok();
    }),
  );
});

test("direct fetch checks redirects and never attaches proxy or credentials", async () => {
  const urls = [];
  const request = async (url, init) => {
    urls.push(url.href);
    assert.ok(init.dispatcher instanceof Agent);
    assert.deepEqual(Object.keys(init.headers), ["user-agent"]);
    assert.equal(init.credentials, "omit");
    assert.equal(init.redirect, "manual");
    return new Response(null, { status: 302, headers: { location: "http://127.0.0.1/" } });
  };
  await assert.rejects(readPublic("https://example.org/", undefined, assert.fail, request), /public address/);
  assert.deepEqual(urls, ["https://example.org/"]);
});

test("configured search proxy is local to the call; invalid settings stop before transport", async () => {
  const url = new URL("https://en.wikipedia.org/");
  const dispatchers = new Map();
  const request = async (_url, init) => {
    dispatchers.set(init.dispatcher.constructor, init.dispatcher);
    return new Response("fixture");
  };
  const read = (response) => response.text();
  const [configured, direct] = await Promise.all([
    readSearch(url, "http://example.org:8080", undefined, read, request),
    readSearch(url, undefined, undefined, read, request),
  ]);
  assert.equal(configured, direct);
  assert.equal(dispatchers.size, 2);
  assert.ok(dispatchers.get(ProxyAgent));
  assert.ok(dispatchers.get(Agent));
  for (const proxy of ["not a URL", "file:///tmp/fixture", "http://user:pass@example.org"]) {
    await assert.rejects(readSearch(url, proxy, undefined, read, assert.fail), /PI_WEB_SOURCES_SEARCH_PROXY/);
  }
  assert.equal(globalThis.fetch, globalFetch);
});

test("the connecting agent rejects a hostname resolved to a private address", async () => {
  const dispatcher = publicAgent((_host, _opts, done) => done(null, [{ address: "127.0.0.1", family: 4 }]));
  try {
    await assert.rejects(fetch("https://fixture.example/", { dispatcher }), (error) =>
      /resolve only to public/.test(error.cause?.message),
    );
  } finally {
    await dispatcher.destroy();
  }
});

test("public redirects are rechecked, retain no cookie, and resolve relative locations", async () => {
  const urls = [];
  const request = async (url, init) => {
    urls.push(url.href);
    assert.deepEqual(Object.keys(init.headers), ["user-agent"]);
    return new Response(null, { status: 302, headers: { location: "/next", "set-cookie": "fixture=synthetic" } });
  };
  await assert.rejects(readPublic("https://example.org/start", undefined, assert.fail, request), /five redirects/);
  assert.deepEqual(urls, ["https://example.org/start", ...Array(5).fill("https://example.org/next")]);
});

test("streamed decoded bodies honor the response limit", async (t) => {
  const key = "PI_WEB_SOURCES_MAX_RESPONSE_MIB";
  const previous = process.env[key];
  process.env[key] = "1";
  t.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  });
  let canceled = false;
  const stream = new ReadableStream({
    pull(controller) {
      controller.enqueue(new Uint8Array(800_000));
    },
    cancel() {
      canceled = true;
    },
  });
  await assert.rejects(readBody(new Response(stream)), /PI_WEB_SOURCES_MAX_RESPONSE_MIB/);
  assert.ok(canceled);
});

test("a timeout reports its setting, while caller cancellation keeps its original reason", async (t) => {
  const key = "PI_WEB_SOURCES_TIMEOUT_MS";
  const previous = process.env[key];
  process.env[key] = "1";
  t.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  });
  const keepAlive = setTimeout(() => {}, 200);
  try {
    await assert.rejects(
      withNetworkTimeout(
        undefined,
        (signal) =>
          new Promise((_, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason));
          }),
      ),
      /PI_WEB_SOURCES_TIMEOUT_MS/,
    );
    const caller = new AbortController();
    const reason = new Error("Caller stopped the fixture");
    caller.abort(reason);
    await assert.rejects(
      withNetworkTimeout(caller.signal, async (signal) => signal.throwIfAborted()),
      (error) => error === reason,
    );
  } finally {
    clearTimeout(keepAlive);
  }
});

test("a timeout longer than Node's timers can hold is refused, and the longest one is kept", async (t) => {
  const key = "PI_WEB_SOURCES_TIMEOUT_MS";
  const previous = process.env[key];
  t.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  });
  const started = () => Promise.resolve("started");
  process.env[key] = "2147483648";
  await assert.rejects(withNetworkTimeout(undefined, started), /Set PI_WEB_SOURCES_TIMEOUT_MS/);
  process.env[key] = "2147483647";
  assert.equal(await withNetworkTimeout(undefined, started), "started");
});

test("env proxy variables require NODE_USE_ENV_PROXY=1 and still check resolved addresses locally", async (t) => {
  t.after(() => {
    for (const key of proxyKeys) delete process.env[key];
  });

  const resolvePublic = (_host, _options, cb) => cb(null, [{ address: "93.184.216.34", family: 4 }]);
  const resolvePrivate = (_host, _options, cb) => cb(null, [{ address: "127.0.0.1", family: 4 }]);
  const resolveOffline = (host, _options, cb) =>
    cb(Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND" }));

  // Without NODE_USE_ENV_PROXY=1, ambient HTTPS_PROXY and HTTP_PROXY are ignored everywhere.
  process.env.HTTPS_PROXY = "http://127.0.0.1:18080";
  process.env.HTTP_PROXY = "http://127.0.0.1:18081";
  assert.equal(proxyForUrl(new URL("https://example.org/")), undefined);
  assert.equal(proxyForUrl(new URL("http://example.org/")), undefined);
  assert.equal(proxyForUrl(new URL("https://example.org/"), "http://127.0.0.1:19999"), "http://127.0.0.1:19999");

  // With NODE_USE_ENV_PROXY=1, HTTPS_PROXY routes https: and HTTP_PROXY routes http:.
  process.env.NODE_USE_ENV_PROXY = "1";
  process.env.NO_PROXY = "bypass.example.org,.direct.example,*.wild.example";
  assert.equal(proxyForUrl(new URL("https://example.org/")), "http://127.0.0.1:18080");
  assert.equal(proxyForUrl(new URL("http://example.org/")), "http://127.0.0.1:18081");
  assert.equal(proxyForUrl(new URL("https://bypass.example.org/")), undefined);
  assert.equal(proxyForUrl(new URL("https://sub.direct.example/")), undefined);
  assert.equal(proxyForUrl(new URL("https://sub.wild.example/")), undefined);

  // HTTP_PROXY alone never routes HTTPS search or hosted-reader endpoints.
  delete process.env.HTTPS_PROXY;
  assert.equal(proxyForUrl(new URL("https://mcp.exa.ai/mcp")), undefined);
  process.env.HTTPS_PROXY = "http://127.0.0.1:18080";

  const dispatchers = [];
  const request = async (_url, init) => {
    dispatchers.push(init.dispatcher.constructor);
    return new Response("fixture");
  };
  await readPublic("https://example.org/page", undefined, (r) => r.text(), request, resolvePublic);
  await readPublic("https://bypass.example.org/page", undefined, (r) => r.text(), request, resolvePublic);
  await readPublic("https://example.org/sandbox", undefined, (r) => r.text(), request, resolveOffline);
  await readSearch(new URL("https://mcp.exa.ai/mcp"), undefined, undefined, (r) => r.text(), request);
  assert.deepEqual(dispatchers, [ProxyAgent, Agent, ProxyAgent, ProxyAgent]);

  // A hostname resolving locally to loopback or private space stops before any proxy request.
  await assert.rejects(
    readPublic("https://127.0.0.1.nip.io/admin", undefined, assert.fail, assert.fail, resolvePrivate),
    /resolve only to public addresses/,
  );

  // Private URLs, reserved local domains, and private redirects stop before transport.
  for (const blocked of [
    "http://127.0.0.1/admin",
    "https://printer.local/status",
    "https://app.internal/secret",
    "https://router.home.arpa/",
  ]) {
    await assert.rejects(readPublic(blocked, undefined, assert.fail, assert.fail, resolveOffline), /public address/);
  }
  await assert.rejects(
    readPublic(
      "https://example.org/start",
      undefined,
      assert.fail,
      async () => new Response(null, { status: 302, headers: { location: "http://10.0.0.1/secret" } }),
      resolvePublic,
    ),
    /public address/,
  );

  // Invalid HTTPS_PROXY stops before transport and names the variable.
  process.env.HTTPS_PROXY = "http://user:pass@127.0.0.1:18080";
  await assert.rejects(
    readPublic("https://example.org/page", undefined, assert.fail, assert.fail, resolvePublic),
    /HTTPS_PROXY/,
  );
  assert.equal(globalThis.fetch, globalFetch);
});

test("a name lookup that never answers ends at the timeout or when the caller stops", async (t) => {
  const key = "PI_WEB_SOURCES_TIMEOUT_MS";
  const previous = process.env[key];
  t.after(() => {
    for (const name of proxyKeys) delete process.env[name];
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  });
  process.env.NODE_USE_ENV_PROXY = "1";
  process.env.HTTPS_PROXY = "http://127.0.0.1:18080";
  const read = (caller, resolve) => {
    let timer;
    const late = new Promise((done) => {
      timer = setTimeout(done, 1_000, "still waiting");
    });
    const page = withNetworkTimeout(caller, (signal) =>
      readPublic("https://example.org/", signal, assert.fail, assert.fail, resolve),
    ).catch((error) => error.message);
    return Promise.race([page, late]).finally(() => clearTimeout(timer));
  };
  process.env[key] = "40";
  assert.equal(await read(undefined, () => {}), "Request timed out at PI_WEB_SOURCES_TIMEOUT_MS (40 ms).");
  process.env[key] = "30000";
  const caller = new AbortController();
  const stop = () => caller.abort(new Error("Caller stopped the fixture"));
  assert.equal(await read(caller.signal, () => setImmediate(stop)), "Caller stopped the fixture");
});

/** Set the timeout for one test, without the timer that this package starts itself. */
function onlyLibraryTimeout(t, millis) {
  const key = "PI_WEB_SOURCES_TIMEOUT_MS";
  const previous = process.env[key];
  t.after(() => {
    for (const name of proxyKeys) delete process.env[name];
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  });
  process.env[key] = String(millis);
}
const causeOf = (promise) =>
  promise.then(
    () => "no failure",
    (error) => error.cause?.message ?? error.message,
  );

test("connecting may take the configured time", async (t) => {
  onlyLibraryTimeout(t, 300);
  // The library's timer does not keep Node running, and nothing else here does.
  const alive = setInterval(() => {}, 1_000);
  t.after(() => clearInterval(alive));
  const never = () => {};
  assert.match(
    await causeOf(readPublic("https://example.org/", undefined, assert.fail, undefined, never)),
    /timeout: 300ms/,
  );
});

test("behind a proxy, the connection, the headers and the body may each take the configured time", async (t) => {
  onlyLibraryTimeout(t, 300);
  const server = http.createServer((request, response) => {
    if (request.url.endsWith("/body")) response.write("The first part.");
  });
  // The proxy opens the tunnel, and then no one answers in it.
  const tunnels = [];
  server.on("connect", (_request, socket) => {
    tunnels.push(socket.on("error", () => {}));
    socket.write("HTTP/1.1 200 Connected\r\n\r\n");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    for (const socket of tunnels) socket.destroy();
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  process.env.NODE_USE_ENV_PROXY = "1";
  process.env.HTTP_PROXY = `http://127.0.0.1:${server.address().port}`;
  process.env.HTTPS_PROXY = process.env.HTTP_PROXY;
  const resolvePublic = (_host, _options, done) => done(null, [{ address: "93.184.216.34", family: 4 }]);
  const read = (url) => readPublic(url, AbortSignal.timeout(15_000), readBody, undefined, resolvePublic);
  assert.match(await causeOf(read("https://example.org/")), /timeout: 300ms/);
  assert.equal(await causeOf(read("http://example.org/headers")), "Headers Timeout Error");
  assert.equal(await causeOf(read("http://example.org/body")), "Body Timeout Error");
});

test("a loopback CONNECT proxy returning 403 raises ProxyBlockedError, while 502 stays a transport error", async (t) => {
  let status = 403;
  const server = http.createServer();
  server.on("connect", (_req, socket) => {
    socket.write(`HTTP/1.1 ${status} Refused\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nblocked`);
    socket.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  t.after(async () => {
    for (const key of proxyKeys) delete process.env[key];
    await new Promise((resolve) => server.close(resolve));
  });
  process.env.NODE_USE_ENV_PROXY = "1";
  process.env.HTTPS_PROXY = `http://127.0.0.1:${port}`;

  const resolvePublic = (_host, _options, cb) => cb(null, [{ address: "93.184.216.34", family: 4 }]);
  await assert.rejects(
    readPublic("https://example.org/article", undefined, assert.fail, undefined, resolvePublic),
    (error) => error instanceof ProxyBlockedError && error.status === 403,
  );

  status = 502;
  await assert.rejects(
    readPublic("https://example.org/article", undefined, assert.fail, undefined, resolvePublic),
    (error) => !(error instanceof ProxyBlockedError),
  );
});
