// src/server/index.ts
import { Plugin } from "@opencode/plugin";

// src/core/quota/credentials.ts
import { spawn as spawn2 } from "node:child_process";
import * as fs2 from "node:fs";
import * as path2 from "node:path";

// src/core/quota/redact.ts
var PATTERNS = [
  [/Bearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, "Bearer ***"],
  // JWT（access_token 常见形态）
  [/eyJ[A-Za-z0-9_-]{7,}\.[A-Za-z0-9_-]{7,}\.[A-Za-z0-9_-]{4,}/g, "***"],
  // key=value / key: value 形式的 token 类键
  [/(("|')?(?:access_token|accessToken|innertoken|innerToken|sessionid|sessionId|ticket|cookie|Cookie|authorization)(?:"|')?\s*[:=]\s*("|')?)([^"'\s,;&}]{6,})/g, "$1***"],
  // Cookie 整串：name=<长值>
  [/([A-Za-z0-9_][A-Za-z0-9_.-]{1,}=)([^;\s"']{12,})/g, "$1***"]
];
function redact(value) {
  let s;
  if (typeof value === "string") s = value;
  else if (value instanceof Error) s = value.message;
  else {
    try {
      s = typeof value === "object" ? JSON.stringify(value) : String(value);
    } catch {
      s = "unserializable error";
    }
  }
  for (const [re, rep] of PATTERNS) s = s.replace(re, rep);
  return s;
}

// src/core/quota/decode.ts
var GatewayError = class extends Error {
  code;
  constructor(message, code = "") {
    super(redact(message).slice(0, 120));
    this.name = "GatewayError";
    this.code = code;
  }
};
var round2 = (n) => Math.round(n * 100) / 100;
function isLoginInvalid(text) {
  return /NotLogged|NeedLogin|NotLogin|ConsoleNeedLogin/i.test(String(text ?? ""));
}
function unwrap(payload) {
  const p = payload;
  const rawCode = p?.code;
  const code = rawCode == null ? "" : String(rawCode);
  if (code !== "" && code !== "200" && !p?.successResponse) {
    throw new GatewayError(p?.message ?? p?.errorMsg ?? code, code);
  }
  const data = p?.data;
  if (data && typeof data === "object" && data.success === false) {
    throw new GatewayError(data.errorCode ?? data.errorMsg ?? data.message ?? "request failed", String(data.errorCode ?? code));
  }
  if (data && typeof data === "object" && data.DataV2 && typeof data.DataV2 === "object" && "data" in data.DataV2) {
    return data.DataV2.data;
  }
  return data ?? p;
}
function pickNested(src, keys, fields) {
  if (!src || typeof src !== "object" || Array.isArray(src)) return src;
  for (const k of keys) {
    const v = src[k];
    if (v && typeof v === "object" && !Array.isArray(v)) return v;
  }
  const d = src.data;
  if (d && typeof d === "object" && !Array.isArray(d) && fields.some((f) => d[f] != null)) return d;
  return src;
}
var normalizeInstance = (raw) => pickNested(raw, ["instanceInfo", "instance", "subscription"], ["status", "subStatus", "specCode", "remainingDays", "endTime"]);
var normalizeUsage = (raw) => pickNested(raw, ["usage", "usageInfo"], ["per1WeekPercentage", "per1MonthPercentage", "per5HourPercentage"]);
var normalizeAddonSummary = (raw) => pickNested(raw, ["summary", "addonSummary"], ["totalCredits", "remainingCredits", "activeCount"]);
function ratioToPercent(v) {
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  return round2(Math.min(100, Math.max(0, v * 100)));
}
function formatTs(v) {
  if (v == null || v === "") return "-";
  if (typeof v !== "number" || !Number.isFinite(v)) return String(v);
  const ms = v > 1e12 ? v : v * 1e3;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return String(v);
  const p2 = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
}
function toEpochMs(v) {
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  const ms = v > 1e12 ? v : v * 1e3;
  return Number.isNaN(new Date(ms).getTime()) ? null : ms;
}
var USAGE_KEYS = [
  { key: "per1WeekPercentage", window: "week" },
  { key: "per1MonthPercentage", window: "month" },
  { key: "per5HourPercentage", window: "5h" }
];
function creditsPair(u, key) {
  const sibling = (suffix) => {
    const value = u[key.replace("Percentage", suffix)];
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
  };
  const total = sibling("TotalCredits");
  return { usedCredits: sibling("UsedCredits"), totalCredits: total && total > 0 ? total : null };
}
function pickUsageWindow(usageRaw) {
  const u = normalizeUsage(usageRaw);
  if (!u || typeof u !== "object") return null;
  for (const { key, window } of USAGE_KEYS) {
    const { usedCredits, totalCredits } = creditsPair(u, key);
    const exact = usedCredits !== null && totalCredits !== null;
    const used = exact ? Math.min(100, Math.max(0, usedCredits / totalCredits * 100)) : ratioToPercent(u[key]);
    if (used == null) continue;
    const resetRaw = u[key.replace("Percentage", "ResetTime")];
    return {
      window,
      usedPercent: used,
      remainingPercent: exact ? Math.min(100, Math.max(0, 100 - used)) : round2(Math.max(0, 100 - used)),
      usedCredits,
      totalCredits,
      resetTime: resetRaw == null || resetRaw === "" ? null : formatTs(resetRaw),
      resetAtMs: toEpochMs(resetRaw)
    };
  }
  return null;
}
function normalizePlan(raw) {
  const i = normalizeInstance(raw);
  const status = typeof i?.status === "string" ? i.status : typeof i?.subStatus === "string" ? i.subStatus : null;
  const endRaw = i?.endTime;
  return {
    status,
    specCode: typeof i?.specCode === "string" ? i.specCode : null,
    remainingDays: typeof i?.remainingDays === "number" && Number.isFinite(i.remainingDays) ? i.remainingDays : null,
    endTime: endRaw == null || endRaw === "" ? null : formatTs(endRaw),
    endAtMs: toEpochMs(endRaw)
  };
}
function normalizeAddon(raw) {
  const a = normalizeAddonSummary(raw);
  const total = typeof a?.totalCredits === "number" && Number.isFinite(a.totalCredits) ? a.totalCredits : null;
  const remaining = typeof a?.remainingCredits === "number" && Number.isFinite(a.remainingCredits) ? a.remainingCredits : null;
  let usedPercent = null;
  if (total != null && total > 0 && remaining != null) {
    const used = Math.min(total, Math.max(0, total - remaining));
    usedPercent = round2(used / total * 100);
  }
  return {
    totalCredits: total,
    remainingCredits: remaining,
    activeCount: typeof a?.activeCount === "number" && Number.isFinite(a.activeCount) ? a.activeCount : null,
    usedPercent
  };
}
function normalizeQwenwork(raw) {
  const num = (v) => typeof v === "number" && Number.isFinite(v) ? v : null;
  const q = raw;
  return { credits: num(q?.credits) ?? num(q?.data?.credits) ?? num(q?.data?.data?.credits) };
}
function classifyError(e) {
  const message = redact(e).slice(0, 120);
  if (e instanceof GatewayError || e?.name === "GatewayError") {
    const code = String(e.code ?? "");
    if (code === "401" || code === "403") return { kind: "unauthorized", message };
    if (isLoginInvalid(code) || isLoginInvalid(message)) return { kind: "unauthorized", message };
    if (code === "not-json") return { kind: "parse", message };
    if (/NoPermission/i.test(code + " " + message)) return { kind: "parse", message };
    if (/^\d{3}$/.test(code)) return { kind: "network", message };
    return { kind: "unknown", message };
  }
  const name = String(e?.name ?? "");
  if (name === "AbortError" || name === "TimeoutError" || e instanceof TypeError) return { kind: "network", message };
  return { kind: "unknown", message };
}

// src/core/quota/request.ts
import { randomUUID } from "node:crypto";
var PAGE_URL = "https://bailian.console.aliyun.com/cn-beijing/subscription/token-plan/personal";
var GATEWAY_ORIGIN = "https://bailian.console.aliyun.com";
var REGION = "cn-beijing";
var DATA_URL = "https://bailian-cs.console.aliyun.com/data/api.json";
var CLI_URL = "https://bailian-cs.console.aliyun.com/cli/api.json";
var API = {
  subscription: "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/subscription",
  usage: "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/usage",
  addon: "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/addon/summary",
  qwenwork: "zeldaHttp.apikeyMgr./qwenwork/tokenplan/personal/api/v1/qwenwork_details",
  /** 服务端遥测小时序列（近 7 天 / 近 5h token 用量的唯一来源）。 */
  modelMonitor: "zeldaEasy.bailian-telemetry.platform-model.getModelMonitorDataWithOss"
};
var COMMODITY = {
  solo: "sfm_tokenplansolo_public_cn",
  addon: "sfm_tokenplansoloaddon_public_cn"
};
var FALLBACK_CHROME_MAJOR = "131";
function fallbackUserAgent(platform = process.platform) {
  const os3 = platform === "darwin" ? "Macintosh; Intel Mac OS X 10_15_7" : platform === "win32" ? "Windows NT 10.0; Win64; x64" : "X11; Linux x86_64";
  return `Mozilla/5.0 (${os3}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${FALLBACK_CHROME_MAJOR}.0.0.0 Safari/537.36`;
}
function clientHints(userAgent) {
  const edge = /Edg\/(\d+)/.exec(userAgent);
  const chrome = /Chrome\/(\d+)/.exec(userAgent);
  const mobile = /Mobile|Android|iPhone/.test(userAgent);
  if (!edge && !chrome) return {};
  const major = (edge ?? chrome)[1];
  const brands = edge ? `"Microsoft Edge";v="${major}", "Chromium";v="${major}", "Not/A)Brand";v="8"` : `"Chromium";v="${major}", "Google Chrome";v="${major}", "Not/A)Brand";v="8"`;
  const platform = /Windows/.test(userAgent) ? '"Windows"' : /Mac OS X/.test(userAgent) ? '"macOS"' : '"Linux"';
  return {
    "sec-ch-ua": brands,
    "sec-ch-ua-platform": platform,
    "sec-ch-ua-mobile": mobile ? "?1" : "?0"
  };
}
function anonymousIdFromCookie(jar) {
  const match = /(?:^|;\s*)cna=([^;\s]+)/.exec(jar);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]) || null;
  } catch {
    return match[1] || null;
  }
}
function buildCornerstone(anonymousId, traceId = randomUUID()) {
  const id = typeof anonymousId === "string" ? anonymousId.trim() : "";
  return {
    feTraceId: traceId,
    feURL: PAGE_URL,
    protocol: "V2",
    console: "ONE_CONSOLE",
    productCode: "p_efm",
    switchUserType: 3,
    // 数字，不是字符串
    domain: "bailian.console.aliyun.com",
    consoleSite: "BAILIAN_ALIYUN",
    xsp_lang: "zh-CN",
    ...id ? { "X-Anonymous-Id": id } : {}
  };
}
function buildGatewayUrl(api, channel = "data") {
  const q = new URLSearchParams({ action: "BroadScopeAspnGateway", product: "sfm_bailian", api, _v: "" });
  return `${channel === "cli" ? CLI_URL : DATA_URL}?${q.toString()}`;
}
function buildRequestBody(api, data, secToken2, anonymousId) {
  const params = { Api: api, V: "1.0", Data: { ...data, cornerstoneParam: buildCornerstone(anonymousId) } };
  const form = { params: JSON.stringify(params), region: REGION };
  if (secToken2) form.sec_token = secToken2;
  return new URLSearchParams(form).toString();
}
function baseHeaders(userAgent) {
  const ua = typeof userAgent === "string" && userAgent.trim() ? userAgent.trim() : fallbackUserAgent();
  return {
    Origin: GATEWAY_ORIGIN,
    Referer: PAGE_URL,
    "Content-Type": "application/x-www-form-urlencoded",
    Accept: "application/json",
    "User-Agent": ua,
    DNT: "1",
    ...clientHints(ua)
  };
}

// src/core/quota/browsers.ts
import { spawn, spawnSync as spawnSync2 } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";

// src/core/quota/default-browser.ts
import { spawnSync } from "node:child_process";
var IDENT_RULES = [
  { test: /operagx/i, id: "opera-gx" },
  { test: /opera/i, id: "opera" },
  { test: /microsoft-?edge|edgemac|msedge/i, id: "edge" },
  { test: /chromium/i, id: "chromium" },
  { test: /chrome/i, id: "chrome" },
  { test: /brave/i, id: "brave" },
  { test: /vivaldi/i, id: "vivaldi" },
  { test: /firefox/i, id: "firefox" }
];
function identToBrowser(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  for (const r of IDENT_RULES) if (r.test.test(s)) return r.id;
  return null;
}
function parseRegProgId(text) {
  const m = /^\s*ProgId\s+REG_SZ\s+(\S+)\s*$/im.exec(String(text ?? ""));
  return m ? m[1] : null;
}
function run(cmd, args) {
  try {
    const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 2e3, windowsHide: true });
    return r.status === 0 && typeof r.stdout === "string" ? r.stdout : null;
  } catch {
    return null;
  }
}
var WIN_USER_CHOICE = "HKCU\\SOFTWARE\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice";
function resolveDefaultBrowser() {
  try {
    if (process.platform === "win32") {
      const out2 = run("reg", ["query", WIN_USER_CHOICE, "/v", "ProgId"]);
      const progId = out2 ? parseRegProgId(out2) : null;
      return progId ? identToBrowser(progId) : null;
    }
    if (process.platform === "darwin") {
      const out2 = run("defaults", ["read", "com.apple.LaunchServices/com.apple.launchservices.secure", "LSHandlers"]);
      if (!out2) return null;
      for (const block of out2.split("}")) {
        if (!/LSHandlerURLScheme\s*=\s*"?https"?\s*;/i.test(block)) continue;
        const m = /LSHandlerRoleAll\s*=\s*"?([\w.\-]+)"?/i.exec(block);
        if (m) return identToBrowser(m[1]);
      }
      return null;
    }
    const out = run("xdg-settings", ["get", "default-web-browser"]);
    return out && out.trim() ? identToBrowser(out.trim()) : null;
  } catch {
    return null;
  }
}

// src/core/quota/browsers.ts
var CDP_READY_MS = 12e3;
var POLL_MS = 300;
function firstExisting(paths) {
  for (const p of paths) {
    try {
      if (p && fs.existsSync(p)) return p;
    } catch {
    }
  }
  return null;
}
function localAppData() {
  return process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local");
}
function roamingAppData() {
  return process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming");
}
function computeStateRoot() {
  const override = process.env.ATP_STATE_ROOT?.trim();
  if (override) return path.resolve(override);
  return process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "alibabatokenplan") : path.join(os.homedir(), ".config", "alibabatokenplan");
}
function legacyStateRoot() {
  return process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "opencode", "alibabatokenplan") : path.join(os.homedir(), ".config", "opencode", "alibabatokenplan");
}
var migrated = false;
function moveEntry(src, dst, recursive) {
  if (!fs.existsSync(src) || fs.existsSync(dst)) return;
  try {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.renameSync(src, dst);
  } catch {
    try {
      fs.cpSync(src, dst, { recursive });
      fs.rmSync(src, { recursive, force: true });
    } catch {
    }
  }
}
function ensureMigrated() {
  if (migrated) return;
  migrated = true;
  const next = computeStateRoot();
  const prev = legacyStateRoot();
  if (path.resolve(next) === path.resolve(prev)) return;
  moveEntry(path.join(prev, "credential.json"), path.join(next, "credential.json"), false);
  moveEntry(path.join(prev, "settings.json"), path.join(next, "settings.json"), false);
  moveEntry(path.join(prev, "browsers"), path.join(next, "browsers"), true);
}
function stateRoot() {
  ensureMigrated();
  return computeStateRoot();
}
function winDefs() {
  const pf = process.env.ProgramFiles ?? "C:\\Program Files";
  const pf86 = process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
  const la = localAppData();
  const ra = roamingAppData();
  return [
    {
      id: "edge",
      label: "Microsoft Edge",
      family: "chromium",
      exe: [
        path.join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
        path.join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
        path.join(la, "Microsoft", "Edge", "Application", "msedge.exe")
      ]
    },
    {
      id: "chrome",
      label: "Google Chrome",
      family: "chromium",
      exe: [
        path.join(pf, "Google", "Chrome", "Application", "chrome.exe"),
        path.join(pf86, "Google", "Chrome", "Application", "chrome.exe"),
        path.join(la, "Google", "Chrome", "Application", "chrome.exe")
      ]
    },
    {
      id: "brave",
      label: "Brave",
      family: "chromium",
      exe: [
        path.join(pf, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
        path.join(la, "BraveSoftware", "Brave-Browser", "Application", "brave.exe")
      ]
    },
    {
      id: "chromium",
      label: "Chromium",
      family: "chromium",
      exe: [path.join(la, "Chromium", "Application", "chrome.exe"), path.join(pf, "Chromium", "Application", "chrome.exe")]
    },
    {
      id: "vivaldi",
      label: "Vivaldi",
      family: "chromium",
      exe: [path.join(la, "Vivaldi", "Application", "vivaldi.exe"), path.join(pf, "Vivaldi", "Application", "vivaldi.exe")]
    },
    {
      id: "opera-gx",
      label: "Opera GX",
      family: "chromium",
      exe: [path.join(la, "Programs", "Opera GX", "opera.exe")]
    },
    {
      id: "opera",
      label: "Opera",
      family: "chromium",
      exe: [path.join(la, "Programs", "Opera", "opera.exe")]
    },
    {
      id: "firefox",
      label: "Firefox",
      family: "firefox",
      exe: [path.join(pf, "Mozilla Firefox", "firefox.exe"), path.join(pf86, "Mozilla Firefox", "firefox.exe")],
      firefoxProfiles: [path.join(ra, "Mozilla", "Firefox", "Profiles")]
    }
  ];
}
function nixDefs(platform) {
  const home = os.homedir();
  if (platform === "darwin") {
    const app = (name) => `/Applications/${name}.app/Contents/MacOS/${name}`;
    return [
      { id: "chrome", label: "Google Chrome", family: "chromium", exe: [app("Google Chrome")] },
      { id: "edge", label: "Microsoft Edge", family: "chromium", exe: [app("Microsoft Edge")] },
      { id: "brave", label: "Brave", family: "chromium", exe: [app("Brave Browser")] },
      { id: "chromium", label: "Chromium", family: "chromium", exe: [app("Chromium")] },
      { id: "vivaldi", label: "Vivaldi", family: "chromium", exe: [app("Vivaldi")] },
      { id: "opera", label: "Opera", family: "chromium", exe: [app("Opera")] },
      { id: "firefox", label: "Firefox", family: "firefox", exe: [app("Firefox")], firefoxProfiles: [path.join(home, "Library/Application Support/Firefox/Profiles")] }
    ];
  }
  const bin = (cmd) => [`/usr/bin/${cmd}`, `/usr/local/bin/${cmd}`, `/snap/bin/${cmd}`];
  return [
    { id: "chromium", label: "Chromium", family: "chromium", exe: [...bin("chromium"), ...bin("chromium-browser")] },
    { id: "chrome", label: "Google Chrome", family: "chromium", exe: [...bin("google-chrome"), ...bin("google-chrome-stable")] },
    { id: "brave", label: "Brave", family: "chromium", exe: [...bin("brave-browser")] },
    { id: "edge", label: "Microsoft Edge", family: "chromium", exe: [...bin("microsoft-edge"), ...bin("microsoft-edge-stable")] },
    { id: "vivaldi", label: "Vivaldi", family: "chromium", exe: [...bin("vivaldi")] },
    { id: "opera", label: "Opera", family: "chromium", exe: [...bin("opera")] },
    { id: "firefox", label: "Firefox", family: "firefox", exe: [...bin("firefox")], firefoxProfiles: [path.join(home, ".mozilla/firefox")] }
  ];
}
function browserDefs() {
  if (process.platform === "win32") return winDefs();
  const table = process.platform === "darwin" ? nixDefs("darwin") : nixDefs("linux");
  const order = ["chromium", "chrome", "brave", "edge", "vivaldi", "opera", "firefox"];
  const byId = new Map(table.map((d) => [d.id, d]));
  return order.map((id) => byId.get(id)).filter((d) => !!d);
}
function firstFirefoxProfile(dirs) {
  for (const root of dirs) {
    let entries;
    try {
      entries = fs.readdirSync(root);
    } catch {
      continue;
    }
    const withCookies = entries.map((e) => path.join(root, e)).find((p) => {
      try {
        return fs.statSync(p).isDirectory() && fs.existsSync(path.join(p, "cookies.sqlite"));
      } catch {
        return false;
      }
    });
    if (withCookies) return withCookies;
    const anyDir = entries.map((e) => path.join(root, e)).find((p) => {
      try {
        return fs.statSync(p).isDirectory();
      } catch {
        return false;
      }
    });
    if (anyDir) return anyDir;
  }
  return null;
}
var sqliteCapability = null;
function sqliteSpecifier(host) {
  return [host, "sqlite"].join(":");
}
async function openSqlite(file) {
  try {
    const bun = await import(sqliteSpecifier("bun"));
    if (bun?.Database) return new bun.Database(file, { readonly: true });
  } catch {
  }
  try {
    const node = await import(sqliteSpecifier("node"));
    if (node?.DatabaseSync) return new node.DatabaseSync(file, { readOnly: true });
  } catch {
  }
  return null;
}
async function canUseSqlite() {
  if (sqliteCapability !== null) return sqliteCapability;
  const db = await openSqlite(":memory:");
  if (db) {
    try {
      db.close?.();
    } catch {
    }
    sqliteCapability = true;
  } else {
    sqliteCapability = false;
  }
  return sqliteCapability;
}
var cached = null;
function blConfigPath() {
  return path.join(os.homedir(), ".bailian", "config.json");
}
function settingsPath() {
  return path.join(stateRoot(), "settings.json");
}
function readSettings() {
  for (const file of [settingsPath(), path.join(legacyStateRoot(), "settings.json")]) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      return { browser: typeof raw?.browser === "string" ? raw.browser : void 0, adapter: typeof raw?.adapter === "string" ? raw.adapter : void 0 };
    } catch {
    }
  }
  return {};
}
var ADAPTER_IDS = ["cdp-own-profile", "firefox-sqlite", "manual-paste", "bl"];
function adapterForFamily(family) {
  return family === "firefox" ? "firefox-sqlite" : "cdp-own-profile";
}
function pickPreferred(adapters, browsers, def) {
  const s = readSettings();
  if (s.adapter && ADAPTER_IDS.includes(s.adapter) && adapters.includes(s.adapter)) return s.adapter;
  const wanted = browsers.find((b) => b.id === s.browser) ?? browsers.find((b) => b.id === def);
  if (wanted) {
    const a = adapterForFamily(wanted.family);
    if (adapters.includes(a)) return a;
  }
  return adapters[0] ?? null;
}
function safeDefault(resolve2) {
  try {
    return resolve2();
  } catch {
    return null;
  }
}
async function detect(refresh = false, resolveDefault = resolveDefaultBrowser) {
  if (!refresh && cached) return cached;
  const found = [];
  for (const def2 of browserDefs()) {
    const exe = firstExisting(def2.exe);
    if (!exe) continue;
    const userDataDir = def2.firefoxProfiles ? firstFirefoxProfile(def2.firefoxProfiles) : null;
    found.push({ id: def2.id, label: def2.label, exe, userDataDir, family: def2.family });
  }
  const def = safeDefault(resolveDefault);
  const browsers = def ? [...found.filter((b) => b.id === def), ...found.filter((b) => b.id !== def)] : found;
  const canSqlite = await canUseSqlite();
  const hasWebSocket = typeof globalThis.WebSocket === "function";
  const adapters = [];
  if (hasWebSocket && browsers.some((b) => b.family === "chromium")) adapters.push("cdp-own-profile");
  if (canSqlite && browsers.some((b) => b.family === "firefox" && b.userDataDir)) adapters.push("firefox-sqlite");
  adapters.push("manual-paste");
  try {
    if (fs.existsSync(blConfigPath())) adapters.push("bl");
  } catch {
  }
  const preferred = pickPreferred(adapters, browsers, def);
  cached = { browsers, adapters: preferred ? [preferred, ...adapters.filter((a) => a !== preferred)] : adapters, preferred, canUseSqlite: canSqlite };
  return cached;
}
function sleepOrAbort(ms, signal) {
  return new Promise((resolve2, reject) => {
    const t = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve2();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new Error("aborted"));
    };
    if (signal.aborted) {
      clearTimeout(t);
      reject(new Error("aborted"));
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
function freePort() {
  return new Promise((resolve2, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => port ? resolve2(port) : reject(new Error("no free port")));
    });
  });
}
function ownProfilesRoot() {
  return path.join(stateRoot(), "browsers");
}
function ownProfileDir(browserId) {
  return path.join(ownProfilesRoot(), browserId, "profile");
}
async function versionEndpoint(port, timeoutMs = 1e3) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}
async function chromiumUserAgent(port) {
  const v = await versionEndpoint(port);
  const ua = typeof v?.userAgent === "string" ? v.userAgent.trim() : "";
  return ua || null;
}
async function cdpReady(port) {
  const v = await versionEndpoint(port);
  const ws = typeof v?.webSocketDebuggerUrl === "string" ? v.webSocketDebuggerUrl : "";
  if (!ws) return false;
  try {
    return new URL(ws).port === String(port);
  } catch {
    return false;
  }
}
function ensureSessionRestore(profileDir) {
  try {
    const file = path.join(profileDir, "Default", "Preferences");
    let prefs = {};
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      if (raw && typeof raw === "object" && !Array.isArray(raw)) prefs = raw;
    } catch {
    }
    const current = prefs.session && typeof prefs.session === "object" && !Array.isArray(prefs.session) ? prefs.session : {};
    if (current.restore_on_startup === 1) return;
    prefs.session = { ...current, restore_on_startup: 1 };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(prefs));
    fs.renameSync(tmp, file);
  } catch {
  }
}
function launchArgs(port, profile, mode) {
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--restore-last-session"
  ];
  if (mode === "headless") args.push("--headless=new");
  else if (mode === "offscreen") args.push("--window-position=-32000,-32000", "--window-size=900,700");
  return args;
}
async function launchChromium(browser, signal, deps = {}) {
  const spawnFn = deps.spawn ?? spawn;
  const isReady = deps.cdpReady ?? cdpReady;
  const portOf = deps.freePort ?? freePort;
  const sleep = deps.sleep ?? sleepOrAbort;
  const close = deps.close ?? closeChromium;
  const now = deps.now ?? Date.now;
  const plan = deps.quiet ? [
    { mode: "headless", attempts: 1 },
    { mode: "offscreen", attempts: 1 }
  ] : [{ mode: "visible", attempts: 2 }];
  for (const step of plan) {
    for (let attempt = 0; attempt < step.attempts; attempt++) {
      const port = await portOf();
      const profile = ownProfileDir(browser.id);
      ensureSessionRestore(profile);
      const child = spawnFn(browser.exe, launchArgs(port, profile, step.mode), {
        detached: false,
        stdio: "ignore",
        windowsHide: false
      });
      const handle = { browserId: browser.id, pid: child.pid ?? -1, port, child };
      const deadline = now() + CDP_READY_MS;
      let exitedEarly = false;
      while (now() < deadline) {
        if (child.exitCode !== null) {
          exitedEarly = true;
          break;
        }
        if (await isReady(port)) return handle;
        try {
          await sleep(POLL_MS, signal);
        } catch {
          await close(handle);
          throw new Error("aborted");
        }
      }
      const earlyExit = exitedEarly || child.exitCode !== null || child.signalCode !== null;
      await close(handle);
      if (signal.aborted) throw new Error("aborted");
      if (earlyExit) {
        if (step.mode === "headless") continue;
        throw new Error("cdp-profile-busy");
      }
    }
  }
  throw new Error("cdp-launch-failed");
}
function cdpCaller(wsUrl, signal, fn) {
  return new Promise((resolve2, reject) => {
    const WS = globalThis.WebSocket;
    if (typeof WS !== "function") {
      reject(new Error("WebSocket unavailable"));
      return;
    }
    const ws = new WS(wsUrl);
    const pending = /* @__PURE__ */ new Map();
    let id = 0;
    let settled = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      try {
        ws.close();
      } catch {
      }
      if (err) reject(err);
      else resolve2();
    };
    const timer = setTimeout(() => finish(new Error("devtools timeout")), 15e3);
    const onAbort = () => finish(new Error("aborted"));
    signal.addEventListener("abort", onAbort, { once: true });
    const call = (method, params) => new Promise((res, rej) => {
      const msgId = ++id;
      pending.set(msgId, (msg) => msg?.error ? rej(new Error(String(msg.error?.message ?? "cdp error"))) : res(msg?.result));
      try {
        ws.send(JSON.stringify({ id: msgId, method, params }));
      } catch (e) {
        pending.delete(msgId);
        rej(e);
      }
    });
    ws.addEventListener("message", (ev) => {
      let msg;
      try {
        msg = JSON.parse(typeof ev.data === "string" ? ev.data : String(ev.data));
      } catch {
        return;
      }
      const cb = msg?.id != null ? pending.get(msg.id) : void 0;
      if (cb) {
        pending.delete(msg.id);
        cb(msg);
      }
    });
    ws.addEventListener("error", () => finish(new Error("devtools error")));
    ws.addEventListener("close", () => finish(new Error("devtools closed")));
    ws.addEventListener("open", () => {
      fn(call).then(() => finish()).catch(finish);
    });
  });
}
function buildCookieHeader(cookies) {
  if (!Array.isArray(cookies)) return null;
  const picked = cookies.filter((c) => typeof c?.name === "string" && typeof c?.value === "string").filter((c) => {
    const raw = typeof c?.domain === "string" ? c.domain : typeof c?.host === "string" ? c.host : "";
    const d = raw.replace(/^\./, "").toLowerCase();
    return d === "aliyun.com" || d.endsWith(".aliyun.com");
  });
  if (!picked.length) return null;
  return picked.map((c) => `${c.name}=${c.value}`).join("; ");
}
async function pageTarget(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return null;
    const list = await res.json();
    if (!Array.isArray(list)) return null;
    return list.find((t) => t?.type === "page" && typeof t.url === "string" && t.url.includes("bailian.console.aliyun.com")) ?? null;
  } catch {
    return null;
  }
}
async function createPageTarget(port, signal) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(PAGE_URL)}`, { method: "PUT", signal: AbortSignal.timeout(1500) });
    if (res.ok) return await res.json();
  } catch {
  }
  const v = await versionEndpoint(port);
  const browserWs = typeof v?.webSocketDebuggerUrl === "string" ? v.webSocketDebuggerUrl : "";
  if (!browserWs) return null;
  let targetId = null;
  try {
    await cdpCaller(browserWs, signal, async (call) => {
      const r = await call("Target.createTarget", { url: PAGE_URL });
      targetId = typeof r?.targetId === "string" ? r.targetId : null;
    });
  } catch {
    return null;
  }
  return targetId ? { webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/${targetId}` } : null;
}
async function primeChromiumPage(port, signal) {
  try {
    const target = await pageTarget(port) ?? await createPageTarget(port, signal);
    const wsUrl = typeof target?.webSocketDebuggerUrl === "string" ? target.webSocketDebuggerUrl : "";
    if (!wsUrl) return;
    await cdpCaller(wsUrl, signal, async (call) => {
      await call("Page.enable");
      await call("Page.navigate", { url: PAGE_URL });
    });
  } catch {
  }
}
async function readChromiumCookies(port, signal) {
  const target = await pageTarget(port) ?? await createPageTarget(port, signal);
  const wsUrl = typeof target?.webSocketDebuggerUrl === "string" ? target.webSocketDebuggerUrl : "";
  if (!wsUrl) return null;
  let cookies;
  try {
    await cdpCaller(wsUrl, signal, async (call) => {
      await call("Network.enable");
      const r = await call("Network.getCookies", { urls: ["https://bailian.console.aliyun.com/", "https://bailian-cs.console.aliyun.com/"] });
      cookies = r?.cookies;
    });
  } catch {
    return null;
  }
  return buildCookieHeader(cookies);
}
function waitExit(child, ms) {
  if (child.exitCode !== null) return Promise.resolve(true);
  return new Promise((resolve2) => {
    const t = setTimeout(() => {
      child.removeListener("exit", onExit);
      resolve2(child.exitCode !== null);
    }, ms);
    const onExit = () => {
      clearTimeout(t);
      resolve2(true);
    };
    child.once("exit", onExit);
  });
}
async function closeChromium(handle) {
  if (!handle || handle.pid <= 0) return;
  const { child, pid, port } = handle;
  if (child.exitCode !== null) return;
  try {
    const v = await versionEndpoint(port);
    const ws = typeof v?.webSocketDebuggerUrl === "string" ? v.webSocketDebuggerUrl : "";
    if (ws) {
      await cdpCaller(ws, new AbortController().signal, async (call) => {
        await call("Browser.close");
      }).catch(() => void 0);
    }
  } catch {
  }
  if (await waitExit(child, 2e3)) return;
  try {
    child.kill();
  } catch {
  }
  if (await waitExit(child, 2e3)) return;
  try {
    if (process.platform === "win32") spawnSync2("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    else process.kill(pid, "SIGKILL");
  } catch {
  }
}
async function readFirefoxCookies(browser) {
  const profile = browser.userDataDir;
  if (!profile) return null;
  const src = path.join(profile, "cookies.sqlite");
  let tmpDir = "";
  try {
    if (!fs.existsSync(src)) return null;
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "atp-cookie-"));
    for (const suffix of ["", "-wal", "-shm"]) {
      const from = src + suffix;
      if (fs.existsSync(from)) fs.copyFileSync(from, path.join(tmpDir, `cookies.sqlite${suffix}`));
    }
    const db = await openSqlite(path.join(tmpDir, "cookies.sqlite"));
    if (!db) return null;
    try {
      const stmt = typeof db.prepare === "function" ? db.prepare("SELECT host, name, value FROM moz_cookies WHERE host LIKE '%aliyun.com'") : db.query("SELECT host, name, value FROM moz_cookies WHERE host LIKE '%aliyun.com'");
      const rows = stmt.all?.() ?? [];
      return buildCookieHeader(rows);
    } finally {
      try {
        db.close();
      } catch {
      }
    }
  } catch {
    return null;
  } finally {
    if (tmpDir) {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
      }
    }
  }
}

