// 展示层纯函数：官方文档表序排序 + 点数换算。server / TUI / GUI 共用一份，避免三处各写一遍。
// 零 I/O、零依赖：只吃 QuotaWindow / 文档解析结果。

import type { QuotaWindow } from "./quota/types";

type Orderable = { model?: string; models?: string[] };

function orderKeys(item: Orderable): string[] {
  if (item.model) return [item.model.toLowerCase()];
  return (item.models ?? []).map((model) => model.toLowerCase());
}

function orderName(item: Orderable): string {
  return orderKeys(item)[0] ?? "";
}

/**
 * 按官方文档「支持的模型」表序排列：表内项按最小下标，表外项排最后并按名称。
 * modelOrder 为空（表头解析不到）时原样返回，退化成调用方既有顺序。
 */
export function sortByOfficialOrder<T extends Orderable>(items: readonly T[], modelOrder: readonly string[]): T[] {
  if (!modelOrder.length || items.length < 2) return [...items];
  const position = new Map<string, number>();
  modelOrder.forEach((model, at) => {
    const key = model.toLowerCase();
    if (!position.has(key)) position.set(key, at);
  });
  // rank 先算好：Infinity − Infinity = NaN，直接相减会让 sort 结果不确定。
  const ranked = items.map((item, at) => {
    let rank = Number.POSITIVE_INFINITY;
    for (const key of orderKeys(item)) {
      const index = position.get(key);
      if (index !== undefined && index < rank) rank = index;
    }
    return { item, at, rank };
  });
  ranked.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    if (!Number.isFinite(a.rank)) return orderName(a.item).localeCompare(orderName(b.item)) || a.at - b.at;
    return a.at - b.at; // 同键项保持原相对顺序
  });
  return ranked.map((entry) => entry.item);
}

export interface CreditsView {
  /** 整数点数；来源缺失时为 null（绝不猜 0）。 */
  total: number | null;
  used: number | null;
  remaining: number | null;
  /** true = 直接来自服务端 per1Month{Used,Total}Credits（与官方界面同源）；false = 文档档位 × 百分比估算。 */
  exact: boolean;
  /** 服务端原值（未取整），字段缺失时 null。 */
  usedCredits: number | null;
  totalCredits: number | null;
}

const MISSING: Omit<CreditsView, "total"> = { used: null, remaining: null, exact: false, usedCredits: null, totalCredits: null };

/** 点数：优先服务端绝对值；缺失才用「官方文档档位限额 × 百分比」兜底；两者都没有 → 全 null。 */
export function computeCredits(window: QuotaWindow | null, docTotal: number | null): CreditsView {
  const usedRaw = window?.usedCredits ?? null;
  const totalRaw = window?.totalCredits ?? null;
  if (usedRaw !== null && totalRaw !== null) {
    const total = Math.round(totalRaw);
    const used = Math.round(usedRaw);
    return { total, used, remaining: total - used, exact: true, usedCredits: usedRaw, totalCredits: totalRaw };
  }
  if (docTotal === null || !window || !Number.isFinite(window.usedPercent)) {
    return { total: docTotal, ...MISSING };
  }
  const total = Math.round(docTotal);
  const used = Math.round((total * window.usedPercent) / 100);
  return { total, used, remaining: total - used, exact: false, usedCredits: usedRaw, totalCredits: totalRaw };
}

/**
 * 周期点数：totalCredits × 本地采样差值百分比（本机观测口径）。
 * 用户在多台设备/工具消耗额度，服务端 token 序列与全局 credits 覆盖范围不一致，
 * 用 token 占比反推会让本机点数随「别处的使用」跳动 —— 故不用 token。
 * 样本不足（samples=0）或总点数未知 → null（GUI 显示「数据采集中」），绝不退回估算值。
 */
export function periodCredits(usedPercent: number | null | undefined, totalCredits: number | null, samples: number): number | null {
  if (totalCredits === null || !Number.isFinite(totalCredits) || samples <= 0) return null;
  if (usedPercent === null || usedPercent === undefined || !Number.isFinite(usedPercent)) return null;
  return Math.round((totalCredits * usedPercent) / 100);
}
