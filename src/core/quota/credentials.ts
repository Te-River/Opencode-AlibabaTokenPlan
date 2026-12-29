// 凭证模块 —— 全库唯一持有秘密材料的地方（r3 Δ1，r4 Δ1 合并 7 个文件）。
// 硬规则：Cookie / access_token 只在本文件的内存变量里存活；不出现在返回值、错误串、日志、缓存、
// 状态文件、toast 里（出界消息一律过 redact()）。落盘仅 credential.json，且内容只有 DPAPI 密文。

import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { classifyError, GatewayError, unwrap } from "./decode";
import { API, COMMODITY, anonymousIdFromCookie, baseHeaders, buildGatewayUrl, buildRequestBody } from "./request";
import { redact } from "./redact";
import {
  closeChromium,
  chromiumUserAgent,
  detect,
  launchChromium,
  legacyStateRoot,
  ownProfilesRoot,
  primeChromiumPage,
  readChromiumCookies,
  readFirefoxCookies,
  sleepOrAbort,
  blConfigPath,
  stateRoot,
  type ChromiumHandle,
} from "./browsers";
import type { DefaultBrowserResolver } from "./default-browser";
import type { AdapterId, BrowserCandidate, QuotaError, QuotaErrorKind, QuotaSource } from "./types";

/** ua = 授权那台浏览器的真实 UA（只在 CDP 路径拿得到）；它与 Cookie 必须成对使用，见 request.baseHeaders。 */
export type Cred =
  | { kind: "cookie"; jar: string; source: QuotaSource; ua?: string }
  | { kind: "bearer"; token: string; source: QuotaSource };

export type CredentialState = "authorized" | "awaiting-login" | "manual-needed" | "expired" | "none";
/** storage：本次授权是否真的落盘（dpapi=重启可恢复；session=只在内存，重启即丢）。 */
export type LoginResult = { ok: true; storage?: "dpapi" | "session" } | { ok: false; kind: QuotaErrorKind; message: string };
/** 落盘可用性（可观测状态，不含任何秘密）：none=尚无落盘凭证。 */
export type CredentialStorage = "dpapi" | "session" | "none";

const TARGET_WINDOW_MS = 180_000; // Δ2-8：等待用户在浏览器里登录的上限
const HTTP_TIMEOUT_MS = 30_000; // R2 B9
const PROBE_TIMEOUT_MS = 8_000; // 单次探针上限：慢网关不得把 2s 轮询拖到 30s
const COOKIE_POLL_MS = 2000;

let cred: Cred | null = null;
let state: CredentialState = "none";
let storage: CredentialStorage = "none";

// expired 自愈节流：一次失败后 30 分钟内不再起浏览器/PowerShell（落盘 recovery.json，跨插件重载/重启生效）；
// 单次恢复流程总超时 60s（覆盖冷启动 + 页面导航 + 多轮 cookie 轮询）。
const RECOVERY_COOLDOWN_MS = 30 * 60 * 1000;
const RECOVERY_TIMEOUT_MS = 60_000;
let lastRecoveryAttempt: number | null = null;
let lastRecoveryOk: boolean | null = null;
let recoveryStateRoot = "";

// 静默保活：每 12h 用无头/离屏自有 profile 访问一次控制台，刷新服务端会话（Aliyun 会话 cookie 约 48h 硬过期）。
export const KEEPALIVE_INTERVAL_MS = 12 * 60 * 60 * 1000;
const KEEPALIVE_WAIT_MS = 18_000;
const KEEPALIVE_TIMEOUT_MS = 60_000;
let keepaliveLastAttempt: number | null = null;
let keepaliveLastOk: boolean | null = null;
let keepaliveStateRoot = "";
let keepaliveAbort: AbortController | null = null;

// 授权类操作互斥锁（login / recoverFromBrowser / runKeepalive）：静默保活遇忙跳过，绝不并发起浏览器。
let authBusy = 0;
let authEpoch = 0;
let keepaliveDone: Promise<void> | null = null;
export function isAuthBusy(): boolean {
  return authBusy > 0;
}
/** 取消在跑的静默保活并返回其收尾 Promise；推进 epoch，使旧保活结果不能再回写 cred / persist。 */
export function cancelKeepalive(): Promise<void> {
  authEpoch += 1;
  if (keepaliveAbort) {
    keepaliveAbort.abort();
    keepaliveAbort = null;
  }
  return keepaliveDone ?? Promise.resolve();
}

const fail = (kind: QuotaErrorKind, message: string): LoginResult => ({ ok: false, kind, message: redact(message).slice(0, 120) });

// ───────────────────────── 落盘（Δ5 / r5 Δ1） ─────────────────────────