// src/core/quota/credentials.ts
var TARGET_WINDOW_MS = 18e4;
var HTTP_TIMEOUT_MS = 3e4;
var PROBE_TIMEOUT_MS = 8e3;
var COOKIE_POLL_MS = 2e3;
var cred = null;
var state = "none";
var storage = "none";
var RECOVERY_COOLDOWN_MS = 30 * 60 * 1e3;
var RECOVERY_TIMEOUT_MS = 6e4;
var lastRecoveryAttempt = null;
var lastRecoveryOk = null;
var recoveryStateRoot = "";
var KEEPALIVE_INTERVAL_MS = 12 * 60 * 60 * 1e3;
var KEEPALIVE_WAIT_MS = 18e3;
var KEEPALIVE_TIMEOUT_MS = 6e4;
var keepaliveLastAttempt = null;
var keepaliveLastOk = null;
var keepaliveStateRoot = "";
var keepaliveAbort = null;
var authBusy = 0;
var authEpoch = 0;
var keepaliveDone = null;
function isAuthBusy() {
  return authBusy > 0;
}
function cancelKeepalive() {
  authEpoch += 1;
  if (keepaliveAbort) {
    keepaliveAbort.abort();
    keepaliveAbort = null;
  }
  return keepaliveDone ?? Promise.resolve();
}
var fail = (kind, message) => ({ ok: false, kind, message: redact(message).slice(0, 120) });
function credentialRoot() {
  return stateRoot();
}
function credentialFilePath() {
  return path2.join(credentialRoot(), "credential.json");
}
function legacyCredentialFilePath() {
  return path2.join(legacyStateRoot(), "credential.json");
}
function recoveryFilePath() {
  return path2.join(credentialRoot(), "recovery.json");
}
function keepaliveFilePath() {
  return path2.join(credentialRoot(), "keepalive.json");
}
function loadKeepaliveState() {
  const root = credentialRoot();
  if (root !== keepaliveStateRoot) {
    keepaliveStateRoot = root;
    keepaliveLastAttempt = null;
    keepaliveLastOk = null;
  }
  try {
    const raw = JSON.parse(fs2.readFileSync(keepaliveFilePath(), "utf8"));
    if (typeof raw?.lastAttemptAt === "number" && Number.isFinite(raw.lastAttemptAt)) {
      keepaliveLastAttempt = raw.lastAttemptAt;
      keepaliveLastOk = raw.lastOk === true ? true : raw.lastOk === false ? false : null;
    }
  } catch {
  }
}
function saveKeepaliveState(lastAttemptAt, lastOk) {
  keepaliveLastAttempt = lastAttemptAt;
  keepaliveLastOk = lastOk;
  const file = keepaliveFilePath();
  try {
    if (lastAttemptAt === null && lastOk === null) {
      fs2.rmSync(file, { force: true });
      return;
    }
    fs2.mkdirSync(path2.dirname(file), { recursive: true });
    fs2.writeFileSync(file, JSON.stringify({ lastAttemptAt, lastOk }));
  } catch {
  }
}
function loadRecoveryState() {
  const root = credentialRoot();
  if (root !== recoveryStateRoot) {
    recoveryStateRoot = root;
    lastRecoveryAttempt = null;
    lastRecoveryOk = null;
  }
  try {
    const raw = JSON.parse(fs2.readFileSync(recoveryFilePath(), "utf8"));
    if (typeof raw?.attemptedAt === "number" && Number.isFinite(raw.attemptedAt)) {
      lastRecoveryAttempt = raw.attemptedAt;
      lastRecoveryOk = raw.ok === true ? true : raw.ok === false ? false : null;
    }
  } catch {
  }
}
function saveRecoveryState(attemptedAt, ok) {
  lastRecoveryAttempt = attemptedAt;
  lastRecoveryOk = ok;
  const file = recoveryFilePath();
  try {
    if (attemptedAt === null && ok === null) {
      fs2.rmSync(file, { force: true });
      return;
    }
    fs2.mkdirSync(path2.dirname(file), { recursive: true });
    fs2.writeFileSync(file, JSON.stringify({ attemptedAt, ok }));
  } catch {
  }
}
var PS_PROTECT = "Add-Type -AssemblyName System.Security; [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($env:ATP_SECRET),$null,'CurrentUser'))";
var PS_UNPROTECT = "Add-Type -AssemblyName System.Security; [Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($env:ATP_SECRET),$null,'CurrentUser'))";
function powershellExe() {
  const root = process.env.SystemRoot ?? process.env.windir;
  const abs = root ? path2.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe") : "";
  return abs && fs2.existsSync(abs) ? abs : "powershell.exe";
}
function runPowerShell(script, secret) {
  return new Promise((resolve2) => {
    const child = spawn2(powershellExe(), ["-NoProfile", "-NonInteractive", "-Command", script], {
      env: { ...process.env, ATP_SECRET: secret },
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true
    });
    let out = "";
    const timer = setTimeout(() => {
      child.kill();
      resolve2(null);
    }, 8e3);
    child.stdout?.on("data", (d) => out += String(d));
    child.once("error", () => {
      clearTimeout(timer);
      resolve2(null);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      const text = out.trim();
      resolve2(code === 0 && text ? text : null);
    });
  });
}
async function persist() {
  saveRecoveryState(null, null);
  if (!cred || process.platform !== "win32") {
    storage = "session";
    return storage;
  }
  const blob = await runPowerShell(PS_PROTECT, JSON.stringify({ v: 1, ...cred }));
  if (!blob) {
    storage = "session";
    return storage;
  }
  try {
    const file = credentialFilePath();
    fs2.mkdirSync(path2.dirname(file), { recursive: true });
    fs2.writeFileSync(file, JSON.stringify({ schemaVersion: 1, prot: "dpapi", savedAt: (/* @__PURE__ */ new Date()).toISOString(), data: blob }));
    storage = "dpapi";
    return storage;
  } catch {
    storage = "session";
    return storage;
  }
}
function credentialStorage() {
  return storage;
}
async function restoreFromDisk() {
  if (process.platform !== "win32") return null;
  let blob = null;
  for (const file of [credentialFilePath(), legacyCredentialFilePath()]) {
    try {
      const raw = JSON.parse(fs2.readFileSync(file, "utf8"));
      if (raw?.schemaVersion !== 1 || raw?.prot !== "dpapi" || typeof raw?.data !== "string") continue;
      blob = raw.data;
      break;
    } catch {
    }
  }
  if (!blob) return null;
  const plain = await runPowerShell(PS_UNPROTECT, blob);
  if (!plain) return null;
  try {
    const parsed = JSON.parse(plain);
    if (parsed?.kind === "cookie" && typeof parsed.jar === "string" && parsed.jar) {
      storage = "dpapi";
      return { kind: "cookie", jar: parsed.jar, source: parsed.source ?? "browser-session", ...typeof parsed.ua === "string" && parsed.ua ? { ua: parsed.ua } : {} };
    }
    if (parsed?.kind === "bearer" && typeof parsed.token === "string" && parsed.token) {
      storage = "dpapi";
      return { kind: "bearer", token: parsed.token, source: "bl" };
    }
  } catch {
    return null;
  }
  return null;
}
function readBlToken() {
  try {
    const cfg = JSON.parse(fs2.readFileSync(blConfigPath(), "utf8"));
    const token = cfg?.console?.access_token ?? cfg?.access_token ?? cfg?.tokens?.console?.access_token;
    return typeof token === "string" && token ? { kind: "bearer", token, source: "bl" } : null;
  } catch {
    return null;
  }
}
function linkAbort(signal, ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new DOMException("timeout", "TimeoutError")), ms);
  const onAbort = () => ctrl.abort(signal.reason);
  if (signal.aborted) ctrl.abort(signal.reason);
  else signal.addEventListener("abort", onAbort, { once: true });
  return {
    signal: ctrl.signal,
    done: () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    }
  };
}
function secToken() {
  const v = process.env.ALIYUN_SEC_TOKEN?.trim();
  return v ? v : void 0;
}
async function postWith(c, api, data, signal) {
  const headers = baseHeaders(c.kind === "cookie" ? c.ua : void 0);
  if (c.kind === "bearer") headers.Authorization = `Bearer ${c.token}`;
  else headers.Cookie = c.jar;
  const link = linkAbort(signal, HTTP_TIMEOUT_MS);
  try {
    const res = await fetch(buildGatewayUrl(api, c.kind === "bearer" ? "cli" : "data"), {
      method: "POST",
      headers,
      body: buildRequestBody(api, data, secToken(), c.kind === "cookie" ? anonymousIdFromCookie(c.jar) : null),
      signal: link.signal
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new GatewayError(`HTTP ${res.status}: ${body.slice(0, 500)}`, String(res.status));
    }
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch {
      throw new GatewayError(`not JSON: ${text.slice(0, 200)}`, "not-json");
    }
  } finally {
    link.done();
  }
}
async function probeWith(c, signal) {
  try {
    unwrap(await postWith(c, API.subscription, { queryInstanceInfoRequest: { commodityCode: COMMODITY.solo } }, signal));
    return { ok: true };
  } catch (e) {
    const err = classifyError(e);
    return { ok: false, kind: err.kind, message: err.message };
  }
}
async function probeTimed(c, signal) {
  const linked = linkAbort(signal, PROBE_TIMEOUT_MS);
  try {
    return await probeWith(c, linked.signal);
  } finally {
    linked.done();
  }
}
function invalidatePersisted() {
  storage = "none";
}
async function consoleRequest(api, data, signal, deps = {}) {
  if (!cred) await probeCredential(deps);
  const c = cred;
  if (!c) throw new GatewayError("\u672A\u6388\u6743 \xB7 \u6253\u5F00 /tokenplan \u6388\u6743", "NO_CREDENTIAL");
  try {
    const payload = deps.request ? await deps.request(api, data, signal) : await postWith(c, api, data, signal);
    unwrap(payload);
    return payload;
  } catch (e) {
    if (classifyError(e).kind === "unauthorized") {
      cred = null;
      state = "expired";
      (deps.invalidate ?? invalidatePersisted)();
    }
    throw e;
  }
}
async function probeCredential(deps = {}) {
  if (cred) {
    state = "authorized";
    return state;
  }
  if (state === "expired") return recoverExpired(deps);
  cred = await (deps.restore ?? restoreFromDisk)() ?? readBlToken();
  state = cred ? "authorized" : "none";
  return state;
}
async function recoverExpired(deps) {
  loadRecoveryState();
  const now = deps.now?.() ?? Date.now();
  if (isAuthBusy()) return state;
  if (lastRecoveryAttempt !== null && now - lastRecoveryAttempt < RECOVERY_COOLDOWN_MS) return state;
  saveRecoveryState(now, null);
  const recovered = await (deps.recovery ?? recoverFromBrowser)().catch(() => null);
  if (!recovered) {
    saveRecoveryState(now, false);
    return state;
  }
  cred = recovered;
  state = "authorized";
  await persist();
  return state;
}
function credentialRecoveryInfo() {
  loadRecoveryState();
  return { attemptedAt: lastRecoveryAttempt, ok: lastRecoveryOk };
}
async function recoverFromBrowser(deps = {}) {
  await cancelKeepalive();
  authBusy += 1;
  try {
    return await recoverFromBrowserInner(deps);
  } finally {
    authBusy -= 1;
  }
}
async function recoverFromBrowserInner(deps) {
  const d = {
    detect,
    readFirefox: readFirefoxCookies,
    probe: probeTimed,
    launch: launchChromium,
    prime: primeChromiumPage,
    readChromium: readChromiumCookies,
    userAgent: chromiumUserAgent,
    sleep: sleepOrAbort,
    close: closeChromium,
    ...deps
  };
  const signal = AbortSignal.timeout(deps.timeoutMs ?? RECOVERY_TIMEOUT_MS);
  try {
    const { browsers, adapters } = await d.detect(true);
    if (adapters.includes("firefox-sqlite")) {
      for (const browser of browsers.filter((b) => b.family === "firefox")) {
        const jar = await d.readFirefox(browser);
        if (!jar) continue;
        const c = { kind: "cookie", jar, source: "firefox" };
        if ((await d.probe(c, signal)).ok) return c;
      }
    }
    if (adapters.includes("cdp-own-profile")) {
      for (const browser of browsers.filter((b) => b.family === "chromium")) {
        let handle = null;
        try {
          handle = await d.launch(browser, signal, { quiet: true });
          await d.prime(handle.port, signal);
          let lastJar = "";
          while (!signal.aborted) {
            const jar = await d.readChromium(handle.port, signal);
            if (jar && jar !== lastJar) {
              lastJar = jar;
              const ua = await d.userAgent(handle.port);
              const c = { kind: "cookie", jar, source: "browser-session", ...ua ? { ua } : {} };
              if ((await d.probe(c, signal)).ok) return c;
            }
            try {
              await d.sleep(COOKIE_POLL_MS, signal);
            } catch {
              return null;
            }
          }
          return null;
        } catch {
          if (signal.aborted) return null;
        } finally {
          await d.close(handle);
        }
      }
    }
  } catch {
    return null;
  }
  return null;
}
function credentialSource() {
  return cred?.source ?? null;
}
async function forgetCredential() {
  await cancelKeepalive();
  cred = null;
  state = "none";
  storage = "none";
  saveRecoveryState(null, null);
  saveKeepaliveState(null, null);
  for (const file of [credentialFilePath(), legacyCredentialFilePath(), recoveryFilePath(), keepaliveFilePath()]) {
    try {
      fs2.rmSync(file, { force: true });
    } catch {
    }
  }
  for (const dir of [ownProfilesRoot(), path2.join(legacyStateRoot(), "browsers")]) {
    try {
      fs2.rmSync(dir, { recursive: true, force: true });
    } catch {
    }
  }
}
async function detectCredentialAdapters(resolveDefault) {
  const { browsers, adapters, preferred } = await detect(true, resolveDefault);
  return { browsers, adapters, preferred };
}
var LOGIN_SETTLE_MS = 6e3;
async function login(opts) {
  await cancelKeepalive();
  authBusy += 1;
  try {
    return await loginInner(opts);
  } finally {
    authBusy -= 1;
  }
}
async function loginInner(opts) {
  const { signal, onProgress: progress } = opts;
  const d = {
    detect,
    launch: launchChromium,
    close: closeChromium,
    readFirefox: readFirefoxCookies,
    readBl: readBlToken,
    probe: probeWith,
    waitForLogin,
    readChromium: readChromiumCookies,
    userAgent: chromiumUserAgent,
    sleep: sleepOrAbort,
    now: Date.now,
    settleMs: LOGIN_SETTLE_MS,
    ...opts.deps ?? {}
  };
  const detected = await d.detect(true);
  const order = opts.adapters?.length ? opts.adapters.filter((a) => detected.adapters.includes(a)) : detected.adapters;
  const chromium = detected.browsers.filter((b) => b.family === "chromium");
  state = "awaiting-login";
  let lastFailure = null;
  for (const adapter of order) {
    if (signal.aborted) return fail("none", "\u5DF2\u53D6\u6D88\u6388\u6743");
    if (adapter === "bl") {
      const c = d.readBl();
      if (!c) continue;
      const r = await d.probe(c, signal);
      if (r.ok) {
        cred = c;
        state = "authorized";
        return { ok: true, storage: await persist() };
      }
      continue;
    }
    if (adapter === "firefox-sqlite") {
      for (const b of detected.browsers.filter((x) => x.family === "firefox")) {
        progress({ phase: "verifying", secondsLeft: 0 });
        const jar = await d.readFirefox(b);
        if (!jar) continue;
        const c = { kind: "cookie", jar, source: "firefox" };
        if ((await d.probe(c, signal)).ok) {
          cred = c;
          state = "authorized";
          return { ok: true, storage: await persist() };
        }
      }
      continue;
    }
    if (adapter === "manual-paste") {
      state = "manual-needed";
      return lastFailure ?? fail("browser-unavailable", "\u65E0\u6CD5\u81EA\u52A8\u8BFB\u53D6\u767B\u5F55\u6001 \xB7 \u8BF7\u5728 /tokenplan \u7C98\u8D34 Cookie");
    }
    for (const browser of chromium) {
      if (signal.aborted) return fail("none", "\u5DF2\u53D6\u6D88\u6388\u6743");
      progress({ phase: "launching", secondsLeft: Math.round(TARGET_WINDOW_MS / 1e3) });
      let handle = null;
      try {
        handle = await d.launch(browser, signal);
        progress({ phase: "waiting-login", secondsLeft: Math.round(TARGET_WINDOW_MS / 1e3) });
        const result = await d.waitForLogin(handle, signal, progress, d.settleMs, {
          readChromium: d.readChromium,
          userAgent: d.userAgent,
          sleep: d.sleep,
          probe: d.probe,
          now: d.now
        });
        if (result) {
          cred = result;
          state = "authorized";
          return { ok: true, storage: await persist() };
        }
        if (signal.aborted) return fail("none", "\u5DF2\u53D6\u6D88\u6388\u6743");
        lastFailure = fail("login-timeout", "\u767B\u5F55\u8D85\u65F6 \xB7 \u672A\u68C0\u6D4B\u5230\u767B\u5F55\u6210\u529F\uFF0C\u8BF7\u91CD\u8BD5");
      } catch (err) {
        if (signal.aborted) return fail("none", "\u5DF2\u53D6\u6D88\u6388\u6743");
        const reason = err instanceof Error ? err.message : "";
        lastFailure = reason === "cdp-profile-busy" ? fail("browser-unavailable", "Token Plan \u4E13\u7528\u6D4F\u89C8\u5668\u7A97\u53E3\u6B63\u5728\u8FD0\u884C \xB7 \u8BF7\u5148\u5173\u95ED\u5B83\u518D\u91CD\u8BD5") : fail("browser-unavailable", "\u4E13\u7528\u6D4F\u89C8\u5668\u542F\u52A8\u5931\u8D25 \xB7 \u8BF7\u786E\u8BA4 Edge/Chrome \u80FD\u6B63\u5E38\u6253\u5F00\u540E\u91CD\u8BD5");
      } finally {
        progress({ phase: "closing", secondsLeft: 0 });
        await d.close(handle);
      }
    }
  }
  state = "manual-needed";
  return lastFailure ?? fail("browser-unavailable", "\u65E0\u6CD5\u81EA\u52A8\u8BFB\u53D6\u767B\u5F55\u6001 \xB7 \u8BF7\u5728 /tokenplan \u7C98\u8D34 Cookie");
}
async function waitForLogin(handle, signal, progress, settleMs = LOGIN_SETTLE_MS, deps = {}) {
  const readChromium = deps.readChromium ?? readChromiumCookies;
  const userAgent = deps.userAgent ?? chromiumUserAgent;
  const sleep = deps.sleep ?? sleepOrAbort;
  const probe = deps.probe ?? probeTimed;
  const now = deps.now ?? Date.now;
  const deadline = now() + TARGET_WINDOW_MS;
  let lastJar = "";
  while (now() < deadline) {
    if (signal.aborted) return null;
    progress({ phase: "waiting-login", secondsLeft: Math.ceil((deadline - now()) / 1e3) });
    try {
      await sleep(COOKIE_POLL_MS, signal);
    } catch {
      return null;
    }
    const jar = await readChromium(handle.port, signal);
    if (!jar || jar === lastJar) continue;
    lastJar = jar;
    progress({ phase: "verifying", secondsLeft: Math.ceil((deadline - now()) / 1e3) });
    const ua = await userAgent(handle.port);
    const c = { kind: "cookie", jar, source: "browser-session", ...ua ? { ua } : {} };
    if (!(await probe(c, signal)).ok) continue;
    let settled = c;
    if (settleMs > 0) {
      try {
        await sleep(settleMs, signal);
      } catch {
      }
      if (!signal.aborted) {
        const settledJar = await readChromium(handle.port, signal);
        const settledUa = await userAgent(handle.port);
        if (settledJar && settledJar !== jar) {
          const nextUa = settledUa ?? c.ua;
          const next = {
            kind: "cookie",
            jar: settledJar,
            source: "browser-session",
            ...nextUa ? { ua: nextUa } : {}
          };
          if ((await probe(next, signal)).ok) settled = next;
        }
      }
    }
    return settled;
  }
  return null;
}
function isBrowserSessionCred() {
  return Boolean(cred && cred.kind === "cookie" && cred.source === "browser-session");
}
async function runKeepalive(rawDeps = {}) {
  if (isAuthBusy()) return false;
  if (!cred || state !== "authorized" || !isBrowserSessionCred()) return false;
  const epoch = authEpoch;
  const controller = new AbortController();
  keepaliveAbort = controller;
  const inner = runKeepaliveInner(rawDeps, controller, epoch);
  const done = inner.then(
    () => void 0,
    () => void 0
  );
  keepaliveDone = done;
  try {
    return await inner;
  } finally {
    if (keepaliveDone === done) keepaliveDone = null;
    if (keepaliveAbort === controller) keepaliveAbort = null;
  }
}
async function runKeepaliveInner(rawDeps, controller, epoch) {
  if (!cred || state !== "authorized") return false;
  const d = {
    detect,
    launch: launchChromium,
    prime: primeChromiumPage,
    readChromium: readChromiumCookies,
    userAgent: chromiumUserAgent,
    probe: probeTimed,
    sleep: sleepOrAbort,
    close: closeChromium,
    now: Date.now,
    ...rawDeps
  };
  const startedAt = d.now();
  authBusy += 1;
  const linked = linkAbort(controller.signal, rawDeps.timeoutMs ?? KEEPALIVE_TIMEOUT_MS);
  let ok = false;
  let nextCred = null;
  let handle = null;
  try {
    try {
      const { browsers, adapters } = await d.detect(true);
      if (adapters.includes("cdp-own-profile")) {
        for (const browser of browsers.filter((b) => b.family === "chromium")) {
          try {
            handle = await d.launch(browser, linked.signal, { quiet: true });
          } catch (err) {
            if (linked.signal.aborted) break;
            const reason = err instanceof Error ? err.message : "";
            if (reason === "cdp-profile-busy") break;
            continue;
          }
          await d.prime(handle.port, linked.signal);
          const deadline = d.now() + KEEPALIVE_WAIT_MS;
          let lastJar = "";
          while (!linked.signal.aborted && d.now() < deadline) {
            const jar = await d.readChromium(handle.port, linked.signal);
            if (jar && jar !== lastJar) {
              lastJar = jar;
              if (linked.signal.aborted) break;
              const ua = await d.userAgent(handle.port);
              if (linked.signal.aborted) break;
              const candidate = { kind: "cookie", jar, source: "browser-session", ...ua ? { ua } : {} };
              if ((await d.probe(candidate, linked.signal)).ok) {
                nextCred = candidate;
                ok = true;
                break;
              }
            }
            try {
              await d.sleep(COOKIE_POLL_MS, linked.signal);
            } catch {
              break;
            }
          }
          await d.close(handle);
          handle = null;
          if (ok || linked.signal.aborted) break;
        }
      }
    } catch {
    }
    if (epoch !== authEpoch) {
      ok = false;
    } else if (ok && nextCred) {
      cred = nextCred;
      state = "authorized";
      await persist();
    }
    saveKeepaliveState(startedAt, ok);
    return ok;
  } finally {
    if (handle) await d.close(handle).catch(() => {
    });
    linked.done();
    authBusy -= 1;
  }
}
async function maybeKeepalive(deps = {}) {
  if (isAuthBusy()) return false;
  if (!cred || state !== "authorized" || !isBrowserSessionCred()) return false;
  loadKeepaliveState();
  const now = deps.now?.() ?? Date.now();
  if (keepaliveLastAttempt !== null && now - keepaliveLastAttempt < KEEPALIVE_INTERVAL_MS) return false;
  return runKeepalive(deps);
}
async function submitManualCookie(raw, signal) {
  const jar = normalizeCookieInput(raw);
  if (!jar) return fail("paste-invalid", "Cookie \u65E0\u6548\u6216\u5DF2\u8FC7\u671F \xB7 \u8BF7\u91CD\u65B0\u590D\u5236");
  await cancelKeepalive();
  const c = { kind: "cookie", jar, source: "manual" };
  const r = await probeWith(c, signal);
  if (!r.ok) return fail("paste-invalid", "Cookie \u65E0\u6548\u6216\u5DF2\u8FC7\u671F \xB7 \u8BF7\u91CD\u65B0\u590D\u5236");
  cred = c;
  state = "authorized";
  return { ok: true, storage: await persist() };
}
function normalizeCookieInput(raw) {
  if (typeof raw !== "string") return null;
  let s = raw.trim();
  if (!s || /[\r\n]/.test(s)) return null;
  s = s.replace(/^cookie\s*:\s*/i, "");
  const pairs = s.match(/[^=;\s]+=[^;]*/g) ?? [];
  const usable = pairs.filter((p) => p.slice(p.indexOf("=") + 1).trim().length > 0);
  return usable.length >= 2 ? usable.map((p) => p.trim()).join("; ") : null;
}

// src/shared/id.ts
var PLUGIN_ID = "@te-river/opencode-alibabatokenplan";

// src/shared/rpc.ts
var object = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
var output = { type: "object" };
var QuotaRpc = {
  id: "alibabatokenplan.quota",
  methods: {
    status: { input: object({ force: { type: "boolean" } }), output },
    detect: { input: object({}), output },
    loginStart: { input: object({ adapter: { type: "string" } }, ["adapter"]), output },
    loginState: { input: object({}), output },
    loginCancel: { input: object({}), output },
    submitCookie: { input: object({ cookie: { type: "string" } }, ["cookie"]), output },
    forget: { input: object({}), output }
  },
  events: {}
};

// src/core/quota/fetch.ts
var NO_CRED_MESSAGE = {
  none: "\u672A\u6388\u6743 \xB7 \u6253\u5F00 /tokenplan \u2192 \u6388\u6743\uFF08\u6D4F\u89C8\u5668\u767B\u4E00\u6B21\u5373\u5B8C\u6210\uFF09",
  "browser-unavailable": "\u65E0\u6CD5\u81EA\u52A8\u8BFB\u53D6\u767B\u5F55\u6001 \xB7 \u8BF7\u5728 /tokenplan \u7C98\u8D34 Cookie",
  unauthorized: "\u767B\u5F55\u5DF2\u8FC7\u671F \xB7 \u5728 /tokenplan \u91CD\u65B0\u6388\u6743"
};
function failed(fetchedAt, error) {
  return { ok: false, source: null, fetchedAt, plan: null, window: null, addon: null, qwenwork: null, error };
}
function degrade(res, normalize) {
  if (res.status === "rejected") return { error: classifyError(res.reason).message };
  try {
    return normalize(unwrap(res.value));
  } catch (e) {
    return { error: classifyError(e).message };
  }
}
async function fetchQuota(opts = {}) {
  const deps = opts.deps ?? {};
  const signal = opts.signal ?? new AbortController().signal;
  const fetchedAt = (deps.now ?? (() => /* @__PURE__ */ new Date()))().toISOString();
  const request = deps.request ?? consoleRequest;
  let state2;
  try {
    state2 = await (deps.credentialState ?? probeCredential)();
  } catch {
    state2 = "none";
  }
  if (state2 !== "authorized") {
    const kind = state2 === "manual-needed" ? "browser-unavailable" : state2 === "expired" ? "unauthorized" : "none";
    return failed(fetchedAt, { kind, message: NO_CRED_MESSAGE[kind] ?? NO_CRED_MESSAGE.none });
  }
  const source = () => deps.source?.() ?? credentialSource();
  try {
    const plan = normalizePlan(unwrap(await request(API.subscription, { queryInstanceInfoRequest: { commodityCode: COMMODITY.solo } }, signal)));
    const window = pickUsageWindow(unwrap(await request(API.usage, {}, signal)));
    const [addonRes, qwenRes] = await Promise.allSettled([
      request(API.addon, { commodityCode: COMMODITY.addon }, signal),
      request(API.qwenwork, {}, signal)
    ]);
    const addon = degrade(addonRes, normalizeAddon);
    const qwenwork = degrade(qwenRes, normalizeQwenwork);
    return { ok: true, source: source(), fetchedAt, plan, window, addon, qwenwork, error: null };
  } catch (e) {
    return failed(fetchedAt, classifyError(e));
  }
}

// src/core/discount-doc.ts
var PERSONAL_PLAN_OFFERS_URL = "https://help.aliyun.com/zh/model-studio/token-plan-personal-overview#tppo-h-models";
var DOCUMENT_NAME = "\u5B98\u65B9\u6587\u6863 \xB7 Token Plan\uFF08\u4E2A\u4EBA\u7248\uFF09\u6982\u8FF0";
var TIME_ZONE = "Asia/Shanghai";
var MODEL_TABLE_HEADER = /模型\s*ID\s*[（(]\s*Model\s*ID\s*[）)]/;
var MODEL_ID = /^(?:auto|(?:qwen|wan|deepseek|glm|happyhorse|decision-model)[-.\d][a-z0-9._-]*)$/i;
var PRICING_SECTION = /套餐档位与定价|套餐档位/;
var PLAN_TIERS = ["lite", "essential", "standard", "pro"];
function htmlText(html) {
  const entities = {
    amp: "&",
    apos: "'",
    gt: ">",
    lt: "<",
    nbsp: " ",
    quot: '"'
  };
  return html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ").replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ").replace(/<!--[\s\S]*?-->/g, " ").replace(/<[^>]+>/g, " ").replace(/&(#x[\da-f]+|#\d+|amp|apos|gt|lt|nbsp|quot);/gi, (entity, key) => {
    if (key[0] !== "#") return entities[key.toLowerCase()] ?? entity;
    const hex = key[1]?.toLowerCase() === "x";
    const value = Number.parseInt(key.slice(hex ? 2 : 1), hex ? 16 : 10);
    return Number.isSafeInteger(value) && value >= 0 && value <= 1114111 ? String.fromCodePoint(value) : entity;
  }).replace(/[\u200b\u200c\u200d\ufeff]/g, "").replace(/\s+/g, " ").trim();
}
function discountValue(raw) {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0 || value > 10) throw new Error(`\u6587\u6863\u6298\u6570\u65E0\u6548\uFF1A${raw}`);
  return value;
}
function chineseDiscount(value) {
  if (value === 10) return "\u5341";
  const digits = { "0": "\u96F6", "1": "\u4E00", "2": "\u4E8C", "3": "\u4E09", "4": "\u56DB", "5": "\u4E94", "6": "\u516D", "7": "\u4E03", "8": "\u516B", "9": "\u4E5D", ".": "\u70B9" };
  return String(value).split("").map((char) => digits[char] ?? char).join("");
}
function timePart(hour, minute) {
  const h = Number(hour);
  const m = Number(minute);
  if (!Number.isInteger(h) || h < 0 || h > 23 || !Number.isInteger(m) || m < 0 || m > 59) {
    throw new Error(`\u6587\u6863\u65F6\u95F4\u65E0\u6548\uFF1A${hour}:${minute}`);
  }
  return `${String(h).padStart(2, "0")}:${minute}`;
}
function readWindow(text) {
  const match = text.match(/每晚\s*(\d{1,2})\s*:\s*(\d{2})\s*(?:-|–|—|~|～|至)\s*(?:次日\s*)?(\d{1,2})\s*:\s*(\d{2})/i);
  if (!match) throw new Error("\u6587\u6863\u591C\u95F4\u6D3B\u52A8\u7F3A\u5C11 HH:MM \u65F6\u95F4\u7A97\u53E3");
  return { start: timePart(match[1], match[2]), end: timePart(match[3], match[4]), tz: TIME_ZONE };
}
function readModels(raw) {
  const models = [...new Set(raw.split(/\s*(?:、|，|,|和|及)\s*/).map((model) => model.trim().toLowerCase()).filter(Boolean))];
  if (!models.length || models.some((model) => !/^[a-z0-9][a-z0-9._-]*$/i.test(model))) {
    throw new Error(`\u6587\u6863\u6A21\u578B\u5217\u8868\u65E0\u6CD5\u8BC6\u522B\uFF1A${raw}`);
  }
  return models;
}
function parseOffers(section, fetchedAt) {
  const freeModels = new Set(
    [...section.matchAll(/([a-z0-9][a-z0-9._-]*)\s+限时免费\s*[：:]\s*调用不消耗\s*Credits/gi)].map((match) => match[1].toLowerCase())
  );
  const offers = [];
  const date = fetchedAt.slice(0, 10);
  const addRule = (id, label, models, factor, window, baseFactor) => {
    const applicable = models.filter((model) => !freeModels.has(model));
    if (!applicable.length) return;
    offers.push({
      id,
      kind: "time-window",
      label,
      models: applicable,
      unit: "cny-price",
      factor,
      ...baseFactor !== void 0 ? { baseFactor } : {},
      window,
      note: baseFactor === void 0 ? DOCUMENT_NAME : `${DOCUMENT_NAME} \xB7 \u9884\u89C8\u6D3B\u52A8\u4E0E\u591C\u95F4\u6298\u6263\u53E0\u52A0`,
      links: [PERSONAL_PLAN_OFFERS_URL],
      origins: ["bailian-live"],
      snapshotDate: date
    });
  };
  const previewPattern = /([a-z0-9][a-z0-9._-]*)\s+预览权益\s*[：:]([^。]*)/gi;
  for (const match of section.matchAll(previewPattern)) {
    const model = match[1].toLowerCase();
    const text = match[2];
    if (!/再享|每晚/.test(text)) continue;
    const base = text.match(/低至\s*(\d+(?:\.\d+)?)\s*折/);
    const night = text.match(/再享\s*(\d+(?:\.\d+)?)\s*折/);
    if (!base || !night) throw new Error(`\u6587\u6863\u9884\u89C8\u6D3B\u52A8\u5B57\u6BB5\u4E0D\u5B8C\u6574\uFF1A${model}`);
    const baseDiscount = discountValue(base[1]);
    const nightDiscount = discountValue(night[1]);
    const window = readWindow(text);
    const factor = Math.round(baseDiscount / 10 * (nightDiscount / 10) * 1e3) / 1e3;
    addRule(
      `doc-preview-night-${model}`,
      `Token Plan \u9884\u89C8${chineseDiscount(baseDiscount)}\u6298 \xB7 \u591C\u95F4\u518D${chineseDiscount(nightDiscount)}\u6298`,
      [model],
      factor,
      window,
      baseDiscount / 10
    );
  }
  const nightIndex = section.search(/限时夜间折扣/);
  if (nightIndex >= 0) {
    const tail = section.slice(nightIndex);
    const stop = tail.search(/。|限时免费|阿里云百炼有权/);
    const nightText = stop >= 0 ? tail.slice(0, stop) : tail;
    const window = readWindow(nightText);
    const callCount = nightText.match(/调用/g)?.length ?? 0;
    const groups = [...nightText.matchAll(/调用\s+(.+?)\s*享\s*(\d+(?:\.\d+)?)\s*折/g)];
    if (!callCount || groups.length !== callCount) throw new Error("\u6587\u6863\u591C\u95F4\u6298\u6263\u7F3A\u5C11\u53EF\u8BC6\u522B\u7684\u6A21\u578B\u7EC4\u6216\u6298\u6570");
    for (const group of groups) {
      const models = readModels(group[1]);
      const discount = discountValue(group[2]);
      const timeKey = `${window.start.replace(":", "")}-${window.end.replace(":", "")}`;
      addRule(
        `doc-night-${timeKey}-${models[0]}`,
        `Token Plan \u591C\u95F4${chineseDiscount(discount)}\u6298`,
        models,
        discount / 10,
        window
      );
    }
  }
  if (!offers.length) throw new Error("\u6587\u6863\u4E0D\u542B\u4EFB\u4F55\u53EF\u8BC6\u522B\u7684\u591C\u95F4\u6A21\u578B\u4F18\u60E0");
  return offers;
}
function parseModelOrder(section) {
  const header = section.search(MODEL_TABLE_HEADER);
  if (header < 0) return [];
  const order = [];
  const seen = /* @__PURE__ */ new Set();
  for (const token of section.slice(header).matchAll(/[a-z0-9][a-z0-9._-]*/gi)) {
    const id = token[0].toLowerCase();
    if (!MODEL_ID.test(id) || seen.has(id)) continue;
    seen.add(id);
    order.push(id);
  }
  return order;
}
function parsePlanCreditLimits(text) {
  const start = text.search(PRICING_SECTION);
  if (start < 0) return {};
  const lower = text.slice(start).toLowerCase();
  const marks = PLAN_TIERS.flatMap((tier) => {
    const match = new RegExp(`(?:^|[^a-z0-9])${tier}(?:[^a-z0-9]|$)`).exec(lower);
    return match ? [{ tier, at: match.index }] : [];
  }).sort((a, b) => a.at - b.at);
  const limits = {};
  for (let i = 0; i < marks.length; i += 1) {
    const from = marks[i].at;
    const chunk = lower.slice(from, marks[i + 1]?.at ?? from + 240);
    const value = /([\d][\d,]{2,})\s*(?:credits|点)/.exec(chunk);
    if (!value) continue;
    const credits = Number(value[1].replace(/,/g, ""));
    if (Number.isFinite(credits) && credits >= 1e3 && credits <= 1e7) limits[marks[i].tier] = credits;
  }
  return limits;
}
function planTotalCredits(limits, specCode) {
  const keys = Object.keys(limits);
  if (keys.length < 2) return null;
  const key = (specCode ?? "").toLowerCase().trim();
  if (!key) return null;
  for (const candidate of [key, ...key.split(/[^a-z0-9]+/)]) {
    const value = limits[candidate];
    if (Number.isFinite(value) && value > 0) return Math.round(value);
  }
  return null;
}
async function fetchPersonalPlanOffers(opts = {}) {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const response = await fetchImpl(PERSONAL_PLAN_OFFERS_URL, {
    signal: opts.signal,
    headers: { accept: "text/html" }
  });
  if (!response.ok) throw new Error(`Token Plan \u6587\u6863\u8BF7\u6C42\u5931\u8D25\uFF1AHTTP ${response.status}`);
  const text = htmlText(await response.text());
  const sectionStart = text.indexOf("\u652F\u6301\u7684\u6A21\u578B");
  if (sectionStart < 0) throw new Error("Token Plan \u6587\u6863\u7F3A\u5C11\u201C\u652F\u6301\u7684\u6A21\u578B\u201D\u533A\u57DF");
  const rest = text.slice(sectionStart);
  const sectionEnd = rest.slice("\u652F\u6301\u7684\u6A21\u578B".length).search(/支持的模型内置工具|订阅管理/);
  const section = sectionEnd >= 0 ? rest.slice(0, sectionEnd + "\u652F\u6301\u7684\u6A21\u578B".length) : rest;
  const fetchedAt = (opts.now ?? /* @__PURE__ */ new Date()).toISOString();
  return {
    offers: parseOffers(section, fetchedAt),
    modelOrder: parseModelOrder(section),
    planCreditLimits: parsePlanCreditLimits(text),
    fetchedAt,
    sourceUrl: PERSONAL_PLAN_OFFERS_URL
  };
}

