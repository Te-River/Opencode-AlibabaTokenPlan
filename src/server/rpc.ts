// 7 个 RPC handler + 浏览器授权状态机。凭证只在 core 内存/DPAPI 中流转，任何出参都不含秘密。
// 失败一律转成 { ok:false, message } / DTO，绝不把异常抛过 RPC 边界。

import type { RpcHandlers } from "@opencode/plugin/promise/rpc";
import {
  detectCredentialAdapters,
  forgetCredential,
  login,
  submitManualCookie,
} from "../core/quota/credentials";
import type { LoginResult } from "../core/quota/credentials";
import type { AdapterId } from "../core/quota/types";
import type { ActionResult, Detection, LoginState, QuotaPanelData } from "../shared/rpc";
import { QuotaRpc } from "../shared/rpc";
import { getQuotaPanel, invalidateQuotaPanel } from "./status";

const LOGIN_WINDOW_SECONDS = 180;

let loginController: AbortController | null = null;
let loginGeneration = 0;
let loginState: LoginState = { active: false, done: false };

export function createQuotaHandlers(): RpcHandlers<typeof QuotaRpc> {
  const handlers = {
    status: async (input: { force?: boolean } = {}): Promise<QuotaPanelData> => getQuotaPanel(input.force === true),
    detect: async (): Promise<Detection> => detect(),
    loginStart: async (input: { adapter: AdapterId }): Promise<ActionResult> => startLogin(input.adapter),
    loginState: async (): Promise<LoginState> => ({ ...loginState }),
    loginCancel: async (): Promise<ActionResult> => cancelLogin(),
    submitCookie: async (input: { cookie: string }, context: { signal: AbortSignal }): Promise<LoginResult> =>
      submitCookie(input.cookie, context.signal),
    forget: async (): Promise<ActionResult> => forgetAll(),
  };
  return handlers as unknown as RpcHandlers<typeof QuotaRpc>;
}

/** 插件卸载：中止后台授权（core 的 finally 会关浏览器）并清空缓存。 */
export function disposeQuotaServer(): void {
  loginGeneration += 1;
  loginController?.abort();
  loginController = null;
  loginState = { active: false, done: false };
  invalidateQuotaPanel();
}

async function detect(): Promise<Detection> {
  try {
    const found = await detectCredentialAdapters();
    return {
      browsers: found.browsers.map((browser) => ({ id: browser.id, label: browser.label, family: browser.family })),
      adapters: found.adapters,
      preferred: found.preferred,
    };
  } catch {
    return { browsers: [], adapters: [], preferred: null };
  }
}

/** 立即返回；浏览器登录在后台跑，进度由 loginState 轮询。 */
function startLogin(adapter: AdapterId): ActionResult {
  if (loginController) return { ok: false, message: "授权已在进行中" };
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
        secondsLeft: progress.secondsLeft,
      };
    },
  })
    .then((result) => {
      if (generation !== loginGeneration) return;
      finishLogin(result);
    })
    .catch(() => {
      if (generation !== loginGeneration) return;
      loginState = { active: false, done: true, ok: false, message: "登录流程异常中止 · 请重试" };
    })
    .finally(() => {
      if (generation === loginGeneration) loginController = null;
    });

  return { ok: true };
}

function finishLogin(result: LoginResult): void {
  loginState = result.ok
    ? { active: false, done: true, ok: true, ...(result.storage ? { storage: result.storage } : {}) }
    : { active: false, done: true, ok: false, message: result.message };
  invalidateQuotaPanel();
}

function cancelLogin(): ActionResult {
  if (!loginController) return { ok: true };
  loginGeneration += 1;
  loginController.abort();
  loginController = null;
  loginState = { active: false, done: true, ok: false, message: "已取消授权" };
  return { ok: true };
}

async function submitCookie(cookie: string, signal: AbortSignal): Promise<LoginResult> {
  try {
    const result = await submitManualCookie(cookie, signal);
    invalidateQuotaPanel();
    if (result.ok) {
      loginState = { active: false, done: true, ok: true, ...(result.storage ? { storage: result.storage } : {}) };
    }
    return result;
  } catch {
    return { ok: false, kind: "unknown", message: "Cookie 提交失败 · 请重试" };
  }
}

async function forgetAll(): Promise<ActionResult> {
  loginGeneration += 1;
  loginController?.abort();
  loginController = null;
  loginState = { active: false, done: false };
  try {
    await forgetCredential();
    invalidateQuotaPanel();
    return { ok: true };
  } catch {
    return { ok: false, message: "清除凭证失败 · 请重试" };
  }
}