/** 插件自有状态根（宿主命名空间之外，见 browsers.stateRoot）；ATP_STATE_ROOT 仅测试/隔离用。 */
function credentialRoot(): string {
  return stateRoot();
}

function credentialFilePath(): string {
  return path.join(credentialRoot(), "credential.json");
}

/** 迁移失败时仍可读的旧位置（宿主命名空间，只读）。 */
function legacyCredentialFilePath(): string {
  return path.join(legacyStateRoot(), "credential.json");
}

/** 自愈节流元数据（attemptedAt/ok，不含任何凭证）：跨插件重载/重启保留冷却。 */
function recoveryFilePath(): string {
  return path.join(credentialRoot(), "recovery.json");
}

/** 静默保活元数据（lastAttemptAt/lastOk，不含任何凭证）：独立于 recovery.json，跨重启保留节流。 */
function keepaliveFilePath(): string {
  return path.join(credentialRoot(), "keepalive.json");
}

function loadKeepaliveState(): void {
  const root = credentialRoot();
  if (root !== keepaliveStateRoot) {
    keepaliveStateRoot = root;
    keepaliveLastAttempt = null;
    keepaliveLastOk = null;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(keepaliveFilePath(), "utf8")) as any;
    if (typeof raw?.lastAttemptAt === "number" && Number.isFinite(raw.lastAttemptAt)) {
      keepaliveLastAttempt = raw.lastAttemptAt;
      keepaliveLastOk = raw.lastOk === true ? true : raw.lastOk === false ? false : null;
    }
  } catch {
    /* 缺文件/损坏：沿用当前内存值（首次即 null） */
  }
}

function saveKeepaliveState(lastAttemptAt: number | null, lastOk: boolean | null): void {
  keepaliveLastAttempt = lastAttemptAt;
  keepaliveLastOk = lastOk;
  const file = keepaliveFilePath();
  try {
    if (lastAttemptAt === null && lastOk === null) {
      fs.rmSync(file, { force: true });
      return;
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ lastAttemptAt, lastOk }));
  } catch {
    /* 元数据写失败不影响内存判定 */
  }
}

/** 上次静默保活的可观测信息（不含任何秘密，跨重启读 keepalive.json）；仅观测/测试用，不进 RPC DTO。 */
export function keepaliveInfo(): { lastAttemptAt: number | null; lastOk: boolean | null } {
  loadKeepaliveState();
  return { lastAttemptAt: keepaliveLastAttempt, lastOk: keepaliveLastOk };
}

function loadRecoveryState(): void {
  const root = credentialRoot();
  if (root !== recoveryStateRoot) {
    recoveryStateRoot = root;
    lastRecoveryAttempt = null;
    lastRecoveryOk = null;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(recoveryFilePath(), "utf8")) as any;
    if (typeof raw?.attemptedAt === "number" && Number.isFinite(raw.attemptedAt)) {
      lastRecoveryAttempt = raw.attemptedAt;
      lastRecoveryOk = raw.ok === true ? true : raw.ok === false ? false : null;
    }
  } catch {
    /* 缺文件/损坏：沿用当前内存值（首次即 null） */
  }
}

function saveRecoveryState(attemptedAt: number | null, ok: boolean | null): void {
  lastRecoveryAttempt = attemptedAt;
  lastRecoveryOk = ok;
  const file = recoveryFilePath();
  try {
    if (attemptedAt === null && ok === null) {
      fs.rmSync(file, { force: true });
      return;
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ attemptedAt, ok }));
  } catch {
    /* 状态文件写失败不影响内存判定 */
  }
}

const PS_PROTECT =
  "Add-Type -AssemblyName System.Security; " +
  "[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($env:ATP_SECRET),$null,'CurrentUser'))";
const PS_UNPROTECT =
  "Add-Type -AssemblyName System.Security; " +
  "[Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($env:ATP_SECRET),$null,'CurrentUser'))";

/** PowerShell 绝对路径：不依赖 PATH（宿主环境的 PATH 不可信）；不存在才退回裸名。 */
function powershellExe(): string {
  const root = process.env.SystemRoot ?? process.env.windir;
  const abs = root ? path.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe") : "";
  return abs && fs.existsSync(abs) ? abs : "powershell.exe";
}

/** 秘密只走环境变量（不进 argv）；spawn 失败/超时/空输出 → null（回退内存态，不落盘）。 */
function runPowerShell(script: string, secret: string): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawn(powershellExe(), ["-NoProfile", "-NonInteractive", "-Command", script], {
      env: { ...process.env, ATP_SECRET: secret },
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    let out = "";
    const timer = setTimeout(() => {
      child.kill();
      resolve(null);
    }, 8000);
    child.stdout?.on("data", (d) => (out += String(d)));
    child.once("error", () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      const text = out.trim();
      resolve(code === 0 && text ? text : null);
    });
  });
}

