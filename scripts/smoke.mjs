// 加载形状冒烟（零宿主、零网络）：node scripts/smoke.mjs
// 1) TUI：把 dist/tui.js 复制到临时目录，为它的每个裸 import 造一个 stub 包，再真实 import 该副本；
//    断言的正是 V2 TUI 加载器唯一的接受条件：default 是 { id, setup }。
// 2) Desktop GUI：校验 gui/plugin.toml 必需字段，并以 stub 的 @opencode/plugin、@opencode/ui 与全局 task
//    真实加载 gui/init.js，跑 setup、渲染面板/设置页/dialog、触发命令，确认只 require 允许的模块。

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const checks = [];
const check = (name, fn) => {
  try {
    fn();
    checks.push(`  ✔ ${name}`);
  } catch (error) {
    checks.push(`  ✘ ${name}: ${error.message}`);
    process.exitCode = 1;
  }
};

function bareImports(text) {
  const found = new Map(); // specifier -> local names
  for (const match of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*"([^".][^"]*)"/g)) {
    if (match[2].startsWith("node:")) continue; // 内建模块不造 stub
    const locals = match[1]
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => part.split(/\s+as\s+/)[0].trim());
    const spec = match[2];
    found.set(spec, [...new Set([...(found.get(spec) ?? []), ...locals])]);
  }
  return found;
}

async function smokeTui() {
  const distFile = path.resolve("dist/tui.js");
  const source = fs.readFileSync(distFile, "utf8");
  const stubRoot = fs.mkdtempSync(path.join(os.tmpdir(), "atp-smoke-"));

  try {
    fs.writeFileSync(path.join(stubRoot, "package.json"), JSON.stringify({ type: "module" }));
    const specs = bareImports(source);
    assert.ok(specs.size > 0, "dist/tui.js 没有任何裸 import，产物可能不是插件入口");

    for (const [spec, locals] of specs) {
      const segments = spec.split("/");
      const pkg = spec.startsWith("@") ? segments.slice(0, 2).join("/") : segments[0];
      const subpath = segments.slice(spec.startsWith("@") ? 2 : 1).join("/");
      const dir = path.join(stubRoot, "node_modules", pkg);
      fs.mkdirSync(dir, { recursive: true });
      const body = spec === "@opencode/plugin/tui"
        ? "export const Plugin = { define: (definition) => definition };\n"
        : `${locals.map((name) => `export const ${name} = () => undefined;`).join("\n")}\n`;
      fs.writeFileSync(path.join(dir, "index.js"), body);
      const exportsField = subpath ? { [`./${subpath}`]: "./index.js" } : { ".": "./index.js" };
      fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: pkg, type: "module", exports: exportsField }));
    }

    const copy = path.join(stubRoot, "tui.js");
    fs.copyFileSync(distFile, copy);
    const mod = await import(pathToFileURL(copy).href);
    const definition = mod.default;

    check("default 存在且 id 为非空 string", () => {
      assert.equal(typeof definition?.id, "string");
      assert.ok(definition.id.length > 0);
    });
    check("default.setup 是 function", () => assert.equal(typeof definition?.setup, "function"));
    check("id 等于包名", () => assert.equal(definition.id, "@te-river/opencode-alibabatokenplan"));
    check("模块只有 default 导出（无 server / tui 导出）", () => {
      assert.deepEqual(Object.keys(mod).sort(), ["default"]);
      assert.ok(!("server" in mod));
      assert.ok(!("tui" in mod));
    });
    check("产物是预编译 Solid JSX（_$createElement 来自 @opentui/solid）", () => {
      assert.match(source, /from\s+"@opentui\/solid"/);
      assert.match(source, /createElement/);
      assert.ok(!/React\.createElement/.test(source), "出现 React.createElement，JSX 没有走 babel-preset-solid");
    });

    console.log(`[smoke] stubbed ${[...specs.keys()].join(", ")}`);
  } finally {
    fs.rmSync(stubRoot, { recursive: true, force: true });
  }
}

/** 以最小 CJS 求值器加载 gui/**（仓内 package.json 是 type:module，不能直接 require）。 */
function loadGuiModule(entry, stubs) {
  const cache = new Map();
  function load(file) {
    const cached = cache.get(file);
    if (cached) return cached.exports;
    const record = { exports: {} };
    cache.set(file, record);
    const code = fs.readFileSync(file, "utf8");
    const localRequire = (spec) => {
      if (spec === "@opencode/plugin") return stubs.plugin;
      if (spec === "@opencode/ui") return stubs.ui;
      if (spec.startsWith("./")) {
        const target = path.resolve(path.dirname(file), spec.endsWith(".js") ? spec : `${spec}.js`);
        return load(target);
      }
      throw new Error(`GUI 不允许 require(${spec})`);
    };
    const fn = new Function("require", "module", "exports", code);
    fn(localRequire, record, record.exports);
    return record.exports;
  }
  return load(path.resolve(entry));
}

