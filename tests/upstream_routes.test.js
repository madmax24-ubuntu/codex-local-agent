const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { setTimeout: sleep } = require("node:timers/promises");
const { createRoutes, sourceAddress, trustedPeers } = require("../upstream_routes");

const config = {
  lan: "http://192.168.10.11:8080", gateway: "192.168.10.1",
  gatewayMac: "00-11-22-33-44-55", serverMac: "00-11-22-33-44-66"
};
const primary = new URL("http://100.64.0.10:8080");

function setup() {
  const state = { lan: true, netbird: true, home: true, trusted: true, probes: 0 };
  const router = createRoutes(primary, () => {}, config, {
    delay: 5,
    sourceAddress: () => state.home && "192.168.10.22",
    verifyLan: () => state.trusted,
    health: url => url === primary ? state.netbird : (++state.probes, state.lan)
  });
  return { router, state };
}

test("home needs both pins on the same local adapter", () => {
  const table = "192.168.10.1  00-11-22-33-44-55 dynamic\r\n192.168.10.11  00-11-22-33-44-66 dynamic";
  assert.ok(trustedPeers(config, table));
  assert.ok(!trustedPeers(config, table.replace("55", "00")));
  assert.ok(!trustedPeers(config, table.replace("66", "00")));
  const adapter = { family: "IPv4", address: "192.168.10.22", netmask: "255.255.255.0" };
  assert.equal(sourceAddress(config, { wifi: [adapter] }), adapter.address);
  assert.ok(!sourceAddress(config, { wifi: [{ ...adapter, address: "192.168.20.22" }] }));
});

test("LAN -> away -> sticky NetBird -> verified home between requests", async () => {
  const { router, state } = setup();
  assert.equal((await router.pick()).name, "lan");
  state.home = false;
  const current = await router.pick();
  assert.equal(current.name, "netbird");
  state.home = true;
  for (let i = 0; i < 10; i++) assert.equal((await router.pick()).name, "netbird");
  assert.equal(state.probes, 1);
  await router.background();
  assert.equal(router.status().route, "netbird");
  assert.equal((await router.pick()).name, "lan");
  assert.equal(current.name, "netbird");
});

test("similar LAN and changed identity are rejected even after background success", async () => {
  const { router, state } = setup();
  state.trusted = false;
  assert.equal((await router.pick()).name, "netbird");
  state.trusted = true;
  await router.background();
  state.trusted = state.netbird = false;
  assert.equal(await router.pick(), null);
});

test("socket failure changes path, NetBird failure returns immediately to LAN", async () => {
  const { router } = setup();
  router.failed(await router.pick());
  const vpn = await router.pick();
  assert.equal(vpn.name, "netbird");
  router.failed(vpn);
  assert.equal((await router.pick()).name, "lan");
});

test("single upstream profile stays fixed", async () => {
  const router = createRoutes(primary, () => {}, null);
  assert.equal((await router.pick()).url, primary);
  assert.equal(router.enabled, false);
});

test("both unavailable: keep pending until recovery, cancel immediately on Stop", async () => {
  const { router, state } = setup();
  const ctrl = new AbortController();
  state.lan = state.netbird = false;
  const request = router.ready(ctrl.signal);
  await sleep(30);
  state.netbird = true;
  assert.equal((await request).name, "netbird");
  state.netbird = false;
  const cancelled = router.ready(ctrl.signal);
  await sleep(15);
  ctrl.abort();
  assert.equal(await cancelled, null);
});

async function listen(t, handler) {
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return "http://127.0.0.1:" + server.address().port;
}

test("real proxy waits through outage, sends only once on recovery and respects Stop", { timeout: 20000 }, async t => {
  let online = false;
  let direct = false;
  let cut = "";
  const posts = [];
  const mock = name => async (req, res) => {
    if (req.url === "/health") return res.end(JSON.stringify({ ok: name === "vpn" ? online : direct }));
    if (req.url === "/props") return res.end('{"n_ctx":120000}');
    let data = "";
    for await (const chunk of req) data += chunk;
    posts.push([name, data]);
    if (cut === "before") {
      cut = "";
      online = false;
      direct = true;
      return res.destroy();
    }
    if (cut === "partial") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write('data: {"type":"response.created","response":{"id":"resp_1","status":"in_progress","output":[]}}\n\n');
      res.write('data: {"type":"response.output_item.added","output_index":0,"item":{"id":"fc_a","call_id":"call_a","type":"function_call","name":"partial_tool","arguments":"","status":"in_progress"}}\n\n');
      return setTimeout(() => res.destroy(), 100);
    }
    res.end("ok");
  };
  const lan = await listen(t, mock("lan"));
  const vpn = await listen(t, mock("vpn"));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "routes-"));
  const child = spawn(process.execPath, ["-e", [
    "const mod=require('./upstream_routes'), create=mod.createRoutes",
    "mod.createRoutes=(url,log)=>create(url,log,{lan:process.env.MOCK_LAN},{sourceAddress:()=> '127.0.0.1',verifyLan:()=>true,delay:5})",
    "require('./proxy')"
  ].join(";")], {
    cwd: path.join(__dirname, ".."), windowsHide: true, env: {
      ...process.env, MOCK_LAN: lan, LLAMA_UPSTREAM: vpn, CODEX_PROXY_HOST: "127.0.0.1",
      CODEX_HOME: tmp, CODEX_CHECKPOINT_DIR: tmp, CODEX_MEMORY_DIR: tmp,
      CODEX_PROXY_DIAG: path.join(tmp, "proxy.log"), CODEX_PROXY_PORT: "0", CODEX_UPSTREAM_RETRY_ATTEMPTS: "1",
      CODEX_UPSTREAM_RETRY_BASE_MS: "100", CODEX_DOWNSTREAM_HEARTBEAT_MS: "80"
    }
  });
  t.after(async () => {
    if (child.exitCode === null && !child.signalCode) await new Promise(resolve => { child.once("exit", resolve); child.kill(); });
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const port = await new Promise((resolve, reject) => {
    child.on("exit", () => reject(new Error("proxy exited")));
    child.stdout.on("data", data => {
      const m = String(data).match(/listening on http:\/\/127.0.0.1:(\d+)/);
      if (m) resolve(m[1]);
    });
  });
  const url = "http://127.0.0.1:" + port + "/test";
  const send = signal => fetch(url, { signal, method: "POST", body: "test" }).then(r => r.text());
  const ctrl = new AbortController();
  const first = send(ctrl.signal);
  await sleep(120);
  ctrl.abort();
  await assert.rejects(first, { name: "AbortError" });
  const next = send();
  await sleep(150);
  assert.deepEqual(posts, []);
  online = true;
  assert.equal(await next, "ok");
  await sleep(300);
  assert.deepEqual(posts, [["vpn", "test"]]);
  cut = "before";
  assert.equal(await send(), "ok");
  assert.deepEqual(posts.slice(1), [["vpn", "test"], ["lan", "test"]]);
  cut = "partial";
  const partial = await send();
  assert.match(partial, /partial/);
  assert.doesNotMatch(partial, /response\.completed/);
  assert.equal(posts.length, 4);
  direct = false;
  const abort = new AbortController();
  const stream = await fetch(url.replace("/test", "/v1/responses"), {
    method: "POST", signal: abort.signal, headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "test", input: "OK", stream: true })
  });
  const { value } = await stream.body.getReader().read();
  assert.match(Buffer.from(value).toString(), /response\.in_progress/);
  abort.abort();
  await sleep(100);
  online = true;
  await sleep(350);
  assert.equal(posts.length, 4);
});
