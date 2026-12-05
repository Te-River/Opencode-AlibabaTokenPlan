// GUI store：唯一的 RPC 出口 + 60s 刷新 + 登录状态 1s 轮询。
// 只在窗口 setup 内创建（Solid owner 已就位）；错误显式落到 signal，由 Dashboard 渲染，不吞错。

import { createSignal } from "solid-js";
import type { Accessor } from "solid-js";
import type { Context } from "@opencode/plugin/gui";
import type { AdapterId } from "../core/quota/types";
import { QuotaRpc, type Detection, type LoginResult, type LoginState, type QuotaPanelData, type QuotaRpcClient } from "../shared/rpc";
import { storageLabel } from "./format";

const STATUS_INTERVAL_MS = 60_000;
const LOGIN_POLL_MS = 1_000;
/** 兜底：server 自己会在 180s 左右结束登录，这里超过 5 分钟一律停轮询并报错。 */
const LOGIN_MAX_MS = 5 * 60_000;

export interface QuotaStore {
  /** 最近一次成功的 status；首帧前为 null。 */
  data: Accessor<QuotaPanelData | null>;
  /** 传输层/连接错误（status 本身不 throw，授权失败在 data.quota.error 里）。 */
  error: Accessor<string | null>;
  refreshing: Accessor<boolean>;
  detection: Accessor<Detection | null>;
  /** 登录进度：null = 未在登录。 */
  login: Accessor<LoginState | null>;
  /** 授权类操作（detect/loginStart/loginCancel/submitCookie/forget）进行中。 */
  busy: Accessor<boolean>;
  /** 授权流程的显式错误文案；下一次动作开始时清空。 */
  authError: Accessor<string | null>;

  refresh(force?: boolean): Promise<void>;
  detect(): Promise<void>;
  startLogin(adapter: AdapterId): Promise<void>;
  cancelLogin(): Promise<void>;
  submitCookie(cookie: string): Promise<void>;
  forget(): Promise<void>;
  dispose(): void;
}

/** RPC 错误 → 一行可读文案（Failure/Error/字符串都兼容）。 */
function errorText(err: unknown): string {
  if (typeof err === "string") return err;
  if (err && typeof err === "object" && "message" in err) {
    const message = (err as { message?: unknown }).message;
    if (typeof message === "string" && message.length > 0) return message;
  }
  return "Server 未连接，稍后重试";
}

