"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const cp = require("node:child_process");
const live = require("../live_preview");

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "live-preview-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  return dir;
}

test("mode defaults to auto, validates input, and updates tool description", t => {
  const home = tempDir(t);
  assert.equal(live.mode(home), "auto");
  assert.match(live.tool(home).description, /^Display mode auto\./);
  assert.equal(live.setMode(home, "2"), "live");
  assert.equal(live.mode(home), "live");
  assert.match(live.tool(home).description, /^Display mode live\./);
  assert.equal(live.setMode(home, "background"), "background");
  assert.equal(live.mode(home), "background");
  assert.throws(() => live.setMode(home, "invalid"));
});

test("check allows loopback URLs and workspace preview files while blocking unsafe targets", t => {
  const root = tempDir(t);
  const outside = tempDir(t);
  const html = path.join(root, "index.html");
  const png = path.join(root, "preview.png");
  const blend = path.join(root, "scene.blend");
  const exe = path.join(root, "app.exe");
  const external = path.join(outside, "leak.png");
  for (const file of [html, png, blend, exe, external]) fs.writeFileSync(file, "x");

  assert.equal(live.check(root, "http://127.0.0.1:5173/"), "http://127.0.0.1:5173/");
  assert.equal(live.check(root, "http://localhost:3000/app"), "http://localhost:3000/app");
  assert.equal(live.check(root, html), fs.realpathSync.native(html));
  assert.equal(live.check(root, png), fs.realpathSync.native(png));
  assert.equal(live.check(root, blend), fs.realpathSync.native(blend));

  assert.throws(() => live.check(root, "http://user:pass@127.0.0.1:5173/"));
  assert.throws(() => live.check(root, "https://example.com/"));
  assert.throws(() => live.check(root, external));
  assert.throws(() => live.check(root, path.join(root, "..", path.basename(outside), "leak.png")));
  assert.throws(() => live.check(root, exe));
  assert.throws(() => live.check(root, "relative.html"));
});

test("show enforces background mode and blocks .blend outside live mode", async t => {
  const home = tempDir(t);
  const root = tempDir(t);
  const blend = path.join(root, "model.blend");
  fs.writeFileSync(blend, "x");

  live.setMode(home, "background");
  const bg = await live.show({ root, target: "http://127.0.0.1:5173/" }, home);
  assert.equal(bg.isError, false);
  assert.match(bg.content[0].text, /Background mode/i);

  live.setMode(home, "auto");
  const autoBlend = await live.show({ root, target: blend }, home);
  assert.equal(autoBlend.isError, true);
  assert.match(autoBlend.content[0].text, /Live mode/i);
});

test("plan_mcp exposes live_preview and strips UTF-8 BOM", () => {
  const planMcp = path.join(__dirname, "../plan_mcp.js");
  const listOut = cp.execFileSync(process.execPath, [planMcp], {
    input: "\uFEFF" + JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) + "\n",
    encoding: "utf8"
  });
  const names = JSON.parse(listOut).result.tools.map(x => x.name);
  assert.ok(names.includes("update_plan"));
  assert.ok(names.includes("live_preview"));
});

test("mcp_supervisor strips --headless for isolated playwright outside background mode", async t => {
  const home = tempDir(t);
  const probe = path.join(home, "probe.js");
  fs.copyFileSync(path.join(__dirname, "../mcp_supervisor.js"), path.join(home, "mcp_supervisor.js"));
  fs.copyFileSync(path.join(__dirname, "../live_preview.js"), path.join(home, "live_preview.js"));
  fs.writeFileSync(
    probe,
    'const rl=require("readline").createInterface({input:process.stdin});rl.on("line",l=>{const m=JSON.parse(l);if(m.id!=null)console.log(JSON.stringify({jsonrpc:"2.0",id:m.id,result:m.method==="initialize"?{protocolVersion:"2024-11-05",capabilities:{},serverInfo:{name:"p",version:"1"}}:{args:process.argv.slice(2)}}));});'
  );

  for (const [modeName, expectHeadless] of [["background", true], ["auto", false], ["live", false]]) {
    live.setMode(home, modeName);
    await new Promise((resolve, reject) => {
      const child = cp.spawn(
        process.execPath,
        [path.join(home, "mcp_supervisor.js"), "--", process.execPath, probe, "--browser", "chrome", "--isolated", "--headless"],
        { cwd: home, env: { ...process.env, MCP_SUPERVISOR_NAME: "playwright", MCP_SUPERVISOR_LOG: "" }, stdio: ["pipe", "pipe", "pipe"] }
      );
      let buf = "";
      let sent = false;
      let done = false;
      const timer = setTimeout(() => { if (!done) { child.kill(); reject(new Error("timeout: " + modeName)); } }, 6000);
      child.stdout.on("data", chunk => {
        buf += chunk.toString("utf8");
        const lines = buf.split(/\r?\n/);
        buf = lines.pop();
        for (const line of lines) {
          if (!line.trim() || done) continue;
          let msg;
          try { msg = JSON.parse(line); } catch { continue; }
          if (msg.id === 1 && !sent) {
            sent = true;
            child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) + "\n");
          } else if (msg.id === 2) {
            done = true;
            clearTimeout(timer);
            let assertionErr = null;
            try {
              assert.equal(msg.result.args.includes("--headless"), expectHeadless);
            } catch (err) {
              assertionErr = err;
            }
            child.once("close", () => assertionErr ? reject(assertionErr) : resolve());
            child.stdin.end();
            child.kill();
          }
        }
      });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) + "\n");
    });
  }
});

test("set_context_size --preview reads and updates preview-mode.txt", t => {
  const home = tempDir(t);
  fs.writeFileSync(path.join(home, "config.toml"), "");
  fs.copyFileSync(path.join(__dirname, "../set_context_size.js"), path.join(home, "set_context_size.js"));
  fs.copyFileSync(path.join(__dirname, "../live_preview.js"), path.join(home, "live_preview.js"));
  const out = cp.execFileSync(process.execPath, [path.join(home, "set_context_size.js"), "--preview", "live"], { cwd: home, encoding: "utf8" });
  assert.match(out, /Preview: live/);
  assert.equal(live.mode(home), "live");
});

test("preview_package builds a valid VSIX archive", () => {
  const out = cp.execFileSync("python", ["-c",
    "import tempfile, zipfile, sys; sys.path.insert(0, sys.argv[1]); import preview_package\n" +
    "with tempfile.TemporaryDirectory() as d:\n" +
    "    p = preview_package.build_preview(d)\n" +
    "    with zipfile.ZipFile(p) as z:\n" +
    "        names = z.namelist(); assert not z.testzip()\n" +
    "        assert 'extension/preview_extension.js' in names and 'extension/live_preview.js' in names and 'extension/preview_scene.py' in names\n" +
    "    print('VSIX_OK', preview_package.VERSION)",
    path.resolve(__dirname, "..")
  ], { encoding: "utf8" });
  assert.equal(out.trim(), "VSIX_OK " + require("../package.json").version);
});