// src/core/offer-order.ts
function orderKeys(item) {
  if (item.model) return [item.model.toLowerCase()];
  return (item.models ?? []).map((model) => model.toLowerCase());
}
function orderName(item) {
  return orderKeys(item)[0] ?? "";
}
function sortByOfficialOrder(items, modelOrder) {
  if (!modelOrder.length || items.length < 2) return [...items];
  const position = /* @__PURE__ */ new Map();
  modelOrder.forEach((model, at) => {
    const key = model.toLowerCase();
    if (!position.has(key)) position.set(key, at);
  });
  const ranked = items.map((item, at) => {
    let rank = Number.POSITIVE_INFINITY;
    for (const key of orderKeys(item)) {
      const index = position.get(key);
      if (index !== void 0 && index < rank) rank = index;
    }
    return { item, at, rank };
  });
  ranked.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    if (!Number.isFinite(a.rank)) return orderName(a.item).localeCompare(orderName(b.item)) || a.at - b.at;
    return a.at - b.at;
  });
  return ranked.map((entry) => entry.item);
}
var MISSING = { used: null, remaining: null, exact: false, usedCredits: null, totalCredits: null };
function computeCredits(window, docTotal) {
  const usedRaw = window?.usedCredits ?? null;
  const totalRaw = window?.totalCredits ?? null;
  if (usedRaw !== null && totalRaw !== null) {
    const total2 = Math.round(totalRaw);
    const used2 = Math.round(usedRaw);
    return { total: total2, used: used2, remaining: total2 - used2, exact: true, usedCredits: usedRaw, totalCredits: totalRaw };
  }
  if (docTotal === null || !window || !Number.isFinite(window.usedPercent)) {
    return { total: docTotal, ...MISSING };
  }
  const total = Math.round(docTotal);
  const used = Math.round(total * window.usedPercent / 100);
  return { total, used, remaining: total - used, exact: false, usedCredits: usedRaw, totalCredits: totalRaw };
}
function periodCredits(usedPercent, totalCredits, samples) {
  if (totalCredits === null || !Number.isFinite(totalCredits) || samples <= 0) return null;
  if (usedPercent === null || usedPercent === void 0 || !Number.isFinite(usedPercent)) return null;
  return Math.round(totalCredits * usedPercent / 100);
}