/** 落盘：Windows DPAPI(CurrentUser) 可用 → 写密文；否则只在内存（重启需重新授权）。结果记录到 storage。 */
async function persist(): Promise<"dpapi" | "session"> {
  // 每次真正建立授权（含自愈成功）都清掉自愈节流与失败标记（含 recovery.json）：下次掉线可以立刻再自愈一次
  saveRecoveryState(null, null);
  if (!cred || process.platform !== "win32") {
    storage = "session";
    return storage;
  }
  const blob = await runPowerShell(PS_PROTECT, JSON.stringify({ v: 1, ...cred }));
  if (!blob) {
    storage = "session"; // spawn 失败/超时/空输出：本次授权重启即丢，但状态可查
    return storage;
  }
  try {
    const file = credentialFilePath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, prot: "dpapi", savedAt: new Date().toISOString(), data: blob }));
    storage = "dpapi";
    return storage;
  } catch {
    storage = "session";
    return storage;
  }
}

/** 可观测的落盘可用性：绝不包含密文/明文/凭据。 */
export function credentialStorage(): CredentialStorage {
  return storage;
}

async function restoreFromDisk(): Promise<Cred | null> {
  if (process.platform !== "win32") return null;
  let blob: string | null = null;
  for (const file of [credentialFilePath(), legacyCredentialFilePath()]) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8")) as any;
      if (raw?.schemaVersion !== 1 || raw?.prot !== "dpapi" || typeof raw?.data !== "string") continue;
      blob = raw.data;
      break;
    } catch {
      /* 该位置缺失/损坏：试下一个位置 */
    }
  }
  if (!blob) return null;
  const plain = await runPowerShell(PS_UNPROTECT, blob);
  if (!plain) return null;
  try {
    const parsed = JSON.parse(plain) as any;
    if (parsed?.kind === "cookie" && typeof parsed.jar === "string" && parsed.jar) {
      storage = "dpapi";
      return { kind: "cookie", jar: parsed.jar, source: parsed.source ?? "browser-session", ...(typeof parsed.ua === "string" && parsed.ua ? { ua: parsed.ua } : {}) };
    }
    if (parsed?.kind === "bearer" && typeof parsed.token === "string" && parsed.token) {
      storage = "dpapi";
      return { kind: "bearer", token: parsed.token, source: "bl" };
    }
  } catch {
    return null; // 密文损坏：当作未授权
  }
  return null;
}

/** bl 旁路（R2 A3）：只读 ~/.bailian/config.json 的 access_token，走 Bearer → /cli/api.json。 */
function readBlToken(): Cred | null {
  try {
    const cfg = JSON.parse(fs.readFileSync(blConfigPath(), "utf8")) as any;
    const token = cfg?.console?.access_token ?? cfg?.access_token ?? cfg?.tokens?.console?.access_token;
    return typeof token === "string" && token ? { kind: "bearer", token, source: "bl" } : null;
  } catch {
    return null;
  }
}

// ───────────────────────── 请求通道（r3 Δ3，Cookie/Bearer 对上层透明） ─────────────────────────

function linkAbort(signal: AbortSignal, ms: number): { signal: AbortSignal; done: () => void } {
  const ctrl = new AbortController();
  // 超时必须带 TimeoutError 名：classifyError 靠它把超时归到 network（端口契约），不是 unknown
  const timer = setTimeout(() => ctrl.abort(new DOMException("timeout", "TimeoutError")), ms);
  const onAbort = () => ctrl.abort(signal.reason);
  if (signal.aborted) ctrl.abort(signal.reason);
  else signal.addEventListener("abort", onAbort, { once: true });
  return {
    signal: ctrl.signal,
    done: () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    },
  };
}

/** 控制台部分接口要求 sec_token（py:114-116）；缺失时整个字段不带。环境读取只发生在本模块。 */
function secToken(): string | undefined {
  const v = process.env.ALIYUN_SEC_TOKEN?.trim();
  return v ? v : undefined;
}

