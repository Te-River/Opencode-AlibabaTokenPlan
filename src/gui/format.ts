// GUI 纯格式化：与 TUI（src/tui/format.ts）相同的字符规则与文案口径，但独立实现，
// 不 import core / tui 运行时，保证 GUI bundle 里没有 Node 代码。
// 规则：未用 `█` 实心、周期消耗 `▒`、已用 `░` 虚；百分比一位小数；消耗量带负号；token 用全称 `Token`。

export const DASH = "—";

export type QuotaSeverity = "success" | "warning" | "error";

/** 与 TUI 相同的语义色板（主题不可用时的十六进制回退）。 */
export const PALETTE = {
  muted: "#7F848E",
  success: "#98C379",
  warning: "#E5C07B",
  error: "#E06C75",
  cyan: "#56B6C2",
} as const;

/** 已用比例 → 语义色档位：<70 success、70–<90 warning、>=90 error；非法值 null。 */
export function quotaSeverity(usedPercent: number | null | undefined): QuotaSeverity | null {
  if (usedPercent === null || usedPercent === undefined || !Number.isFinite(usedPercent)) return null;
  if (usedPercent >= 90) return "error";
  if (usedPercent >= 70) return "warning";
  return "success";
}

export function severityColor(usedPercent: number | null | undefined): string {
  const severity = quotaSeverity(usedPercent);
  return severity ? PALETTE[severity] : "inherit";
}

/** 百分比：一位小数；非法值 → `—`。 */
export function percent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return DASH;
  return `${value.toFixed(1)}%`;
}

/** 一位小数收敛：条宽与百分比文案共用，避免浮点尾巴（90.1 + 1.6 → 8.299999…）。 */
function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** 剩余百分比一律由已用推导：round1(100 − used)，避免「已用 84.0 + 剩 15.9 = 99.9」。 */
export function remainingOf(usedPercent: number): number {
  return round1(100 - usedPercent);
}

/** 月额度条：`█` 未用（实心亮色）在左，`░` 已用（虚、灰）在右。 */
export function usageBar(usedPercent: number | null | undefined, width = 16): string {
  if (usedPercent === null || usedPercent === undefined || !Number.isFinite(usedPercent)) return "";
  const clamped = Math.max(0, Math.min(100, usedPercent));
  const used = Math.round((clamped / 100) * width);
  return "█".repeat(width - used) + "░".repeat(used);
}

/** 消耗量百分比：带负号表示已消耗，一位小数，零也带符号（`-0.0%`）。 */
export function consumedPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return DASH;
  return `-${Math.abs(value).toFixed(1)}%`;
}

export type BarSegmentKind = "unused" | "period" | "used";

export interface BarSegment {
  kind: BarSegmentKind;
  text: string;
}

/**
 * 叠加条切段：`█` 未用 / `▒` 该周期消耗 / `░` 已用。GUI 逐段上色（周期段 7 天黄、5h 青）。
 */
export function barSegments(bar: string): BarSegment[] {
  const segments: BarSegment[] = [];
  for (const char of bar) {
    const kind: BarSegmentKind = char === "█" ? "unused" : char === "▒" ? "period" : "used";
    const last = segments[segments.length - 1];
    if (last && last.kind === kind) last.text += char;
    else segments.push({ kind, text: char });
  }
  return segments;
}

/**
 * 叠加条：未用 █（round(remaining% × width)）→ 周期消耗 ▒（>0 至少 1 格）→ 已用 ░；总宽固定。
 * 周期百分比用未取整的原始差值判断，与 TUI 一致。
 */
export function segmentedBar(
  monthUsedPercent: number | null | undefined,
  periodUsedPercent: number | null | undefined,
  width = 16,
): string {
  if (monthUsedPercent === null || monthUsedPercent === undefined || !Number.isFinite(monthUsedPercent)) return "";
  const used = Math.max(0, Math.min(100, monthUsedPercent));
  const unused = Math.round(((100 - used) / 100) * width);
  const period =
    periodUsedPercent === null || periodUsedPercent === undefined || !Number.isFinite(periodUsedPercent)
      ? 0
      : Math.max(0, periodUsedPercent);
  const wanted = period > 0 ? Math.max(1, Math.round((period / 100) * width)) : 0;
  const span = Math.min(width - unused, wanted);
  return "█".repeat(unused) + "▒".repeat(span) + "░".repeat(width - unused - span);
}

/** 百分比裁到 0–100；null/undefined/NaN 一律按 0（没有数据就不画填充）。 */
function clampPercent(value: number | null | undefined): number {
  if (value === null || value === undefined || !Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, value));
}