// src/core/rules.ts
var SH_OFFSET_MIN = 8 * 60;
var DAY_MIN = 1440;
function shanghaiMinutes(now = /* @__PURE__ */ new Date()) {
  const shifted = new Date(now.getTime() + (now.getTimezoneOffset() + SH_OFFSET_MIN) * 6e4);
  return shifted.getHours() * 60 + shifted.getMinutes() + shifted.getSeconds() / 60;
}
function parseHm(s) {
  const [h, min] = s.split(":").map(Number);
  return h * 60 + (min || 0);
}
function windowState(rule, now = /* @__PURE__ */ new Date()) {
  const start = parseHm(rule.start);
  const end = parseHm(rule.end);
  const m = shanghaiMinutes(now);
  const wraps = start > end;
  const active = wraps ? m >= start || m < end : m >= start && m < end;
  let toNext;
  let kind;
  if (active) {
    toNext = wraps ? m >= start ? end + DAY_MIN - m : end - m : end - m;
    kind = "end";
  } else {
    toNext = m < start ? start - m : start + DAY_MIN - m;
    kind = "start";
  }
  return {
    active,
    minutesToNextBoundary: Math.max(0, Math.round(toNext)),
    boundaryKind: kind,
    nextBoundaryAtMs: now.getTime() + toNext * 6e4,
    nextBoundaryAt: shanghaiISO(now.getTime() + toNext * 6e4)
  };
}
function shanghaiISO(ms) {
  const d = new Date(ms + SH_OFFSET_MIN * 6e4);
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return d.getUTCFullYear() + "-" + p(d.getUTCMonth() + 1) + "-" + p(d.getUTCDate()) + "T" + p(d.getUTCHours()) + ":" + p(d.getUTCMinutes()) + ":" + p(d.getUTCSeconds()) + "." + p(d.getUTCMilliseconds(), 3) + "+08:00";
}