function sampleStatus(version) {
  return {
    version,
    fetchedAt: new Date().toISOString(),
    fromCache: false,
    auth: { state: "none", source: null, storage: "none", recovery: { attemptedAt: null, ok: null } },
    quota: {
      ok: true,
      source: "browser-session",
      plan: { status: "active" },
      window: { usedPercent: 42.5, resetTime: null, resetAtMs: Date.now() + 3_600_000 },
    },
    usage: {
      monthTokens: 1_234_567,
      weekTokens: 23_456,
      fiveHourTokens: 1_234,
      weekUsedPercent: 12.3,
      fiveHourUsedPercent: 4.5,
      resetTime: null,
      resetAtMs: null,
    },
    offers: [
      {
        model: "qwen3.8-max",
        label: "Token Plan 夜间四折",
        factor: 0.4,
        window: { start: "22:00", end: "08:00", tz: "Asia/Shanghai" },
        note: "官方文档",
        links: ["https://help.aliyun.com/example"],
      },
    ],
    credits: { total: 45000, used: 12345, remaining: 32655, exact: true, usedCredits: 12345, totalCredits: 45000 },
    monthCreditsExact: true,
    weekConsumedCredits: 120,
    fiveHourConsumedCredits: 20,
    periodSource: "local",
    notices: [],
  };
}