/**
 * 当前剩余百分比（一位小数）：月额度条白段与周期条白段共用，保证两处长度/起点完全一致，
 * 且与月额度主数值 `remainingOf` 同口径。
 */
export function remainingShare(usedPercent: number | null | undefined): number {
  return round1(100 - clampPercent(usedPercent));
}

/**
 * 周期条分段宽度（%）：白 `remaining` 0→R、彩 `period` R→R+P、`track` 空轨 R+P→100。
 * R = 当前剩余（与月额度条同源），P = 本期消耗；P 缺失（无样本）按 0，且 R+P 不越过 100。
 */
export function periodBarSegments(
  remainingPercent: number | null | undefined,
  periodPercent: number | null | undefined,
): { remaining: number; period: number; track: number } {
  const remaining = round1(clampPercent(remainingPercent));
  const period = Math.min(round1(clampPercent(periodPercent)), round1(100 - remaining));
  return { remaining, period, track: round1(100 - remaining - period) };
}

/** 点数千分位（整数、无单位）。 */
function grouped(value: number): string {
  return Math.round(value).toLocaleString("zh-CN");
}

/** 消耗点数：负号 + 千分位、无「点」字（`-4,292`；0 也照实写 `-0`）；非法值 → ""，调用方据此不渲染该段。 */
export function consumedCredits(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "";
  return `-${grouped(Math.abs(value))}`;
}

/** 点数用量 `剩余/总额`（千分位、无「点」字，如 `40,708/45,000`）；任一缺失 → ""，该段整段省略。 */
export function creditsPair(remaining: number | null | undefined, total: number | null | undefined): string {
  if (remaining === null || remaining === undefined || !Number.isFinite(remaining)) return "";
  if (total === null || total === undefined || !Number.isFinite(total)) return "";
  return `${grouped(remaining)}/${grouped(total)}`;
}

/** token 数量文字：<1e3 → 整数，其余 K/M/B 两位小数，单位全称 `Token`；非法值 → ""。 */
export function tokenTotal(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "";
  const n = Math.max(0, value);
  if (n < 1e3) return `${Math.round(n)} Token`;
  if (n < 1e6) return `${(n / 1e3).toFixed(2)}K Token`;
  if (n < 1e9) return `${(n / 1e6).toFixed(2)}M Token`;
  return `${(n / 1e9).toFixed(2)}B Token`;
}

const MINUTE_MS = 60_000;
const DAY_MIN = 24 * 60;

/** 倒计时短横串：`47s` / `5h23m` / `10d2h`，与 core/rules fmtShortDur 同规则（独立实现）。 */
export function shortDuration(msRemaining: number): string {
  if (msRemaining <= 0) return "0s";
  if (msRemaining < MINUTE_MS) return `${Math.ceil(msRemaining / 1000)}s`;
  const total = Math.floor(msRemaining / MINUTE_MS);
  const d = Math.floor(total / DAY_MIN);
  const h = Math.floor((total % DAY_MIN) / 60);
  const m = total % 60;
  if (d) return `${d}d${h}h`;
  if (h) return `${h}h${m}m`;
  return `${m}m`;
}

/** 月额度重置文案：`10d2h 后重置` / `重置 2026-01-01 00:00:00` / ""。 */
export function resetLabel(resetAtMs: number | null, resetTime: string | null, nowMs: number): string {
  const left = resetAtMs === null ? null : resetAtMs - nowMs;
  if (left !== null && left > 0) return `${shortDuration(left)} 后重置`;
  return resetTime ? `重置 ${resetTime}` : "";
}

/** 折扣因子 → 折数：0.4 → `4 折`，0.08 → `0.8 折`；非法值 → `—`。 */
export function discountFolds(factor: number | null | undefined): string {
  if (factor === null || factor === undefined || !Number.isFinite(factor) || factor <= 0) return DASH;
  return `${Number((factor * 10).toFixed(1))} 折`;
}

/** ISO 时间 → 本地 `HH:MM:SS`；非法值 → `—`。 */
export function clockText(iso: string | null | undefined): string {
  if (!iso) return DASH;
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return DASH;
  const date = new Date(at);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** 凭证存储位置文案（授权成功提示与设置页共用）。 */
export function storageLabel(storage: "dpapi" | "session" | "none"): string {
  if (storage === "dpapi") return "已加密保存（DPAPI）";
  if (storage === "session") return "仅本次会话";
  return "未保存";
}
