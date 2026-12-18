// GUI 纯格式化：与 TUI（src/tui/format.ts）相同的字符规则与文案口径，但独立实现，
// 不 require 任何宿主模块 / core 运行时（GUI 零构建，窗口侧没有 Node）。
// 规则：未用 `█` 实心、周期消耗 `▒`、已用 `░` 虚；百分比一位小数；消耗量带负号；token 用全称 `Token`。

const DASH = "—";
const MINUTE_MS = 60_000;
const DAY_MIN = 24 * 60;
const SHANGHAI_OFFSET_MIN = 8 * 60;

/** 已用比例 → 语义色 token：<70 success、70–<90 warning、>=90 error；非法值 null。 */
const SEVERITY_TOKEN = {
  success: "status-success",
  warning: "status-warning",
  error: "status-danger",
};

function quotaSeverity(usedPercent) {
  if (usedPercent === null || usedPercent === undefined || !Number.isFinite(usedPercent)) return null;
  if (usedPercent >= 90) return "error";
  if (usedPercent >= 70) return "warning";
  return "success";
}

/** 已用比例 → 语义 token；非法值 undefined（继承默认文字色）。 */
function severityColor(usedPercent) {
  const severity = quotaSeverity(usedPercent);
  return severity ? SEVERITY_TOKEN[severity] : undefined;
}

/** 百分比：一位小数；非法值 → `—`。 */
function percent(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return DASH;
  return `${value.toFixed(1)}%`;
}

/** 一位小数收敛，避免浮点尾巴（90.1 + 1.6 → 8.299999…）。 */
function round1(value) {
  return Math.round(value * 10) / 10;
}

/** 剩余百分比一律由已用推导：round1(100 − used)。 */
function remainingOf(usedPercent) {
  return round1(100 - usedPercent);
}

/** 月额度条：`█` 未用（亮色）在左，`░` 已用（灰虚）在右。 */
function usageBar(usedPercent, width = 16) {
  if (usedPercent === null || usedPercent === undefined || !Number.isFinite(usedPercent)) return "";
  const clamped = Math.max(0, Math.min(100, usedPercent));
  const used = Math.round((clamped / 100) * width);
  return "█".repeat(width - used) + "░".repeat(used);
}

/** 消耗量百分比：带负号表示已消耗，一位小数，零也带符号（`-0.0%`）。 */
function consumedPercent(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return DASH;
  return `-${Math.abs(value).toFixed(1)}%`;
}

/** 叠加条切段：`█` 未用 / `▒` 该周期消耗 / `░` 已用；GUI 逐段上色（周期段 7 天黄、5h 青）。 */
function barSegments(bar) {
  const segments = [];
  for (const char of bar) {
    const kind = char === "█" ? "unused" : char === "▒" ? "period" : "used";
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
function segmentedBar(monthUsedPercent, periodUsedPercent, width = 16) {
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

/** 点数千分位（整数、无单位）。 */
function grouped(value) {
  return Math.round(value).toLocaleString("zh-CN");
}

/** 点数（取整 + 千分位，与 TUI `credits` 一致，如 `2,400`）；非法值 → `—`。 */
function credits(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return DASH;
  return grouped(value);
}

/** 消耗点数：负号 + 千分位、无「点」字（`-4,292`；0 也照实写 `-0`）；非法值 → ""。 */
function consumedCredits(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return "";
  return `-${grouped(Math.abs(value))}`;
}

/** 点数用量 `剩余/总额`（千分位、无「点」字，如 `40,708/45,000`）；任一缺失 → ""。 */
function creditsPair(remaining, total) {
  if (remaining === null || remaining === undefined || !Number.isFinite(remaining)) return "";
  if (total === null || total === undefined || !Number.isFinite(total)) return "";
  return `${grouped(remaining)}/${grouped(total)}`;
}

/** token 数量文字：<1e3 → 整数，其余 K/M/B 两位小数，单位全称 `Token`；非法值 → ""。 */
function tokenTotal(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return "";
  const n = Math.max(0, value);
  if (n < 1e3) return `${Math.round(n)} Token`;
  if (n < 1e6) return `${(n / 1e3).toFixed(2)}K Token`;
  if (n < 1e9) return `${(n / 1e6).toFixed(2)}M Token`;
  return `${(n / 1e9).toFixed(2)}B Token`;
}

/** 倒计时短横串：`47s` / `5h23m` / `10d2h`，与 core/rules fmtShortDur 同规则（独立实现）。 */
function shortDuration(msRemaining) {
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

/** 折扣因子 → 折数：0.4 → `4 折`，0.08 → `0.8 折`；非法值 → `—`。 */
function discountFolds(factor) {
  if (factor === null || factor === undefined || !Number.isFinite(factor) || factor <= 0) return DASH;
  return `${Number((factor * 10).toFixed(1))} 折`;
}

/** ISO 时间 → 北京时间 `HH:MM:SS`（固定 UTC+8，不依赖宿主时区；Psychoscript 宿主的本地时区 getter 为 UTC）；非法值 → `—`。 */
function clockText(iso) {
  if (!iso) return DASH;
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return DASH;
  const shifted = new Date(at + SHANGHAI_OFFSET_MIN * MINUTE_MS);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}:${pad(shifted.getUTCSeconds())}`;
}

/** 凭证存储位置文案（授权成功 toast 用）。 */
function storageLabel(storage) {
  if (storage === "dpapi") return "已加密保存（DPAPI）";
  if (storage === "session") return "仅本次会话";
  return "未保存";
}

function parseHm(text) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(text || "").trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

/** 优惠窗口倒计时：官方窗口固定北京时间（UTC+8，与 server 的窗口解析一致）。 */
function windowCountdown(window, nowMs) {
  if (!window) return "";
  const start = parseHm(window.start);
  const end = parseHm(window.end);
  if (start === null || end === null) return "";
  const shifted = new Date(nowMs + SHANGHAI_OFFSET_MIN * MINUTE_MS);
  const m = shifted.getUTCHours() * 60 + shifted.getUTCMinutes() + shifted.getUTCSeconds() / 60;
  const wraps = start > end;
  const active = wraps ? m >= start || m < end : m >= start && m < end;
  const toNext = active
    ? wraps
      ? m >= start
        ? end + DAY_MIN - m
        : end - m
      : end - m
    : m < start
      ? start - m
      : start + DAY_MIN - m;
  const span = shortDuration(Math.max(0, Math.round(toNext * MINUTE_MS)));
  return active ? `进行中 · ${span} 后结束` : `${span} 后开始`;
}

module.exports = {
  severityColor,
  percent,
  remainingOf,
  usageBar,
  consumedPercent,
  barSegments,
  segmentedBar,
  credits,
  consumedCredits,
  creditsPair,
  tokenTotal,
  shortDuration,
  discountFolds,
  clockText,
  storageLabel,
  windowCountdown,
};