// src/core/text.ts
function fmtFactor(f) {
  if (f === void 0 || !Number.isFinite(f)) return void 0;
  let s = f.toFixed(2);
  s = s.replace(/0+$/, "").replace(/\.$/, ".0");
  return s + "x";
}

// src/core/bailian-snapshot.ts
var CREDITS_PER_YUAN = 250;
var BAILIAN_SNAPSHOT_AT = "2026-08-30";

// src/core/merge.ts
function originRank(origin) {
  return { "bailian-live": 0, "bailian-cli": 1, "bailian-snapshot": 2 }[origin];
}
function catalogToOffers(models, origin, snapshotDate, documentRules = []) {
  const out = [];
  const windowedModels = new Set(
    documentRules.filter((rule) => rule.kind === "time-window").flatMap((rule) => rule.models.map((model) => model.toLowerCase()))
  );
  for (const m of models) {
    const model = m.model.toLowerCase();
    if (windowedModels.has(model)) continue;
    const std = m.prices.find((p) => p.type === "input_token" && p.discount !== void 0 && p.discount < 1);
    const modelFactor = std?.discount;
    const batchEntry = m.prices.find((p) => /batch/i.test(p.type) && p.discount !== void 0 && p.discount < 1);
    const batchCombined = batchEntry ? Math.round((batchEntry.discount ?? 1) * (modelFactor ?? 1) * 1e3) / 1e3 : void 0;
    if (modelFactor === void 0 && batchCombined === void 0) continue;
    const factors = [];
    if (modelFactor !== void 0) factors.push(modelFactor);
    else if (batchCombined !== void 0) factors.push(batchCombined);
    out.push({
      id: "limited-" + model,
      kind: "flat-cut",
      label: "\u9650\u65F6\u4F18\u60E0",
      models: [model],
      unit: "cny-price",
      factor: factors[0],
      ...batchCombined !== void 0 ? { batchStack: batchCombined } : {},
      note: modelFactor !== void 0 ? `\u6A21\u578B\u9650\u65F6 \xD7${modelFactor}` + (batchCombined !== void 0 ? `\uFF1BBatch \u53E0\u52A0 \xD7${batchCombined}` : "") : `\u4EC5 Batch \u7EF4\u5EA6 \xD7${batchCombined}`,
      links: [],
      origins: [origin],
      ...snapshotDate ? { snapshotDate } : {}
    });
  }
  return out;
}
function mergeKey(r) {
  return [r.kind, r.unit, r.window ? `${r.window.start}-${r.window.end}@${r.window.tz}` : "-", r.factor ?? "-", r.baseFactor ?? "-", [...r.models].sort().join(",")].join("|");
}
function explodePerModel(rules) {
  const out = [];
  for (const r of rules) {
    if (r.models.length <= 1) {
      out.push(r);
      continue;
    }
    for (const m of new Set(r.models)) out.push({ ...r, id: `${r.id}#${m}`, models: [m] });
  }
  return out;
}
function mergeOffers(all) {
  const byKey = /* @__PURE__ */ new Map();
  for (const r of explodePerModel(all)) {
    const k = mergeKey(r);
    const prev = byKey.get(k);
    if (!prev) {
      byKey.set(k, { ...r, models: [...r.models], origins: [...r.origins], links: [...r.links] });
      continue;
    }
    for (const m of r.models) if (!prev.models.includes(m)) prev.models.push(m);
    for (const o of r.origins) if (!prev.origins.includes(o)) prev.origins.push(o);
    for (const l of r.links) if (l && !prev.links.includes(l)) prev.links.push(l);
    if (r.snapshotDate && (!prev.snapshotDate || r.snapshotDate > prev.snapshotDate)) prev.snapshotDate = r.snapshotDate;
  }
  const list = [...byKey.values()];
  const rank = (r) => Math.min(...r.origins.map(originRank));
  const kindOrder = { "time-window": 0, "flat-cut": 1, "free-calls": 2, policy: 3 };
  list.sort((a, b) => {
    const rd = rank(a) - rank(b);
    if (rd) return rd;
    const kd = kindOrder[a.kind] - kindOrder[b.kind];
    if (kd) return kd;
    const fa = a.factor ?? 1, fb = b.factor ?? 1;
    if (fa !== fb) return fa - fb;
    return a.id.localeCompare(b.id);
  });
  return list;
}

