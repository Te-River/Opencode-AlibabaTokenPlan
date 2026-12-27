// server 侧状态聚合：core 取数 + 5s 缓存 + in-flight 合并，输出 GUI 契约 QuotaPanelData。
// 60s 轮询由 GUI 负责；这里只在 status(force) 请求时刷新，避免 sidecar 空转。
// 一帧内的月额度 / 周期差值 / 点数同源于一次取数：缓存命中返回整份旧代 DTO，绝不用新样本重算。
// 失败不抛给 RPC：始终返回 DTO（额度错误在 quota.error，整体兜底走 fallbackPanel）。

declare const __ATP_VERSION__: string;

import { fetchQuota } from "../core/quota/fetch";
import { fetchPersonalPlanOffers, planTotalCredits, type PersonalPlanOffers } from "../core/discount-doc";
import { computeCredits, periodCredits, sortByOfficialOrder } from "../core/offer-order";
import { fmtFactor } from "../core/text";
import { buildMergedStatus, type TokenPlanStatus } from "../core/status-model";
import { readQuotaCache, writeQuotaCache } from "../core/quota-cache";
import { fetchUsageSeries, type UsageSeries } from "../core/usage-series";
import { alignToGeneration, generationSample, periodUsage, readUsageHistory, recordUsageSample } from "../core/usage-history";
import { credentialSource, credentialStorage, credentialRecoveryInfo, probeCredential, type CredentialState } from "../core/quota/credentials";
import type { QuotaSnapshot } from "../core/quota/types";
import type { OfferRule, WindowView } from "../core/types";
import type { QuotaOffer, QuotaPanelData, QuotaUsage } from "../shared/rpc";

// 5s：只压掉「多窗口同一时刻各发一次」的风暴；30s 会让 GUI 拿到比 TUI 旧一代的数据。
const STATUS_CACHE_MS = 5_000;
const REFRESH_TIMEOUT_MS = 60_000;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const FIVE_HOUR_MS = 5 * 60 * 60 * 1000;

let cache: { at: number; data: QuotaPanelData } | null = null;
let inFlight: Promise<QuotaPanelData> | null = null;

/** 仅单测注入（零网络、零凭证）；生产调用只传 force。与 core fetchQuota 的 deps 约定一致。 */
export interface PanelDeps {
  quota?: (signal: AbortSignal) => Promise<QuotaSnapshot>;
  document?: (signal: AbortSignal) => Promise<PersonalPlanOffers>;
  credential?: () => Promise<CredentialState>;
  series?: (resetAtMs: number | null) => Promise<UsageSeries | null>;
  now?: () => Date;
}

const defaultNow = () => new Date();

/** 授权/登出/手动 Cookie 后调用：下一次 status 必须重新取数。 */
export function invalidateQuotaPanel(): void {
  cache = null;
}

export function getQuotaPanel(force = false, deps: PanelDeps = {}): Promise<QuotaPanelData> {
  const now = (deps.now ?? defaultNow)().getTime();
  if (!force && cache && now - cache.at < STATUS_CACHE_MS) return Promise.resolve(cache.data);
  if (inFlight) return inFlight;
  const pending = refreshPanel(deps)
    .catch(() => fallbackPanel())
    .then((data) => {
      cache = { at: now, data };
      return data;
    })
    .finally(() => {
      inFlight = null;
    });
  inFlight = pending;
  return pending;
}

