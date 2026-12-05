/** @jsxImportSource solid-js */
// Dashboard：Panel（紧凑）与 SettingsPage（含授权区）共用的同一个组件。
// 数据全部来自 QuotaStore 的 DTO；这里不 import core、不碰 Node。

import { For, Show, createSignal } from "solid-js";
import type { JSX } from "solid-js";
import type { Context } from "@opencode/plugin/gui";
import type { AdapterId, QuotaSource } from "../core/quota/types";
import type { CredentialState } from "../core/quota/credentials";
import type { LoginPhase, QuotaPanelOffer } from "../shared/rpc";
import type { QuotaStore } from "./store";
import {
  PALETTE,
  barSegments,
  clockText,
  consumedPercent,
  discountFolds,
  percent,
  remainingOf,
  resetLabel,
  segmentedBar,
  severityColor,
  storageLabel,
  tokenTotal,
  usageBar,
} from "./format";

const MUTED: JSX.CSSProperties = { color: PALETTE.muted };
const MONO: JSX.CSSProperties = {
  "font-family": "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
  "letter-spacing": "1px",
  "white-space": "pre",
};
const ROW_TITLE: JSX.CSSProperties = {
  display: "flex",
  "justify-content": "space-between",
  "align-items": "baseline",
  gap: "8px",
  "margin-bottom": "2px",
};
const ERROR_BOX: JSX.CSSProperties = {
  display: "flex",
  "align-items": "center",
  "justify-content": "space-between",
  gap: "8px",
  padding: "8px 10px",
  "border-radius": "6px",
  border: `1px solid ${PALETTE.error}`,
  color: PALETTE.error,
};
const LINK: JSX.CSSProperties = {
  color: "inherit",
  "text-decoration": "underline",
  cursor: "pointer",
};
const COLUMN: JSX.CSSProperties = { display: "flex", "flex-direction": "column" };
const WRAP: JSX.CSSProperties = { display: "flex", gap: "6px", "flex-wrap": "wrap" };

const AUTH_STATE_LABEL: Record<CredentialState, string> = {
  authorized: "已授权",
  "awaiting-login": "等待登录",
  "manual-needed": "需要手动授权",
  expired: "凭证已过期",
  none: "未授权",
};
const SOURCE_LABEL: Record<QuotaSource, string> = {
  "browser-session": "浏览器会话",
  firefox: "Firefox 会话",
  manual: "手动粘贴",
  bl: "百炼旁路",
  cache: "本地缓存",
};
const ADAPTER_LABEL: Record<AdapterId, string> = {
  "cdp-own-profile": "启动浏览器登录",
  "firefox-sqlite": "读取 Firefox 会话",
  "manual-paste": "粘贴 Cookie",
  bl: "百炼旁路（bl）",
};
const PHASE_LABEL: Record<LoginPhase, string> = {
  launching: "正在启动浏览器…",
  "waiting-login": "等待浏览器内登录…",
  verifying: "正在校验凭证…",
  closing: "正在关闭浏览器…",
};

function isQwen(model: string): boolean {
  return model.toLowerCase().startsWith("qwen");
}

function factorOf(offer: QuotaPanelOffer): number {
  const factor = offer.factor;
  return factor !== undefined && Number.isFinite(factor) ? factor : Number.POSITIVE_INFINITY;
}

/** qwen 全部在前，其余品牌随后；组内按折数升序、同折按模型名。 */
function orderedOffers(offers: readonly QuotaPanelOffer[]): QuotaPanelOffer[] {
  return [...offers].sort(
    (a, b) =>
      Number(isQwen(b.model)) - Number(isQwen(a.model)) ||
      factorOf(a) - factorOf(b) ||
      a.model.localeCompare(b.model),
  );
}