async function smokeGui() {
  const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
  const toml = fs.readFileSync("gui/plugin.toml", "utf8");
  const tomlField = (key) => (new RegExp(`^${key}\\s*=\\s*"([^"]*)"`, "m").exec(toml) || [])[1];

  check("gui/plugin.toml 必需字段（id/name/version/contract/description/capabilities）", () => {
    assert.match(tomlField("id") || "", /^[a-z][a-z0-9-]{0,63}$/);
    assert.ok(tomlField("name"));
    assert.equal(tomlField("version"), pkg.version);
    assert.match(tomlField("contract") || "", /^\d+\.\d+$/);
    assert.ok(tomlField("description"));
    assert.match(toml, /capabilities\s*=\s*\[[^\]]*"server-write"/);
  });
  check("gui/*.js 只 require @opencode/plugin / @opencode/ui / 相对模块", () => {
    for (const file of fs.readdirSync("gui").filter((name) => name.endsWith(".js"))) {
      const text = fs.readFileSync(path.join("gui", file), "utf8");
      for (const match of text.matchAll(/require\(\s*["']([^"']+)["']\s*\)/g)) {
        const spec = match[1];
        assert.ok(spec === "@opencode/plugin" || spec === "@opencode/ui" || spec.startsWith("./"), `${file} 非法 require: ${spec}`);
      }
    }
  });

  // 最小宿主 stub：记录注册项与副作用，RPC 按方法返回样例 DTO。
  const events = [];
  let routedSession = null;
  const services = {
    Server: {
      RpcAsync: async (rpcId, method) => {
        events.push(["rpc", rpcId, method]);
        const outputs = {
          status: sampleStatus(pkg.version),
          detect: { browsers: [], adapters: ["manual-paste"], preferred: "manual-paste" },
          loginStart: { ok: true },
          loginState: { active: true, done: false, phase: "waiting-login", secondsLeft: 100 },
          loginCancel: { ok: true },
          submitCookie: { ok: false, kind: "unknown", message: "x" },
          forget: { ok: true },
        };
        return { ok: true, status: 200, json: { output: outputs[method] }, text: "" };
      },
    },
    Toast: { Show: (spec) => (events.push(["toast", spec.description]), { Dismiss() {}, Update() {} }) },
    Layout: {
      OpenPanel: (id, options) => events.push(["OpenPanel", id, options]),
      OpenSettings: (id) => events.push(["OpenSettings", id]),
    },
    Sessions: { Routed: () => routedSession },
    Dialog: { Open: (id) => events.push(["DialogOpen", id]), Close: () => events.push(["DialogClose"]) },
    System: { OpenExternal: (url) => events.push(["OpenExternal", url]) },
  };
  const disposers = [];
  const registered = { panels: [], settingsPages: [], commands: [], dialogs: [] };
  const contribution = { Withdraw() {}, Refresh() {} };
  const makeSignal = () => {
    let version = 0;
    return {
      Version: () => version,
      Fire: () => { version += 1; },
      Connect: () => ({ Disconnect() {} }),
      Once: () => ({ Disconnect() {} }),
      Wait: () => new Promise(() => {}),
    };
  };
  const ctx = {
    id: tomlField("id"),
    CreateSignal: makeSignal,
    CreateEditor: (initial) => {
      let text = initial || "";
      return { Text: () => text, SetText: (next) => { text = String(next); }, Version: () => 0 };
    },
    GetService: (name) => services[name],
    AddPanel: (spec) => (registered.panels.push(spec), contribution),
    AddSettingsPage: (spec) => (registered.settingsPages.push(spec), contribution),
    AddCommand: (spec) => (registered.commands.push(spec), contribution),
    AddDialog: (spec) => (registered.dialogs.push(spec), contribution),
    Disposing: { Connect: (callback) => (disposers.push(callback), { Disconnect() {} }) },
  };

  const pluginStub = { defineWindow: (setup) => ({ setup }) };
  const uiStub = new Proxy(
    { hex: (color) => color },
    { get: (target, prop) => (prop in target ? target[prop] : (props, ...rest) => ({ node: String(prop), props, children: rest })) },
  );

  const previousTask = globalThis.task;
  globalThis.task = {
    spawn: (callback, ...args) => {
      Promise.resolve()
        .then(() => callback(...args))
        .catch(() => {});
      return { cancel() {} };
    },
    wait: () => new Promise(() => {}),
    delay: () => ({ cancel() {} }),
    defer: (callback, ...args) => (callback(...args), { cancel() {} }),
    cancel: () => {},
  };

  try {
    const half = loadGuiModule("gui/init.js", { plugin: pluginStub, ui: uiStub });
    check("gui/init.js 导出 plugin.defineWindow(...) 且 setup 是 function", () => {
      assert.equal(typeof half?.setup, "function");
    });

    await half.setup(ctx);
    await new Promise((resolve) => setImmediate(resolve));

    check("注册侧栏面板（Token Plan，side，宽 340，移动端 tab，first/pinned 在前）", () => {
      assert.equal(registered.panels.length, 1);
      const panel = registered.panels[0];
      assert.equal(panel.id, "dashboard");
      assert.equal(panel.title, "Token Plan");
      assert.equal(panel.width, 340);
      assert.equal(panel.first, true);
      assert.deepEqual(panel.mobile, { title: "Token Plan", order: 1, kind: "tab" });
      assert.equal(typeof panel.render, "function");
    });
    check("注册 Settings 页（id tokenplan，title Token Plan）与授权 dialog", () => {
      assert.equal(registered.settingsPages.length, 1);
      assert.equal(registered.settingsPages[0].id, "tokenplan");
      assert.equal(registered.settingsPages[0].title, "Token Plan");
      assert.equal(registered.dialogs.length, 1);
      assert.equal(registered.dialogs[0].id, "authorize");
      assert.equal(registered.dialogs[0].title, "Token Plan 授权");
    });
    check("注册命令 open / authorize（bind mod+shift+t）", () => {
      const open = registered.commands.find((command) => command.id === "open");
      const authorize = registered.commands.find((command) => command.id === "authorize");
      assert.equal(open?.title, "打开 Token Plan");
      assert.equal(authorize?.title, "Token Plan 授权");
      assert.equal(authorize?.bind, "mod+shift+t");
    });
    check("首帧即调 status RPC（server-write 走 Server.RpcAsync）", () => {
      const call = events.find((event) => event[0] === "rpc" && event[2] === "status");
      assert.deepEqual(call, ["rpc", "alibabatokenplan.quota", "status"]);
    });

    const view = { dark: true, reducedMotion: false, Memo: (_key, _version, build) => build(), Handler: (fn) => fn };
    check("面板 / 设置页 / dialog 首帧渲染不抛错", () => {
      registered.panels[0].render(view, { sessionId: "s", directory: "D:/x", active: true, placement: "side", width: 340, height: 700 });
      registered.settingsPages[0].render(view, {});
      registered.dialogs[0].render(view, {});
    });
    check("命令 open：无当前会话 → 设置页；有会话 → 面板", () => {
      const open = registered.commands.find((command) => command.id === "open");
      routedSession = null;
      open.run();
      routedSession = { id: "ses_1" };
      open.run();
      assert.deepEqual(events.find((event) => event[0] === "OpenSettings"), ["OpenSettings", "tokenplan"]);
      assert.deepEqual(events.find((event) => event[0] === "OpenPanel"), ["OpenPanel", "dashboard", { sessionId: "ses_1" }]);
    });
    check("命令 authorize 打开授权 dialog", () => {
      registered.commands.find((command) => command.id === "authorize").run();
      assert.deepEqual(events.find((event) => event[0] === "DialogOpen"), ["DialogOpen", "authorize"]);
    });
    check("Disposing 回调可清理（调用不抛错）", () => {
      for (const callback of disposers) callback("window-close");
    });
  } finally {
    globalThis.task = previousTask;
  }
}

await smokeTui();
await smokeGui();
for (const line of checks) console.log(line);
console.log(process.exitCode ? "[smoke] FAILED" : "[smoke] ALL PASS");