// src/core/status.ts
import * as path3 from "node:path";
import * as os2 from "node:os";
var STALE_AFTER_SEC = 600;
var CATALOG_ORIGIN = {
  live: "bailian-live",
  cli: "bailian-cli",
  snapshot: "bailian-snapshot"
};
function windowId(start, end) {
  if (start === "22:00" && end === "08:00") return "offpeak-22-08";
  return `win-${start.replace(":", "")}-${end.replace(":", "")}`;
}
function buildOffers(catalog, documentRules = []) {
  const origin = CATALOG_ORIGIN[catalog.source] ?? "bailian-snapshot";
  return mergeOffers([
    ...documentRules,
    ...catalogToOffers(catalog.models, origin, catalog.fetchedAt?.slice(0, 10), documentRules)
  ]);
}
function zheOf(factor) {
  return Math.round(factor * 1e3) / 100;
}
function windowLabel(rules) {
  const zhe = [...new Set(rules.flatMap((rule) => rule.factor === void 0 ? [] : [zheOf(rule.factor)]))];
  if (!zhe.length) return rules[0]?.label ?? "Token Plan \u591C\u95F4\u6298\u6263";
  const lo = Math.min(...zhe);
  const hi = Math.max(...zhe);
  return lo === hi ? `Token Plan \u591C\u95F4${chineseDiscount(lo)}\u6298` : `Token Plan \u591C\u95F4\u6298\u6263 ${lo}\u2013${hi} \u6298`;
}
function buildWindows(offers, now) {
  const byWindow = /* @__PURE__ */ new Map();
  for (const r of offers) {
    if (r.kind !== "time-window" || !r.window) continue;
    const key = `${r.window.start}-${r.window.end}@${r.window.tz}`;
    let g = byWindow.get(key);
    if (!g) {
      g = { ...r.window, rules: [] };
      byWindow.set(key, g);
    }
    g.rules.push(r);
  }
  const out = [];
  for (const g of byWindow.values()) {
    const w = windowState(g, now);
    const models = [];
    for (const r of g.rules) {
      for (const m of r.models) {
        models.push({
          model: m,
          regular: fmtFactor2(r.baseFactor),
          effective: fmtFactor2(r.factor),
          badge: r.label,
          origins: r.origins,
          links: r.links
        });
      }
    }
    models.sort((a, b) => {
      const fa = parseFloat(a.effective ?? "1"), fb = parseFloat(b.effective ?? "1");
      if (fa !== fb) return fa - fb;
      return a.model.localeCompare(b.model);
    });
    const sourceDate = g.rules.reduce((latest, rule) => rule.snapshotDate && (!latest || rule.snapshotDate > latest) ? rule.snapshotDate : latest, void 0);
    const label = windowLabel(g.rules) + (sourceDate ? ` \xB7 \u6587\u6E90 ${sourceDate}` : "");
    out.push({
      id: windowId(g.start, g.end),
      label,
      start: g.start,
      end: g.end,
      tz: g.tz,
      activeNow: w.active,
      boundaryKind: w.boundaryKind,
      nextBoundaryAt: w.nextBoundaryAt,
      models
    });
  }
  out.sort((a, b) => Number(b.id.startsWith("offpeak")) - Number(a.id.startsWith("offpeak")) || a.start.localeCompare(b.start));
  return out;
}
function fmtFactor2(f) {
  if (f === void 0 || !Number.isFinite(f)) return void 0;
  let s = f.toFixed(2);
  s = s.replace(/0+$/, "").replace(/\.$/, ".0");
  return s + "x";
}
function buildDiscounts(offers) {
  const byModel = /* @__PURE__ */ new Map();
  for (const r of offers) {
    if (r.kind === "free-calls" || r.kind === "policy") continue;
    for (const m of r.models) {
      const arr = byModel.get(m) ?? [];
      arr.push(r);
      byModel.set(m, arr);
    }
  }
  const out = [];
  for (const [model, applies] of byModel) {
    const bestFactors = {};
    for (const r of applies) {
      if (r.factor === void 0) continue;
      const cur = bestFactors[r.unit];
      if (cur === void 0 || r.factor < cur) bestFactors[r.unit] = r.factor;
    }
    out.push({
      model,
      applies,
      ...Object.keys(bestFactors).length ? { bestFactors } : {}
    });
  }
  const lowest = (d) => {
    const vs = Object.values(d.bestFactors ?? {});
    return vs.length ? Math.min(...vs) : 1;
  };
  const seriesOrder = (n) => /^qwen/.test(n) ? 0 : /^(deepseek|glm|kimi|minimax)/.test(n) ? 1 : 2;
  out.sort((a, b) => {
    const fa = lowest(a), fb = lowest(b);
    if (fa !== fb) return fa - fb;
    const sd = seriesOrder(a.model) - seriesOrder(b.model);
    if (sd) return sd;
    return a.model.localeCompare(b.model);
  });
  return out;
}
function buildNotices(offers, now) {
  return offers.filter((r) => r.kind === "free-calls" || r.kind === "policy").map((r) => ({
    kind: r.kind,
    text: `${r.label}${r.note ? " \u2014 " + r.note : ""}`,
    source: r.origins[0] ?? "unknown",
    expired: r.expiry ? new Date(r.expiry).getTime() < now.getTime() : void 0
  }));
}
function buildStatus(catalog, now = /* @__PURE__ */ new Date(), quota, documentRules = []) {
  const offers = buildOffers(catalog, documentRules);
  const windows = buildWindows(offers, now);
  return {
    schemaVersion: 1,
    writtenBy: "@te-river/opencode-alibabatokenplan@0.2.0",
    // 0.2.0 无 server 进程：这只是 payload 身份标记
    updatedAt: now.toISOString(),
    staleAfterSec: STALE_AFTER_SEC,
    timezone: "Asia/Shanghai",
    creditsPerYuan: CREDITS_PER_YUAN,
    creditsRateNote: "\u636E\u767E\u70BC\u8BA1\u8D39\u793A\u4F8B\u6362\u7B97\uFF0C\u975E\u5B98\u65B9\u6C47\u7387",
    sources: {
      catalog: CATALOG_ORIGIN[catalog.source] ?? "bailian-snapshot",
      ...catalog.error ? { error: catalog.error } : {}
    },
    windows,
    offers,
    discounts: buildDiscounts(offers),
    quota: quota ?? { available: false, hint: "\u672A\u6388\u6743 \xB7 \u6253\u5F00 /tokenplan \u6388\u6743" },
    notices: buildNotices(offers, now)
  };
}
function stateDir() {
  return process.env.ATP_STATE_DIR || path3.join(os2.homedir(), ".cache", "opencode", "alibabatokenplan");
}

