// server 侧状态聚合：core 取数 + 30s 缓存 + in-flight 合并，输出 GUI 契约 QuotaPanelData。
// 60s 轮询由 GUI 负责；这里只在 status(force) 请求时刷新，避免 sidecar 空转。
// 失败不抛给 RPC：始终返回 DTO（额度错误在 quota.error，整体兜底走 fallbackPanel）。

declare const __ATP_VERSION__: string;

import { fetchQuota } from "../core/quota/fetch";
import { fetchPersonalPlanOffers } from "../core/discount-doc";
import { buildMergedStatus, type TokenPlanStatus } from "../core/status-model";
import { readQuotaCache, writeQuotaCache } from "../core/quota-cache";
import { fetchUsageSeries } from "../core/usage-series";
import { periodUsage, readUsageHistory, recordUsageSample } from "../core/usage-history";
import { credentialSource, credentialStorage, probeCredential, type CredentialState } from "../core/quota/credentials";
import type { QuotaSnapshot } from "../core/quota/types";
import type { QuotaOffer, QuotaPanelData, QuotaUsage } from "../shared/rpc";

const STATUS_CACHE_MS = 30_000;
const REFRESH_TIMEOUT_MS = 60_000;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const FIVE_HOUR_MS = 5 * 60 * 60 * 1000;

let cache: { at: number; data: QuotaPanelData } | null = null;
let inFlight: Promise<QuotaPanelData> | null = null;

/** 授权/登出/手动 Cookie 后调用：下一次 status 必须重新取数。 */
export function invalidateQuotaPanel(): void {
  cache = null;
}

export function getQuotaPanel(force = false): Promise<QuotaPanelData> {
  if (!force && cache && Date.now() - cache.at < STATUS_CACHE_MS) return Promise.resolve(cache.data);
  if (inFlight) return inFlight;
  const pending = refreshPanel()
    .catch(() => fallbackPanel())
    .then((data) => {
      cache = { at: Date.now(), data };
      return data;
    })
    .finally(() => {
      inFlight = null;
    });
  inFlight = pending;
  return pending;
}

async function refreshPanel(): Promise<QuotaPanelData> {
  const now = new Date();
  // 先探一次凭证：fetchQuota 用同一个结果，避免未授权时每轮多起一次 DPAPI PowerShell。
  const credentialState = await probeCredential().catch((): CredentialState => "none");
  const signal = AbortSignal.timeout(REFRESH_TIMEOUT_MS);

  const [quotaResult, documentResult] = await Promise.allSettled([
    fetchQuota({ signal, deps: { credentialState: async () => credentialState } }),
    fetchPersonalPlanOffers({ signal }),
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
  if (snapshot.ok && !fromCache && snapshot.window && Number.isFinite(snapshot.window.usedPercent)) {
    recordUsageSample({
      at: now.getTime(),
      usedPercent: snapshot.window.usedPercent,
      remainingPercent: snapshot.window.remainingPercent,
    });
  }
  const series = credentialState === "authorized"
    ? await fetchUsageSeries({ signal, resetAtMs: snapshot.window?.resetAtMs ?? null })
    : null;
  const history = snapshot.ok && snapshot.window ? readUsageHistory() : [];
  const periods = snapshot.ok && snapshot.window
    ? {
        week: periodUsage(history, now.getTime(), WEEK_MS),
        fiveHour: periodUsage(history, now.getTime(), FIVE_HOUR_MS),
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
  };
  return toPanelData(merged, auth, fromCache);
}

function toPanelData(merged: TokenPlanStatus, auth: QuotaPanelData["auth"], fromCache: boolean): QuotaPanelData {
  const usage: QuotaUsage = {
    ...(merged.usageSeries?.tokensMonth !== undefined ? { monthTokens: merged.usageSeries.tokensMonth } : {}),
    ...(merged.usageSeries?.tokens7d !== undefined ? { weekTokens: merged.usageSeries.tokens7d } : {}),
    ...(merged.usageSeries?.tokens5h !== undefined ? { fiveHourTokens: merged.usageSeries.tokens5h } : {}),
    ...(merged.usagePeriods
      ? {
          weekUsedPercent: merged.usagePeriods.week.usedPercent,
          fiveHourUsedPercent: merged.usagePeriods.fiveHour.usedPercent,
        }
      : {}),
    resetTime: merged.quota.window?.resetTime ?? null,
    resetAtMs: merged.quota.window?.resetAtMs ?? null,
  };

  const offers: QuotaOffer[] = merged.discount.offers
    .filter((rule) => rule.factor !== undefined)
    .flatMap((rule) =>
      rule.models.map((model) => ({
        model,
        label: rule.label,
        ...(rule.factor !== undefined ? { factor: rule.factor } : {}),
        ...(rule.baseFactor !== undefined ? { baseFactor: rule.baseFactor } : {}),
        ...(rule.window ? { window: rule.window } : {}),
        ...(rule.note ? { note: rule.note } : {}),
        links: rule.links,
      })),
    );

  const notices: QuotaPanelData["notices"] = merged.discount.notices.map((notice) => ({ kind: notice.kind, text: notice.text }));
  if (fromCache) notices.push({ kind: "cache", text: "实时额度获取失败 · 显示最近一次缓存快照" });

  return {
    version: __ATP_VERSION__,
    fetchedAt: merged.updatedAt,
    auth,
    quota: merged.quota,
    usage,
    offers,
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
  return {
    version: __ATP_VERSION__,
    fetchedAt: new Date().toISOString(),
    auth: { state: "none", source: null, storage: "none" },
    quota: failedSnapshot(new Date()),
    usage: { resetTime: null, resetAtMs: null },
    offers: [],
    notices: [{ kind: "error", text: "额度状态构建失败 · 请稍后重试" }],
  };
}