async function postWith(c: Cred, api: string, data: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
  // UA / 客户端提示与 Cookie 来源保持一致；X-Anonymous-Id 只用 jar 里真实的 cna。
  const headers = baseHeaders(c.kind === "cookie" ? c.ua : undefined);
  if (c.kind === "bearer") headers.Authorization = `Bearer ${c.token}`;
  else headers.Cookie = c.jar;
  const link = linkAbort(signal, HTTP_TIMEOUT_MS);
  try {
    const res = await fetch(buildGatewayUrl(api, c.kind === "bearer" ? "cli" : "data"), {
      method: "POST",
      headers,
      body: buildRequestBody(api, data, secToken(), c.kind === "cookie" ? anonymousIdFromCookie(c.jar) : null),
      signal: link.signal,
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

/** 探针：subscription API 通过即"已登录"（Δ2-6，不猜 cookie 名字）。 */
async function probeWith(c: Cred, signal: AbortSignal): Promise<LoginResult> {
  try {
    unwrap(await postWith(c, API.subscription, { queryInstanceInfoRequest: { commodityCode: COMMODITY.solo } }, signal));
    return { ok: true };
  } catch (e) {
    const err: QuotaError = classifyError(e);
    return { ok: false, kind: err.kind, message: err.message };
  }
}

/** 有界探针：单次最多等 PROBE_TIMEOUT_MS（超时归类为 network），失败后调用方继续轮询。 */
async function probeTimed(c: Cred, signal: AbortSignal): Promise<LoginResult> {
  const linked = linkAbort(signal, PROBE_TIMEOUT_MS);
  try {
    return await probeWith(c, linked.signal);
  } finally {
    linked.done();
  }
}

/** 401 后：内存态已 expired，落盘凭证不再声称可用（文件只在 forgetCredential 里删，见 r5 Δ1-3）。 */
function invalidatePersisted(): void {
  storage = "none";
}

/** 单测注入（生产不传）：网络通道、读盘、清盘都可替换，测试不碰真实用户目录。 */
export interface CredentialDeps {
  request?: (api: string, data: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>;
  restore?: () => Promise<Cred | null>;
  invalidate?: () => void;
  /** expired 自愈例程（默认 recoverFromBrowser）：单测注入假实现，绝不在测试里启动浏览器。 */
  recovery?: () => Promise<Cred | null>;
  /** 时钟注入（冷却期判定）；默认 Date.now()。 */
  now?: () => number;
}

/** 上层唯一取数入口：按已登录的通道打网关；无凭证 throw GatewayError("NO_CREDENTIAL")。 */
export async function consoleRequest(api: string, data: Record<string, unknown>, signal: AbortSignal, deps: CredentialDeps = {}): Promise<unknown> {
  if (!cred) await probeCredential(deps);
  const c = cred;
  if (!c) throw new GatewayError("未授权 · 打开 /tokenplan 授权", "NO_CREDENTIAL");
  try {
    const payload = deps.request ? await deps.request(api, data, signal) : await postWith(c, api, data, signal);
    unwrap(payload); // 登录失效在这里暴露，便于把状态机推到 expired
    return payload;
  } catch (e) {
    if (classifyError(e).kind === "unauthorized") {
      cred = null;
      state = "expired";
      (deps.invalidate ?? invalidatePersisted)(); // 落盘凭证作废（storage=none）；文件本身留到 forgetCredential 再删
    }
    throw e;
  }
}

// ───────────────────────── 状态机（r3 Δ6） ─────────────────────────

/** 只看有无，不返回秘密：内存 → DPAPI 落盘 → bl 旁路；expired 先试一次静默自愈，冷却期内保持粘滞。 */
export async function probeCredential(deps: CredentialDeps = {}): Promise<CredentialState> {
  if (cred) {
    state = "authorized";
    return state;
  }
  if (state === "expired") return recoverExpired(deps);
  cred = (await (deps.restore ?? restoreFromDisk)()) ?? readBlToken();
  state = cred ? "authorized" : "none";
  return state;
}

/**
 * expired 自愈：Cookie 掉线通常是服务端会话过期，而插件自有 profile / 浏览器里的登录态往往还活着。
 * 先静默重读一次浏览器 Cookie，成功则用户无感；失败把 {attemptedAt, ok:false} 落盘（冷却 30 分钟，
 * 跨插件重载/重启生效），避免每次探针都起 PowerShell / spawn 浏览器。
 */
async function recoverExpired(deps: CredentialDeps): Promise<CredentialState> {
  loadRecoveryState();
  const now = deps.now?.() ?? Date.now();
  if (isAuthBusy()) return state; // 登录/保活占用中：本轮不自愈，也不写冷却
  if (lastRecoveryAttempt !== null && now - lastRecoveryAttempt < RECOVERY_COOLDOWN_MS) return state;
  // 先落盘「已尝试」：恢复途中进程退出/重载也不会立刻重复起浏览器
  saveRecoveryState(now, null);
  const recovered = await (deps.recovery ?? recoverFromBrowser)().catch(() => null);
  if (!recovered) {
    saveRecoveryState(now, false);
    return state; // 仍是 expired：不抛错、不覆盖既有错误文案
  }
  cred = recovered;
  state = "authorized";
  await persist(); // persist() 内会清掉冷却与失败标记（见 credentialRecoveryInfo）
  return state;
}

/** 上次自动恢复的可观测信息（不含任何秘密，跨重启读 recovery.json）：GUI 用它显示「自动恢复失败 · 请重新授权」。 */
export function credentialRecoveryInfo(): { attemptedAt: number | null; ok: boolean | null } {
  loadRecoveryState();
  return { attemptedAt: lastRecoveryAttempt, ok: lastRecoveryOk };
}

/** 单测注入（生产不传）：浏览器探测/启动/导航/读 Cookie/探针/等待/关闭/超时可替换，测试不启动真实浏览器。 */
export interface RecoveryDeps {
  timeoutMs?: number;
  detect?: typeof detect;
  readFirefox?: typeof readFirefoxCookies;
  probe?: (c: Cred, signal: AbortSignal) => Promise<LoginResult>;
  launch?: typeof launchChromium;
  prime?: typeof primeChromiumPage;
  readChromium?: typeof readChromiumCookies;
  userAgent?: typeof chromiumUserAgent;
  sleep?: typeof sleepOrAbort;
  close?: typeof closeChromium;
}

/**
 * 浏览器静默恢复：firefox-sqlite（只读文件）优先，其次 cdp-own-profile（只起插件自有 profile，静默无头/离屏，不弹窗）。
 * CDP 就绪后主动导航控制台页触发 SSO，再每 2s 读 Cookie；jar 变化才探针（首罐探一次快速路径）。
 * 绝不碰真实 profile；总超时 60s，任何一步失败都静默返回 null（不重试、不弹窗）。
 */
export async function recoverFromBrowser(deps: RecoveryDeps = {}): Promise<Cred | null> {
  await cancelKeepalive();
  authBusy += 1;
  try {
    return await recoverFromBrowserInner(deps);
  } finally {
    authBusy -= 1;
  }
}

async function recoverFromBrowserInner(deps: RecoveryDeps): Promise<Cred | null> {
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
    ...deps,
  };
  const signal = AbortSignal.timeout(deps.timeoutMs ?? RECOVERY_TIMEOUT_MS);
  try {
    const { browsers, adapters } = await d.detect(true);
    if (adapters.includes("firefox-sqlite")) {
      for (const browser of browsers.filter((b) => b.family === "firefox")) {
        const jar = await d.readFirefox(browser);
        if (!jar) continue;
        const c: Cred = { kind: "cookie", jar, source: "firefox" };
        if ((await d.probe(c, signal)).ok) return c;
      }
    }
    if (adapters.includes("cdp-own-profile")) {
      for (const browser of browsers.filter((b) => b.family === "chromium")) {
        let handle: ChromiumHandle | null = null;
        try {
          handle = await d.launch(browser, signal, { quiet: true });
          await d.prime(handle.port, signal);
          let lastJar = "";
          while (!signal.aborted) {
            const jar = await d.readChromium(handle.port, signal);
            if (jar && jar !== lastJar) {
              lastJar = jar;
              const ua = await d.userAgent(handle.port);
              const c: Cred = { kind: "cookie", jar, source: "browser-session", ...(ua ? { ua } : {}) };
              if ((await d.probe(c, signal)).ok) return c;
            }
            try {
              await d.sleep(COOKIE_POLL_MS, signal);
            } catch {
              return null;
            }
          }
          return null; // 总超时已到：不再试下一条
        } catch {
          if (signal.aborted) return null; // 总超时已到：不再试下一条
        } finally {
          await d.close(handle); // 只关自己 spawn 的实例
        }
      }
    }
  } catch {
    return null;
  }
  return null;
}

/** 当前通道来源（cache 由调用方自己标）。 */
export function credentialSource(): QuotaSource | null {
  return cred?.source ?? null;
}

export async function forgetCredential(): Promise<void> {
  // 先取消并等静默保活收尾：否则它可能在登出后把 cred 写回 / 重写 credential.json，且浏览器占用 profile 导致删目录失败
  await cancelKeepalive();
  cred = null;
  state = "none";
  storage = "none";
  saveRecoveryState(null, null);
  saveKeepaliveState(null, null);
  // 新根 + 迁移遗漏的旧根都清；除此之外本模块不删任何文件
  for (const file of [credentialFilePath(), legacyCredentialFilePath(), recoveryFilePath(), keepaliveFilePath()]) {
    try {
      fs.rmSync(file, { force: true });
    } catch {
      /* 不存在/被占用：内存已清空，仍是"已退出" */
    }
  }
  // 每次授权都会留在自有 profile 里一份登录态（数十~数百 MB），退出时一并删；只删本插件自己的目录
  for (const dir of [ownProfilesRoot(), path.join(legacyStateRoot(), "browsers")]) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 目录不存在/仍被浏览器占用：内存与密文已清空，仍是"已退出" */
    }
  }
}

/** 转发 detect()（r4 Δ1/Δ7：只露 browsers/adapters/preferred 三项；resolveDefault 仅单测注入）。 */
export async function detectCredentialAdapters(resolveDefault?: DefaultBrowserResolver): Promise<{ browsers: BrowserCandidate[]; adapters: AdapterId[]; preferred: AdapterId | null }> {
  const { browsers, adapters, preferred } = await detect(true, resolveDefault);
  return { browsers, adapters, preferred };
}

/** 单测注入（生产不传）：浏览器探测/启动/轮询可替换，测试不启动真实浏览器。 */
export interface LoginDeps {
  detect?: typeof detect;
  launch?: typeof launchChromium;
  close?: typeof closeChromium;
  readFirefox?: typeof readFirefoxCookies;
  readBl?: () => Cred | null;
  probe?: (c: Cred, signal: AbortSignal) => Promise<LoginResult>;
  /** 等待用户在浏览器内登录（默认 waitForLogin）：单测注入以跳过真实 2s 轮询 / 180s 窗口。 */
  waitForLogin?: typeof waitForLogin;
  /** 登录成功后等待会话 Cookie 落盘的时长（默认 6s）；测试注入缩短。 */
  settleMs?: number;
  readChromium?: typeof readChromiumCookies;
  userAgent?: typeof chromiumUserAgent;
  sleep?: typeof sleepOrAbort;
  now?: () => number;
}

export interface LoginOptions {
  signal: AbortSignal;
  onProgress: (p: { phase: "launching" | "waiting-login" | "verifying" | "closing"; secondsLeft: number }) => void;
  adapters?: AdapterId[]; // 对话框里用户选定后传入；省略=detect() 顺序
  /** 单测注入（生产不传）。 */
  deps?: LoginDeps;
}

const LOGIN_SETTLE_MS = 6000;

/**
 * 授权：按适配器顺序尝试，全部失败返回分类错误（绝不抛）。
 * CDP 路径的进程清理统一走 finally（成功/超时/取消/异常），只关自己 spawn 的实例。
 * 失败原因透传：profile 被占用 / 浏览器启动失败 / 180s 登录超时各有明确文案（多适配器保留最后一次原因）。
 */
export async function login(opts: LoginOptions): Promise<LoginResult> {
  // 用户显式登录优先：中止并等静默保活关掉浏览器（否则同一 profile 立刻再起会挨 cdp-profile-busy）
  await cancelKeepalive();
  authBusy += 1;
  try {
    return await loginInner(opts);
  } finally {
    authBusy -= 1;
  }
}

async function loginInner(opts: LoginOptions): Promise<LoginResult> {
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
    ...(opts.deps ?? {}),
  };
  const detected = await d.detect(true);
  const order = opts.adapters?.length ? opts.adapters.filter((a) => detected.adapters.includes(a)) : detected.adapters;
  const chromium = detected.browsers.filter((b) => b.family === "chromium");
  state = "awaiting-login";
  let lastFailure: LoginResult | null = null;

  for (const adapter of order) {
    if (signal.aborted) return fail("none", "已取消授权");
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
        const c: Cred = { kind: "cookie", jar, source: "firefox" };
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
      return lastFailure ?? fail("browser-unavailable", "无法自动读取登录态 · 请在 /tokenplan 粘贴 Cookie");
    }
    // cdp-own-profile（仅插件自有 profile；真实 profile 从不 spawn）
    for (const browser of chromium) {
      if (signal.aborted) return fail("none", "已取消授权");
      progress({ phase: "launching", secondsLeft: Math.round(TARGET_WINDOW_MS / 1000) });
      let handle: ChromiumHandle | null = null;
      try {
        handle = await d.launch(browser, signal);
        progress({ phase: "waiting-login", secondsLeft: Math.round(TARGET_WINDOW_MS / 1000) });
        const result = await d.waitForLogin(handle, signal, progress, d.settleMs, {
          readChromium: d.readChromium,
          userAgent: d.userAgent,
          sleep: d.sleep,
          probe: d.probe,
          now: d.now,
        });
        if (result) {
          cred = result;
          state = "authorized";
          return { ok: true, storage: await persist() };
        }
        if (signal.aborted) return fail("none", "已取消授权");
        // 180s 窗口耗尽：这条适配器即失败，继续下一条
        lastFailure = fail("login-timeout", "登录超时 · 未检测到登录成功，请重试");
      } catch (err) {
        if (signal.aborted) return fail("none", "已取消授权");
        // 子进程提前退出 = 自有 profile 正被一个专用浏览器窗口占用；其余视为启动失败。原因透传给 GUI，不静默。
        const reason = err instanceof Error ? err.message : "";
        lastFailure =
          reason === "cdp-profile-busy"
            ? fail("browser-unavailable", "Token Plan 专用浏览器窗口正在运行 · 请先关闭它再重试")
            : fail("browser-unavailable", "专用浏览器启动失败 · 请确认 Edge/Chrome 能正常打开后重试");
      } finally {
        progress({ phase: "closing", secondsLeft: 0 });
        await d.close(handle);
      }
    }
  }

  state = "manual-needed";
  return lastFailure ?? fail("browser-unavailable", "无法自动读取登录态 · 请在 /tokenplan 粘贴 Cookie");
}

