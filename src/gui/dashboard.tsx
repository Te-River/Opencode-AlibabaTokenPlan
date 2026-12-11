/** @jsxImportSource solid-js */
// Dashboard：Desktop 面板与 Settings 页共用。视觉：卡片化、半透明层次、全部内联 style（深浅主题通用）。
// 数据全部来自 QuotaStore 的 DTO；这里不 import core 运行时、不碰 Node。

import { For, Show, createSignal } from "solid-js";
import type { JSX } from "solid-js";
import type { Context } from "@opencode/plugin/gui";
import type { AdapterId } from "../core/quota/types";
import type { LoginPhase, QuotaPanelData, QuotaPanelOffer } from "../shared/rpc";
import type { QuotaStore } from "./store";
import {
  PALETTE,
  clockText,
  consumedCredits,
  consumedPercent,
  creditsPair,
  discountFolds,
  percent,
  periodBarSegments,
  remainingOf,
  remainingShare,
  severityColor,
  shortDuration,
  tokenTotal,
} from "./format";

const CARD: JSX.CSSProperties = {
  margin: "0",
  padding: "12px 14px",
  "border-radius": "10px",
  background: "rgba(127,127,127,0.10)",
  border: "1px solid rgba(127,127,127,0.18)",
};
const MONO: JSX.CSSProperties = {
  "font-family": "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
  "letter-spacing": "0.2px",
};
const BTN: JSX.CSSProperties = {
  display: "inline-flex",
  "align-items": "center",
  "justify-content": "center",
  "border-radius": "6px",
  border: "1px solid rgba(127,127,127,0.35)",
  background: "transparent",
  color: "inherit",
  "font-size": "12px",
  padding: "4px 10px",
  cursor: "pointer",
  "white-space": "nowrap",
};
const BTN_PRIMARY: JSX.CSSProperties = { ...BTN, background: "rgba(127,127,127,0.18)" };
const TEXT_BTN: JSX.CSSProperties = {
  border: "none",
  background: "transparent",
  color: "inherit",
  opacity: 0.75,
  "font-size": "12px",
  padding: "0",
  cursor: "pointer",
  "text-decoration": "underline",
  "white-space": "nowrap",
};
const PILL: JSX.CSSProperties = {
  padding: "2px 8px",
  "border-radius": "999px",
  background: "rgba(127,127,127,0.18)",
  "font-size": "12px",
  "white-space": "nowrap",
};
/** 折扣组头（11px 次要色，单行截断）；来源段沿用同色，只加下划线表示可点。 */
const GROUP_META: JSX.CSSProperties = {
  "font-size": "11px",
  opacity: 0.55,
  "min-width": 0,
  overflow: "hidden",
  "text-overflow": "ellipsis",
  "white-space": "nowrap",
};
const GROUP_META_LINK: JSX.CSSProperties = {
  color: "inherit",
  "text-decoration": "underline",
  cursor: "pointer",
};
/** 组底来源行：与组头同层级，块级才能让 `<a>` 也走 ellipsis。 */
const GROUP_SOURCE: JSX.CSSProperties = {
  ...GROUP_META,
  display: "block",
  "margin-top": "4px",
};
const INPUT: JSX.CSSProperties = {
  width: "100%",
  "box-sizing": "border-box",
  padding: "6px 8px",
  "border-radius": "6px",
  border: "1px solid rgba(127,127,127,0.35)",
  background: "transparent",
  color: "inherit",
  "font-size": "12px",
  outline: "none",
};
const ELLIPSIS: JSX.CSSProperties = {
  "min-width": 0,
  overflow: "hidden",
  "text-overflow": "ellipsis",
  "white-space": "nowrap",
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

const MAX_OFFERS = 8;

/** 既无活动名又无时段的折扣落进同一个空 key 桶；组头没有任何可显示信息时才用它兜底。 */
const OTHERS_LABEL = "其他优惠";

interface OfferGroup {
  key: string;
  label: string;
  window?: NonNullable<QuotaPanelOffer["window"]>;
  note?: string;
  links: string[];
  offers: QuotaPanelOffer[];
}

/** 同活动 + 同时段 + 同折扣归一组（共享信息上移到组头）；组序 = server 数组首次出现顺序，绝不按折扣重排。 */
function groupOffers(offers: readonly QuotaPanelOffer[]): OfferGroup[] {
  const groups = new Map<string, OfferGroup>();
  for (const offer of offers) {
    const window = offer.window;
    const key = `${offer.label}\u0000${window?.start ?? ""}\u0000${window?.end ?? ""}\u0000${offer.factor ?? ""}`;
    let group = groups.get(key);
    if (!group) {
      group = { key, label: offer.label ?? "", window, note: offer.note, links: [], offers: [] };
      groups.set(key, group);
    }
    group.offers.push(offer);
    for (const link of offer.links ?? []) if (!group.links.includes(link)) group.links.push(link);
    group.window ??= window;
    group.note ??= offer.note;
  }
  return [...groups.values()];
}

/** 组头：只有折扣名与时段（来源挪到组底单独一行，避免长文案把组头挤到换行）。 */
function headParts(group: OfferGroup): string[] {
  const parts: string[] = [];
  if (group.label) parts.push(group.label);
  if (group.window?.start || group.window?.end) {
    parts.push(`${group.window?.start ?? ""}–${group.window?.end ?? ""}`);
  }
  return parts.length > 0 ? parts : [OTHERS_LABEL];
}

/** 组底来源行文案：优先 note（core 侧 note 自带「官方文档 · …」），无 note 但有链接时落回「官方文档」。 */
function groupSource(group: OfferGroup): string | undefined {
  return group.note ?? (group.links[0] ? "官方文档" : undefined);
}

function storageText(storage: "dpapi" | "session" | "none"): string {
  if (storage === "dpapi") return "凭证已加密保存";
  if (storage === "session") return "仅本次会话";
  return "凭证未保存";
}

/** 三张指标卡的第二行：8px 圆角进度条，用 flex 子块表达填充，不用字符画。 */
const BAR_TRACK: JSX.CSSProperties = {
  display: "flex",
  width: "100%",
  height: "8px",
  "border-radius": "999px",
  overflow: "hidden",
  background: "rgba(127,127,127,0.25)",
};
/** 月额度条右段（已用）的灰；周期条空轨直接用 BAR_TRACK 底色。 */
const BAR_USED = "rgba(127,127,127,0.42)";

/** 月额度条：白「未用」0→R（currentColor）+ 灰「已用」R→100。画法保持不变。 */
function MeterBar(props: { usedPercent: number }): JSX.Element {
  return (
    <div style={BAR_TRACK}>
      <div style={{ width: `${remainingShare(props.usedPercent)}%`, background: "currentColor", opacity: 0.85 }} />
      <div style={{ flex: "1 1 auto", background: BAR_USED }} />
    </div>
  );
}

/**
 * 周期条：白 0→R（与月额度条同一剩余、同一色、同一长度）→ 彩段 R→R+P（本期消耗，紧贴白段右端）
 * → 空轨 R+P→100。白+彩 = 本期开始那一刻的剩余；本期无样本（P 为 null）就只剩白 + 空轨。
 */
function PeriodBar(props: { remaining: number; period: number | null | undefined; periodColor: string }): JSX.Element {
  const seg = () => periodBarSegments(props.remaining, props.period);
  return (
    <div style={BAR_TRACK}>
      <div style={{ width: `${seg().remaining}%`, background: "currentColor", opacity: 0.85 }} />
      <Show when={seg().period > 0}>
        <div style={{ width: `${seg().period}%`, background: props.periodColor }} />
      </Show>
      <div style={{ flex: "1 1 auto" }} />
    </div>
  );
}

function MetricCard(props: {
  label: string;
  value: string;
  valueColor?: string;
  mutedValue?: boolean;
  /** 月额度条：本月已用%（左亮右灰）。 */
  usedPercent?: number;
  /** 周期条（近 7 天 / 近 5 小时）：白段与月额度条同源 `remaining`，彩段只画本期新增 `percent`。 */
  period?: { remaining: number; percent: number | null | undefined; color: string };
  /** 进度条下方信息行：月额度两行（重置+点数 / 合计 Token），周期一行；空段不渲染。 */
  infoRows?: Array<{ left?: string; right?: string; rightColor?: string }>;
}): JSX.Element {
  return (
    <div style={CARD}>
      <div style={{ display: "flex", "align-items": "baseline", "justify-content": "space-between", gap: "8px" }}>
        <span style={{ "font-size": "13px", opacity: 0.65 }}>{props.label}</span>
        <span
          style={{
            "font-size": props.mutedValue ? "13px" : "16px",
            "font-weight": props.mutedValue ? "400" : "600",
            color: props.valueColor ?? "inherit",
            opacity: props.mutedValue ? 0.6 : 1,
            "white-space": "nowrap",
          }}
        >
          {props.value}
        </span>
      </div>
      <Show when={props.usedPercent !== undefined}>
        <div style={{ "margin-top": "8px" }}>
          <MeterBar usedPercent={props.usedPercent!} />
        </div>
      </Show>
      <Show when={props.period}>
        {(period) => (
          <div style={{ "margin-top": "8px" }}>
            <PeriodBar remaining={period().remaining} period={period().percent} periodColor={period().color} />
          </div>
        )}
      </Show>
      <For each={(props.infoRows ?? []).filter((row) => row.left || row.right)}>
        {(row) => (
          <div
            style={{
              display: "flex",
              "align-items": "baseline",
              "justify-content": "space-between",
              gap: "8px",
              "margin-top": "6px",
              "min-width": 0,
            }}
          >
            <Show when={row.left}>
              <span style={{ ...ELLIPSIS, "font-size": "12px" }}>{row.left}</span>
            </Show>
            <Show when={row.right}>
              <span
                style={{
                  ...MONO,
                  "font-size": "12px",
                  "text-align": "right",
                  "white-space": "nowrap",
                  color: row.rightColor ?? PALETTE.muted,
                }}
              >
                {row.right}
              </span>
            </Show>
          </div>
        )}
      </For>
    </div>
  );
}

function EmptyCard(props: { title: string; message?: string }): JSX.Element {
  return (
    <div style={CARD}>
      <div style={{ "font-size": "13px", "font-weight": "600" }}>{props.title}</div>
      <Show when={props.message}>
        <div style={{ "font-size": "12px", opacity: 0.6, "margin-top": "4px" }}>{props.message}</div>
      </Show>
    </div>
  );
}

function UsageCards(props: { store: QuotaStore }): JSX.Element {
  const data = () => props.store.data();
  const now = Date.now();

  return (
    <Show when={data()} fallback={<EmptyCard title="加载中…" />}>
      {(d) => {
        const quota = d().quota;
        if (!quota.ok) {
          const unauthorized = quota.error?.kind === "unauthorized" || quota.source === null;
          return <EmptyCard title={unauthorized ? "未授权" : "暂无数据"} message={quota.error?.message} />;
        }
        const w = quota.window;
        if (!w) {
          return (
            <EmptyCard
              title="暂无额度数据"
              message={quota.plan?.status ? `套餐 ${quota.plan.status}` : undefined}
            />
          );
        }

        const usage = d().usage;
        const monthTotal = tokenTotal(usage.monthTokens);
        const weekday = usage.weekUsedPercent;
        const fiveHour = usage.fiveHourUsedPercent;
        // 周期无样本（缺字段 / null / NaN）时只画白 + 空轨，数值写「数据采集中」。
        const weekdayMissing = weekday === undefined || !Number.isFinite(weekday);
        const fiveHourMissing = fiveHour === undefined || !Number.isFinite(fiveHour);
        // 周期条的白段与月额度条同源（同一个剩余百分比数值、同一 currentColor、同一长度）。
        const monthRemaining = remainingShare(w.usedPercent);

        // 点数来自 server（credits / 两档消耗）；字段缺失或为 null 就只少渲染该段，不显示 null/NaN、也不猜数。
        const credits = d().credits;
        const weekCredits = d().weekConsumedCredits;
        const fiveHourCredits = d().fiveHourConsumedCredits;

        // 月额度第 1 副行左侧：`重置 2026-12-30 00:00`；缺 resetTime 退回倒计时，再缺就省略该段。
        const monthReset = w.resetTime
          ? `重置 ${w.resetTime.slice(0, 16)}`
          : w.resetAtMs !== null
            ? `重置 ${shortDuration(Math.max(0, w.resetAtMs - now))} 后`
            : "";

        return (
          <div
            style={{
              display: "grid",
              "grid-template-columns": "repeat(auto-fit, minmax(260px, 1fr))",
              gap: "12px",
              "align-items": "start",
            }}
          >
            <MetricCard
              label="月额度"
              value={percent(remainingOf(w.usedPercent))}
              valueColor={severityColor(w.usedPercent)}
              usedPercent={w.usedPercent}
              infoRows={[
                {
                  left: monthReset || undefined,
                  right: creditsPair(credits?.remaining, credits?.total) || undefined,
                },
                { left: monthTotal ? `合计 ${monthTotal}` : undefined },
              ]}
            />
            <MetricCard
              label="近 7 天"
              value={weekdayMissing ? "数据采集中" : consumedPercent(weekday)}
              valueColor={weekdayMissing ? undefined : PALETTE.warning}
              mutedValue={weekdayMissing}
              period={{ remaining: monthRemaining, percent: weekday, color: PALETTE.warning }}
              infoRows={[
                {
                  left: tokenTotal(usage.weekTokens) ? `合计 ${tokenTotal(usage.weekTokens)}` : undefined,
                  right: consumedCredits(weekCredits) || undefined,
                  rightColor: PALETTE.warning,
                },
              ]}
            />
            <MetricCard
              label="近 5 小时"
              value={fiveHourMissing ? "数据采集中" : consumedPercent(fiveHour)}
              valueColor={fiveHourMissing ? undefined : PALETTE.cyan}
              mutedValue={fiveHourMissing}
              period={{ remaining: monthRemaining, percent: fiveHour, color: PALETTE.cyan }}
              infoRows={[
                {
                  left: tokenTotal(usage.fiveHourTokens)
                    ? `合计 ${tokenTotal(usage.fiveHourTokens)}`
                    : undefined,
                  right: consumedCredits(fiveHourCredits) || undefined,
                  rightColor: PALETTE.cyan,
                },
              ]}
            />
          </div>
        );
      }}
    </Show>
  );
}

function DiscountSection(props: { ctx: Context; store: QuotaStore }): JSX.Element {
  // 顺序信任 server（官方页面顺序）：不重排，只按返回顺序截断前 MAX_OFFERS 项。
  const all = () => props.store.data()?.offers ?? [];
  const visible = () => all().slice(0, MAX_OFFERS);
  const hidden = () => Math.max(0, all().length - MAX_OFFERS);
  const groups = () => groupOffers(visible());

  return (
    <section style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
      <div style={{ display: "flex", "align-items": "baseline", "justify-content": "space-between", gap: "8px" }}>
        <span style={{ "font-size": "13px", "font-weight": "600" }}>模型折扣</span>
        <span style={{ "font-size": "11px", opacity: 0.55 }}>官方顺序</span>
      </div>
      <Show
        when={visible().length > 0}
        fallback={<div style={{ "font-size": "11px", opacity: 0.55 }}>暂无折扣窗口数据</div>}
      >
        <div
          style={{
            display: "grid",
            "grid-template-columns": "repeat(auto-fill, minmax(320px, 1fr))",
            // 行间距 10px 表达「组与组之间」，列间距保持 8px；组头不再混进模型行右侧。
            gap: "10px 8px",
            "align-items": "start",
          }}
        >
          <For each={groups()}>
            {(group) => {
              const source = groupSource(group);
              const link = group.links[0];
              return (
                <div style={{ display: "flex", "flex-direction": "column", "min-width": 0 }}>
                  <div style={GROUP_META}>{headParts(group).join(" · ")}</div>
                  <div style={{ display: "flex", "flex-direction": "column", gap: "4px", "margin-top": "4px" }}>
                    <For each={group.offers}>
                      {(offer) => (
                        <div style={{ display: "flex", "align-items": "center", gap: "8px", "min-width": 0 }}>
                          <span
                            style={{
                              ...MONO,
                              "font-size": "13px",
                              flex: "1 1 auto",
                              "min-width": 0,
                              overflow: "hidden",
                              "text-overflow": "ellipsis",
                              "white-space": "nowrap",
                            }}
                          >
                            {offer.model}
                          </span>
                          <Show when={offer.factor !== undefined}>
                            <span style={PILL}>{discountFolds(offer.factor)}</span>
                          </Show>
                        </div>
                      )}
                    </For>
                  </div>
                  <Show when={source}>
                    <Show
                      when={link}
                      fallback={
                        <div style={GROUP_SOURCE}>{source}</div>
                      }
                    >
                      {(href) => (
                        <a
                          style={{ ...GROUP_SOURCE, ...GROUP_META_LINK }}
                          onClick={() => props.ctx.system.openExternal(href())}
                        >
                          {source}
                        </a>
                      )}
                    </Show>
                  </Show>
                </div>
              );
            }}
          </For>
        </div>
        <Show when={hidden() > 0}>
          <div style={{ "font-size": "11px", opacity: 0.55 }}>还有 {hidden()} 项</div>
        </Show>
      </Show>
    </section>
  );
}

/** A 正在落地的自动恢复状态：DTO 未声明前按缺失处理（不显示）。 */
function recoveryFailed(auth: QuotaPanelData["auth"] | undefined): boolean {
  const recovery = (auth as { recovery?: { attemptedAt?: number | null; ok?: boolean | null } } | undefined)
    ?.recovery;
  return recovery?.ok === false && recovery.attemptedAt !== null && recovery.attemptedAt !== undefined;
}

/** 自动恢复失败提示：已授权 / 未授权卡片共用（ok=true/null/缺失均不显示）。 */
function RecoveryHint(props: { auth: QuotaPanelData["auth"] | undefined }): JSX.Element {
  return (
    <Show when={recoveryFailed(props.auth)}>
      <div style={{ "font-size": "11px", color: PALETTE.warning, "margin-top": "6px" }}>
        自动恢复失败 · 请重新授权
      </div>
    </Show>
  );
}

export function AuthorizationPanel(props: { store: QuotaStore; heading?: boolean }): JSX.Element {
  const [showAdapters, setShowAdapters] = createSignal(false);
  const [showCookie, setShowCookie] = createSignal(false);
  const [cookie, setCookie] = createSignal("");

  const auth = () => props.store.data()?.auth;
  const login = () => props.store.login();
  const authorized = () => auth()?.state === "authorized";

  function onAuthorize(): void {
    setShowCookie(false);
    setShowAdapters(true);
    void props.store.detect();
  }

  // 重新授权：先清旧凭证，再拉本次真实适配器；不要求用户先去设置页。
  async function onReauthorize(): Promise<void> {
    setShowCookie(false);
    setShowAdapters(false);
    await props.store.forget();
    await props.store.detect();
    setShowAdapters(true);
  }

  function onPickAdapter(adapter: AdapterId): void {
    if (adapter === "manual-paste") {
      setShowAdapters(false);
      setShowCookie(true);
      return;
    }
    setShowAdapters(false);
    void props.store.startLogin(adapter);
  }

  function submitCookie(): void {
    const value = cookie();
    setCookie("");
    void props.store.submitCookie(value);
  }

  return (
    <section style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
      <Show when={props.heading !== false}>
        <div style={{ "font-size": "13px", "font-weight": "600" }}>授权</div>
      </Show>

      <Show when={login()}>
        {(state) => (
          <div
            style={{
              ...CARD,
              display: "flex",
              "align-items": "center",
              "justify-content": "space-between",
              gap: "8px",
            }}
          >
            <div style={{ display: "flex", "flex-direction": "column", gap: "2px", "min-width": 0 }}>
              <span style={{ "font-size": "12px" }}>{PHASE_LABEL[state().phase ?? "waiting-login"]}</span>
              <Show when={state().secondsLeft !== undefined}>
                <span style={{ "font-size": "11px", opacity: 0.55 }}>约 {state().secondsLeft}s 后超时</span>
              </Show>
            </div>
            <button type="button" style={BTN} onClick={() => void props.store.cancelLogin()}>
              取消
            </button>
          </div>
        )}
      </Show>

      <Show when={!login() && authorized()}>
        <div style={CARD}>
          <div style={{ ...ELLIPSIS, "font-size": "12px", opacity: 0.75 }}>
            已授权 · {auth()?.source ?? "—"} · {storageText(auth()!.storage)}
          </div>
          <RecoveryHint auth={auth()} />
          <div style={{ display: "flex", "align-items": "center", gap: "8px", "flex-wrap": "wrap", "margin-top": "8px" }}>
            <button type="button" style={BTN_PRIMARY} onClick={() => void onReauthorize()} disabled={props.store.busy()}>
              {props.store.busy() ? "处理中…" : "重新授权"}
            </button>
            <button type="button" style={BTN} onClick={() => void props.store.forget()} disabled={props.store.busy()}>
              退出登录
            </button>
          </div>
        </div>
      </Show>

      <Show when={!login() && !authorized()}>
        <div style={CARD}>
          <div style={{ "font-size": "13px", "font-weight": "600" }}>
            {auth()?.state === "expired" ? "授权已过期" : "未授权"}
          </div>
          <div style={{ "font-size": "12px", opacity: 0.6, "margin-top": "4px", "line-height": "1.45" }}>
            授权后读取百炼 Token Plan 额度与折扣；凭证只保存在本机，不回显。
          </div>
          <RecoveryHint auth={auth()} />
          <div style={{ display: "flex", "align-items": "center", gap: "8px", "flex-wrap": "wrap", "margin-top": "8px" }}>
            <button type="button" style={BTN_PRIMARY} onClick={onAuthorize} disabled={props.store.busy()}>
              {props.store.busy() ? "授权中…" : "授权"}
            </button>
            <button type="button" style={BTN} onClick={() => setShowCookie((value) => !value)}>
              粘贴 Cookie
            </button>
          </div>

          <Show when={showAdapters()}>
            <div style={{ display: "flex", "flex-direction": "column", gap: "6px", "margin-top": "8px" }}>
              <div style={{ "font-size": "11px", opacity: 0.55 }}>选择授权方式：</div>
              <div style={{ display: "flex", gap: "6px", "flex-wrap": "wrap" }}>
                <For each={props.store.detection()?.adapters ?? []}>
                  {(adapter) => (
                    <button type="button" style={BTN} onClick={() => onPickAdapter(adapter)} disabled={props.store.busy()}>
                      {ADAPTER_LABEL[adapter] ?? adapter}
                      {props.store.detection()?.preferred === adapter ? "（推荐）" : ""}
                    </button>
                  )}
                </For>
              </div>
              <Show when={(props.store.detection()?.adapters ?? []).length === 0}>
                <div style={{ "font-size": "11px", opacity: 0.55 }}>未检测到可用浏览器，请使用粘贴 Cookie。</div>
              </Show>
            </div>
          </Show>

          <Show when={showCookie()}>
            <div style={{ display: "flex", "flex-direction": "column", gap: "6px", "margin-top": "8px" }}>
              <input
                type="password"
                autocomplete="off"
                placeholder="粘贴控制台 Cookie（不回显）"
                value={cookie()}
                onInput={(event) => setCookie(event.currentTarget.value)}
                style={INPUT}
                disabled={props.store.busy()}
              />
              <div>
                <button type="button" style={BTN} onClick={submitCookie} disabled={props.store.busy()}>
                  提交 Cookie
                </button>
              </div>
            </div>
          </Show>

          <Show when={props.store.authError()}>
            {(message) => (
              <div style={{ "font-size": "12px", color: PALETTE.error, "margin-top": "8px" }}>{message()}</div>
            )}
          </Show>
        </div>
      </Show>
    </section>
  );
}

/** `fromCache` 尚未进入共享 DTO（A 落地中）：缺失按 false。 */
function isCached(data: QuotaPanelData | null): boolean {
  return (data as { fromCache?: boolean } | null)?.fromCache === true;
}

function Header(props: { store: QuotaStore; mode: "panel" | "settings" }): JSX.Element {
  const data = () => props.store.data();
  const source = () => data()?.auth.source ?? data()?.quota.source ?? "—";
  const refreshing = () => props.store.refreshing();

  return (
    <div style={{ display: "flex", "align-items": "flex-start", "justify-content": "space-between", gap: "12px" }}>
      <div style={{ "min-width": 0 }}>
        <Show when={props.mode === "panel"}>
          <div style={{ "font-size": "18px", "font-weight": "600", "line-height": "1.2" }}>Token Plan</div>
        </Show>
        <div
          style={{
            "font-size": "12px",
            opacity: 0.6,
            "margin-top": props.mode === "panel" ? "2px" : "0",
            overflow: "hidden",
            "text-overflow": "ellipsis",
            "white-space": "nowrap",
          }}
        >
          v{data()?.version ?? "—"} · 数据源 {source()} · {data() ? clockText(data()!.fetchedAt) : "—"}
          {isCached(data()) ? " · 缓存" : ""}
        </div>
      </div>
      <button
        type="button"
        onClick={() => void props.store.refresh(true)}
        disabled={refreshing()}
        style={{ ...BTN, opacity: refreshing() ? 0.5 : 1, cursor: refreshing() ? "default" : "pointer" }}
      >
        {refreshing() ? "刷新中…" : "刷新"}
      </button>
    </div>
  );
}

export interface DashboardProps {
  ctx: Context;
  store: QuotaStore;
  mode: "panel" | "settings";
}

export function Dashboard(props: DashboardProps): JSX.Element {
  // 服务端提示（含 cache）：最多两条，空文本忽略。
  const notices = () => (props.store.data()?.notices ?? []).filter((notice) => notice.text).slice(0, 2);

  return (
    <div
      style={{
        display: "flex",
        "flex-direction": "column",
        gap: "12px",
        width: "100%",
        "max-width": "1100px",
        margin: "0",
        padding: props.mode === "panel" ? "16px 18px 24px" : "0",
        "min-width": 0,
        "box-sizing": "border-box",
        "overflow-x": "hidden",
        "font-size": "13px",
        color: "inherit",
      }}
    >
      <Header store={props.store} mode={props.mode} />

      <Show when={notices().length > 0}>
        <div
          style={{
            display: "flex",
            "flex-direction": "column",
            gap: "2px",
            "font-size": "12px",
            color: PALETTE.muted,
            "min-width": 0,
          }}
        >
          <For each={notices()}>{(notice) => <span style={ELLIPSIS}>{notice.text}</span>}</For>
        </div>
      </Show>

      <Show when={props.store.error()}>
        {(message) => (
          <div
            style={{
              ...CARD,
              "border-color": PALETTE.error,
              display: "flex",
              "align-items": "center",
              "justify-content": "space-between",
              gap: "8px",
            }}
          >
            <span style={{ "font-size": "12px", color: PALETTE.error, "min-width": 0 }}>
              Server 未连接：{message()}
            </span>
            <button type="button" style={BTN} onClick={() => void props.store.refresh(true)}>
              重试
            </button>
          </div>
        )}
      </Show>

      <UsageCards store={props.store} />
      <DiscountSection ctx={props.ctx} store={props.store} />

      <Show when={props.store.data()}>{() => <AuthorizationPanel store={props.store} />}</Show>
    </div>
  );
}
