// GUI store：唯一的 RPC 出口 + 60s 刷新 + 登录状态 1s 轮询。
// 窗口没有 Node 定时器：循环用全局 task（task.spawn / task.wait）调度，卸载时由 ctx.Disposing 取消。
// 状态集中在 state 对象里，任何变更经 bump() 触发 ScriptSignal，Dashboard 的 Memo 随版本重建。

const { storageLabel } = require("./format");

// 与 src/shared/rpc.ts 的 QuotaRpc.id 保持一致：Desktop 2.6.0 的 Server.RpcAsync 按单路径段取 rpcId，不能含 `/`。
const RPC_ID = "alibabatokenplan.quota";
const STATUS_INTERVAL_S = 60;
const LOGIN_POLL_S = 1;
/** 兜底：server 自己会在 180s 左右结束登录，这里超过 5 分钟一律停轮询并报错。 */
const LOGIN_MAX_MS = 5 * 60_000;
/** loginState 轮询容忍的连续瞬时失败次数（第 3 次才停轮询并报错）；400/404 未就绪不计入。 */
const LOGIN_POLL_MAX_FAILURES = 3;
/** 插件刚加载时 status 的 400/404 竞态：短退避重试（秒），重试耗尽才显示错误。 */
const STATUS_RETRY_DELAYS_S = [0.5, 1.5];
const DISCONNECTED_TEXT = "Server 未连接，稍后重试";

/** RPC / 异常 → 一行可读文案（字符串 / { message } / 兜底连接错误）。 */
function errorText(err) {
  if (typeof err === "string" && err.length > 0) return err;
  if (err && typeof err === "object" && typeof err.message === "string" && err.message.length > 0) return err.message;
  return DISCONNECTED_TEXT;
}

/** 非 2xx 响应体：host 的 RPC 错误形如 { message, data?: { message } }。 */
function responseErrorMessage(res) {
  const body = res && typeof res === "object" ? res.json : undefined;
  if (body && typeof body === "object") {
    const data = body.data && typeof body.data === "object" ? body.data : null;
    const message = body.message || (data && data.message);
    if (typeof message === "string" && message.length > 0) return message;
  }
  return undefined;
}