interface WaitDeps {
  readChromium?: typeof readChromiumCookies;
  userAgent?: typeof chromiumUserAgent;
  sleep?: typeof sleepOrAbort;
  probe?: (c: Cred, signal: AbortSignal) => Promise<LoginResult>;
  now?: () => number;
}

/**
 * CDP 轮询：每 2s 读一次 cookie，变化即探针；180s 内无果 → null。
 * 探针成功后不立刻关浏览器：再等 settleMs（默认 6s）让 SSO 重定向/会话 Cookie 落盘，重读 jar+UA；
 * jar 变化则再探针一次（成功用新 jar/UA，失败保留先前 cred）；settle 失败/被取消不会把成功变成失败。
 */
async function waitForLogin(
  handle: ChromiumHandle,
  signal: AbortSignal,
  progress: (p: { phase: "launching" | "waiting-login" | "verifying" | "closing"; secondsLeft: number }) => void,
  settleMs: number = LOGIN_SETTLE_MS,
  deps: WaitDeps = {},
): Promise<Cred | null> {
  const readChromium = deps.readChromium ?? readChromiumCookies;
  const userAgent = deps.userAgent ?? chromiumUserAgent;
  const sleep = deps.sleep ?? sleepOrAbort;
  const probe = deps.probe ?? probeTimed;
  const now = deps.now ?? Date.now;
  const deadline = now() + TARGET_WINDOW_MS;
  let lastJar = "";
  while (now() < deadline) {
    if (signal.aborted) return null;
    progress({ phase: "waiting-login", secondsLeft: Math.ceil((deadline - now()) / 1000) });
    try {
      await sleep(COOKIE_POLL_MS, signal);
    } catch {
      return null;
    }
    const jar = await readChromium(handle.port, signal);
    if (!jar || jar === lastJar) continue;
    lastJar = jar;
    progress({ phase: "verifying", secondsLeft: Math.ceil((deadline - now()) / 1000) });
    // 与 Cookie 同一台浏览器的 UA：落盘后每次请求都用它，指纹才对得上
    const ua = await userAgent(handle.port);
    const c: Cred = { kind: "cookie", jar, source: "browser-session", ...(ua ? { ua } : {}) };
    if (!(await probe(c, signal)).ok) continue;
    let settled: Cred = c;
    if (settleMs > 0) {
      try {
        await sleep(settleMs, signal);
      } catch {
        /* settle 期间被取消/超时：保留已成功的 cred */
      }
      if (!signal.aborted) {
        const settledJar = await readChromium(handle.port, signal);
        const settledUa = await userAgent(handle.port);
        if (settledJar && settledJar !== jar) {
          const nextUa = settledUa ?? c.ua;
          const next: Cred = {
            kind: "cookie",
            jar: settledJar,
            source: "browser-session",
            ...(nextUa ? { ua: nextUa } : {}),
          };
          if ((await probe(next, signal)).ok) settled = next;
        }
      }
    }
    return settled;
  }
  return null;
}