async function refreshPanel(deps: PanelDeps): Promise<QuotaPanelData> {
  const now = (deps.now ?? defaultNow)();
  // 先探一次凭证：fetchQuota 用同一个结果，避免未授权时每轮多起一次 DPAPI PowerShell。
  const credentialState = await (deps.credential ?? (() => probeCredential().catch((): CredentialState => "none")))();
  const signal = AbortSignal.timeout(REFRESH_TIMEOUT_MS);

  const [quotaResult, documentResult] = await Promise.allSettled([
    deps.quota ? deps.quota(signal) : fetchQuota({ signal, deps: { credentialState: async () => credentialState } }),
    deps.document ? deps.document(signal) : fetchPersonalPlanOffers({ signal }),
  ]);
  let snapshot = quotaResult.status === "fulfilled" ? quotaResult.value : failedSnapshot(now);
  let fromCache = false;
  if (!snapshot.ok) {
    const cached = await readQuotaCache();
    if (cached) {
      snapshot = cached;
      fromCache = true;
    }
  }

  // 缓存回放不是新采样；只有本轮真实取到的月度数值才落历史与缓存。
  const generation = generationSample(snapshot, now);
  if (generation && !fromCache) recordUsageSample(generation);
  const resetAtMs = snapshot.window?.resetAtMs ?? null;
  const series = credentialState !== "authorized"
    ? null
    : deps.series
      ? await deps.series(resetAtMs)
      : await fetchUsageSeries({ signal, resetAtMs });
  const history = snapshot.ok && snapshot.window ? readUsageHistory() : [];
  // 代次对齐：另一个进程（TUI / Desktop 各自轮询）刚写入的更新采样不能混进这一帧，
  // 否则就会出现「周期差值用了新样本、月额度还是旧快照」。
  const aligned = generation ? alignToGeneration(history, generation) : history;
  const stamp = generation?.at ?? now.getTime();
  const periods = snapshot.ok && snapshot.window
    ? {
        week: periodUsage(aligned, stamp, WEEK_MS),
        fiveHour: periodUsage(aligned, stamp, FIVE_HOUR_MS),
      }
    : undefined;

  const merged = buildMergedStatus(
    snapshot,
    now,
    documentResult.status === "fulfilled" ? documentResult.value : undefined,
    periods,
    series,
  );
  if (snapshot.ok && !fromCache) void writeQuotaCache(snapshot);

  const auth: QuotaPanelData["auth"] = {
    state: credentialState,
    source: credentialSource(),
    storage: credentialStorage(),
    recovery: credentialRecoveryInfo(), // 本模块没试过自愈时就是 {null,null}
  };
  return toPanelData(merged, auth, fromCache);
}

