// The MCP server the plugin ships is one committed file,
// mcp-server/bundle/server.mjs. A plugin install copies the repository and
// runs nothing, so that file has to start with no node_modules beside it.
// These tests run it the way an installed plugin does: alone, in an empty
// directory. They need no network and no `npm ci`.
//
// Whether the bundle still matches its source is a separate check
// (scripts/ci/check-mcp-bundle.sh).
//
// Run: node --test scripts/ci/tests/mcp-bundle.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const BUNDLE_DIR = path.join(REPO, "mcp-server", "bundle");
const SERVER = path.join(BUNDLE_DIR, "server.mjs");

// Start the server from a copy in an empty directory, send the messages, and
// collect responses until one with the id `until` arrives.
function talk(messages, until) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-bundle-"));
  const copy = path.join(dir, "server.mjs");
  fs.copyFileSync(SERVER, copy);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [copy], { cwd: dir, env: { ...process.env, SUI_NETWORK: "testnet" } });
    const responses = [];
    let buffer = "";
    let stderr = "";
    const finish = (fn, value) => {
      clearTimeout(timer);
      child.kill();
      fs.rmSync(dir, { recursive: true, force: true });
      fn(value);
    };
    const timer = setTimeout(
      () => finish(reject, new Error(`no response with id ${until} within 20 s; stderr: ${stderr}`)),
      20000,
    );
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", (e) => finish(reject, e));
    child.on("exit", (code) => finish(reject, new Error(`server exited with ${code} before answering; stderr: ${stderr}`)));
    child.stdout.on("data", (d) => {
      buffer += d;
      let nl;
      while ((nl = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        responses.push(msg);
        if (msg.id === until) finish(resolve, responses);
      }
    });
    for (const m of messages) child.stdin.write(JSON.stringify(m) + "\n");
  });
}

const INITIALIZE = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "mcp-bundle-test", version: "0" } },
};
const INITIALIZED = { jsonrpc: "2.0", method: "notifications/initialized" };

// The tool names the source registers: server.tool("name", ...) or server.registerTool("name", ...).
function toolsInSource() {
  const dir = path.join(REPO, "mcp-server", "src", "tools");
  const names = [];
  for (const f of fs.readdirSync(dir)) {
    const text = fs.readFileSync(path.join(dir, f), "utf8");
    for (const m of text.matchAll(/server\.(?:tool|registerTool)\(\s*"([a-z_]+)"/g)) names.push(m[1]);
  }
  return names.sort();
}

test("the plugin manifest starts a file that is in the repository", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO, ".claude-plugin", "plugin.json"), "utf8"));
  const server = manifest.mcpServers?.["sui-dev-mcp"];
  assert.ok(server, ".claude-plugin/plugin.json does not declare the sui-dev-mcp server");
  assert.equal(server.command, "node");
  assert.deepEqual(server.args, ["${CLAUDE_PLUGIN_ROOT}/mcp-server/bundle/server.mjs"]);
  assert.ok(fs.existsSync(SERVER), "mcp-server/bundle/server.mjs is missing");
  // A value here replaces the user's own SUI_NETWORK, which docs/GUIDE.md tells them to set.
  assert.equal(server.env?.SUI_NETWORK, undefined);
});

// Claude Code reads a .mcp.json at the root of a directory it is opened in as
// that project's own MCP config. There ${CLAUDE_PLUGIN_ROOT} has no value, so
// the server fails to start for anyone who opens this repository to work on
// the plugin. The server is declared in the plugin manifest instead, which is
// only read when the repository is loaded as a plugin.
test("the repository root has no .mcp.json", () => {
  assert.ok(
    !fs.existsSync(path.join(REPO, ".mcp.json")),
    "a root .mcp.json is loaded as project config, where ${CLAUDE_PLUGIN_ROOT} is unset; declare the server in .claude-plugin/plugin.json",
  );
});

test("a bad SUI_GRPC_URL stops the server with an error that names it; scheme case does not matter", () => {
  const start = (url) =>
    spawnSync(process.execPath, [SERVER], { input: "", encoding: "utf8", timeout: 5000, env: { ...process.env, SUI_NETWORK: "testnet", SUI_GRPC_URL: url } });
  for (const url of ["fullnode.testnet.sui.io:443", "ftp://x", "http://", "https://:443"]) {
    assert.match(start(url).stderr, /Invalid SUI_GRPC_URL/, url);
  }
  assert.equal(start("HTTPS://fullnode.testnet.sui.io:443").stderr, "");
});

test("the bundle answers initialize from an empty directory", async () => {
  const responses = await talk([INITIALIZE], 1);
  const init = responses.find((r) => r.id === 1);
  assert.equal(init.result.serverInfo.name, "sui-dev-mcp");
  assert.ok(init.result.capabilities.tools, "the server does not offer tools");
});

test("the bundle lists exactly the tools the source registers", async () => {
  const expected = toolsInSource();
  assert.equal(expected.length, 15, `the source registers ${expected.length} tools`);
  const responses = await talk([INITIALIZE, INITIALIZED, { jsonrpc: "2.0", id: 2, method: "tools/list" }], 2);
  const listed = responses.find((r) => r.id === 2).result.tools.map((t) => t.name).sort();
  assert.deepEqual(listed, expected);
});