/** 单测注入（生产不传）：保活用探测/静默启动/导航/读 Cookie/探针/等待/关闭/时钟/超时可替换。 */
export interface KeepaliveDeps {
  detect?: typeof detect;
  launch?: typeof launchChromium;
  prime?: typeof primeChromiumPage;
  readChromium?: typeof readChromiumCookies;
  userAgent?: typeof chromiumUserAgent;
  probe?: (c: Cred, signal: AbortSignal) => Promise<LoginResult>;
  sleep?: typeof sleepOrAbort;
  close?: typeof closeChromium;
  now?: () => number;
  timeoutMs?: number;
}

/** 只有自有 profile 的 browser-session cookie 才能保活：manual/firefox/bl 不走 CDP profile（避免旧 profile cookie 覆盖其它来源）。 */
function isBrowserSessionCred(): boolean {
  return Boolean(cred && cred.kind === "cookie" && cred.source === "browser-session");
}

/**
 * 静默保活访问：用无头（失败退离屏）的自有 profile 访问控制台（prime 触发 SSO 刷新会话），
 * 轮询 Cookie（≤18s，jar 变化即探针，探针 ≤8s）；成功替换 cred 并 persist()（顺带清自愈冷却），
 * 失败保留原 cred 不动（绝不 invalidate），记录 {lastAttemptAt, lastOk} 到 keepalive.json。
 * 取消/登出会推进 authEpoch：被取消的保活结果不得回写 cred/persist/keepalive.json。
 */