// src/core/status-model.ts
function buildDiscountSnapshot(now = /* @__PURE__ */ new Date(), document) {
  const st = buildStatus(
    { source: "snapshot", models: [], fetchedAt: BAILIAN_SNAPSHOT_AT },
    now,
    void 0,
    document?.offers ?? []
  );
  return {
    catalog: "bailian-snapshot",
    snapshotDate: document?.fetchedAt.slice(0, 10) ?? BAILIAN_SNAPSHOT_AT,
    windows: st.windows,
    offers: st.offers,
    discounts: st.discounts,
    notices: st.notices,
    modelOrder: document?.modelOrder ?? [],
    planCreditLimits: document?.planCreditLimits ?? {}
  };
}
function buildMergedStatus(quota, now = /* @__PURE__ */ new Date(), document, periods, series) {
  const status = {
    schemaVersion: 2,
    updatedAt: now.toISOString(),
    quota,
    discount: buildDiscountSnapshot(now, document)
  };
  if (periods) status.usagePeriods = periods;
  if (series) status.usageSeries = series;
  return status;
}

// src/core/quota-cache.ts
import * as fs3 from "node:fs";
import * as path4 from "node:path";
var QUOTA_CACHE_SCHEMA = 2;
var QUOTA_CACHE_CAP = 64 * 1024;
function quotaCachePath() {
  return path4.join(stateDir(), "quota-cache.json");
}
function projectQuota(s) {
  const addon = s.addon && "error" in s.addon ? { error: String(s.addon.error) } : s.addon ?? null;
  const qwenwork = s.qwenwork && "error" in s.qwenwork ? { error: String(s.qwenwork.error) } : s.qwenwork ?? null;
  return {
    ok: !!s.ok,
    source: s.source ?? null,
    fetchedAt: String(s.fetchedAt ?? ""),
    plan: s.plan ? {
      status: s.plan.status ?? null,
      specCode: s.plan.specCode ?? null,
      remainingDays: s.plan.remainingDays ?? null,
      endTime: s.plan.endTime ?? null,
      endAtMs: s.plan.endAtMs ?? null
    } : null,
    window: s.window ? {
      window: s.window.window,
      usedPercent: s.window.usedPercent,
      remainingPercent: s.window.remainingPercent,
      // 旧缓存没有这两个字段 → null：点数退回文档档位估算，不拿 0 冒充。
      usedCredits: s.window.usedCredits ?? null,
      totalCredits: s.window.totalCredits ?? null,
      resetTime: s.window.resetTime ?? null,
      resetAtMs: s.window.resetAtMs ?? null
    } : null,
    addon,
    qwenwork,
    error: s.error ? { kind: s.error.kind, message: String(s.error.message) } : null
  };
}
async function writeQuotaCache(snap) {
  try {
    const file = quotaCachePath();
    const dir = path4.dirname(file);
    await fs3.promises.mkdir(dir, { recursive: true });
    const payload = JSON.stringify({
      schemaVersion: QUOTA_CACHE_SCHEMA,
      writtenBy: "@te-river/opencode-alibabatokenplan/tui@0.2.0",
      fetchedAt: snap.fetchedAt,
      quota: projectQuota(snap)
    });
    if (Buffer.byteLength(payload, "utf8") > QUOTA_CACHE_CAP) return false;
    const tmpFile = `${file}.tmp`;
    await fs3.promises.writeFile(tmpFile, payload);
    await fs3.promises.rename(tmpFile, file);
    return true;
  } catch {
    return false;
  }
}
async function readQuotaCache() {
  let parsed;
  try {
    parsed = JSON.parse(await fs3.promises.readFile(quotaCachePath(), "utf8"));
  } catch {
    return null;
  }
  if (!parsed || parsed.schemaVersion !== QUOTA_CACHE_SCHEMA || !parsed.quota || typeof parsed.quota !== "object") return null;
  return { ...projectQuota(parsed.quota), source: "cache" };
}

// src/core/usage-series.ts
var DAY_MS = 24 * 60 * 60 * 1e3;
var DAY_SECONDS = 86400;
var HOUR_SECONDS = 3600;
var WEEK_DAYS = 7;
var FIVE_HOUR_POINTS = 5;
var SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1e3;
function shanghaiParts(ms) {
  const shifted = new Date(ms + SHANGHAI_OFFSET_MS);
  return {
    y: shifted.getUTCFullYear(),
    m: shifted.getUTCMonth(),
    d: shifted.getUTCDate(),
    h: shifted.getUTCHours(),
    mi: shifted.getUTCMinutes(),
    s: shifted.getUTCSeconds()
  };
}
function shiftMonth(ms, delta) {
  const p = shanghaiParts(ms);
  const firstOfTarget = new Date(Date.UTC(p.y, p.m + delta, 1, p.h, p.mi, p.s));
  const year = firstOfTarget.getUTCFullYear();
  const month = firstOfTarget.getUTCMonth();
  const daysInTarget = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return Date.UTC(year, month, Math.min(p.d, daysInTarget), p.h, p.mi, p.s) - SHANGHAI_OFFSET_MS;
}
function monthStartOf(resetAtMs) {
  if (typeof resetAtMs !== "number" || !Number.isFinite(resetAtMs)) return null;
  return shiftMonth(resetAtMs, -1);
}
function originSeries(raw) {
  let node = raw;
  for (let depth = 0; depth < 3 && node && typeof node === "object"; depth += 1) {
    const current = node;
    if (Array.isArray(current.originData)) return current.originData;
    node = current.data;
  }
  return null;
}
function totalTokenPoints(series) {
  for (const entry of series) {
    const item = entry;
    if (item?.labels?.usage_type !== "total_tokens" || !Array.isArray(item.points)) continue;
    return item.points.filter((point) => {
      const p = point;
      return typeof p?.value === "number" && Number.isFinite(p.value) && typeof p?.timestamp === "number" && Number.isFinite(p.timestamp);
    }).map((point) => ({ at: point.timestamp, value: point.value })).sort((a, b) => a.at - b.at);
  }
  return null;
}
var sum = (points) => points.reduce((total, point) => total + point.value, 0);
async function fetchPoints(request, dto, signal) {
  try {
    const payload = await request(API.modelMonitor, { reqDTO: dto }, signal);
    const series = originSeries(unwrap(payload));
    return series ? totalTokenPoints(series) : null;
  } catch {
    return null;
  }
}
var monitorDto = (startTime, endTime, step) => ({
  productMode: "TokenPlanPersonal",
  startTime,
  endTime,
  step,
  metricFilters: [{ aggMethod: "sum", metricName: "model_usage" }]
});
async function fetchUsageSeries(opts = {}) {
  const now = opts.now ?? Date.now();
  const signal = opts.signal ?? new AbortController().signal;
  const request = opts.requestImpl ?? consoleRequest;
  const monthStart = monthStartOf(opts.resetAtMs);
  const hasMonth = monthStart !== null && monthStart < now;
  const [dailyRes, hourlyRes] = await Promise.allSettled([
    fetchPoints(request, monitorDto(hasMonth ? monthStart : now - WEEK_DAYS * DAY_MS, now, DAY_SECONDS), signal),
    fetchPoints(request, monitorDto(now - WEEK_DAYS * DAY_MS, now, HOUR_SECONDS), signal)
  ]);
  const daily = dailyRes.status === "fulfilled" ? dailyRes.value : null;
  let tokens7d;
  let tokensMonth;
  if (daily && daily.length > 0) {
    tokens7d = sum(daily.slice(-WEEK_DAYS));
    if (hasMonth && daily.length >= 2) tokensMonth = sum(daily);
  } else if (hasMonth) {
    const fallback = await fetchPoints(request, monitorDto(now - WEEK_DAYS * DAY_MS, now, DAY_SECONDS), signal);
    if (fallback && fallback.length > 0) tokens7d = sum(fallback.slice(-WEEK_DAYS));
  }
  const hourly = hourlyRes.status === "fulfilled" ? hourlyRes.value : null;
  const tokens5h = hourly && hourly.length > 0 ? sum(hourly.slice(-FIVE_HOUR_POINTS)) : void 0;
  if (tokensMonth === void 0 && tokens7d === void 0 && tokens5h === void 0) return null;
  const result = { fetchedAt: now, source: "server" };
  if (tokensMonth !== void 0) result.tokensMonth = tokensMonth;
  if (tokens7d !== void 0) result.tokens7d = tokens7d;
  if (tokens5h !== void 0) result.tokens5h = tokens5h;
  return result;
}