export function createQuotaStore(ctx: Context): QuotaStore {
  const client = ctx.client.rpc(QuotaRpc) as unknown as QuotaRpcClient;

  const [data, setData] = createSignal<QuotaPanelData | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [refreshing, setRefreshing] = createSignal(false);
  const [detection, setDetection] = createSignal<Detection | null>(null);
  const [login, setLogin] = createSignal<LoginState | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [authError, setAuthError] = createSignal<string | null>(null);

  let refreshInFlight = false;
  let loginInFlight = false;
  let loginStartedAt = 0;
  let loginTimer: ReturnType<typeof setInterval> | undefined;
  let statusTimer: ReturnType<typeof setInterval> | undefined;

  function toast(title: string, variant: "success" | "error" = "success"): void {
    ctx.toast.show({ title: "Token Plan", description: title, variant });
  }

  function stopLoginPoll(): void {
    if (loginTimer !== undefined) {
      clearInterval(loginTimer);
      loginTimer = undefined;
    }
  }

  async function refresh(force = false): Promise<void> {
    if (refreshInFlight) return;
    refreshInFlight = true;
    setRefreshing(true);
    try {
      const next = await client.status({ force });
      setData(next);
      setError(null);
    } catch (err) {
      // 60s 轮询失败不弹 toast（避免每分钟骚扰），页内错误条常驻。
      setError(errorText(err));
    } finally {
      refreshInFlight = false;
      setRefreshing(false);
    }
  }

  async function detect(): Promise<void> {
    setBusy(true);
    setAuthError(null);
    try {
      setDetection(await client.detect({}));
    } catch (err) {
      setAuthError(`无法检测浏览器：${errorText(err)}`);
    } finally {
      setBusy(false);
    }
  }

  async function pollLogin(): Promise<void> {
    if (loginInFlight) return;
    loginInFlight = true;
    try {
      if (Date.now() - loginStartedAt > LOGIN_MAX_MS) {
        stopLoginPoll();
        setBusy(false);
        setLogin(null);
        setAuthError("授权超时，请重试");
        return;
      }
      const state = await client.loginState({});
      setLogin(state);
      if (!state.done) return;
      stopLoginPoll();
      setBusy(false);
      if (state.ok) {
        toast(state.storage ? `授权成功 · ${storageLabel(state.storage)}` : "授权成功");
        setLogin(null);
        await refresh(true);
      } else {
        setAuthError(state.message ?? "授权失败");
        setLogin(null);
      }
    } catch (err) {
      stopLoginPoll();
      setBusy(false);
      setLogin(null);
      setAuthError(`授权状态查询失败：${errorText(err)}`);
    } finally {
      loginInFlight = false;
    }
  }

  async function startLogin(adapter: AdapterId): Promise<void> {
    stopLoginPoll();
    loginStartedAt = Date.now();
    setBusy(true);
    setAuthError(null);
    setLogin({ active: true, done: false, phase: "launching" });
    try {
      const started = await client.loginStart({ adapter });
      if (!started.ok) {
        setBusy(false);
        setLogin(null);
        setAuthError(started.message ?? "无法启动授权");
        return;
      }
    } catch (err) {
      setBusy(false);
      setLogin(null);
      setAuthError(`无法启动授权：${errorText(err)}`);
      return;
    }
    loginTimer = setInterval(() => {
      void pollLogin();
    }, LOGIN_POLL_MS);
    void pollLogin();
  }

  async function cancelLogin(): Promise<void> {
    stopLoginPoll();
    setBusy(true);
    try {
      await client.loginCancel({});
      toast("已取消授权");
    } catch (err) {
      setAuthError(`取消授权失败：${errorText(err)}`);
    } finally {
      setBusy(false);
      setLogin(null);
    }
  }

  async function submitCookie(cookie: string): Promise<void> {
    const value = cookie.trim();
    if (value.length === 0) {
      setAuthError("Cookie 为空");
      return;
    }
    setBusy(true);
    setAuthError(null);
    try {
      const result: LoginResult = await client.submitCookie({ cookie: value });
      if (result.ok) {
        toast(result.storage ? `授权成功 · ${storageLabel(result.storage)}` : "授权成功");
        await refresh(true);
      } else {
        setAuthError(result.message);
      }
    } catch (err) {
      setAuthError(`提交 Cookie 失败：${errorText(err)}`);
    } finally {
      setBusy(false);
    }
  }

  async function forget(): Promise<void> {
    setBusy(true);
    setAuthError(null);
    try {
      await client.forget({});
      toast("已退出登录，凭证已清除");
      await refresh(true);
    } catch (err) {
      setAuthError(`退出登录失败：${errorText(err)}`);
    } finally {
      setBusy(false);
    }
  }

  function dispose(): void {
    stopLoginPoll();
    if (statusTimer !== undefined) {
      clearInterval(statusTimer);
      statusTimer = undefined;
    }
  }

  // 首帧立即取数（可吃 server 5s 缓存去重），之后每 60s 强制刷新，避免拿到旧一代。
  void refresh();
  statusTimer = setInterval(() => {
    void refresh(true);
  }, STATUS_INTERVAL_MS);

  return {
    data,
    error,
    refreshing,
    detection,
    login,
    busy,
    authError,
    refresh,
    detect,
    startLogin,
    cancelLogin,
    submitCookie,
    forget,
    dispose,
  };
}