/** 一条「条 + 值 + 合计」：条按 █/▒/░ 分段上色，周期段颜色由 period-color 指定。 */
function MeterLine(props: {
  bar: string;
  periodColor?: string;
  value: string;
  valueColor?: string;
  total?: string;
}): JSX.Element {
  return (
    <div style={{ display: "flex", "align-items": "baseline", gap: "8px", "flex-wrap": "wrap" }}>
      <span style={MONO}>
        <For each={barSegments(props.bar)}>
          {(segment) => (
            <span
              style={{
                color:
                  segment.kind === "period" ? (props.periodColor ?? PALETTE.warning) : segment.kind === "used" ? PALETTE.muted : "inherit",
              }}
            >
              {segment.text}
            </span>
          )}
        </For>
      </span>
      <span style={{ color: props.valueColor ?? "inherit", "font-variant-numeric": "tabular-nums" }}>{props.value}</span>
      <Show when={props.total}>
        <span style={MUTED}>{props.total}</span>
      </Show>
    </div>
  );
}

function UsageSection(props: { store: QuotaStore }): JSX.Element {
  const data = () => props.store.data();
  const quota = () => data()?.quota;
  const usage = () => data()?.usage;
  const window = () => quota()?.window ?? null;
  const now = Date.now();

  return (
    <section style={{ display: "flex", "flex-direction": "column", gap: "10px" }}>
      <Show when={quota()} fallback={<div style={MUTED}>加载中…</div>}>
        {(q) => (
          <Show
            when={q().ok}
            fallback={
              <div style={{ color: PALETTE.warning }}>
                {q().error?.message ?? "未授权 · 打开 Token Plan 设置完成授权"}
              </div>
            }
          >
            <Show
              when={window()}
              fallback={<div style={MUTED}>{q().plan?.status ? `套餐 ${q().plan.status}` : "暂无月额度数据"}</div>}
            >
              {(w) => (
                <div>
                  <div style={ROW_TITLE}>
                    <span>月额度</span>
                    <span style={MUTED}>{resetLabel(w().resetAtMs, w().resetTime, now)}</span>
                  </div>
                  <MeterLine
                    bar={usageBar(w().usedPercent, 16)}
                    value={`剩 ${percent(remainingOf(w().usedPercent))}`}
                    valueColor={severityColor(w().usedPercent)}
                    total={tokenTotal(usage()?.monthTokens)}
                  />
                </div>
              )}
            </Show>

            <Show when={window()}>
              <div>
                <div style={ROW_TITLE}>
                  <span>近 7 天</span>
                </div>
                <Show
                  when={usage()?.weekUsedPercent !== undefined}
                  fallback={
                    <div style={MUTED}>
                      数据采集中{tokenTotal(usage()?.weekTokens) ? ` · ${tokenTotal(usage()?.weekTokens)}` : ""}
                    </div>
                  }
                >
                  <MeterLine
                    bar={segmentedBar(window()?.usedPercent, usage()?.weekUsedPercent, 16)}
                    periodColor={PALETTE.warning}
                    value={consumedPercent(usage()?.weekUsedPercent)}
                    total={tokenTotal(usage()?.weekTokens)}
                  />
                </Show>
              </div>
              <div>
                <div style={ROW_TITLE}>
                  <span>近 5 小时</span>
                </div>
                <Show
                  when={usage()?.fiveHourUsedPercent !== undefined}
                  fallback={
                    <div style={MUTED}>
                      数据采集中{tokenTotal(usage()?.fiveHourTokens) ? ` · ${tokenTotal(usage()?.fiveHourTokens)}` : ""}
                    </div>
                  }
                >
                  <MeterLine
                    bar={segmentedBar(window()?.usedPercent, usage()?.fiveHourUsedPercent, 16)}
                    periodColor={PALETTE.cyan}
                    value={consumedPercent(usage()?.fiveHourUsedPercent)}
                    total={tokenTotal(usage()?.fiveHourTokens)}
                  />
                </Show>
              </div>
            </Show>
          </Show>
        )}
      </Show>
    </section>
  );
}

