const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const net = require("node:net");
const http = require("node:http");
const https = require("node:https");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { setTimeout: sleep } = require("node:timers/promises");
const run = promisify(execFile);

function localConfig(primary, log) {
  const file = path.join(__dirname, "upstream.local.json");
  if (!fs.existsSync(file)) return null;
  try {
    const config = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    if (config.primary !== primary.origin) return null;
    const lan = new URL(config.lan);
    if (lan.origin !== config.lan || lan.protocol !== primary.protocol || !net.isIPv4(lan.hostname) ||
        !/^(?:192\.168\.|10\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(lan.hostname) ||
        !net.isIPv4(config.gateway) || ![config.gatewayMac, config.serverMac].every(m => /^(?:[\da-f]{2}-){5}[\da-f]{2}$/i.test(m))) throw Error();
    return config;
  } catch {
    log("UPSTREAM_ROUTE invalid_local_profile");
    return null;
  }
}

function sourceAddress(config, interfaces = os.networkInterfaces()) {
  const network = ip => Buffer.from(ip.split(".").map(Number)).readUInt32BE();
  const peer = network(new URL(config.lan).hostname);
  const gateway = network(config.gateway);
  return Object.values(interfaces).flat().find(i => {
    if (i.internal || i.family !== "IPv4" || !i.netmask || i.netmask === "0.0.0.0") return false;
    const mask = network(i.netmask);
    return (network(i.address) & mask) === (peer & mask) && (peer & mask) === (gateway & mask);
  })?.address;
}

function trustedPeers(config, table) {
  const rows = new Map(table.toLowerCase().split(/\r?\n/).map(line => line.trim().split(/\s+/)));
  return rows.get(config.gateway) === config.gatewayMac.toLowerCase() &&
    rows.get(new URL(config.lan).hostname) === config.serverMac.toLowerCase();
}

async function verifyLan(config, localAddress) {
  if (process.platform !== "win32") return false;
  const { stdout } = await run(path.join(process.env.SystemRoot, "System32", "arp.exe"), ["-a", "-N", localAddress],
    { windowsHide: true, timeout: 750 });
  return trustedPeers(config, stdout);
}

function health(url, localAddress) {
  return new Promise(resolve => {
    const client = url.protocol === "https:" ? https : http;
    const req = client.get(new URL("/health", url), {
      localAddress, agent: false, signal: AbortSignal.timeout(1250)
    }, res => {
      let raw = "";
      res.on("error", () => resolve(false));
      res.on("data", chunk => {
        raw += chunk;
        if (raw.length > 65536) req.destroy(new Error("oversize health response"));
      });
      res.on("end", () => {
        try {
          const value = JSON.parse(raw);
          resolve(res.statusCode === 200 && (value.status === "ok" || value.ok === true));
        } catch { resolve(false); }
      });
    });
    req.on("error", () => resolve(false));
  });
}

function createRoutes(primary, log, config = localConfig(primary, log), deps = {}) {
  const fixed = { name: config ? "netbird" : "fixed", url: primary };
  const lan = config && new URL(config.lan);
  let active = config ? null : fixed;
  let skip = "";
  let inflight;
  let returnReady = false;
  let checking = false;
  const ping = deps.health || health;
  async function checkLan() {
    try {
      const localAddress = (deps.sourceAddress || sourceAddress)(config);
      if (!localAddress || !await ping(lan, localAddress)) return null;
      if (!await (deps.verifyLan || verifyLan)(config, localAddress)) return null;
      return { name: "lan", url: lan, localAddress };
    } catch { return null; }
  }
  function set(route) {
    if (active?.name !== route?.name) log("UPSTREAM_ROUTE " + (active?.name || "offline") + " -> " + (route?.name || "offline"));
    active = route;
    return route;
  }
  async function select() {
    const preferLan = returnReady || (active !== fixed && skip !== "lan") || skip === "netbird";
    returnReady = false;
    skip = "";
    if (preferLan) {
      const direct = await checkLan();
      if (direct) return set(direct);
    }
    if (await ping(primary)) return set(fixed);
    return set(preferLan ? null : await checkLan());
  }
  function pick() {
    if (!config) return Promise.resolve(fixed);
    return inflight ||= select().catch(() => set(null)).finally(() => { inflight = null; });
  }
  async function background() {
    if (active !== fixed || !config || checking || returnReady) return;
    checking = true;
    try { returnReady = !!await checkLan() && active === fixed; }
    finally { checking = false; }
  }
  function failed(route) {
    if (!config || active?.name !== route.name) return;
    skip = route.name;
    returnReady = false;
    set(null);
  }
  async function ready(signal) {
    let delay = deps.delay || 1000;
    while (!signal.aborted) {
      const route = await pick();
      if (signal.aborted) break;
      if (route) return route;
      if (delay === (deps.delay || 1000)) log("UPSTREAM_ROUTE waiting_for_network");
      await sleep(delay, null, { signal }).catch(() => {});
      delay = Math.min(delay * 2, 10000);
    }
    return null;
  }
  function start() {
    if (!config) return;
    void pick();
    return setInterval(background, 30000).unref();
  }
  return { pick, ready, start, failed, background, enabled: !!config,
    status: () => ({ route: active?.name || "offline", upstream: active?.url.origin || primary.origin }) };
}

function connectionDeadline(req, ms = 2000) {
  const timer = setTimeout(() => req.destroy(Object.assign(new Error("connect timeout"), { code: "ETIMEDOUT" })), ms);
  const clear = () => clearTimeout(timer);
  req.once("socket", socket => socket.connecting ? socket.once("connect", clear) : clear());
  req.once("close", clear);
  req.once("error", clear);
}

module.exports = { createRoutes, connectionDeadline, trustedPeers, sourceAddress };