// src/core/usage-history.ts
import * as fs4 from "node:fs";
import * as path5 from "node:path";
var SCHEMA_VERSION = 1;
var KEEP_MS = 8 * 24 * 60 * 60 * 1e3;
var MAX_SAMPLES = 2e3;
function usageHistoryPath() {
  return path5.join(stateRoot(), "usage-history.json");
}
function isSample(value) {
  if (!value || typeof value !== "object") return false;
  const s = value;
  return typeof s.at === "number" && Number.isFinite(s.at) && typeof s.usedPercent === "number" && Number.isFinite(s.usedPercent) && typeof s.remainingPercent === "number" && Number.isFinite(s.remainingPercent);
}
function readUsageHistory() {
  try {
    const parsed = JSON.parse(fs4.readFileSync(usageHistoryPath(), "utf8"));
    if (!parsed || parsed.schemaVersion !== SCHEMA_VERSION || !Array.isArray(parsed.samples)) return [];
    return parsed.samples.filter(isSample).map((s) => ({ at: s.at, usedPercent: s.usedPercent, remainingPercent: s.remainingPercent })).sort((a, b) => a.at - b.at);
  } catch {
    return [];
  }
}
function recordUsageSample(sample) {
  const entry = { at: sample.at, usedPercent: sample.usedPercent, remainingPercent: sample.remainingPercent };
  if (!isSample(entry)) return;
  try {
    const cutoff = entry.at - KEEP_MS;
    const samples = readUsageHistory().filter((s) => s.at >= cutoff && s.at !== entry.at).concat(entry).sort((a, b) => a.at - b.at).slice(-MAX_SAMPLES);
    const file = usageHistoryPath();
    fs4.mkdirSync(path5.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs4.writeFileSync(tmp, JSON.stringify({ schemaVersion: SCHEMA_VERSION, samples }));
    fs4.renameSync(tmp, file);
  } catch {
  }
}
function alignToGeneration(history, sample) {
  return history.filter((s) => s.at !== sample.at && s.at <= sample.at).concat(sample);
}
function generationSample(snapshot, now) {
  const window = snapshot.ok ? snapshot.window : null;
  if (!window || !Number.isFinite(window.usedPercent)) return null;
  const at = Date.parse(snapshot.fetchedAt);
  return { at: Number.isFinite(at) ? at : now.getTime(), usedPercent: window.usedPercent, remainingPercent: window.remainingPercent };
}
function periodUsage(history, nowMs, windowMs) {
  const windowStart = nowMs - windowMs;
  const inWindow = history.filter((s) => s.at >= windowStart && s.at <= nowMs);
  if (inWindow.length === 0) return { usedPercent: 0, since: null, samples: 0, startUsedPercent: null };
  let latest = inWindow[0];
  let earliestInWindow = inWindow[0];
  for (const s of inWindow) {
    if (s.at >= latest.at) latest = s;
    if (s.at < earliestInWindow.at) earliestInWindow = s;
  }
  let baseline = null;
  for (const s of history) {
    if (s.at <= windowStart && (baseline === null || s.at >= baseline.at)) baseline = s;
  }
  if (baseline === null) baseline = earliestInWindow;
  const delta = Math.round(Math.max(0, latest.usedPercent - baseline.usedPercent) * 1e4) / 1e4;
  return { usedPercent: delta, since: baseline.at, samples: inWindow.length, startUsedPercent: baseline.usedPercent };
}

// src/server/status.ts
var STATUS_CACHE_MS = 5e3;
var REFRESH_TIMEOUT_MS = 6e4;
var WEEK_MS = 7 * 24 * 60 * 60 * 1e3;
var FIVE_HOUR_MS = 5 * 60 * 60 * 1e3;
var cache = null;
var inFlight = null;
var defaultNow = () => /* @__PURE__ */ new Date();
function invalidateQuotaPanel() {
  cache = null;
}
function getQuotaPanel(force = false, deps = {}) {
  const now = (deps.now ?? defaultNow)().getTime();
  if (!force && cache && now - cache.at < STATUS_CACHE_MS) return Promise.resolve(cache.data);
  if (inFlight) return inFlight;
  const pending = refreshPanel(deps).catch(() => fallbackPanel()).then((data) => {
    cache = { at: now, data };
    return data;
  }).finally(() => {
    inFlight = null;
  });
  inFlight = pending;
  return pending;
}
async function refreshPanel(deps) {
  const now = (deps.now ?? defaultNow)();
  const credentialState = await (deps.credential ?? (() => probeCredential().catch(() => "none")))();
  const signal = AbortSignal.timeout(REFRESH_TIMEOUT_MS);
  const [quotaResult, documentResult] = await Promise.allSettled([
    deps.quota ? deps.quota(signal) : fetchQuota({ signal, deps: { credentialState: async () => credentialState } }),
    deps.document ? deps.document(signal) : fetchPersonalPlanOffers({ signal })
  ]);
  let snapshot = quotaResult.status === "fulfilled" ? quotaResult.value : failedSnapshot(now);
  let fromCache = false;
  if (!snapshot.ok) {
    const cached2 = await readQuotaCache();
    if (cached2) {
      snapshot = cached2;
      fromCache = true;
    }
  }
  const generation = generationSample(snapshot, now);
  if (generation && !fromCache) recordUsageSample(generation);
  const resetAtMs = snapshot.window?.resetAtMs ?? null;
  const series = credentialState !== "authorized" ? null : deps.series ? await deps.series(resetAtMs) : await fetchUsageSeries({ signal, resetAtMs });
  const history = snapshot.ok && snapshot.window ? readUsageHistory() : [];
  const aligned = generation ? alignToGeneration(history, generation) : history;
  const stamp = generation?.at ?? now.getTime();
  const periods = snapshot.ok && snapshot.window ? {
    week: periodUsage(aligned, stamp, WEEK_MS),
    fiveHour: periodUsage(aligned, stamp, FIVE_HOUR_MS)
  } : void 0;
  const merged = buildMergedStatus(
    snapshot,
    now,
    documentResult.status === "fulfilled" ? documentResult.value : void 0,
    periods,
    series
  );
  if (snapshot.ok && !fromCache) void writeQuotaCache(snapshot);
  const auth = {
    state: credentialState,
    source: credentialSource(),
    storage: credentialStorage(),
    recovery: credentialRecoveryInfo()
    // 本模块没试过自愈时就是 {null,null}
  };
  return toPanelData(merged, auth, fromCache);
}
function toPanelData(merged, auth, fromCache) {
  const monthWindow = merged.quota.ok ? merged.quota.window : null;
  const monthUsed = monthWindow && Number.isFinite(monthWindow.usedPercent) ? monthWindow.usedPercent : null;
  const usage = {
    ...merged.usageSeries?.tokensMonth !== void 0 ? { monthTokens: merged.usageSeries.tokensMonth } : {},
    ...merged.usageSeries?.tokens7d !== void 0 ? { weekTokens: merged.usageSeries.tokens7d } : {},
    ...merged.usageSeries?.tokens5h !== void 0 ? { fiveHourTokens: merged.usageSeries.tokens5h } : {},
    // 月额度已消耗 = 本轮快照的 usedPercent，与「剩余」同源；不再是另一代的数据。
    ...monthUsed !== null ? { monthConsumedPercent: monthUsed } : {},
    ...merged.usagePeriods ? {
      weekUsedPercent: merged.usagePeriods.week.usedPercent,
      fiveHourUsedPercent: merged.usagePeriods.fiveHour.usedPercent,
      // 基线 = 窗口起点前最近那条本地样本（无起点前样本才退化为窗口内最早），不是「当前月度剩余」
      // 掉授权/离线跨过窗口起点也不重置基线；断档长于窗口时会把断档期用量计入（会高估，属已知近似）
      weekStartUsedPercent: merged.usagePeriods.week.startUsedPercent,
      fiveHourStartUsedPercent: merged.usagePeriods.fiveHour.startUsedPercent
    } : {},
    resetTime: merged.quota.window?.resetTime ?? null,
    resetAtMs: merged.quota.window?.resetAtMs ?? null
  };
  const windowModels = /* @__PURE__ */ new Map();
  for (const window of merged.discount.windows) {
    for (const model of window.models) {
      const key = `${window.start}\0${window.end}\0${window.tz}\0${model.model}`;
      const list = windowModels.get(key);
      if (list) list.push(model);
      else windowModels.set(key, [model]);
    }
  }
  const priceFields = (rule, model) => {
    if (!rule.window) return {};
    const candidates = windowModels.get(
      `${rule.window.start}\0${rule.window.end}\0${rule.window.tz}\0${model}`
    );
    if (!candidates || candidates.length === 0) return {};
    const expected = fmtFactor(rule.factor);
    const matched = expected !== void 0 && candidates.find((entry) => entry.effective === expected) || candidates[0];
    return {
      ...matched.effective ? { effective: matched.effective } : {},
      ...matched.regular ? { regular: matched.regular } : {}
    };
  };
  const offers = sortByOfficialOrder(
    merged.discount.offers.filter((rule) => rule.factor !== void 0).flatMap(
      (rule) => rule.models.map((model) => ({
        model,
        label: rule.label,
        ...rule.factor !== void 0 ? { factor: rule.factor } : {},
        ...rule.baseFactor !== void 0 ? { baseFactor: rule.baseFactor } : {},
        ...rule.window ? { window: rule.window } : {},
        ...priceFields(rule, model),
        ...rule.note ? { note: rule.note } : {},
        links: rule.links
      }))
    ),
    merged.discount.modelOrder
  );
  const docTotal = planTotalCredits(merged.discount.planCreditLimits, merged.quota.plan?.specCode);
  const credits = computeCredits(monthWindow, docTotal);
  const periods = merged.usagePeriods;
  const weekConsumedCredits = periods ? periodCredits(periods.week.usedPercent, credits.total, periods.week.samples) : null;
  const fiveHourConsumedCredits = periods ? periodCredits(periods.fiveHour.usedPercent, credits.total, periods.fiveHour.samples) : null;
  const notices = merged.discount.notices.map((notice) => ({ kind: notice.kind, text: notice.text }));
  if (fromCache) notices.push({ kind: "cache", text: "\u5B9E\u65F6\u989D\u5EA6\u83B7\u53D6\u5931\u8D25 \xB7 \u663E\u793A\u6700\u8FD1\u4E00\u6B21\u7F13\u5B58\u5FEB\u7167" });
  if (monthUsed !== null && credits.total === null) notices.push({ kind: "credits", text: "\u672A\u80FD\u786E\u5B9A\u5957\u9910\u603B\u70B9\u6570 \xB7 \u4EC5\u663E\u793A\u767E\u5206\u6BD4" });
  return {
    version: "0.4.4",
    // 时间戳跟着数据走：实时取数 = 本轮 snapshot.fetchedAt；缓存回放 = 缓存里那条的抓取时刻（绝非标成「刚刚」）
    fetchedAt: merged.quota.fetchedAt || merged.updatedAt,
    fromCache,
    auth,
    quota: merged.quota,
    usage,
    offers,
    credits,
    monthCreditsExact: credits.exact,
    weekConsumedCredits,
    fiveHourConsumedCredits,
    // 本机观测标记：周期点数与周期百分比同源（本地采样差值），GUI 据此写「本机」提示
    periodSource: weekConsumedCredits !== null || fiveHourConsumedCredits !== null ? "local" : null,
    notices
  };
}
function failedSnapshot(now) {
  return {
    ok: false,
    source: null,
    fetchedAt: now.toISOString(),
    plan: null,
    window: null,
    addon: null,
    qwenwork: null,
    error: { kind: "unknown", message: "\u989D\u5EA6\u8BF7\u6C42\u5931\u8D25 \xB7 \u8BF7\u7A0D\u540E\u91CD\u8BD5" }
  };
}
function fallbackPanel() {
  const quota = failedSnapshot(/* @__PURE__ */ new Date());
  return {
    version: "0.4.4",
    fetchedAt: quota.fetchedAt,
    fromCache: false,
    auth: { state: "none", source: null, storage: "none", recovery: { attemptedAt: null, ok: null } },
    quota,
    usage: { resetTime: null, resetAtMs: null },
    offers: [],
    credits: { total: null, used: null, remaining: null, exact: false, usedCredits: null, totalCredits: null },
    monthCreditsExact: false,
    weekConsumedCredits: null,
    fiveHourConsumedCredits: null,
    periodSource: null,
    notices: [{ kind: "error", text: "\u989D\u5EA6\u72B6\u6001\u6784\u5EFA\u5931\u8D25 \xB7 \u8BF7\u7A0D\u540E\u91CD\u8BD5" }]
  };
}

// src/server/rpc.ts
var LOGIN_WINDOW_SECONDS = 180;
var loginController = null;
var loginGeneration = 0;
var loginState = { active: false, done: false };
function createQuotaHandlers() {
  const handlers = {
    status: async (input = {}) => getQuotaPanel(input.force === true),
    detect: async () => detect2(),
    loginStart: async (input) => startLogin(input.adapter),
    loginState: async () => ({ ...loginState }),
    loginCancel: async () => cancelLogin(),
    submitCookie: async (input, context) => submitCookie(input.cookie, context.signal),
    forget: async () => forgetAll()
  };
  return handlers;
}
function disposeQuotaServer() {
  loginGeneration += 1;
  loginController?.abort();
  loginController = null;
  loginState = { active: false, done: false };
  invalidateQuotaPanel();
}
async function detect2() {
  try {
    const found = await detectCredentialAdapters();
    return {
      browsers: found.browsers.map((browser) => ({ id: browser.id, label: browser.label, family: browser.family })),
      adapters: found.adapters,
      preferred: found.preferred
    };
  } catch {
    return { browsers: [], adapters: [], preferred: null };
  }
}
function startLogin(adapter) {
  if (loginController) return { ok: false, message: "\u6388\u6743\u5DF2\u5728\u8FDB\u884C\u4E2D" };
  const controller = new AbortController();
  const generation = ++loginGeneration;
  loginController = controller;
  loginState = { active: true, done: false, phase: "launching", secondsLeft: LOGIN_WINDOW_SECONDS };
  void login({
    signal: controller.signal,
    adapters: [adapter],
    onProgress: (progress) => {
      if (generation !== loginGeneration) return;
      loginState = {
        active: true,
        done: false,
        phase: progress.phase,
        secondsLeft: progress.secondsLeft
      };
    }
  }).then((result) => {
    if (generation !== loginGeneration) return;
    finishLogin(result);
  }).catch(() => {
    if (generation !== loginGeneration) return;
    loginState = { active: false, done: true, ok: false, message: "\u767B\u5F55\u6D41\u7A0B\u5F02\u5E38\u4E2D\u6B62 \xB7 \u8BF7\u91CD\u8BD5" };
  }).finally(() => {
    if (generation === loginGeneration) loginController = null;
  });
  return { ok: true };
}
function finishLogin(result) {
  loginState = result.ok ? { active: false, done: true, ok: true, ...result.storage ? { storage: result.storage } : {} } : { active: false, done: true, ok: false, message: result.message };
  invalidateQuotaPanel();
}
function cancelLogin() {
  if (!loginController) return { ok: true };
  loginGeneration += 1;
  loginController.abort();
  loginController = null;
  loginState = { active: false, done: true, ok: false, message: "\u5DF2\u53D6\u6D88\u6388\u6743" };
  return { ok: true };
}
async function submitCookie(cookie, signal) {
  try {
    const result = await submitManualCookie(cookie, signal);
    invalidateQuotaPanel();
    if (result.ok) {
      loginState = { active: false, done: true, ok: true, ...result.storage ? { storage: result.storage } : {} };
    }
    return result;
  } catch {
    return { ok: false, kind: "unknown", message: "Cookie \u63D0\u4EA4\u5931\u8D25 \xB7 \u8BF7\u91CD\u8BD5" };
  }
}
async function forgetAll() {
  loginGeneration += 1;
  loginController?.abort();
  loginController = null;
  loginState = { active: false, done: false };
  try {
    await forgetCredential();
    invalidateQuotaPanel();
    return { ok: true };
  } catch {
    return { ok: false, message: "\u6E05\u9664\u51ED\u8BC1\u5931\u8D25 \xB7 \u8BF7\u91CD\u8BD5" };
  }
}

// src/server/index.ts
var KEEPALIVE_FIRST_MS = 6e4;
var KEEPALIVE_CHECK_MS = 10 * 6e4;
var index_default = Plugin.define({
  id: PLUGIN_ID,
  async setup(context) {
    const registration = await context.rpc.register(QuotaRpc, createQuotaHandlers());
    let checkTimer = null;
    const firstTimer = setTimeout(() => {
      void maybeKeepalive().catch(() => {
      });
      checkTimer = setInterval(() => {
        void maybeKeepalive().catch(() => {
        });
      }, KEEPALIVE_CHECK_MS);
      checkTimer.unref?.();
    }, KEEPALIVE_FIRST_MS);
    firstTimer.unref?.();
    return async () => {
      clearTimeout(firstTimer);
      if (checkTimer) clearInterval(checkTimer);
      cancelKeepalive();
      disposeQuotaServer();
      await registration.dispose();
    };
  }
});
export {
  index_default as default
};