export async function runKeepalive(rawDeps: KeepaliveDeps = {}): Promise<boolean> {
  if (isAuthBusy()) return false;
  if (!cred || state !== "authorized" || !isBrowserSessionCred()) return false;
  const epoch = authEpoch;
  const controller = new AbortController();
  keepaliveAbort = controller;
  const inner = runKeepaliveInner(rawDeps, controller, epoch);
  const done = inner.then(
    () => undefined,
    () => undefined,
  );
  keepaliveDone = done;
  try {
    return await inner;
  } finally {
    if (keepaliveDone === done) keepaliveDone = null;
    if (keepaliveAbort === controller) keepaliveAbort = null;
  }
}

async function runKeepaliveInner(rawDeps: KeepaliveDeps, controller: AbortController, epoch: number): Promise<boolean> {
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
    ...rawDeps,
  };
  const startedAt = d.now();
  authBusy += 1;
  const linked = linkAbort(controller.signal, rawDeps.timeoutMs ?? KEEPALIVE_TIMEOUT_MS);
  let ok = false;
  let nextCred: Cred | null = null;
  let handle: ChromiumHandle | null = null;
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
            if (reason === "cdp-profile-busy") break; // profile 被占用：本轮放弃，不弹窗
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
              const candidate: Cred = { kind: "cookie", jar, source: "browser-session", ...(ua ? { ua } : {}) };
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
      /* 保活失败：保留现有 cred 不动 */
    }
    if (epoch !== authEpoch) {
      // 保活期间被取消/登出/新登录：不得回写 cred 或 persist（keepalive.json 仍按本次失败记录，forget 会随后清掉）
      ok = false;
    } else if (ok && nextCred) {
      cred = nextCred;
      state = "authorized";
      await persist(); // 成功即清掉自愈冷却（persist 内 saveRecoveryState(null,null)）
    }
    saveKeepaliveState(startedAt, ok);
    return ok;
  } finally {
    if (handle) await d.close(handle).catch(() => {});
    linked.done();
    authBusy -= 1;
  }
}