function DiscountSection(props: { ctx: Context; store: QuotaStore }): JSX.Element {
  const offers = () => orderedOffers(props.store.data()?.offers ?? []);
  const notices = () => props.store.data()?.notices ?? [];

  return (
    <section style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
      <div style={{ "font-weight": 600 }}>模型折扣</div>
      <Show when={offers().length > 0} fallback={<div style={MUTED}>暂无折扣窗口数据</div>}>
        <For each={offers()}>
          {(offer) => (
            <div style={{ display: "flex", "flex-direction": "column", gap: "2px" }}>
              <div style={{ display: "flex", "align-items": "baseline", gap: "8px", "flex-wrap": "wrap" }}>
                <span>{offer.label}</span>
                <span style={{ color: PALETTE.warning }}>{discountFolds(offer.factor)}</span>
                <Show when={offer.baseFactor !== undefined}>
                  <span style={MUTED}>原价 {discountFolds(offer.baseFactor)}</span>
                </Show>
              </div>
              <div style={MUTED}>{offer.model}</div>
              <Show when={offer.window}>
                {(w) => (
                  <div style={MUTED}>
                    {w().start}–{w().end} · {w().tz}
                  </div>
                )}
              </Show>
              <Show when={offer.note}>
                <div style={MUTED}>{offer.note}</div>
              </Show>
              <Show when={(offer.links ?? []).length > 0}>
                <div style={{ display: "flex", gap: "10px", "flex-wrap": "wrap" }}>
                  <For each={offer.links ?? []}>
                    {(link, index) => (
                      <a style={LINK} onClick={() => props.ctx.system.openExternal(link)}>
                        官方说明{(offer.links ?? []).length > 1 ? ` ${index() + 1}` : ""}
                      </a>
                    )}
                  </For>
                </div>
              </Show>
            </div>
          )}
        </For>
      </Show>
      <Show when={notices().length > 0}>
        <div style={{ display: "flex", "flex-direction": "column", gap: "2px" }}>
          <For each={notices()}>{(notice) => <div style={MUTED}>{notice.text}</div>}</For>
        </div>
      </Show>
    </section>
  );
}

function AuthSection(props: { ctx: Context; store: QuotaStore }): JSX.Element {
  const ui = props.ctx.ui;
  const [showAdapters, setShowAdapters] = createSignal(false);
  const [cookie, setCookie] = createSignal("");

  const auth = () => props.store.data()?.auth;
  const version = () => props.store.data()?.version;
  const login = () => props.store.login();
  const authorized = () => auth()?.state === "authorized";

  function onAuthorize(): void {
    setShowAdapters(true);
    void props.store.detect();
  }

  function onPickAdapter(adapter: AdapterId): void {
    setShowAdapters(false);
    void props.store.startLogin(adapter);
  }

  function submitCookie(): void {
    const value = cookie();
    setCookie("");
    void props.store.submitCookie(value);
  }

  return (
    <section style={{ display: "flex", "flex-direction": "column", gap: "10px" }}>
      <div style={{ "font-weight": 600 }}>授权</div>
      <div style={{ display: "flex", "flex-direction": "column", gap: "2px" }}>
        <div>
          状态：{auth() ? AUTH_STATE_LABEL[auth()!.state] : "读取中…"}
          <Show when={auth()?.source}>
            {(source) => <span style={MUTED}> · 来源 {SOURCE_LABEL[source()]}</span>}
          </Show>
          <Show when={auth()}>
            {(value) => <span style={MUTED}> · {storageLabel(value().storage)}</span>}
          </Show>
        </div>
        <div style={MUTED}>版本 v{version() ?? "—"} · 凭证永不显示在界面上</div>
      </div>

      <Show when={props.store.authError()}>
        {(message) => <div style={{ color: PALETTE.error }}>{message()}</div>}
      </Show>

      <Show when={login()} fallback={null}>
        {(state) => (
          <div style={{ display: "flex", "align-items": "center", gap: "8px", "flex-wrap": "wrap" }}>
            <span>{PHASE_LABEL[state().phase ?? "waiting-login"]}</span>
            <Show when={state().secondsLeft !== undefined}>
              <span style={MUTED}>约 {state().secondsLeft}s 后超时</span>
            </Show>
            <ui.Button size="small" variant="ghost" onClick={() => void props.store.cancelLogin()}>
              取消
            </ui.Button>
          </div>
        )}
      </Show>

      <Show when={!login()}>
        <div style={{ display: "flex", gap: "8px", "flex-wrap": "wrap" }}>
          <ui.Button variant="contrast" size="small" onClick={onAuthorize} busy={props.store.busy()} disabled={props.store.busy()}>
            {authorized() ? "重新授权" : "授权"}
          </ui.Button>
          <Show when={(auth()?.state ?? "none") !== "none"}>
            <ui.Button variant="danger" size="small" onClick={() => void props.store.forget()} disabled={props.store.busy()}>
              退出登录
            </ui.Button>
          </Show>
        </div>
      </Show>

      <Show when={showAdapters()}>
        <div style={COLUMN}>
          <div style={{ ...MUTED, "margin-bottom": "6px" }}>选择授权方式：</div>
          <div style={WRAP}>
            <For each={props.store.detection()?.adapters ?? []}>
              {(adapter) => (
                <ui.Button size="small" variant="neutral" onClick={() => onPickAdapter(adapter)} disabled={props.store.busy()}>
                  {ADAPTER_LABEL[adapter] ?? adapter}
                  {props.store.detection()?.preferred === adapter ? "（推荐）" : ""}
                </ui.Button>
              )}
            </For>
          </div>
          <Show when={(props.store.detection()?.adapters ?? []).length === 0}>
            <div style={{ ...MUTED, "margin-top": "6px" }}>未检测到可用浏览器，请使用下方粘贴 Cookie。</div>
          </Show>
        </div>
      </Show>

      <div style={{ display: "flex", "flex-direction": "column", gap: "6px" }}>
        <ui.TextInput
          label="粘贴控制台 Cookie（不回显）"
          type="password"
          value={cookie()}
          onInput={setCookie}
          onSubmit={submitCookie}
          disabled={props.store.busy()}
        />
        <div>
          <ui.Button size="small" variant="neutral" onClick={submitCookie} disabled={props.store.busy()}>
            提交 Cookie
          </ui.Button>
        </div>
      </div>
    </section>
  );
}