test("only sui_wallet_execute sends a transaction, and it is marked as needing a person", async () => {
  const responses = await talk([INITIALIZE, INITIALIZED, { jsonrpc: "2.0", id: 2, method: "tools/list" }], 2);
  const tools = responses.find((r) => r.id === 2).result.tools;
  const execute = tools.find((t) => t.name === "sui_wallet_execute");
  assert.equal(execute?._meta?.["anthropic/requiresUserInteraction"], true);
  for (const name of ["sui_wallet_transfer", "sui_wallet_call", "sui_wallet_publish"]) {
    assert.equal(tools.find((t) => t.name === name).inputSchema.properties.execute, undefined, `${name}: takes execute`);
  }
});

test("the bundle directory holds the two built files and no path from the machine that built them", () => {
  assert.deepEqual(fs.readdirSync(BUNDLE_DIR).filter((f) => f !== ".DS_Store").sort(), ["THIRD-PARTY-NOTICES.txt", "server.mjs"]);
  for (const f of ["THIRD-PARTY-NOTICES.txt", "server.mjs"]) {
    const text = fs.readFileSync(path.join(BUNDLE_DIR, f), "utf8");
    for (const needle of ["/Users/", "/home/", "C:\\Users\\"]) {
      assert.equal(text.includes(needle), false, `${f}: found ${needle}`);
    }
  }
  assert.match(fs.readFileSync(SERVER, "utf8").slice(0, 200), /Generated by `npm run bundle`/);
});

// The server must start only when it is the script node was given, and must
// start then however the path is spelled.
function runNode(args, cwd) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd });
    let stdout = "";
    const timer = setTimeout(() => child.kill(), 8000);
    child.stdout.on("data", (d) => (stdout += d));
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout });
    });
    child.stdin.end();
  });
}

test("importing the bundle does not start a server, whatever the importing script is called", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-import-"));
  try {
    fs.mkdirSync(path.join(dir, "lib"));
    fs.copyFileSync(SERVER, path.join(dir, "lib", "server.mjs"));
    // names that end the way the bundle's own file name does
    for (const host of ["server.mjs", "r.mjs", "main.mjs"]) {
      fs.writeFileSync(
        path.join(dir, host),
        'import { createServer } from "./lib/server.mjs";\n' +
          'console.log(typeof createServer, process.stdin.listenerCount("data"));\n',
      );
      const r = await runNode([path.join(dir, host)], dir);
      assert.equal(r.signal, null, `${host}: did not exit by itself`);
      assert.equal(r.code, 0, host);
      assert.equal(r.stdout.trim(), "function 0", `${host}: a stdio server was attached`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the bundle starts through a symlink with a different name", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-link-"));
  try {
    fs.copyFileSync(SERVER, path.join(dir, "server.mjs"));
    fs.symlinkSync(path.join(dir, "server.mjs"), path.join(dir, "sui-mcp"));
    const child = spawn(process.execPath, [path.join(dir, "sui-mcp")], { cwd: dir });
    const answer = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("no answer through the symlink within 15 s")), 15000);
      let buffer = "";
      child.on("exit", (code) => reject(new Error(`exited with ${code} without answering`)));
      child.stdout.on("data", (d) => {
        buffer += d;
        if (buffer.includes("\n")) {
          clearTimeout(timer);
          resolve(JSON.parse(buffer.split("\n")[0]));
        }
      });
      child.stdin.write(JSON.stringify(INITIALIZE) + "\n");
    }).finally(() => child.kill());
    assert.equal(answer.result.serverInfo.name, "sui-dev-mcp");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the licence notices name the main bundled packages", () => {
  const text = fs.readFileSync(path.join(BUNDLE_DIR, "THIRD-PARTY-NOTICES.txt"), "utf8");
  for (const name of ["@mysten/sui@", "@modelcontextprotocol/sdk@", "zod@", "@protobuf-ts/runtime-rpc@"]) {
    assert.ok(text.includes(`\n${name}`), `${name} is not listed`);
  }
  // Notices that exist only as a comment at the top of a bundled source file are kept:
  // protobuf-ts carries Google's and protobuf.js's BSD notices that way.
  const runtime = text.slice(text.indexOf("\n@protobuf-ts/runtime@"));
  const entry = runtime.slice(0, runtime.indexOf("\n" + "-".repeat(78) + "\n", runtime.indexOf("Licence:") + 100) + 1 || undefined);
  assert.match(entry, /Copyright 2008 Google Inc\./);
  assert.match(entry, /Redistributions in binary form must reproduce the above copyright/);
  assert.match(entry, /Copyright \(c\) 2016, Daniel Wirtz/);
  // Every entry declares a licence, and one without a licence file points at its source.
  const entries = text.split(/^-{78}\n(?=\S+@\d)/m).slice(1);
  assert.ok(entries.length >= 10, `only ${entries.length} entries`);
  for (const e of entries) {
    const name = e.split("\n")[0];
    assert.match(e, /^Licence: (?!null)\S/m, `${name}: no declared licence`);
    if (e.includes("ships no licence file")) {
      // the licence it declares is reproduced under another entry, which must exist
      const ref = e.match(/reproduced under (\S+) in this file/);
      assert.ok(ref, `${name}: no licence file and no pointer to the licence text`);
      assert.ok(text.includes(`\n${ref[1]}\n`), `${name}: points at ${ref[1]}, which is not listed`);
    }
  }
});