/** DTO 组装：月额度 / 周期 / 点数全部取自同一代 merged，不再重算。 */
function toPanelData(merged: TokenPlanStatus, auth: QuotaPanelData["auth"], fromCache: boolean): QuotaPanelData {
  const monthWindow = merged.quota.ok ? merged.quota.window : null;
  const monthUsed = monthWindow && Number.isFinite(monthWindow.usedPercent) ? monthWindow.usedPercent : null;
  const usage: QuotaUsage = {
    ...(merged.usageSeries?.tokensMonth !== undefined ? { monthTokens: merged.usageSeries.tokensMonth } : {}),
    ...(merged.usageSeries?.tokens7d !== undefined ? { weekTokens: merged.usageSeries.tokens7d } : {}),
    ...(merged.usageSeries?.tokens5h !== undefined ? { fiveHourTokens: merged.usageSeries.tokens5h } : {}),
    // 月额度已消耗 = 本轮快照的 usedPercent，与「剩余」同源；不再是另一代的数据。
    ...(monthUsed !== null ? { monthConsumedPercent: monthUsed } : {}),
    ...(merged.usagePeriods
      ? {
          weekUsedPercent: merged.usagePeriods.week.usedPercent,
          fiveHourUsedPercent: merged.usagePeriods.fiveHour.usedPercent,
          // 基线 = 窗口起点前最近那条本地样本（无起点前样本才退化为窗口内最早），不是「当前月度剩余」
          // 掉授权/离线跨过窗口起点也不重置基线；断档长于窗口时会把断档期用量计入（会高估，属已知近似）
          weekStartUsedPercent: merged.usagePeriods.week.startUsedPercent,
          fiveHourStartUsedPercent: merged.usagePeriods.fiveHour.startUsedPercent,
        }
      : {}),
    resetTime: merged.quota.window?.resetTime ?? null,
    resetAtMs: merged.quota.window?.resetAtMs ?? null,
  };

  // 现价/原价串来自真实时窗视图（WindowView.models 的 effective/regular，fmtFactor 口径）；
  // 同窗口 + 模型可能有多条叠加规则，优先按本规则的 factor 精确匹配；缺匹配/缺字段就不填。
  const windowModels = new Map<string, WindowView["models"]>();
  for (const window of merged.discount.windows) {
    for (const model of window.models) {
      const key = `${window.start}\u0000${window.end}\u0000${window.tz}\u0000${model.model}`;
      const list = windowModels.get(key);
      if (list) list.push(model);
      else windowModels.set(key, [model]);
    }
  }
  const priceFields = (rule: OfferRule, model: string): Pick<QuotaOffer, "effective" | "regular"> => {
    if (!rule.window) return {};
    const candidates = windowModels.get(
      `${rule.window.start}\u0000${rule.window.end}\u0000${rule.window.tz}\u0000${model}`,
    );
    if (!candidates || candidates.length === 0) return {};
    const expected = fmtFactor(rule.factor);
    const matched = (expected !== undefined && candidates.find((entry) => entry.effective === expected)) || candidates[0];
    return {
      ...(matched.effective ? { effective: matched.effective } : {}),
      ...(matched.regular ? { regular: matched.regular } : {}),
    };
  };

  // 官方文档表序在这里定稿：GUI 拿到的数组顺序就是最终顺序，不再自己按折数重排。
  const offers: QuotaOffer[] = sortByOfficialOrder(
    merged.discount.offers
      .filter((rule) => rule.factor !== undefined)
      .flatMap((rule) =>
        rule.models.map((model) => ({
          model,
          label: rule.label,
          ...(rule.factor !== undefined ? { factor: rule.factor } : {}),
          ...(rule.baseFactor !== undefined ? { baseFactor: rule.baseFactor } : {}),
          ...(rule.window ? { window: rule.window } : {}),
          ...priceFields(rule, model),
          ...(rule.note ? { note: rule.note } : {}),
          links: rule.links,
        })),
      ),
    merged.discount.modelOrder,
  );

  // 点数优先用服务端绝对值（per1Month{Used,Total}Credits，与官方界面同源、精确）；
  // 服务端字段缺失才退回「官方定价表档位 × 百分比」估算。
  const docTotal = planTotalCredits(merged.discount.planCreditLimits, merged.quota.plan?.specCode);
  const credits = computeCredits(monthWindow, docTotal);
  // 周期点数 = 总点数 × 本地采样差值（本机观测口径）；token 序列只作参考文字，不参与换算。
  const periods = merged.usagePeriods;
  const weekConsumedCredits = periods ? periodCredits(periods.week.usedPercent, credits.total, periods.week.samples) : null;
  const fiveHourConsumedCredits = periods ? periodCredits(periods.fiveHour.usedPercent, credits.total, periods.fiveHour.samples) : null;

  const notices: QuotaPanelData["notices"] = merged.discount.notices.map((notice) => ({ kind: notice.kind, text: notice.text }));
  if (fromCache) notices.push({ kind: "cache", text: "实时额度获取失败 · 显示最近一次缓存快照" });
  if (monthUsed !== null && credits.total === null) notices.push({ kind: "credits", text: "未能确定套餐总点数 · 仅显示百分比" });

  return {
    version: __ATP_VERSION__,
    // 时间戳跟着数据走：实时取数 = 本轮 snapshot.fetchedAt；缓存回放 = 缓存里那条的抓取时刻（绝非标成「刚刚」）
    fetchedAt: merged.quota.fetchedAt || merged.updatedAt,
    fromCache,
    auth,
    quota: merged.quota,
    usage,
    offers,
    credits,
    monthCreditsExact: credits.exact,
    weekConsumedCredits,
    fiveHourConsumedCredits,
    // 本机观测标记：周期点数与周期百分比同源（本地采样差值），GUI 据此写「本机」提示
    periodSource: weekConsumedCredits !== null || fiveHourConsumedCredits !== null ? "local" : null,
    notices,
  };
}

function failedSnapshot(now: Date): QuotaSnapshot {
  return {
    ok: false,
    source: null,
    fetchedAt: now.toISOString(),
    plan: null,
    window: null,
    addon: null,
    qwenwork: null,
    error: { kind: "unknown", message: "额度请求失败 · 请稍后重试" },
  };
}

function fallbackPanel(): QuotaPanelData {
  const quota = failedSnapshot(new Date());
  return {
    version: __ATP_VERSION__,
    fetchedAt: quota.fetchedAt,
    fromCache: false,
    auth: { state: "none", source: null, storage: "none", recovery: { attemptedAt: null, ok: null } },
    quota,
    usage: { resetTime: null, resetAtMs: null },
    offers: [],
    credits: { total: null, used: null, remaining: null, exact: false, usedCredits: null, totalCredits: null },
    monthCreditsExact: false,
    weekConsumedCredits: null,
    fiveHourConsumedCredits: null,
    periodSource: null,
    notices: [{ kind: "error", text: "额度状态构建失败 · 请稍后重试" }],
  };
}
