// 本地用量采样 —— 服务端只给月度百分比（无 history/trend 端点），7 天 / 5 小时额度条的差值只能靠本地定时采样差分。
// 边界：与凭证同一状态根（browsers.stateRoot），只落 at/usedPercent/remainingPercent 三个标量，无任何凭证字段。
// 服务端遥测序列只贡献 token 合计文字（usage-series.ts），不参与这里的条。

import * as fs from "node:fs";
import * as path from "node:path";
import { stateRoot } from "./quota/browsers";
import type { QuotaSnapshot } from "./quota/types";

export interface UsageSample {
  at: number; // 采样时刻（epoch ms）
  usedPercent: number; // 0–100
  remainingPercent: number; // 0–100
}

/** 一个窗口内的用量增量：窗口起点前最近累计样本（基线）→ 窗口内最新样本。 */
export interface PeriodUsage {
  usedPercent: number; // 窗口内增量（累计差值），≥0
  since: number | null; // 基线样本时刻（窗口起点前最近；无起点前样本时退化为窗口内最早）；无样本 = null
  samples: number; // 窗口内样本数
  /** 基线已用百分比（同 since；周期条从这里起画）；无样本 = null。 */
  startUsedPercent: number | null;
}

const SCHEMA_VERSION = 1;
const KEEP_MS = 8 * 24 * 60 * 60 * 1000; // 保留 8 天：7 天窗口之外再留 1 天余量
const MAX_SAMPLES = 2000;

export function usageHistoryPath(): string {
  return path.join(stateRoot(), "usage-history.json");
}

function isSample(value: unknown): value is UsageSample {
  if (!value || typeof value !== "object") return false;
  const s = value as Record<string, unknown>;
  return (
    typeof s.at === "number" && Number.isFinite(s.at) &&
    typeof s.usedPercent === "number" && Number.isFinite(s.usedPercent) &&
    typeof s.remainingPercent === "number" && Number.isFinite(s.remainingPercent)
  );
}

/** 读历史：文件缺失 / 坏 JSON / 形状不符 → []（历史不是关键路径，绝不抛）。 */
export function readUsageHistory(): UsageSample[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(usageHistoryPath(), "utf8"));
    if (!parsed || parsed.schemaVersion !== SCHEMA_VERSION || !Array.isArray(parsed.samples)) return [];
    return parsed.samples
      .filter(isSample)
      .map((s) => ({ at: s.at, usedPercent: s.usedPercent, remainingPercent: s.remainingPercent }))
      .sort((a, b) => a.at - b.at);
  } catch {
    return [];
  }
}

/** 落一条采样：同 ms 覆盖、按 at 排序、裁剪 8 天与 2000 条上限；写失败静默（下一轮再试）。 */
export function recordUsageSample(sample: UsageSample): void {
  const entry = { at: sample.at, usedPercent: sample.usedPercent, remainingPercent: sample.remainingPercent };
  if (!isSample(entry)) return;
  try {
    const cutoff = entry.at - KEEP_MS;
    const samples = readUsageHistory()
      .filter((s) => s.at >= cutoff && s.at !== entry.at)
      .concat(entry)
      .sort((a, b) => a.at - b.at)
      .slice(-MAX_SAMPLES);
    const file = usageHistoryPath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ schemaVersion: SCHEMA_VERSION, samples }));
    fs.renameSync(tmp, file); // 同卷 rename = 原子替换
  } catch {
    // 历史只是加成不是依赖：写不了就静默
  }
}

/**
 * 代次对齐：把「本轮快照值」钉成窗口内最新点，并丢掉比它更新的样本。
 * 别的进程（TUI / Desktop 各跑一轮采样）可能刚写入更新的采样，混进来就会出现「样本新、快照旧」。
 */
export function alignToGeneration(history: UsageSample[], sample: UsageSample): UsageSample[] {
  return history.filter((s) => s.at !== sample.at && s.at <= sample.at).concat(sample);
}

/**
 * 本轮代次的采样点：时间戳取快照自身的 fetchedAt（缓存回放时即原代次时刻），
 * 数值就是即将返回给前端的同一个 usedPercent —— 样本与快照不可能不同代。
 */
export function generationSample(snapshot: Pick<QuotaSnapshot, "ok" | "fetchedAt" | "window">, now: Date): UsageSample | null {
  const window = snapshot.ok ? snapshot.window : null;
  if (!window || !Number.isFinite(window.usedPercent)) return null;
  const at = Date.parse(snapshot.fetchedAt);
  return { at: Number.isFinite(at) ? at : now.getTime(), usedPercent: window.usedPercent, remainingPercent: window.remainingPercent };
}

/**
 * 窗口内增量：当前累计样本 − 窗口起点前最近的累计样本（基线），delta = max(0, 最新 − 基线)。
 * 采样记录的是累计已用百分比，所以掉授权/重启/离线导致窗口内缺样本时，基线仍取窗口起点前最近的样本，
 * 不会把基线重置成掉线后的第一条（否则几分钟的增量会被当成整个周期）。
 * 仅当历史里没有起点前样本（新装/刚清过历史）才退化为窗口内最早样本；无窗口内样本 → 0/null（数据采集中）。
 * 已知近似：断档比窗口还长时，基线会取到窗口起点之前更早的样本，差值会把断档期用量一并计入（高估）；
 * 月额度重置跨过窗口起点时基线是重置前高值，delta 钳成 0（直到当前累计超过基线）。
 * 保留 4 位小数：<0.01% 的真实增量不能被抹成 0（条上至少要画 1 格叠加段），显示层再定小数位。
 */
export function periodUsage(history: UsageSample[], nowMs: number, windowMs: number): PeriodUsage {
  const windowStart = nowMs - windowMs;
  const inWindow = history.filter((s) => s.at >= windowStart && s.at <= nowMs);
  if (inWindow.length === 0) return { usedPercent: 0, since: null, samples: 0, startUsedPercent: null };
  let latest = inWindow[0];
  let earliestInWindow = inWindow[0];
  for (const s of inWindow) {
    if (s.at >= latest.at) latest = s;
    if (s.at < earliestInWindow.at) earliestInWindow = s;
  }
  // 基线 = 整个历史里 at <= 窗口起点 的最近一条（保留 8 天，7 天窗口通常存在）；没有才退回窗口内最早。
  let baseline: UsageSample | null = null;
  for (const s of history) {
    if (s.at <= windowStart && (baseline === null || s.at >= baseline.at)) baseline = s;
  }
  if (baseline === null) baseline = earliestInWindow;
  const delta = Math.round(Math.max(0, latest.usedPercent - baseline.usedPercent) * 1e4) / 1e4;
  return { usedPercent: delta, since: baseline.at, samples: inWindow.length, startUsedPercent: baseline.usedPercent };
}
