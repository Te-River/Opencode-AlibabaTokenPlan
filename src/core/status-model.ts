// 合并状态模型 —— 额度快照 + 优惠快照 → 一个 TokenPlanStatus（03 §3，逐字照此实现）。
// 优惠侧不新造形状：全部取自既有 buildStatus()（status.ts:215）的产物，保证 v1 的窗口/价格/徽标语义不变。

import { BAILIAN_SNAPSHOT_AT } from "./bailian-snapshot";
import type { QuotaSnapshot } from "./quota/types";
import type { PersonalPlanOffers } from "./discount-doc";
import { buildStatus } from "./status";
import type { DiscountEntry, OfferRule, StatusFile, WindowView } from "./types";
import type { PeriodUsage } from "./usage-history";
import type { UsageSeries } from "./usage-series";

/** 优惠侧快照：形状全部复用 types.ts；生产路径只采信官方文档，不再用过期静态目录生成优惠。 */
export interface DiscountSnapshot {
  catalog: "bailian-snapshot";
  snapshotDate: string;
  windows: WindowView[];
  offers: OfferRule[];
  discounts: DiscountEntry[];
  notices: StatusFile["notices"];
  /** 官方「支持的模型」表序（空数组 = 没解析到表头，排序退化为既有规则）。 */
  modelOrder: string[];
  /** 官方「套餐档位与定价」表：档位名 → 每月限额点数（空对象 = 解析失败）。 */
  planCreditLimits: Record<string, number>;
}

export interface TokenPlanStatus {
  schemaVersion: 2;
  updatedAt: string;
  quota: QuotaSnapshot;
  discount: DiscountSnapshot;
  /** 本地采样差分出的周期用量（近 7 天 / 近 5 小时）：额度条用；没有月度窗口时为 undefined（不占行）。 */
  usagePeriods?: { week: PeriodUsage; fiveHour: PeriodUsage };
  /** 服务端 token 合计（月 / 近 7 天 / 近 5h）：只做行尾文字；取数失败时为 undefined（不显示合计）。 */
  usageSeries?: UsageSeries;
}

/**
 * 优惠侧快照（纯函数）。
 * 静态目录只为 v1 的「优惠雷达」价格表服务，现已不再展示；更关键的是它的 discount 字段会
 * 生成过期的 flat-cut offer（如 qwen3.7-max 5 折）。生产路径因此传空目录：优惠只来自官方文档。
 */
export function buildDiscountSnapshot(now: Date = new Date(), document?: PersonalPlanOffers): DiscountSnapshot {
  const st = buildStatus(
    { source: "snapshot", models: [], fetchedAt: BAILIAN_SNAPSHOT_AT },
    now,
    undefined,
    document?.offers ?? [],
  );
  return {
    catalog: "bailian-snapshot",
    snapshotDate: document?.fetchedAt.slice(0, 10) ?? BAILIAN_SNAPSHOT_AT,
    windows: st.windows,
    offers: st.offers,
    discounts: st.discounts,
    notices: st.notices,
    modelOrder: document?.modelOrder ?? [],
    planCreditLimits: document?.planCreditLimits ?? {},
  };
}

export function buildMergedStatus(
  quota: QuotaSnapshot,
  now: Date = new Date(),
  document?: PersonalPlanOffers,
  periods?: TokenPlanStatus["usagePeriods"],
  series?: UsageSeries | null,
): TokenPlanStatus {
  const status: TokenPlanStatus = {
    schemaVersion: 2,
    updatedAt: now.toISOString(),
    quota,
    discount: buildDiscountSnapshot(now, document),
  };
  if (periods) status.usagePeriods = periods;
  if (series) status.usageSeries = series;
  return status;
}
