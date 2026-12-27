// server <-> GUI 的 RPC 契约与 DTO。运行时零依赖：只 import type（Rpc 类型在编译期擦除）。
// 凭证字段（Cookie/token/DPAPI 密文）绝不进入任何 DTO —— GUI 只拿展示用数据。

import type { Rpc } from "@opencode/plugin";
import type { CredentialState, CredentialStorage } from "../core/quota/credentials";
export type { CredentialState, CredentialStorage };
import type { AdapterId, BrowserFamily, BrowserId, QuotaErrorKind, QuotaSnapshot, QuotaSource } from "../core/quota/types";

/** 折扣行：OfferRule 按 models 展开成每模型一行（GUI 直接渲染，不需要懂 core 形状）。 */
export interface QuotaOffer {
  model: string;
  label: string;
  factor?: number;
  baseFactor?: number;
  /** 现价串（官方文档 effective，如 `0.4x`）；缺省则不显示现价。 */
  effective?: string;
  /** 原价串（官方文档 regular / 叠加前基准，如 `1.0x`）；缺省则不显示原价。 */
  regular?: string;
  window?: { start: string; end: string; tz: string };
  note?: string;
  links: string[];
}

/** GUI 侧对折扣行的命名（gui/dashboard.js 直接按此形状渲染）。 */
export type QuotaPanelOffer = QuotaOffer;

export interface QuotaUsage {
  monthTokens?: number;
  weekTokens?: number;
  fiveHourTokens?: number;
  /** 本计费月已消耗百分比：与 quota.window.usedPercent 同代同值（剩余 = 100 − 该值）。 */
  monthConsumedPercent?: number;
  weekUsedPercent?: number;
  fiveHourUsedPercent?: number;
  /** 本期基线已用百分比 = 窗口起点前最近一条本地样本的 usedPercent（无则窗口内最早；周期条按「基线 → 当前」画）；无样本 = null。 */
  weekStartUsedPercent?: number | null;
  fiveHourStartUsedPercent?: number | null;
  resetTime: string | null;
  resetAtMs: number | null;
}

/**
 * 计费月点数。优先服务端绝对值（per1Month{Used,Total}Credits → exact=true，与官方界面同源）；
 * 服务端字段缺失时退回「官方定价表档位 × 百分比」估算（exact=false，GUI 要显示 `≈`）。
 */
export interface QuotaCredits {
  total: number | null;
  used: number | null;
  remaining: number | null;
  exact: boolean;
  /** 服务端原值（未取整）；字段缺失 = null。 */
  usedCredits: number | null;
  totalCredits: number | null;
}

export interface QuotaPanelData {
  /** 构建期注入的插件版本（__ATP_VERSION__）。 */
  version: string;
  /** 额度快照的真实抓取时刻（ISO）：跟着数据走，缓存回放时即缓存那条的抓取时刻，不是构建时刻。 */
  fetchedAt: string;
  /** true = 本轮实时取数失败，已回退到 quota-cache 里的上一份快照。 */
  fromCache: boolean;
  auth: {
    state: CredentialState;
    source: QuotaSource | null;
    storage: CredentialStorage;
    /** 掉线后的一次静默自愈：attemptedAt = 上次尝试时刻（epoch ms，未试过 = null），ok = 是否成功。 */
    recovery: { attemptedAt: number | null; ok: boolean | null };
  };
  quota: QuotaSnapshot;
  usage: QuotaUsage;
  /** 已按官方文档「支持的模型」表顺序排好 —— GUI 直接按数组顺序渲染，不要再重排。 */
  offers: QuotaOffer[];
  credits: QuotaCredits;
  /** 月额度点数是否精确来自服务端绝对值（等价 credits.exact）；GUI 用它决定点数前要不要 `≈`。 */
  monthCreditsExact: boolean;
  weekConsumedCredits: number | null;
  fiveHourConsumedCredits: number | null;
  /** 周期点数与周期百分比同源：本机采样差值（token 序列只作参考文字）。无本地样本 = null。 */
  periodSource: "local" | null;
  notices: Array<{ kind: string; text: string }>;
}

/** detect：只露浏览器 id/label/family，剥掉 exe 与 userDataDir（GUI 不需要本机路径）。 */
export interface Detection {
  browsers: Array<{ id: BrowserId; label: string; family: BrowserFamily }>;
  adapters: AdapterId[];
  preferred: AdapterId | null;
}

export type LoginPhase = "launching" | "waiting-login" | "verifying" | "closing";

export interface LoginState {
  active: boolean;
  done: boolean;
  phase?: LoginPhase;
  secondsLeft?: number;
  ok?: boolean;
  message?: string;
  storage?: "dpapi" | "session";
}

export type LoginResult = { ok: true; storage?: "dpapi" | "session" } | { ok: false; kind: QuotaErrorKind; message: string };

export interface ActionResult {
  ok: boolean;
  message?: string;
}

/** 手写 client 接口：JSON Schema 的 Input/Output 在类型上是 unknown，GUI store 统一 cast。 */
export interface QuotaRpcClient {
  status(input: { force?: boolean }): Promise<QuotaPanelData>;
  detect(input: Record<string, never>): Promise<Detection>;
  loginStart(input: { adapter: AdapterId }): Promise<ActionResult>;
  loginState(input: Record<string, never>): Promise<LoginState>;
  loginCancel(input: Record<string, never>): Promise<ActionResult>;
  submitCookie(input: { cookie: string }): Promise<LoginResult>;
  forget(input: Record<string, never>): Promise<ActionResult>;
}

const object = (properties: Record<string, unknown>, required: string[] = []) =>
  ({ type: "object", properties, required, additionalProperties: false });

// 输出必须是「任意对象」：host 会用 schema 校验 handler 返回值（见 rpc.invalid_output），
// 空 properties + additionalProperties:false 会把真实 DTO 全部判为非法。
const output = { type: "object" };

/**
 * Definition 只是协议身份：server 与 GUI 各自打包一份同 id/schema 的普通对象即可，
 * host 按 id 解析，不依赖对象同一性。故这里不需要 Rpc.define 的运行时实现。
 * RPC id 必须是不含 `/` 的单路径段：Desktop 2.6.0 的 `Server.RpcAsync` 按
 * `/api/rpc/{rpcId}/{method}` 取段（含 `/` 会被拒：invalid rpcId or method segment），
 * 故这里独立于 server 插件 id（PLUGIN_ID）使用 `alibabatokenplan.quota`。
 */
export const QuotaRpc = {
  id: "alibabatokenplan.quota",
  methods: {
    status: { input: object({ force: { type: "boolean" } }), output },
    detect: { input: object({}), output },
    loginStart: { input: object({ adapter: { type: "string" } }, ["adapter"]), output },
    loginState: { input: object({}), output },
    loginCancel: { input: object({}), output },
    submitCookie: { input: object({ cookie: { type: "string" } }, ["cookie"]), output },
    forget: { input: object({}), output },
  },
  events: {},
} as unknown as Rpc.PortableDefinition;