export interface DashboardProps {
  ctx: Context;
  store: QuotaStore;
  mode: "panel" | "settings";
}

export function Dashboard(props: DashboardProps): JSX.Element {
  const ui = props.ctx.ui;

  return (
    <div
      style={{
        display: "flex",
        "flex-direction": "column",
        gap: props.mode === "panel" ? "12px" : "18px",
        "font-size": props.mode === "panel" ? "12px" : "13px",
      }}
    >
      <Show when={props.mode === "panel"}>
        <div style={{ display: "flex", "align-items": "center", "justify-content": "space-between", gap: "8px" }}>
          <span style={{ "font-weight": 600 }}>Token Plan</span>
          <ui.Button size="small" variant="ghost" onClick={() => void props.store.refresh(true)} busy={props.store.refreshing()}>
            刷新
          </ui.Button>
        </div>
      </Show>

      <Show when={props.store.error()}>
        {(message) => (
          <div style={ERROR_BOX}>
            <span>Server 未连接：{message()}</span>
            <ui.Button size="small" variant="neutral" onClick={() => void props.store.refresh(true)}>
              重试
            </ui.Button>
          </div>
        )}
      </Show>

      <UsageSection store={props.store} />
      <DiscountSection ctx={props.ctx} store={props.store} />

      <Show when={props.mode === "panel" && props.store.data() !== null && !props.store.data()!.quota.ok}>
        <ui.Button size="small" variant="neutral" onClick={() => props.ctx.layout.settings("tokenplan")}>
          打开设置授权
        </ui.Button>
      </Show>

      <Show when={props.mode === "settings"}>
        <AuthSection ctx={props.ctx} store={props.store} />
      </Show>

      <Show when={props.store.data()}>
        {(value) => (
          <div style={MUTED}>
            更新于 {clockText(value().fetchedAt)} · v{value().version}
          </div>
        )}
      </Show>
    </div>
  );
}