/** 带 HTTP 状态的 RPC 错误（用于区分 400/404 未就绪与真实失败）。 */
function rpcFailure(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

/** 插件尚未加载完成的 RPC 路由竞态：Desktop 在插件加载前会回 400/404。 */
function isRpcNotReady(err) {
  const status = err && typeof err === "object" ? err.status : 0;
  return status === 400 || status === 404;
}

function createStore(ctx) {
  const Server = ctx.GetService("Server");
  const Toast = ctx.GetService("Toast");
  const revision = ctx.CreateSignal();

  const state = {
    /** 最近一次成功的 status；首帧前为 null。 */
    data: null,
    /** 传输层/连接错误（status 本身不抛，授权失败在 data.quota.error 里）。 */
    error: null,
    refreshing: false,
    detection: null,
    /** 登录进度：null = 未在登录。 */
    login: null,
    /** 授权类操作（detect/loginStart/loginCancel/submitCookie/forget）进行中。 */
    busy: false,
    /** 授权流程的显式错误文案；下一次动作开始时清空。 */
    authError: null,
    /** AuthorizationPanel 的本地展开状态（面板与 dialog 共用同一份）。 */
    showAdapters: false,
    showCookie: false,
  };

  let disposed = false;
  let refreshInFlight = false;
  let statusLoopHandle = null;
  let loginLoopHandle = null;
  let loginGeneration = 0;
  let loginStartedAt = 0;
  let loginPollFailures = 0;

  function bump() {
    if (!disposed) revision.Fire();
  }

  function set(patch) {
    Object.assign(state, patch);
    bump();
  }

  function toast(message) {
    Toast.Show({ title: "Token Plan", description: message, variant: "success" });
  }

  /** 调 server RPC 并拆 host 信封：成功体是 { output }；非 2xx / 传输失败统一抛 Error。 */
  async function rpc(method, input) {
    let res;
    try {
      res = await Server.RpcAsync(RPC_ID, method, input);
    } catch {
      // RpcAsync 自身 reject = 传输/连接层失败，统一文案。
      throw rpcFailure(DISCONNECTED_TEXT, 0);
    }
    if (!res || res.ok !== true) {
      const status = res && typeof res.status === "number" ? res.status : 0;
      throw rpcFailure(responseErrorMessage(res) || DISCONNECTED_TEXT, status);
    }
    const body = res.json;
    if (body && typeof body === "object" && Object.prototype.hasOwnProperty.call(body, "output")) return body.output;
    return body;
  }

  async function refresh(force = false) {
    if (refreshInFlight || disposed) return;
    refreshInFlight = true;
    set({ refreshing: true });
    try {
      let next;
      for (let attempt = 0; ; attempt += 1) {
        try {
          next = await rpc("status", { force });
          break;
        } catch (err) {
          if (disposed) return;
          // 插件加载竞态（400/404）：短退避重试 2 次，重试期间不显示错误。
          if (isRpcNotReady(err) && attempt < STATUS_RETRY_DELAYS_S.length) {
            await task.wait(STATUS_RETRY_DELAYS_S[attempt]);
            if (disposed) return;
            continue;
          }
          throw err;
        }
      }
      if (disposed) return;
      set({ data: next, error: null, refreshing: false });
    } catch (err) {
      if (disposed) return;
      // 60s 轮询失败不弹 toast（避免每分钟骚扰），页内错误条常驻。
      set({ error: errorText(err), refreshing: false });
    } finally {
      refreshInFlight = false;
    }
  }

  async function detect() {
    if (state.busy || disposed) return;
    set({ busy: true, authError: null });
    try {
      const detection = await rpc("detect", {});
      if (disposed) return;
      set({ detection, busy: false });
    } catch (err) {
      if (disposed) return;
      set({ authError: `无法检测浏览器：${errorText(err)}`, busy: false });
    }
  }

  function stopLoginPoll() {
    if (loginLoopHandle) {
      task.cancel(loginLoopHandle);
      loginLoopHandle = null;
    }
  }

  /** 返回 true 继续 1s 后轮询，false 停止（完成 / 失败 / 超时 / 已取消）。 */
  async function pollLogin(generation) {
    if (disposed || generation !== loginGeneration) return false;
    if (Date.now() - loginStartedAt > LOGIN_MAX_MS) {
      set({ busy: false, login: null, authError: "授权超时，请重试" });
      return false;
    }
    let loginState;
    try {
      loginState = await rpc("loginState", {});
    } catch (err) {
      if (disposed || generation !== loginGeneration) return false;
      if (isRpcNotReady(err)) return true; // 插件刚加载的 400/404 未就绪：不打断轮询
      loginPollFailures += 1;
      if (loginPollFailures >= LOGIN_POLL_MAX_FAILURES) {
        set({ busy: false, login: null, authError: `授权状态查询失败：${errorText(err)}` });
        return false;
      }
      return true; // 瞬时失败容忍，1s 后继续轮询
    }
    if (disposed || generation !== loginGeneration) return false;
    loginPollFailures = 0;
    set({ login: loginState });
    if (!loginState || !loginState.done) return true;
    if (loginState.ok) {
      toast(loginState.storage ? `授权成功 · ${storageLabel(loginState.storage)}` : "授权成功");
      set({ busy: false, login: null });
      await refresh(true);
    } else {
      set({ busy: false, login: null, authError: loginState.message != null ? loginState.message : "授权失败" });
    }
    return false;
  }

  function startLoginPoll(generation) {
    stopLoginPoll();
    let handle = null;
    handle = task.spawn(async () => {
      let keepGoing = await pollLogin(generation);
      while (keepGoing && !disposed && generation === loginGeneration) {
        await task.wait(LOGIN_POLL_S);
        if (disposed || generation !== loginGeneration) return;
        keepGoing = await pollLogin(generation);
      }
      if (loginLoopHandle === handle) loginLoopHandle = null;
    });
    loginLoopHandle = handle;
  }

  async function startLogin(adapter) {
    if (state.busy || disposed) return;
    const generation = ++loginGeneration;
    stopLoginPoll();
    loginStartedAt = Date.now();
    loginPollFailures = 0;
    set({ busy: true, authError: null, login: { active: true, done: false, phase: "launching" } });
    let started;
    try {
      started = await rpc("loginStart", { adapter });
    } catch (err) {
      if (disposed || generation !== loginGeneration) return;
      set({ busy: false, login: null, authError: `无法启动授权：${errorText(err)}` });
      return;
    }
    if (disposed || generation !== loginGeneration) return;
    if (!started || !started.ok) {
      set({ busy: false, login: null, authError: started && started.message != null ? started.message : "无法启动授权" });
      return;
    }
    startLoginPoll(generation);
  }

  async function cancelLogin() {
    if (disposed) return;
    loginGeneration += 1;
    stopLoginPoll();
    set({ busy: true });
    try {
      await rpc("loginCancel", {});
      if (!disposed) toast("已取消授权");
    } catch (err) {
      if (!disposed) set({ authError: `取消授权失败：${errorText(err)}` });
    } finally {
      if (!disposed) set({ busy: false, login: null });
    }
  }

  async function submitCookie(cookie) {
    if (state.busy || disposed) return;
    const value = String(cookie == null ? "" : cookie).trim();
    if (value.length === 0) {
      set({ authError: "Cookie 为空" });
      return;
    }
    set({ busy: true, authError: null });
    try {
      const result = await rpc("submitCookie", { cookie: value });
      if (disposed) return;
      if (result && result.ok) {
        toast(result.storage ? `授权成功 · ${storageLabel(result.storage)}` : "授权成功");
        await refresh(true);
      } else {
        set({ authError: result && result.message ? result.message : "授权失败" });
      }
    } catch (err) {
      if (!disposed) set({ authError: `提交 Cookie 失败：${errorText(err)}` });
    } finally {
      if (!disposed) set({ busy: false });
    }
  }

  async function forget() {
    if (state.busy || disposed) return;
    set({ busy: true, authError: null });
    try {
      const result = await rpc("forget", {});
      if (disposed) return;
      if (result && result.ok === false) {
        set({ authError: result.message || "退出登录失败" });
        return;
      }
      toast("已退出登录，凭证已清除");
      await refresh(true);
    } catch (err) {
      if (!disposed) set({ authError: `退出登录失败：${errorText(err)}` });
    } finally {
      if (!disposed) set({ busy: false });
    }
  }

  function setView(patch) {
    set(patch);
  }

  /** detect 后：首选存在且不是 manual-paste → 直接拉起该适配器；否则展开旧适配器列表。 */
  async function authorizePreferred() {
    await detect();
    if (disposed || state.busy) return;
    const preferred = state.detection && state.detection.preferred;
    if (!state.authError && preferred && preferred !== "manual-paste") {
      await startLogin(preferred);
      return;
    }
    set({ showAdapters: true });
  }

  /** 一键授权：清视图状态 → detect → 按首选自动 startLogin；无可自动使用的首选或 detect 失败则展开适配器列表。 */
  async function quickAuth() {
    if (disposed || state.busy) return;
    set({ showAdapters: false, showCookie: false, authError: null });
    await authorizePreferred();
  }

  /** 重新授权：先 forget（清旧凭证与自有 profile）→ 再走一键授权；forget 失败保留错误不继续。 */
  async function reauthorize() {
    if (disposed || state.busy) return;
    set({ showAdapters: false, showCookie: false, authError: null });
    await forget();
    if (disposed || state.authError) return;
    await authorizePreferred();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    loginGeneration += 1;
    stopLoginPoll();
    if (statusLoopHandle) {
      task.cancel(statusLoopHandle);
      statusLoopHandle = null;
    }
  }

  // 首帧立即取数（可吃 server 5s 缓存去重），之后每 60s 强制刷新，避免拿到旧一代。
  statusLoopHandle = task.spawn(async () => {
    await refresh(false);
    while (!disposed) {
      await task.wait(STATUS_INTERVAL_S);
      if (disposed) return;
      await refresh(true);
    }
  });

  return {
    state,
    version: () => revision.Version(),
    refresh,
    detect,
    startLogin,
    cancelLogin,
    submitCookie,
    forget,
    quickAuth,
    reauthorize,
    setView,
    dispose,
  };
}

module.exports = { createStore };