/** 调度入口：距上次保活 ≥12h、当前已授权（且是自有 profile 的 browser-session cookie）且无其他授权操作时才跑；跳过不写状态。 */
export async function maybeKeepalive(deps: KeepaliveDeps = {}): Promise<boolean> {
  if (isAuthBusy()) return false;
  if (!cred || state !== "authorized" || !isBrowserSessionCred()) return false;
  loadKeepaliveState();
  const now = deps.now?.() ?? Date.now();
  if (keepaliveLastAttempt !== null && now - keepaliveLastAttempt < KEEPALIVE_INTERVAL_MS) return false;
  return runKeepalive(deps);
}

/** Δ4：手动粘贴——≥2 个 name=value 对、无换行；探针通过才落盘。 */
export async function submitManualCookie(raw: string, signal: AbortSignal): Promise<LoginResult> {
  const jar = normalizeCookieInput(raw);
  if (!jar) return fail("paste-invalid", "Cookie 无效或已过期 · 请重新复制");
  await cancelKeepalive(); // 与静默保活串行：避免旧保活在手动授权后回写/覆盖 cred
  const c: Cred = { kind: "cookie", jar, source: "manual" };
  const r = await probeWith(c, signal);
  if (!r.ok) return fail("paste-invalid", "Cookie 无效或已过期 · 请重新复制");
  cred = c;
  state = "authorized";
  return { ok: true, storage: await persist() };
}

function normalizeCookieInput(raw: string): string | null {
  if (typeof raw !== "string") return null;
  let s = raw.trim();
  if (!s || /[\r\n]/.test(s)) return null;
  s = s.replace(/^cookie\s*:\s*/i, "");
  const pairs = s.match(/[^=;\s]+=[^;]*/g) ?? [];
  const usable = pairs.filter((p) => p.slice(p.indexOf("=") + 1).trim().length > 0);
  return usable.length >= 2 ? usable.map((p) => p.trim()).join("; ") : null;
}
