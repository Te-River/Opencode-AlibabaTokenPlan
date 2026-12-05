// 网关请求构造 —— 纯函数，不含任何凭证（凭证头由 credentials.ts 拼装）。
// 契约来源：02 §B5/B6（py:47,104-153）与 r3 Δ3；Cookie 通道打 /data/api.json，Bearer 通道打 /cli/api.json。
// 风控要点：这是「浏览器 Cookie + 非浏览器指纹」最容易掉登录的地方，头必须与真实浏览器同形。

import { randomUUID } from "node:crypto";

export const PAGE_URL = "https://bailian.console.aliyun.com/cn-beijing/subscription/token-plan/personal";
const GATEWAY_ORIGIN = "https://bailian.console.aliyun.com";
const REGION = "cn-beijing";

/** 两条通道（同一网关、不同路径）：Cookie → data，Bearer → cli。 */
const DATA_URL = "https://bailian-cs.console.aliyun.com/data/api.json";
const CLI_URL = "https://bailian-cs.console.aliyun.com/cli/api.json";

export const API = {
  subscription: "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/subscription",
  usage: "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/usage",
  addon: "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/addon/summary",
  qwenwork: "zeldaHttp.apikeyMgr./qwenwork/tokenplan/personal/api/v1/qwenwork_details",
  /** 服务端遥测小时序列（近 7 天 / 近 5h token 用量的唯一来源）。 */
  modelMonitor: "zeldaEasy.bailian-telemetry.platform-model.getModelMonitorDataWithOss",
} as const;

/** 商品码（md:480-483）：个人 CN 用 _public_cn 后缀。 */
export const COMMODITY = {
  solo: "sfm_tokenplansolo_public_cn",
  addon: "sfm_tokenplansoloaddon_public_cn",
} as const;

/** 兜底 UA 的 Chromium 主版本：只在拿不到真实浏览器 UA 时用（firefox / manual-paste）。 */
const FALLBACK_CHROME_MAJOR = "131";

/** 真实浏览器形态的兜底 UA。绝不再自报 token-plan-quota 这类脚本 UA。 */
export function fallbackUserAgent(platform: string = process.platform): string {
  const os =
    platform === "darwin" ? "Macintosh; Intel Mac OS X 10_15_7"
      : platform === "win32" ? "Windows NT 10.0; Win64; x64"
        : "X11; Linux x86_64";
  return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${FALLBACK_CHROME_MAJOR}.0.0.0 Safari/537.36`;
}

/**
 * 客户端提示头：必须与所用 UA 自洽（brand/版本/平台都从 UA 里读）。
 * 非 Chromium UA（Firefox 等）拿不到 Chrome 版本，就不发 sec-ch-ua 系列 —— 真实 Firefox 也不发。
 */
export function clientHints(userAgent: string): Record<string, string> {
  const edge = /Edg\/(\d+)/.exec(userAgent);
  const chrome = /Chrome\/(\d+)/.exec(userAgent);
  const mobile = /Mobile|Android|iPhone/.test(userAgent);
  if (!edge && !chrome) return {};
  const major = (edge ?? chrome)![1];
  const brands = edge
    ? `"Microsoft Edge";v="${major}", "Chromium";v="${major}", "Not/A)Brand";v="8"`
    : `"Chromium";v="${major}", "Google Chrome";v="${major}", "Not/A)Brand";v="8"`;
  const platform = /Windows/.test(userAgent) ? '"Windows"' : /Mac OS X/.test(userAgent) ? '"macOS"' : '"Linux"';
  return {
    "sec-ch-ua": brands,
    "sec-ch-ua-platform": platform,
    "sec-ch-ua-mobile": mobile ? "?1" : "?0",
  };
}

/** Cookie jar 里的 cna = 阿里匿名访客标识；官方把它原样放进 X-Anonymous-Id。解析不到 → null（不造假值）。 */
export function anonymousIdFromCookie(jar: string): string | null {
  const match = /(?:^|;\s*)cna=([^;\s]+)/.exec(jar);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]) || null;
  } catch {
    return match[1] || null;
  }
}

/**
 * cornerstoneParam 整块必填（py:62-77）。
 * feTraceId 每请求新生成；X-Anonymous-Id 只在调用方给到真实 cna 时才带（造假值会被风控判成异常客户端）。
 */
export function buildCornerstone(anonymousId?: string | null, traceId: string = randomUUID()): Record<string, unknown> {
  const id = typeof anonymousId === "string" ? anonymousId.trim() : "";
  return {
    feTraceId: traceId,
    feURL: PAGE_URL,
    protocol: "V2",
    console: "ONE_CONSOLE",
    productCode: "p_efm",
    switchUserType: 3, // 数字，不是字符串
    domain: "bailian.console.aliyun.com",
    consoleSite: "BAILIAN_ALIYUN",
    xsp_lang: "zh-CN",
    ...(id ? { "X-Anonymous-Id": id } : {}),
  };
}

export function buildGatewayUrl(api: string, channel: "data" | "cli" = "data"): string {
  const q = new URLSearchParams({ action: "BroadScopeAspnGateway", product: "sfm_bailian", api, _v: "" });
  return `${channel === "cli" ? CLI_URL : DATA_URL}?${q.toString()}`;
}

/**
 * form body：params=<JSON> + region（py:110-126，urlencode 同 URLSearchParams）。
 * secToken 由调用方从环境读出后传入（本模块不读 env）；缺省时整个 sec_token 字段不带（py:114-116）。
 */
export function buildRequestBody(
  api: string,
  data: Record<string, unknown>,
  secToken?: string,
  anonymousId?: string | null,
): string {
  const params = { Api: api, V: "1.0", Data: { ...data, cornerstoneParam: buildCornerstone(anonymousId) } };
  const form: Record<string, string> = { params: JSON.stringify(params), region: REGION };
  if (secToken) form.sec_token = secToken;
  return new URLSearchParams(form).toString();
}

/**
 * 两条通道共用的非凭证头（Cookie / Authorization 由 credentials.ts 追加）。
 * userAgent = 授权时从 CDP 读到的真实浏览器 UA；拿不到时用浏览器形态兜底串。
 */
export function baseHeaders(userAgent?: string | null): Record<string, string> {
  const ua = typeof userAgent === "string" && userAgent.trim() ? userAgent.trim() : fallbackUserAgent();
  return {
    Origin: GATEWAY_ORIGIN,
    Referer: PAGE_URL,
    "Content-Type": "application/x-www-form-urlencoded",
    Accept: "application/json",
    "User-Agent": ua,
    DNT: "1",
    ...clientHints(ua),
  };
}
