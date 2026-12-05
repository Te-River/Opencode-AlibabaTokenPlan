// server <-> GUI 的 RPC 契约与 DTO。运行时零依赖：只 import type（Rpc 类型在编译期擦除）。
// 凭证字段（Cookie/token/DPAPI 密文）绝不进入任何 DTO —— GUI 只拿展示用数据。

import type { Rpc } from "@opencode/plugin";
import type { CredentialState, CredentialStorage } from "../core/quota/credentials";
export type { CredentialState, CredentialStorage };
import type { AdapterId, BrowserFamily, BrowserId, QuotaErrorKind, QuotaSnapshot, QuotaSource } from "../core/quota/types";
import { PLUGIN_ID } from "./id";

/** 折扣行：OfferRule 按 models 展开成每模型一行（GUI 直接渲染，不需要懂 core 形状）。 */
export interface QuotaOffer {
  model: string;
  label: string;
  factor?: number;
  baseFactor?: number;
  window?: { start: string; end: string; tz: string };
  note?: string;
  links: string[];
}

/** GUI 侧对折扣行的命名（与 src/gui/contract.ts 的临时契约一致）。 */
export type QuotaPanelOffer = QuotaOffer;

export interface QuotaUsage {
  monthTokens?: number;
  weekTokens?: number;
  fiveHourTokens?: number;
  weekUsedPercent?: number;
  fiveHourUsedPercent?: number;
  resetTime: string | null;
  resetAtMs: number | null;
}

export interface QuotaPanelData {
  /** 构建期注入的插件版本（__ATP_VERSION__）。 */
  version: string;
  /** 本帧构建时刻（ISO）。 */
  fetchedAt: string;
  auth: {
    state: CredentialState;
    source: QuotaSource | null;
    storage: CredentialStorage;
  };
  quota: QuotaSnapshot;
  usage: QuotaUsage;
  offers: QuotaOffer[];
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
 */
export const QuotaRpc = {
  id: `${PLUGIN_ID}.quota`,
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
