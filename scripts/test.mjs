// 单元测试（零宿主、零网络）：node:test 兼容的最小断言集，跑 dist/core.mjs。
// 覆盖：优惠侧回退链/合并/窗口/配置 + 额度侧（网关请求、信封解包、归一化、失败分类、缓存无凭证、浏览器探测）。
// 前置：先 npm run build（core.mjs 由 src/core/index.ts 打包）。

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "atp-test-"));
process.env.ATP_STATE_DIR = path.join(tmp, "state");
// 凭证/浏览器状态根（browsers.stateRoot）：不设就会落到真实 %LOCALAPPDATA%\alibabatokenplan
process.env.ATP_STATE_ROOT = path.join(tmp, "state-root");
// 浏览器探测读的是这些环境变量：整轮测试钉到假 home，绝不碰真实用户目录
const fakeHome = path.join(tmp, "home");
const envBefore = {
  USERPROFILE: process.env.USERPROFILE,
  LOCALAPPDATA: process.env.LOCALAPPDATA,
  APPDATA: process.env.APPDATA,
  ProgramFiles: process.env.ProgramFiles,
  "ProgramFiles(x86)": process.env["ProgramFiles(x86)"],
  HOME: process.env.HOME,
};

/**
 * 用环境变量隔离状态目录的用例必须串行：node:test 会交错执行 async 用例，
 * 彼此的 ATP_STATE_* 覆写与还原会互相踩到（曾让 quota-cache 用例读到别人的快照）。
 */
let stateLock = Promise.resolve();
function withIsolatedState(overrides, fn) {
  const keys = Object.keys(overrides);
  const run = stateLock.then(async () => {
    const saved = new Map(keys.map((key) => [key, process.env[key]]));
    for (const key of keys) process.env[key] = path.join(tmp, overrides[key]);
    try {
      await fn();
    } finally {
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
  stateLock = run.catch(() => {});
  return run;
}

const core = await import("../dist/core.mjs");
const {
  buildStatus,
  mergeOffers,
  canonicalize,
  windowState,
  shanghaiISO,
  windowId,
  fmtFactor,
  showStrike,
  bailianSnapshotModels,
  BAILIAN_SNAPSHOT_AT,
  matchProvider,
  buildMergedStatus,
  fetchPersonalPlanOffers,
  sortByOfficialOrder,
  computeCredits,
  periodCredits,
  planTotalCredits,
  alignToGeneration,
  buildCornerstone,
  baseHeaders,
  anonymousIdFromCookie,
  fmtShortDur,
  // 额度侧
  unwrap,
  classifyError,
  ratioToPercent,
  formatTs,
  pickUsageWindow,
  normalizePlan,
  normalizeAddon,
  normalizeQwenwork,
  isLoginInvalid,
  redact,
  buildGatewayUrl,
  buildRequestBody,
  API,
  COMMODITY,
  PAGE_URL,
  fetchQuota,
  readQuotaCache,
  writeQuotaCache,
  quotaCachePath,
  detectCredentialAdapters,
  // 本地用量采样（额度条）
  usageHistoryPath,
  recordUsageSample,
  readUsageHistory,
  periodUsage,
  // 服务端用量序列（token 合计文字）
  fetchUsageSeries,
  monthStartOf,
  consoleRequest,
  probeCredential,
  identToBrowser,
  parseRegProgId,
  credentialStorage,
} = core;

const formatBundle = await build({
  entryPoints: ["src/tui/format.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  write: false,
  logLevel: "silent",
});
const { barSegments, colorString, discountRows, footerLine, isQuotaMeterLine, overlayFg, parseMeter, percent, quotaRows, quotaSeverityFg, remainingOf, rowLabelText, segmentedBar, segmentedUsageBar, sidebarLines, splitMeter, tokenTotal, usageBar } = await import(
  `data:text/javascript;base64,${Buffer.from(formatBundle.outputFiles[0].text).toString("base64")}`,
);

const catalog = () => ({ source: "snapshot", models: bailianSnapshotModels(), fetchedAt: BAILIAN_SNAPSHOT_AT });

// 公开页相关章节的语义夹具：正文、时间与模型 ID 逐字保真，script/style 放错误数据验证剥离。
const OFFICIAL_DOC_HTML = `<!doctype html><html><head>
<style>限时夜间折扣：每晚 01:00 - 次日 02:00 调用 style-only 享 1 折。</style>
<script>限时夜间折扣：每晚 01:00 - 次日 02:00 调用 script-only 享 1 折。</script>
</head><body><h2>套餐档位与定价</h2><table><tr><th>档位</th><th>每月限额</th><th>定价</th></tr><tr><td>Lite</td><td>20,000 Credits/月</td><td>¥39/月</td></tr><tr><td>Essential</td><td>45,000 Credits/月</td><td>¥99/月</td></tr><tr><td>Standard</td><td>80,000 Credits/月</td><td>¥199/月</td></tr><tr><td>Pro</td><td>200,000 Credits/月</td><td>¥499/月</td></tr></table><p>自 2026-11-09 起各档位额度上调。</p>
<section id="tppo-h-models"><h2>支持的模型</h2>
<p>重要 <strong>qwen4-max-preview 预览权益</strong>：当前为预览版；限时活动期间 Credits 消耗低至 2 折（增加 5 倍用量），每晚 22:00 - 次日 08:00 再享 4 折（即原标准的 0.8 折）。</p>
<p>限时夜间折扣 ：每晚 22:00 - 次日 08:00 调用 qwen3.8-max、qwen3.8-flash 享 4 折，调用 deepseek-v4-pro-0813、deepseek-v4-flash-0731、deepseek-v4.1-flash、deepseek-v4.1-flash-1017 享 5 折。</p>
<p><strong>decision-model-preview 限时免费</strong>：调用不消耗 Credits。</p>
<h3>千问</h3><table><tr><th>模型 ID（Model ID）</th><th>模型能力</th></tr><tr><td>auto</td><td>自动路由</td></tr><tr><td>qwen4-max</td><td>文本生成</td></tr><tr><td>qwen4-max-preview</td><td>文本生成</td></tr><tr><td>qwen3.8-max</td><td>文本生成</td></tr><tr><td>qwen3.8-flash</td><td>文本生成</td></tr><tr><td>qwen-image-2.0</td><td>图像生成</td></tr></table>
<h3>万相</h3><table><tr><th>模型 ID（Model ID）</th><th>模型能力</th></tr><tr><td>wan2.6-t2v</td><td>视频生成</td></tr><tr><td>wan2.6-i2v-flash</td><td>视频生成</td></tr></table>
<h3>DeepSeek</h3><table><tr><th>模型 ID（Model ID）</th><th>模型能力</th></tr><tr><td>deepseek-v4-pro-0813</td><td>文本生成</td></tr><tr><td>deepseek-v4-flash-0731</td><td>文本生成</td></tr><tr><td>deepseek-v4.1-flash</td><td>文本生成</td></tr><tr><td>deepseek-v4.1-flash-1017</td><td>文本生成</td></tr></table>
<h3>智谱 AI</h3><table><tr><th>模型 ID（Model ID）</th><th>模型能力</th></tr><tr><td>glm-5.4</td><td>文本生成</td></tr><tr><td>glm-4.6</td><td>文本生成</td></tr></table>
<h3>HappyHorse</h3><table><tr><th>模型 ID（Model ID）</th><th>模型能力</th></tr><tr><td>happyhorse-1.0</td><td>多模态</td></tr></table>
<h3>领域模型</h3><table><tr><th>模型 ID（Model ID）</th><th>模型能力</th></tr><tr><td>decision-model-preview</td><td>决策</td></tr></table>
</section><h2>支持的模型内置工具</h2><p>限时夜间折扣：每晚 01:00 - 次日 02:00 调用 outside-section 享 1 折。</p></body></html>`;
const OFFICIAL_DOC_NOW = new Date("2026-11-16T04:05:06.000Z");
const officialFetch = async (url) => {
  assert.equal(url, core.PERSONAL_PLAN_OFFERS_URL);
  return new Response(OFFICIAL_DOC_HTML, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
};
const officialDocument = await fetchPersonalPlanOffers({ fetchImpl: officialFetch, now: OFFICIAL_DOC_NOW });

// ═════════════════ 测试隔离：凭证状态根不落真实用户目录 ═════════════════

test("凭证隔离：ATP_STATE_ROOT 指向临时根，测试进程无落盘凭据", () => {
  assert.equal(credentialStorage(), "none");
});

// ═════════════════ 实时公开文档解析与静态时窗移除 ═════════════════

test("官方文档：qwen 4 折、DeepSeek 5 折，预览 2×4=0.8 折，免费模型不被覆盖", () => {
  assert.equal(officialDocument.fetchedAt, OFFICIAL_DOC_NOW.toISOString());
  assert.equal(officialDocument.sourceUrl, core.PERSONAL_PLAN_OFFERS_URL);
  const ruleFor = (model) => officialDocument.offers.find((rule) => rule.models.includes(model));
  for (const model of ["qwen3.8-max", "qwen3.8-flash"]) {
    assert.equal(ruleFor(model).factor, 0.4, model);
    assert.equal(ruleFor(model).label, "Token Plan 夜间四折");
    assert.deepEqual(ruleFor(model).window, { start: "22:00", end: "08:00", tz: "Asia/Shanghai" });
  }
  for (const model of ["deepseek-v4-pro-0813", "deepseek-v4-flash-0731", "deepseek-v4.1-flash", "deepseek-v4.1-flash-1017"]) {
    assert.equal(ruleFor(model).factor, 0.5, model);
    assert.deepEqual(ruleFor(model).window, { start: "22:00", end: "08:00", tz: "Asia/Shanghai" });
  }
  const preview = ruleFor("qwen4-max-preview");
  assert.equal(preview.factor, 0.08);
  assert.equal(preview.baseFactor, 0.2);
  assert.match(preview.label, /预览二折.*夜间再四折/);
  assert.equal(ruleFor("decision-model-preview"), undefined);
  assert.equal(ruleFor("script-only"), undefined);
  assert.equal(ruleFor("outside-section"), undefined);
  assert.ok(!JSON.stringify(officialDocument.offers).includes("night-qwen38-max"));
});

test("官方文档：模型列表支持顿号、和、及与逗号", async () => {
  const variant = OFFICIAL_DOC_HTML
    .replace("qwen3.8-max、qwen3.8-flash", "qwen3.8-max 和 qwen3.8-flash")
    .replace("deepseek-v4-flash-0731、deepseek-v4.1-flash、deepseek-v4.1-flash-1017", "deepseek-v4-flash-0731, deepseek-v4.1-flash 及 deepseek-v4.1-flash-1017");
  const result = await fetchPersonalPlanOffers({ fetchImpl: async () => new Response(variant), now: OFFICIAL_DOC_NOW });
  const night = result.offers.filter((rule) => rule.id.startsWith("doc-night-"));
  assert.deepEqual(night[0].models, ["qwen3.8-max", "qwen3.8-flash"]);
  assert.equal(night[1].models.length, 4);
  assert.equal(night[1].factor, 0.5);
});

test("窗口标题按整窗档位：混合 4/5 折显示区间，全 4 折显示单一折数", async () => {
  const now = new Date("2026-08-31T12:00:00+08:00");
  const mixed = buildStatus(catalog(), now, undefined, officialDocument.offers);
  assert.equal(mixed.windows.length, 1);
  assert.match(mixed.windows[0].label, /^Token Plan 夜间折扣 0\.8–5 折 · 文源 \d{4}-\d{2}-\d{2}$/);
  assert.ok(!mixed.windows[0].label.includes("夜间四折"));
  assert.ok(!mixed.windows[0].label.includes("qwen4-max-preview"));

  const uniformHtml = OFFICIAL_DOC_HTML.replace(/<p>重要[\s\S]*?<\/p>/, "").replace("享 5 折", "享 4 折");
  const uniform = await fetchPersonalPlanOffers({ fetchImpl: async () => new Response(uniformHtml), now: OFFICIAL_DOC_NOW });
  const uniformStatus = buildStatus(catalog(), now, undefined, uniform.offers);
  assert.equal(uniformStatus.windows[0].label, `Token Plan 夜间四折 · 文源 ${OFFICIAL_DOC_NOW.toISOString().slice(0, 10)}`);
});

test("官方文档：缺时间/折数或无夜间行都抛错，绝不回落旧静态规则", async () => {
  const malformed = OFFICIAL_DOC_HTML.replace("限时夜间折扣 ：每晚 22:00 - 次日 08:00", "限时夜间折扣 ：每晚 - 次日 08:00");
  await assert.rejects(fetchPersonalPlanOffers({ fetchImpl: async () => new Response(malformed) }), /时间窗口/);
  await assert.rejects(fetchPersonalPlanOffers({ fetchImpl: async () => new Response("<h2>支持的模型</h2><p>decision-model-preview 限时免费：调用不消耗 Credits。</p>") }), /夜间模型优惠/);
  assert.equal(core.BAILIAN_WINDOW_RULES, undefined);
});

test("文档 HTTP 失败原样成为错误；无文档的构建不含时窗或旧规则 ID", async () => {
  await assert.rejects(fetchPersonalPlanOffers({ fetchImpl: async () => new Response("down", { status: 503 }) }), /HTTP 503/);
  const status = buildStatus(catalog(), new Date("2026-08-31T12:00:00+08:00"));
  assert.deepEqual(status.windows, []);
  assert.ok(!JSON.stringify(status.offers).includes("night-qwen38-max"));
  const runtime = fs.readFileSync(path.resolve("dist/core.mjs"), "utf8");
  assert.ok(!runtime.includes("BAILIAN_WINDOW_RULES"));
  assert.ok(!runtime.includes("night-qwen38-max"));
});

// ═════════════════ 优惠侧（v1 保留能力，原样回归） ═════════════════

test("回退链：snapshot 目录加实时文档构建出完整 StatusFile", () => {
  const st = buildStatus(catalog(), new Date("2026-08-31T12:00:00+08:00"), undefined, officialDocument.offers);
  assert.equal(st.schemaVersion, 1);
  assert.equal(st.sources.catalog, "bailian-snapshot");
  assert.ok(st.windows.length >= 1);
  assert.ok(st.offers.every((o) => o.origins.length >= 1));
});

test("额度未接入时 status.quota 给出「打开 /tokenplan 授权」指引（不再提 bailian-cli）", () => {
  const st = buildStatus(catalog(), new Date("2026-08-31T12:00:00+08:00"));
  assert.equal(st.quota.available, false);
  assert.match(st.quota.hint, /\/tokenplan/);
  assert.ok(!/console-site domestic/.test(st.quota.hint));
});

test("别名归一：模型串统一小写（Qoder 别名表已随快照移除）", () => {
  assert.equal(canonicalize("Qwen3.8-Max"), "qwen3.8-max");
  assert.equal(canonicalize(bailianSnapshotModels()[0].model.toUpperCase()), bailianSnapshotModels()[0].model.toLowerCase());
  assert.equal(canonicalize(""), "");
});

test("合并：多 model 规则拆 per-model，交集模型 origins 并集", () => {
  const base = { kind: "time-window", label: "W", unit: "cny-price", factor: 0.5, window: { start: "22:00", end: "08:00", tz: "Asia/Shanghai" }, links: [] };
  const merged = mergeOffers([
    { ...base, id: "ab", models: ["a-one", "shared"], origins: ["bailian-live"] },
    { ...base, id: "bc", models: ["shared", "c-two"], origins: ["bailian-cli"] },
  ]);
  assert.equal(merged.length, 3); // (model,窗口,factor,unit) 全等的 shared 行合 1
  const row = merged.find((o) => o.models[0] === "shared");
  assert.equal(row.models.length, 1);
  assert.ok(row.origins.includes("bailian-live") && row.origins.includes("bailian-cli"));
  assert.equal(merged.filter((o) => o.id.endsWith("#shared")).length, 1);
  assert.equal(mergeOffers([...merged]).length, merged.length); // 幂等
});

test("跨午夜窗口：00:30 在 22:00–08:00 内且距结束≈7.5h", () => {
  const w = windowState({ start: "22:00", end: "08:00" }, new Date("2026-08-31T00:30:00+08:00"));
  assert.equal(w.active, true);
  assert.equal(w.boundaryKind, "end");
  assert.equal(w.minutesToNextBoundary, 450);
  assert.match(shanghaiISO(w.nextBoundaryAtMs), /^2026-08-31T08:00:00/);
});

test("非活动窗口指向下一 start 边界", () => {
  const w = windowState({ start: "22:00", end: "08:00" }, new Date("2026-09-01T19:59:00+08:00"));
  assert.equal(w.active, false);
  assert.equal(w.boundaryKind, "start");
  assert.equal(w.minutesToNextBoundary, 121);
});

test("倍率串与划线价规则：toFixed(2) 去尾 0；仅数值不等才划线", () => {
  assert.equal(fmtFactor(0.25), "0.25x");
  assert.equal(fmtFactor(0.1), "0.1x");
  assert.equal(fmtFactor(0.5), "0.5x");
  assert.equal(showStrike(0.5, 0.5), false);
  assert.equal(showStrike(0.5, 0.25), true);
});

test("windowId 保分钟：同小时不同分钟不再碰撞；offpeak 契约命名保留", () => {
  assert.equal(windowId("22:00", "08:00"), "offpeak-22-08");
  assert.equal(windowId("09:15", "17:45"), "win-0915-1745");
  assert.notEqual(windowId("10:00", "10:30"), windowId("10:00", "10:45"));
});

test("文档窗口规则保留实时来源与文源日期，不随目录源漂移", () => {
  const stLive = buildStatus(
    { source: "snapshot", models: bailianSnapshotModels(), fetchedAt: BAILIAN_SNAPSHOT_AT },
    new Date("2026-08-31T12:00:00+08:00"),
    undefined,
    officialDocument.offers,
  );
  const night = stLive.offers.find((offer) => offer.kind === "time-window" && offer.models.includes("qwen3.8-max"));
  assert.deepEqual(night.origins, ["bailian-live"]);
  assert.equal(night.snapshotDate, officialDocument.fetchedAt.slice(0, 10));
  assert.deepEqual(night.links, [officialDocument.sourceUrl]);
});

test("matchProvider 判定表：family（默认放宽）vs strict", () => {
  const rows = [
    ["alibaba-cn", undefined, true, false],
    ["alibaba-token-plan-cn", undefined, true, true],
    ["anthropic", undefined, false, false],
    ["custom", "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1", true, true],
    ["custom", "https://coding.dashscope.aliyuncs.com/v1", true, false],
    ["custom", "https://coding.net/api", false, false],
    ["custom", "https://token-plan.evil.io/v1", false, false],
    ["alibabaxyz", undefined, false, false],
    [undefined, undefined, false, false],
  ];
  for (const [id, base, fam, strict] of rows) {
    assert.equal(matchProvider(id, base, "family"), fam, `family(${id}, ${base})`);
    assert.equal(matchProvider(id, base, "strict"), strict, `strict(${id}, ${base})`);
  }
});

test("合并状态：TokenPlanStatus 同时带额度与优惠两段（v1 优惠雷达不丢）", () => {
  const merged = buildMergedStatus(
    { ok: false, source: null, fetchedAt: "2026-11-16T00:00:00.000Z", plan: null, window: null, addon: null, qwenwork: null, error: { kind: "none", message: "未授权" } },
    new Date("2026-08-31T12:00:00+08:00"),
    officialDocument,
  );
  assert.equal(merged.schemaVersion, 2);
  assert.equal(merged.quota.ok, false);
  assert.equal(merged.discount.catalog, "bailian-snapshot");
  assert.equal(merged.discount.snapshotDate, officialDocument.fetchedAt.slice(0, 10));
  assert.ok(merged.discount.windows.length >= 1);
  assert.match(merged.discount.windows[0].label, new RegExp(`文源 ${officialDocument.fetchedAt.slice(0, 10)}`));
  // 生产路径只采信官方文档：静态目录的过期折扣（qwen3.7-max 5 折、qwen3.6、glm）不得出现
  const offerModels = new Set(merged.discount.offers.flatMap((offer) => offer.models));
  assert.ok(offerModels.size > 0);
  for (const stale of ["qwen3.7-max", "qwen3.7-plus", "qwen3.6-plus", "qwen3.6-flash", "glm-5.2"]) {
    assert.equal(offerModels.has(stale), false, `静态目录的 ${stale} 不应再生成优惠`);
  }
  for (const expected of ["qwen3.8-max", "qwen3.8-flash", "qwen4-max-preview"]) {
    assert.equal(offerModels.has(expected), true, `官方文档的 ${expected} 必须在优惠里`);
  }
  assert.ok(merged.discount.discounts.some((d) => d.model === "qwen3.8-max" && d.bestFactors["cny-price"] === 0.4));
});

// ═════════════════ TUI 显示行为：短倒计时 / 动态优惠 / 无数据隐藏 ═════════════════

const noQuota = {
  ok: false,
  source: null,
  fetchedAt: "2026-11-16T00:00:00.000Z",
  plan: null,
  window: null,
  addon: null,
  qwenwork: null,
  error: { kind: "none", message: "未授权 · 打开 /tokenplan 授权" },
};

test("合并状态首帧无文档时无优惠窗口，传入成功文档后才展示", () => {
  const now = new Date("2026-08-31T23:00:00+08:00");
  assert.deepEqual(buildMergedStatus(noQuota, now).discount.windows, []);
  const withDocument = buildMergedStatus(noQuota, now, officialDocument);
  assert.equal(withDocument.discount.windows.length, 1);
  assert.equal(withDocument.discount.snapshotDate, officialDocument.fetchedAt.slice(0, 10));
});

function withDistantWindow(status, nowMs) {
  const night = status.discount.windows.find((view) => view.start === "22:00" && view.end === "08:00");
  assert.ok(night, "成功文档必须含夜间窗口");
  status.discount.windows.push({
    ...night,
    id: "test-distant-window",
    label: "较远窗口",
    activeNow: false,
    nextBoundaryAt: new Date(nowMs + 48 * 60 * 60 * 1000).toISOString(),
    models: [],
  });
  return night;
}

test("fmtShortDur：不足一分钟向上取整显示秒，分钟/小时/天档位不变", () => {
  assert.equal(fmtShortDur(47_000), "47s");
  assert.equal(fmtShortDur(59_900), "60s");
  assert.equal(fmtShortDur(60_000), "1m");
  assert.equal(fmtShortDur(0), "0s");
  assert.equal(fmtShortDur(-1), "0s");
  assert.equal(fmtShortDur(65_000), "1m");
  assert.equal(fmtShortDur((5 * 60 + 23) * 60_000), "5h23m");
  assert.equal(fmtShortDur(26 * 60 * 60_000), "1d2h");
  assert.equal(fmtShortDur((2 * 24 * 60 + 3 * 60 + 4) * 60_000), "2d3h");
});

test("usageBar：非法值为空；█ 未用实心 + ░ 已用虚影（0/50/100 均固定 16 格）", () => {
  assert.equal(usageBar(null), "");
  assert.equal(usageBar(undefined), "");
  assert.equal(usageBar(Number.NaN), "");
  assert.equal(usageBar(0), "█".repeat(16));
  assert.equal(usageBar(50), "█".repeat(8) + "░".repeat(8));
  assert.equal(usageBar(100), "░".repeat(16));
  assert.equal(usageBar(-1), "█".repeat(16));
  assert.equal(usageBar(101), "░".repeat(16));
});

test("percent：固定一位小数（四舍五入到 0.1），非法值为破折号", () => {
  assert.equal(percent(83.25), "83.3%");
  assert.equal(percent(83), "83.0%");
  assert.equal(percent(82.64), "82.6%");
  assert.equal(percent(17.36), "17.4%");
  assert.equal(percent(0), "0.0%");
  assert.equal(percent(null), "—");
  assert.equal(percent(undefined), "—");
  assert.equal(percent(Number.NaN), "—");
});

test("discountRows：进行中只选最近窗口，模型按官方文档表序，表外模型按名称排最后", () => {
  const now = new Date("2026-08-31T23:00:00+08:00");
  const status = buildMergedStatus(noQuota, now, officialDocument);
  const night = withDistantWindow(status, now.getTime());
  const template = night.models[0];
  assert.ok(template);
  night.models = [
    { ...template, model: "glm-5.4", effective: "0.5x" },
    { ...template, model: "MiniMax-test", effective: "0.3x" },
    { ...template, model: "deepseek-v4.1-flash", effective: "0.4x" },
    { ...template, model: "qwen3.8-flash", effective: "0.4x" },
    { ...template, model: "qwen3.8-max", effective: "0.4x" },
    { ...template, model: "kimi-k2", effective: "0.2x" },
  ];
  const rows = discountRows(status.discount, now.getTime());
  assert.equal(rows[0].label, night.label.replace(/^Token Plan\s+/, ""));
  assert.ok(!rows[0].label.startsWith("Token Plan"));
  assert.match(rows[0].value, /^22:00–08:00 · .+ 后(开始|结束)$/);
  assert.match(rows[0].value, /^22:00–08:00 · /);
  assert.ok(rows[0].label.includes("文源"));
  // 面板不再限三行：表内模型按官方表序（千问组在最前），表外模型按名称排在最后。
  assert.deepEqual(rows.slice(1).map((row) => row.label.trim()), [
    "qwen3.8-max",
    "qwen3.8-flash",
    "deepseek-v4.1-flash",
    "glm-5.4",
    "kimi-k2",
    "MiniMax-test",
  ]);
  const rendered = JSON.stringify(rows);
  assert.ok(!rendered.includes("较远窗口"));
  assert.ok(!rendered.includes("输入 "));
  assert.ok(!rendered.includes("缓存 "));
  assert.ok(!rendered.includes("目录源"));
});

test("discountRows：夜间五折未开始时仍只显示最近窗口及开始倒计时", () => {
  const now = new Date("2026-08-31T12:00:00+08:00");
  const status = buildMergedStatus(noQuota, now, officialDocument);
  const night = withDistantWindow(status, now.getTime());
  const rows = discountRows(status.discount, now.getTime());
  assert.equal(rows[0].label, night.label.replace(/^Token Plan\s+/, ""));
  assert.match(rows[0].value, /^22:00–08:00 · .+ 后开始$/);
  assert.ok(!JSON.stringify(rows).includes("较远窗口"));
});

test("discountRows：空模型只留窗口行，空窗口完全不产出占位行", () => {
  const now = new Date("2026-08-31T23:00:00+08:00");
  const status = buildMergedStatus(noQuota, now, officialDocument);
  const night = status.discount.windows.find((view) => view.start === "22:00" && view.end === "08:00");
  assert.ok(night);
  status.discount.windows = [{ ...night, models: [] }];
  const rows = discountRows(status.discount, now.getTime());
  assert.equal(rows.length, 1);
  assert.equal(rows[0].label, night.label.replace(/^Token Plan\s+/, ""));
  assert.match(rows[0].value, /^22:00–08:00 · /);
  status.discount.windows = [];
  assert.deepEqual(discountRows(status.discount, now.getTime()), []);
});

test("discountRows：真实文档 7 个模型全展示，顺序跟随官方文档表（千问组在前）", () => {
  const now = new Date("2026-11-16T23:00:00+08:00");
  const status = buildMergedStatus(noQuota, now, officialDocument);
  const rows = discountRows(status.discount, now.getTime());
  const models = rows.slice(1);
  const window = status.discount.windows[0];
  assert.ok(window, "真实文档必须含夜间窗口");
  assert.equal(models.length, window.models.length);
  assert.equal(models.length, 7);
  const names = models.map((row) => row.label.trim());
  const qwenCount = names.filter((name) => name.toLowerCase().startsWith("qwen")).length;
  assert.equal(qwenCount, 3);
  // 表序 = 预览模型 → qwen3.8-max → qwen3.8-flash → DeepSeek 组（与夜间段落里的名字顺序无关）
  assert.deepEqual(names, [
    "qwen4-max-preview",
    "qwen3.8-max",
    "qwen3.8-flash",
    "deepseek-v4-pro-0813",
    "deepseek-v4-flash-0731",
    "deepseek-v4.1-flash",
    "deepseek-v4.1-flash-1017",
  ]);
  assert.ok(
    names.slice(qwenCount).every((name) => !name.toLowerCase().startsWith("qwen")),
    `qwen 行必须全在前面: ${names.join(",")}`,
  );
  const factors = models.map((row) => Number.parseFloat(/现价 ([\d.]+)x/.exec(row.value)[1]));
  assert.deepEqual(factors.slice(0, qwenCount), [...factors.slice(0, qwenCount)].sort((a, b) => a - b));
  assert.deepEqual(factors.slice(qwenCount), [...factors.slice(qwenCount)].sort((a, b) => a - b));
});

test("版本注入：构建产物面板标题带 package.json 版本", () => {
  const version = JSON.parse(fs.readFileSync("package.json", "utf8")).version;
  // esbuild 把非 ASCII 转义成 \uXXXX / \xXX，断言前先还原成字面量。
  const bundle = fs
    .readFileSync("dist/tui.js", "utf8")
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
    .replace(/\\x([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)));
  assert.ok(bundle.includes("Token Plan 额度与优惠 · v"));
  assert.ok(bundle.includes(version));
});

test("sidebarLines：未授权不占行，倒计时独占第 2 行，模型行最多三行且全部是 qwen", () => {
  const now = new Date("2026-08-31T23:00:00+08:00");
  const status = buildMergedStatus(noQuota, now, officialDocument);
  const discountOnly = sidebarLines(status, now.getTime());
  assert.equal(discountOnly.length, 4); // 倒计时 + 3 模型
  assert.match(discountOnly[0], /^夜间 .+ 后结束$/);
  assert.ok(!/qwen|折/.test(discountOnly[0]));
  // 真实文档有 3 个 qwen（0.8 / 4 / 4 折），一行一个，按官方表序（max 在 flash 之前）；行尾不再拼倒计时。
  assert.deepEqual(discountOnly.slice(1, 3), ["qwen4-max-preview 0.8 折", "qwen3.8-max 4 折"]);
  assert.equal(discountOnly[3], "qwen3.8-flash 4 折");
  assert.ok(!/文源|Token Plan 夜间折扣|0\.8–5 折/.test(discountOnly.join(" ")));
  assert.ok(!/未授权|待刷新/.test(discountOnly.join(" ")));
  status.discount.windows = [];
  assert.deepEqual(sidebarLines(status, now.getTime()), []);
  const empty = buildMergedStatus({ ...noQuota, ok: true, error: null }, now);
  empty.discount.windows = [];
  assert.deepEqual(sidebarLines(empty, now.getTime()), []);
});

test("sidebarLines：qwen 不足三个时用其他品牌按官方表序补齐，总计三行模型", () => {
  const now = new Date("2026-08-31T23:00:00+08:00");
  const status = buildMergedStatus(
    {
      ...noQuota,
      ok: true,
      error: null,
      window: { window: "month", usedPercent: 50, remainingPercent: 50, resetTime: null, resetAtMs: now.getTime() + 86_400_000 },
    },
    now,
    officialDocument,
  );
  const night = status.discount.windows[0];
  assert.ok(night);
  const template = night.models[0];
  night.models = [
    { ...template, model: "glm-5.4", effective: "0.3x" },
    { ...template, model: "qwen3.8-max", effective: "0.4x" },
    { ...template, model: "glm-4.6", effective: "0.6x" },
    { ...template, model: "deepseek-v4.1-flash", effective: "0.5x" },
  ];
  const lines = sidebarLines(status, now.getTime());
  assert.match(lines[0], /^月额度 · .+ 后重置$/);
  assert.match(lines[1], /^[█▒░]{16} 50\.0%$/);
  assert.match(lines[2], /^夜间 .+ 后结束$/);
  assert.equal(lines.length, 6); // 月2 + 倒计时 + 3 模型
  // qwen 只有一个 → 其余按官方表序补：DeepSeek 组在智谱组之前（与折数无关）
  assert.deepEqual(lines.slice(3), ["qwen3.8-max 4 折", "deepseek-v4.1-flash 5 折", "glm-5.4 3 折"]);
});

test("sidebarLines：qwen 超过三个时只取表序前三个，其他品牌一律让位", () => {
  const now = new Date("2026-08-31T23:00:00+08:00");
  const status = buildMergedStatus(noQuota, now, officialDocument);
  const night = status.discount.windows[0];
  assert.ok(night);
  const template = night.models[0];
  night.models = [
    { ...template, model: "qwen3.8-flash", effective: "0.5x" },
    { ...template, model: "qwen4-max", effective: "0.1x" },
    { ...template, model: "qwen-image-2.0", effective: "0.3x" },
    { ...template, model: "qwen3.8-max", effective: "0.2x" },
    { ...template, model: "deepseek-v4.1-flash", effective: "0.05x" },
  ];
  const lines = sidebarLines(status, now.getTime());
  assert.equal(lines.length, 4); // 倒计时 + 3 模型
  assert.match(lines[0], /^夜间 .+ 后结束$/);
  assert.deepEqual(lines.slice(1).map((line) => line.split(" ")[0]), ["qwen4-max", "qwen3.8-max", "qwen3.8-flash"]);
  assert.ok(!lines.join(" ").includes("deepseek-v4.1-flash"));
});

test("sidebarLines：有窗口没有模型时保留一行灰色夜间兜底，没有窗口则完全不占行", () => {
  const now = new Date("2026-08-31T12:00:00+08:00");
  const status = buildMergedStatus(noQuota, now, officialDocument);
  const night = status.discount.windows[0];
  assert.ok(night);
  status.discount.windows = [{ ...night, models: [] }];
  const fallback = sidebarLines(status, now.getTime());
  assert.equal(fallback.length, 1);
  assert.match(fallback[0], /^夜间 \S+ 后开始$/);
  status.discount.windows = [];
  assert.deepEqual(sidebarLines(status, now.getTime()), []);
});

test("sidebarLines：总量为 0 的加购不占行，正数总量才显示", () => {
  const now = new Date("2026-08-31T23:00:00+08:00");
  const base = buildMergedStatus({ ...noQuota, ok: true, error: null }, now);
  base.discount.windows = [];
  const zero = { ...base, quota: { ...base.quota, addon: { totalCredits: 0, remainingCredits: 0, activeCount: null, usedPercent: null } } };
  assert.deepEqual(sidebarLines(zero, now.getTime()), []);
  const positive = { ...base, quota: { ...base.quota, addon: { totalCredits: 2000, remainingCredits: 1800, activeCount: null, usedPercent: 10 } } };
  assert.deepEqual(sidebarLines(positive, now.getTime()), ["加购剩余 1,800 credits"]);
});

test("periodUsage：窗口起点前最近样本作基线；无起点前样本退回窗口内最早；无样本为 null", () => {
  const history = [
    { at: 1_000, usedPercent: 8.8, remainingPercent: 91.2 },
    { at: 2_000, usedPercent: 9.1, remainingPercent: 90.9 },
    { at: 3_000, usedPercent: 9.5, remainingPercent: 90.5 },
  ];
  const week = periodUsage(history, 3_000, 7 * 86_400_000);
  assert.equal(week.startUsedPercent, 8.8);
  assert.equal(week.since, 1_000);
  assert.ok(Math.abs(week.usedPercent - 0.7) < 1e-9, String(week.usedPercent));
  assert.equal(week.samples, 3);
  // 5 小时窗口：窗口内两条（2000/3000），基线取窗口起点（1500）前最近的 1000 → 仍是 8.8
  const five = periodUsage(history, 3_000, 1_500);
  assert.equal(five.startUsedPercent, 8.8);
  assert.equal(five.since, 1_000);
  assert.equal(five.samples, 2);
  assert.ok(Math.abs(five.usedPercent - 0.7) < 1e-9, String(five.usedPercent));
  // 无起点前样本：退化到窗口内最早样本（旧行为）
  const fresh = periodUsage(history.slice(1), 3_000, 1_500); // [2000 9.1, 3000 9.5]
  assert.equal(fresh.startUsedPercent, 9.1);
  assert.equal(fresh.since, 2_000);
  assert.equal(fresh.samples, 2);
  assert.ok(Math.abs(fresh.usedPercent - 0.4) < 1e-9, String(fresh.usedPercent));
  // at === windowStart 的样本既在窗口内也可作基线（<= 最近一条）
  const boundary = periodUsage(
    [
      { at: 500, usedPercent: 7, remainingPercent: 93 },
      { at: 1_500, usedPercent: 9, remainingPercent: 91 },
      { at: 3_000, usedPercent: 10, remainingPercent: 90 },
    ],
    3_000,
    1_500,
  );
  assert.equal(boundary.since, 1_500);
  assert.equal(boundary.startUsedPercent, 9);
  assert.equal(boundary.samples, 2);
  // 保留 4 位小数：0.00006 → 0.0001（不抹成 0）；0.00002 → 0（不吐出 5 位小数）
  const round4 = periodUsage(
    [
      { at: 1_000, usedPercent: 10.00004, remainingPercent: 89.99996 },
      { at: 3_000, usedPercent: 10.0001, remainingPercent: 89.9999 },
    ],
    3_000,
    1_500,
  );
  assert.equal(round4.usedPercent, 0.0001);
  assert.equal(round4.startUsedPercent, 10.00004);
  assert.equal(round4.samples, 1);
  const tiny = periodUsage(
    [
      { at: 1_000, usedPercent: 10.00001, remainingPercent: 89.99999 },
      { at: 3_000, usedPercent: 10.00003, remainingPercent: 89.99997 },
    ],
    3_000,
    1_500,
  );
  assert.equal(tiny.usedPercent, 0);
  // 起点前基线高于当前（额度重置跨过窗口起点）：差值负数钳为 0，基线仍取起点前那条
  const dropped = periodUsage(
    [
      { at: 1_000, usedPercent: 55.5, remainingPercent: 44.5 },
      { at: 3_000, usedPercent: 2, remainingPercent: 98 },
    ],
    3_000,
    1_500,
  );
  assert.equal(dropped.usedPercent, 0);
  assert.equal(dropped.since, 1_000);
  assert.equal(dropped.startUsedPercent, 55.5);
  assert.equal(dropped.samples, 1);
  // 有起点前样本但窗口内为空 → 仍是 0/null/0/null（「数据采集中」）
  assert.deepEqual(periodUsage([{ at: 1_000, usedPercent: 5, remainingPercent: 95 }], 10_000, 1_500), {
    usedPercent: 0,
    since: null,
    samples: 0,
    startUsedPercent: null,
  });
  // at > nowMs 的未来样本既不算窗口内也不得当作最新值
  const future = periodUsage(
    [
      { at: 1_000, usedPercent: 8, remainingPercent: 92 },
      { at: 2_000, usedPercent: 9, remainingPercent: 91 },
      { at: 4_000, usedPercent: 50, remainingPercent: 50 },
    ],
    3_000,
    1_500,
  );
  assert.equal(future.usedPercent, 1);
  assert.equal(future.since, 1_000);
  assert.equal(future.samples, 1);
  assert.deepEqual(periodUsage([], 3_000, 86_400_000), { usedPercent: 0, since: null, samples: 0, startUsedPercent: null });
});

test("periodUsage 回归：掉授权跨越窗口起点时基线不重置（取窗口前累计样本，而非窗口内首条）", () => {
  const HOUR = 3_600_000;
  const now = 1_000_000;
  // 5h 窗口：10h 前累计 79.0，随后掉授权空窗，恢复后当前 80.0（窗口内仅 1 条）
  const gap = periodUsage(
    [
      { at: now - 10 * HOUR, usedPercent: 79.0, remainingPercent: 21.0 },
      { at: now, usedPercent: 80.0, remainingPercent: 20.0 },
    ],
    now,
    5 * HOUR,
  );
  assert.equal(gap.usedPercent, 1);
  assert.equal(gap.since, now - 10 * HOUR);
  assert.equal(gap.startUsedPercent, 79);
  assert.equal(gap.samples, 1);
  // 多个起点前样本：取 at 最大（最近）的那条作基线（乱序输入也要正确）
  const multi = periodUsage(
    [
      { at: now - 8 * HOUR, usedPercent: 70, remainingPercent: 30 },
      { at: now - 6 * HOUR, usedPercent: 75, remainingPercent: 25 },
      { at: now - 10 * HOUR, usedPercent: 60, remainingPercent: 40 },
      { at: now, usedPercent: 80, remainingPercent: 20 },
    ],
    now,
    5 * HOUR,
  );
  assert.equal(multi.startUsedPercent, 75);
  assert.equal(multi.since, now - 6 * HOUR);
  assert.equal(multi.usedPercent, 5);
  assert.equal(multi.samples, 1);
  // 7 天窗口 + 8 天保留：窗口起点前 20h（8 天内）的样本仍可作 7d 基线
  const week = periodUsage(
    [
      { at: now - 7 * 24 * HOUR - 20 * HOUR, usedPercent: 20, remainingPercent: 80 },
      { at: now - 3 * 24 * HOUR, usedPercent: 50, remainingPercent: 50 },
      { at: now, usedPercent: 62.5, remainingPercent: 37.5 },
    ],
    now,
    7 * 24 * HOUR,
  );
  assert.equal(week.startUsedPercent, 20);
  assert.equal(week.since, now - 7 * 24 * HOUR - 20 * HOUR);
  assert.equal(week.usedPercent, 42.5);
  assert.equal(week.samples, 2);
  // 起点前样本 + 多条窗口内样本：基线仍是起点前那条，samples 只数窗口内
  const many = periodUsage(
    [
      { at: now - 6 * HOUR, usedPercent: 50, remainingPercent: 50 },
      { at: now - 4 * HOUR, usedPercent: 55, remainingPercent: 45 },
      { at: now - 3 * HOUR, usedPercent: 58, remainingPercent: 42 },
      { at: now - 2 * HOUR, usedPercent: 60, remainingPercent: 40 },
      { at: now - 1 * HOUR, usedPercent: 62, remainingPercent: 38 },
      { at: now, usedPercent: 63.5, remainingPercent: 36.5 },
    ],
    now,
    5 * HOUR,
  );
  assert.equal(many.startUsedPercent, 50);
  assert.equal(many.since, now - 6 * HOUR);
  assert.equal(many.usedPercent, 13.5);
  assert.equal(many.samples, 5);
});

// ═════════════════ 官方表序 / 档位限额 / 点数（服务端精确值）/ 帧代次 ═════════════════

test("官方文档：modelOrder = 「支持的模型」表出现序，夜间段落的名字不插队", () => {
  assert.deepEqual(officialDocument.modelOrder, [
    "auto",
    "qwen4-max",
    "qwen4-max-preview",
    "qwen3.8-max",
    "qwen3.8-flash",
    "qwen-image-2.0",
    "wan2.6-t2v",
    "wan2.6-i2v-flash",
    "deepseek-v4-pro-0813",
    "deepseek-v4-flash-0731",
    "deepseek-v4.1-flash",
    "deepseek-v4.1-flash-1017",
    "glm-5.4",
    "glm-4.6",
    "happyhorse-1.0",
    "decision-model-preview",
  ]);
  assert.ok(!officialDocument.modelOrder.includes("deepseek")); // 品牌标题不是模型 ID
  assert.ok(!officialDocument.modelOrder.includes("model")); // 表头文字不是模型 ID
});

test("官方文档：解析不到表头 → modelOrder 为空数组，夜间折扣照常解析（不报错）", async () => {
  const noHeader = OFFICIAL_DOC_HTML.replace(/模型 ID（Model ID）/g, "模型");
  const result = await fetchPersonalPlanOffers({ fetchImpl: async () => new Response(noHeader), now: OFFICIAL_DOC_NOW });
  assert.deepEqual(result.modelOrder, []);
  assert.ok(result.offers.length >= 2);
  // 表序缺失 → 顺序退化为调用方原序（sortByOfficialOrder 是 no-op）
  assert.deepEqual(sortByOfficialOrder(result.offers, []), result.offers);
});

test("sortByOfficialOrder：表内按表序、表外按名称垫底、空表序保持原序、同键稳定", () => {
  const order = ["qwen3.8-max", "qwen3.8-flash", "deepseek-v4.1-flash", "glm-5.4"];
  const items = [
    { model: "glm-5.4" },
    { model: "zeta-test" },
    { model: "deepseek-v4.1-flash" },
    { model: "Alpha-test" },
    { model: "qwen3.8-flash" },
    { model: "qwen3.8-max" },
  ];
  assert.deepEqual(
    sortByOfficialOrder(items, order).map((item) => item.model),
    ["qwen3.8-max", "qwen3.8-flash", "deepseek-v4.1-flash", "glm-5.4", "Alpha-test", "zeta-test"],
  );
  // 多模型规则（OfferRule 形状）按其命中的最小表序排；models[0] 只是原样输出
  assert.deepEqual(
    sortByOfficialOrder([{ models: ["glm-5.4", "qwen3.8-flash"] }, { models: ["deepseek-v4.1-flash"] }], order).map((r) => r.models[0]),
    ["glm-5.4", "deepseek-v4.1-flash"],
  );
  // 空表序：原样返回（不引入按名重排）
  assert.deepEqual(sortByOfficialOrder(items, []).map((i) => i.model), items.map((i) => i.model));
  // 同键项保持相对顺序
  assert.deepEqual(sortByOfficialOrder([{ model: "kimi", tag: "a" }, { model: "kimi", tag: "b" }], order).map((i) => i.tag), ["a", "b"]);
});

test("官方文档：套餐档位表 → 每月限额点数；档位匹配不到就 null", () => {
  assert.deepEqual(officialDocument.planCreditLimits, { lite: 20000, essential: 45000, standard: 80000, pro: 200000 });
  assert.equal(planTotalCredits(officialDocument.planCreditLimits, "essential"), 45000);
  assert.equal(planTotalCredits(officialDocument.planCreditLimits, "sfm_tokenplan_Standard_cn"), 80000);
  assert.equal(planTotalCredits(officialDocument.planCreditLimits, "sfm_tokenplansolo_public_cn"), null);
  assert.equal(planTotalCredits({}, "essential"), null);
  // 只解析出一行 = 版式没对上（官方现页把档位排成列），整体不采信，不给错数
  assert.equal(planTotalCredits({ pro: 20000 }, "pro"), null);
});

test("decode：真实 usage 响应直给点数 → 百分比与官方界面同源、点数为精确值", () => {
  const w = pickUsageWindow({
    per1MonthPercentage: 0.08808389226666667,
    per1MonthUsedCredits: 3963.775152,
    per1MonthTotalCredits: 45000,
    per1MonthResetTime: 1795968000000,
  });
  assert.equal(w.window, "month");
  assert.equal(w.usedCredits, 3963.775152);
  assert.equal(w.totalCredits, 45000);
  assert.equal(w.usedPercent, (3963.775152 / 45000) * 100); // 原始浮点，不提前舍入
  assert.ok(Math.abs(w.usedPercent - 8.808389226666667) < 1e-9, String(w.usedPercent));
  assert.ok(Math.abs(w.remainingPercent - 91.19161077333333) < 1e-9, String(w.remainingPercent));
  assert.equal(percent(w.remainingPercent), "91.2%");
  const credits = computeCredits(w, null);
  assert.deepEqual(credits, { total: 45000, used: 3964, remaining: 41036, exact: true, usedCredits: 3963.775152, totalCredits: 45000 });
  assert.equal(credits.remaining, credits.total - credits.used);
  // 服务端字段缺失 → 退回 Percentage + 文档档位估算（8.3% × 45000 = 3735）
  const legacy = pickUsageWindow({ per1MonthPercentage: 0.083 });
  assert.equal(legacy.usedCredits, null);
  assert.equal(legacy.usedPercent, 8.3);
  assert.deepEqual(computeCredits(legacy, 45000), { total: 45000, used: 3735, remaining: 41265, exact: false, usedCredits: null, totalCredits: null });
  assert.deepEqual(computeCredits(legacy, null), { total: null, used: null, remaining: null, exact: false, usedCredits: null, totalCredits: null });
  // 周期点数 = 总点数 × 本地采样差值（本机口径）；样本不足或总点数未知 → null，不退回估算
  assert.equal(periodCredits(2.6, 45000, 8), 1170);
  assert.equal(periodCredits(0.4, 45000, 3), 180);
  assert.equal(periodCredits(1, 45000, 0), null);
  assert.equal(periodCredits(1, null, 5), null);
  assert.equal(periodCredits(undefined, 45000, 5), null);
});

test("alignToGeneration：比本代更新的采样丢弃，本代值钉成最新点", () => {
  const mine = { at: 1_000, usedPercent: 8.3, remainingPercent: 91.7 };
  const aligned = alignToGeneration([{ at: 500, usedPercent: 8.2, remainingPercent: 91.8 }, { at: 2_000, usedPercent: 30, remainingPercent: 70 }], mine);
  assert.deepEqual(aligned.map((s) => s.at), [500, 1000]);
  assert.equal(aligned.at(-1).usedPercent, 8.3);
});

const serverBundle = await build({
  entryPoints: ["src/server/status.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  define: { __ATP_VERSION__: '"0.0.0-test"' },
  write: false,
  logLevel: "silent",
});
const server = await import(`data:text/javascript;base64,${Buffer.from(serverBundle.outputFiles[0].text).toString("base64")}`);

const browsersBundle = await build({
  entryPoints: ["src/core/quota/browsers.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  write: false,
  logLevel: "silent",
});
const browsers = await import(`data:text/javascript;base64,${Buffer.from(browsersBundle.outputFiles[0].text).toString("base64")}`);

test("server 一帧：月额度 / 周期 / 点数同代；5s 内命中缓存整份返回旧代；档位缺失 → 点数 null 并提示", () =>
  withIsolatedState({ ATP_STATE_ROOT: "server-generation", ATP_STATE_DIR: "server-generation-cache" }, async () => {
    const T0 = Date.parse("2026-11-16T12:00:00.000Z");
    let clock = T0;
    let monthUsed = 8.2;
    let quotaCalls = 0;
    const deps = {
      quota: async () => {
        quotaCalls += 1;
        return {
          ok: true,
          source: "browser-session",
          fetchedAt: new Date(clock).toISOString(),
          plan: { status: "Normal", specCode: "essential", remainingDays: 12, endTime: "2026-12-31 00:00:00", endAtMs: clock + 86_400_000 },
          window: { window: "month", usedPercent: monthUsed, remainingPercent: 100 - monthUsed, usedCredits: null, totalCredits: null, resetTime: null, resetAtMs: clock + 86_400_000 },
          addon: null,
          qwenwork: null,
          error: null,
        };
      },
      document: async () => officialDocument,
      credential: async () => "authorized",
      series: async () => ({ fetchedAt: new Date(clock).toISOString(), tokensMonth: 1_000_000_000, tokens7d: 1, tokens5h: 999_999_999, source: "server" }),
      now: () => new Date(clock),
    };
    server.invalidateQuotaPanel();
    const first = await server.getQuotaPanel(true, deps);
    assert.equal(first.fetchedAt, new Date(T0).toISOString()); // 时间戳跟着快照，不是构建时刻
    assert.equal(first.fromCache, false);
    assert.deepEqual(first.auth.recovery, { attemptedAt: null, ok: null }); // 没自愈过也要有形状，GUI 不必判空
    assert.equal(first.usage.monthConsumedPercent, 8.2);
    assert.equal(first.usage.weekStartUsedPercent, 8.2); // 只有一条样本：起点即当前值
    assert.equal(first.usage.fiveHourStartUsedPercent, 8.2);
    assert.equal(first.monthCreditsExact, false); // 服务端没给点数 → 文档档位兜底
    assert.equal(first.credits.total, 45000);
    assert.equal(first.credits.used, 3690);
    assert.equal(first.credits.remaining, 41310);
    // 剩余与已用同源：相加必须正好补满 100（浮点容差）
    assert.ok(Math.abs(remainingOf(first.usage.monthConsumedPercent) + first.usage.monthConsumedPercent - 100) < 1e-9);
    assert.deepEqual(first.offers.map((offer) => offer.model), [
      "qwen4-max-preview",
      "qwen3.8-max",
      "qwen3.8-flash",
      "deepseek-v4-pro-0813",
      "deepseek-v4-flash-0731",
      "deepseek-v4.1-flash",
      "deepseek-v4.1-flash-1017",
    ]);
    assert.deepEqual(first.offers.map((offer) => offer.factor), [0.08, 0.4, 0.4, 0.5, 0.5, 0.5, 0.5]);
    // 现价/原价从 windows[].models 匹配：预览叠加规则带 regular，普通夜间规则只有 effective
    const previewOffer = first.offers.find((offer) => offer.model === "qwen4-max-preview");
    assert.equal(previewOffer.effective, "0.08x");
    assert.equal(previewOffer.regular, "0.2x");
    const nightOffer = first.offers.find((offer) => offer.model === "qwen3.8-max");
    assert.equal(nightOffer.effective, "0.4x");
    assert.equal("regular" in nightOffer, false);
    const deepseekOffer = first.offers.find((offer) => offer.model === "deepseek-v4-pro-0813");
    assert.equal(deepseekOffer.effective, "0.5x");
    assert.equal("regular" in deepseekOffer, false);
    // 另一进程写入更新的样本（30%）不得混进这一帧
    recordUsageSample({ at: clock + 2_000, usedPercent: 30, remainingPercent: 70 });
    monthUsed = 8.3;
    clock = T0 + 4_000;
    const cached = await server.getQuotaPanel(false, deps);
    assert.equal(quotaCalls, 1); // 5s 窗口内不再取数
    assert.equal(cached, first); // 整份同一代返回，不存在「周期新、月额度旧」
    clock = T0 + 6_000;
    const next = await server.getQuotaPanel(false, deps);
    assert.equal(quotaCalls, 2);
    assert.equal(next.usage.monthConsumedPercent, 8.3); // 月额度与周期一起换代
    assert.equal(next.usage.weekUsedPercent, 0.1); // 8.2 → 8.3；植入的 30% 已按代次丢弃
    assert.equal(next.usage.weekStartUsedPercent, 8.2); // 周期条的底 = 基线（历史都在窗口内 → 退化窗口内最早样本 8.2）
    assert.equal(next.usage.fiveHourStartUsedPercent, 8.2);
    assert.equal(next.credits.used, 3735);
    assert.equal(next.credits.remaining, 41265);
    // 周期点数只跟本地差值走（0.1% × 45000 = 45）：上面 token 序列极端不等，点数照旧不变
    assert.equal(next.weekConsumedCredits, 45);
    assert.equal(next.fiveHourConsumedCredits, 45);
    assert.equal(next.usage.weekTokens, 1);
    assert.equal(next.usage.fiveHourTokens, 999_999_999);
    assert.equal(next.periodSource, "local");
    monthUsed = 8.4;
    clock = T0 + 7_000; // 距上一代仅 1s：只有 force 才允许再取数
    const forced = await server.getQuotaPanel(true, deps);
    assert.equal(quotaCalls, 3);
    assert.equal(forced.usage.monthConsumedPercent, 8.4);
    const unknown = await server.getQuotaPanel(true, { ...deps, document: async () => ({ ...officialDocument, planCreditLimits: {} }) });
    assert.deepEqual(unknown.credits, { total: null, used: null, remaining: null, exact: false, usedCredits: null, totalCredits: null });
    assert.equal(unknown.weekConsumedCredits, null);
    assert.equal(unknown.fiveHourConsumedCredits, null);
    assert.equal(unknown.periodSource, null); // 总点数未知 → 没有可信的周期点数，也不谎报来源
    assert.ok(unknown.notices.some((n) => n.text.includes("未能确定套餐总点数")));
  }));

test("server toPanelData：掉授权跨越 5h 窗口后周期值仍以窗口前累计样本为基线", () =>
  withIsolatedState({ ATP_STATE_ROOT: "server-gap-baseline", ATP_STATE_DIR: "server-gap-baseline-cache" }, async () => {
    const HOUR = 3_600_000;
    const T = Date.parse("2026-11-16T12:00:00.000Z");
    // 10 小时前留下累计样本（79%），随后掉授权空窗；恢复后第一次取数是 80%（窗口内只有这一条）
    recordUsageSample({ at: T - 10 * HOUR, usedPercent: 79, remainingPercent: 21 });
    server.invalidateQuotaPanel();
    const panel = await server.getQuotaPanel(true, {
      quota: async () => ({
        ok: true,
        source: "browser-session",
        fetchedAt: new Date(T).toISOString(),
        plan: { status: "Normal", specCode: "essential", remainingDays: 12, endTime: "2026-12-31 00:00:00", endAtMs: T + 86_400_000 },
        window: { window: "month", usedPercent: 80, remainingPercent: 20, usedCredits: 36000, totalCredits: 45000, resetTime: null, resetAtMs: T + 86_400_000 },
        addon: null,
        qwenwork: null,
        error: null,
      }),
      document: async () => officialDocument,
      credential: async () => "authorized",
      series: async () => null,
      now: () => new Date(T),
    });
    assert.equal(panel.usage.fiveHourUsedPercent, 1); // 80 − 79；旧行为会拿窗口内唯一一条当基线 → 0
    assert.equal(panel.usage.fiveHourStartUsedPercent, 79);
    assert.equal(panel.usage.weekUsedPercent, 1);
    assert.equal(panel.usage.weekStartUsedPercent, 79);
    // 周期点数 = 1% × 45,000 = 450；samples=1 也能算出（不再显示「数据采集中」）
    assert.equal(panel.fiveHourConsumedCredits, 450);
    assert.equal(panel.weekConsumedCredits, 450);
    assert.equal(panel.periodSource, "local"); // samples>0 且点数可算 → 本机观测来源
  }));

test("server 缓存回放：fetchedAt 用缓存那条的抓取时刻、fromCache=true、notices 带 cache", () =>
  withIsolatedState({ ATP_STATE_ROOT: "server-cache-replay", ATP_STATE_DIR: "server-cache-replay-dir" }, async () => {
    const staleAt = "2026-11-15T09:00:00.000Z";
    const wrote = await writeQuotaCache({
      ok: true,
      source: "browser-session",
      fetchedAt: staleAt,
      plan: { status: "Normal", specCode: "essential", remainingDays: 11, endTime: "2026-12-31 00:00:00", endAtMs: 1 },
      window: { window: "month", usedPercent: 8.8, remainingPercent: 91.2, usedCredits: 3963.775152, totalCredits: 45000, resetTime: null, resetAtMs: Date.parse(staleAt) + 86_400_000 },
      addon: null,
      qwenwork: null,
      error: null,
    });
    assert.equal(wrote, true);
    server.invalidateQuotaPanel();
    const clock = Date.parse("2026-11-16T12:00:00.000Z");
    const panel = await server.getQuotaPanel(true, {
      quota: async () => {
        throw new Error("network down");
      },
      document: async () => officialDocument,
      credential: async () => "authorized",
      series: async () => null,
      now: () => new Date(clock),
    });
    assert.equal(panel.fromCache, true);
    assert.deepEqual(panel.auth.recovery, { attemptedAt: null, ok: null });
    assert.equal(panel.fetchedAt, staleAt); // 旧数据绝不标成「刚刚」
    assert.equal(panel.usage.monthConsumedPercent, 8.8);
    assert.equal(panel.monthCreditsExact, true);
    assert.ok(panel.notices.some((n) => n.kind === "cache"));
    // 缓存回放不是新采样：本轮时刻不得进本地历史（周期差值不能被陈旧值污染）
    assert.equal(readUsageHistory().some((s) => s.at === clock), false);
  }));

// ═════════════════ 本地采样（额度条）+ 服务端 token 合计（文字） ═════════════════

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const SERIES_NOW = Date.parse("2026-11-19T12:00:00+08:00");
const SERIES_POINTS = 168;
const MONTH_POINTS = 720;
const usageQuota = {
  ...noQuota,
  ok: true,
  error: null,
  window: { window: "month", usedPercent: 82.6, remainingPercent: 17.4, resetTime: null, resetAtMs: SERIES_NOW + DAY_MS },
};
const sampledPeriods = {
  week: { usedPercent: 72.6, since: SERIES_NOW - 6 * DAY_MS, samples: 3 },
  fiveHour: { usedPercent: 42.6, since: SERIES_NOW - 4 * HOUR_MS, samples: 2 },
};
const noSamples = {
  week: { usedPercent: 0, since: null, samples: 0 },
  fiveHour: { usedPercent: 0, since: null, samples: 0 },
};

test("usage-history：三条采样实时相减（7d/5h 均以窗口起点前最近累计样本为基线），无样本为 0", () => {
  fs.rmSync(usageHistoryPath(), { force: true });
  recordUsageSample({ at: SERIES_NOW - 6 * DAY_MS, usedPercent: 10, remainingPercent: 90 });
  recordUsageSample({ at: SERIES_NOW - 4 * HOUR_MS, usedPercent: 40, remainingPercent: 60 });
  recordUsageSample({ at: SERIES_NOW, usedPercent: 82.6, remainingPercent: 17.4 });
  const history = readUsageHistory();
  assert.equal(history.length, 3);
  const week = periodUsage(history, SERIES_NOW, 7 * DAY_MS);
  assert.equal(week.usedPercent, 72.6);
  assert.equal(week.since, SERIES_NOW - 6 * DAY_MS);
  assert.equal(week.samples, 3);
  assert.equal(week.startUsedPercent, 10); // 7 天窗口无起点前样本 → 退化到窗口内最早（六天前）
  const fiveHour = periodUsage(history, SERIES_NOW, 5 * HOUR_MS);
  assert.equal(fiveHour.usedPercent, 72.6); // 5h 基线 = 窗口起点前最近的六天前样本（10%）
  assert.equal(fiveHour.since, SERIES_NOW - 6 * DAY_MS);
  assert.equal(fiveHour.samples, 2);
  assert.equal(fiveHour.startUsedPercent, 10);
  assert.deepEqual(periodUsage([], SERIES_NOW, 7 * DAY_MS), { usedPercent: 0, since: null, samples: 0, startUsedPercent: null });
  // 额度重置让「已用」回退时，增量不得为负
  const reset = periodUsage(
    [{ at: SERIES_NOW - 1000, usedPercent: 80, remainingPercent: 20 }, { at: SERIES_NOW, usedPercent: 2, remainingPercent: 98 }],
    SERIES_NOW,
    7 * DAY_MS,
  );
  assert.equal(reset.usedPercent, 0);
  // 同一毫秒覆盖，不新增样本
  recordUsageSample({ at: SERIES_NOW, usedPercent: 83, remainingPercent: 17 });
  assert.equal(readUsageHistory().length, 3);
  fs.rmSync(usageHistoryPath(), { force: true });
});

test("usage-history：裁剪 8 天，损坏文件读回空数组", () => {
  fs.rmSync(usageHistoryPath(), { force: true });
  recordUsageSample({ at: SERIES_NOW - 9 * DAY_MS, usedPercent: 5, remainingPercent: 95 });
  recordUsageSample({ at: SERIES_NOW, usedPercent: 6, remainingPercent: 94 });
  const kept = readUsageHistory();
  assert.equal(kept.length, 1);
  assert.equal(kept[0].usedPercent, 6);
  fs.writeFileSync(usageHistoryPath(), "{not json");
  assert.deepEqual(readUsageHistory(), []);
  fs.rmSync(usageHistoryPath(), { force: true });
});

/** 真实接口形状（本机实测）：DataV2.data.data.originData 共 5 条 series（total_tokens 为求和目标）。 */
function serverUsageEnvelope(values, stepMs = DAY_MS) {
  const start = SERIES_NOW - values.length * stepMs;
  const points = values.map((value, index) => ({ value, timestamp: start + index * stepMs }));
  return {
    code: 200,
    data: {
      DataV2: {
        data: {
          data: {
            originData: [
              { labels: { unit: "tokens", usage_type: "total_tokens" }, points },
              ...["input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens"].map((usage_type) => ({
                labels: { unit: "tokens", usage_type },
                points: points.map((point) => ({ ...point, value: 7 })),
              })),
            ],
          },
        },
      },
    },
  };
}

const RESET_AT = Date.parse("2026-12-01T00:00:00+08:00");
const MONTH_START = Date.parse("2026-11-01T00:00:00+08:00");
// 日粒度 20 个点（值 1..20），小时粒度 168 个点（值 1..168）
const dailyPoints = Array.from({ length: 20 }, (_, index) => index + 1);
const hourlyPoints = Array.from({ length: SERIES_POINTS }, (_, index) => index + 1);
const DAILY_7D_SUM = 14 + 15 + 16 + 17 + 18 + 19 + 20;
const HOURLY_5H_SUM = 164 + 165 + 166 + 167 + 168;

/** 按 step 路由：86400 → 日粒度，3600 → 小时粒度。 */
const seriesRequest = (daily = () => serverUsageEnvelope(dailyPoints)) =>
  async (api, data) => (data.reqDTO.step === 3600 ? serverUsageEnvelope(hourlyPoints, HOUR_MS) : daily(data.reqDTO));

const usageSeries = {
  fetchedAt: SERIES_NOW,
  tokensMonth: 860_923_892,
  tokens7d: 106_040_000,
  tokens5h: 1_200_000,
  source: "server",
};

test("monthStartOf：resetAtMs 往前一个自然月（Asia/Shanghai 日历月，不按 30 天）", () => {
  assert.equal(monthStartOf(RESET_AT), MONTH_START);
  assert.equal(monthStartOf(null), null);
  assert.equal(monthStartOf(undefined), null);
  // 3/31 往前一个月没有 31 日：夹到 2/28
  assert.equal(monthStartOf(Date.parse("2026-03-31T00:00:00+08:00")), Date.parse("2026-02-28T00:00:00+08:00"));
});

test("fetchUsageSeries：日粒度合并查询 —— tokensMonth=全部和、tokens7d=尾部 7 点和；5h 取小时序列尾部 5 点", async () => {
  const calls = [];
  const series = await fetchUsageSeries({
    now: SERIES_NOW,
    resetAtMs: RESET_AT,
    requestImpl: async (api, data) => {
      calls.push({ api, dto: data.reqDTO });
      return seriesRequest()(api, data);
    },
  });
  const daily = calls.find((call) => call.dto.step === 86400);
  const hourly = calls.find((call) => call.dto.step === 3600);
  assert.equal(calls.length, 2);
  assert.equal(daily.api, API.modelMonitor);
  assert.equal(daily.api, "zeldaEasy.bailian-telemetry.platform-model.getModelMonitorDataWithOss");
  assert.equal(daily.dto.productMode, "TokenPlanPersonal");
  assert.equal(daily.dto.startTime, MONTH_START);
  assert.equal(daily.dto.endTime, SERIES_NOW);
  assert.deepEqual(daily.dto.metricFilters, [{ aggMethod: "sum", metricName: "model_usage" }]);
  // 5h 不用 5h 区间（实测返回 0 条 series），而是 7 天小时序列
  assert.equal(hourly.dto.startTime, SERIES_NOW - 7 * DAY_MS);
  assert.equal(hourly.dto.step, 3600);
  assert.equal(series.fetchedAt, SERIES_NOW);
  assert.equal(series.tokensMonth, 210);
  assert.equal(series.tokens7d, DAILY_7D_SUM);
  assert.equal(series.tokens5h, HOURLY_5H_SUM);
});

test("fetchUsageSeries：月查询空 series → tokensMonth 省略并单独补查 7 天，不拿 30 天冒充月合计", async () => {
  const dailyStarts = [];
  const series = await fetchUsageSeries({
    now: SERIES_NOW,
    resetAtMs: RESET_AT,
    requestImpl: seriesRequest((dto) => {
      dailyStarts.push(dto.startTime);
      // 月起点超出服务端保留期：成功但没有 series
      if (dto.startTime === MONTH_START) return { code: 200, data: { DataV2: { data: { data: { originData: [] } } } } };
      return serverUsageEnvelope(dailyPoints.slice(-7));
    }),
  });
  assert.equal(series.tokensMonth, undefined);
  assert.equal(series.tokens7d, DAILY_7D_SUM);
  assert.equal(series.tokens5h, HOURLY_5H_SUM);
  assert.deepEqual(dailyStarts, [MONTH_START, SERIES_NOW - 7 * DAY_MS]);
});

test("fetchUsageSeries：resetAtMs 不可用时只查 7 天窗口，月合计省略但 7d/5h 仍在", async () => {
  const dailyStarts = [];
  const series = await fetchUsageSeries({
    now: SERIES_NOW,
    resetAtMs: null,
    requestImpl: seriesRequest((dto) => {
      dailyStarts.push(dto.startTime);
      return serverUsageEnvelope(dailyPoints.slice(-7));
    }),
  });
  assert.deepEqual(dailyStarts, [SERIES_NOW - 7 * DAY_MS]);
  assert.equal(series.tokensMonth, undefined);
  assert.equal(series.tokens7d, DAILY_7D_SUM);
  assert.equal(series.tokens5h, HOURLY_5H_SUM);
});

test("fetchUsageSeries：失败只丢对应项（可回部分数据），三项全无 → null", async () => {
  const allFail = await fetchUsageSeries({
    now: SERIES_NOW,
    resetAtMs: RESET_AT,
    requestImpl: async () => {
      throw new Error("network");
    },
  });
  assert.equal(allFail, null);
  const gatewayError = await fetchUsageSeries({ now: SERIES_NOW, requestImpl: async () => ({ code: 500, message: "boom" }) });
  assert.equal(gatewayError, null);
  const empty = await fetchUsageSeries({
    now: SERIES_NOW,
    requestImpl: async () => ({ code: 200, data: { DataV2: { data: { data: { originData: [] } } } } }),
  });
  assert.equal(empty, null);
  // 只有小时序列可用：仍返回对象，但没有 month/7d（界面按字段存在性决定是否显示合计）
  const hourlyOnly = await fetchUsageSeries({
    now: SERIES_NOW,
    resetAtMs: RESET_AT,
    requestImpl: async (api, data) => {
      if (data.reqDTO.step === 3600) return serverUsageEnvelope(hourlyPoints, HOUR_MS);
      throw new Error("daily down");
    },
  });
  assert.equal(hourlyOnly.tokensMonth, undefined);
  assert.equal(hourlyOnly.tokens7d, undefined);
  assert.equal(hourlyOnly.tokens5h, HOURLY_5H_SUM);
});

test("tokenTotal：K/M/B 固定两位小数、Token 全称；<1000 用整数", () => {
  assert.equal(tokenTotal(999), "999 Token");
  assert.equal(tokenTotal(1234), "1.23K Token");
  assert.equal(tokenTotal(106_040_000), "106.04M Token");
  assert.equal(tokenTotal(817_140_000), "817.14M Token");
  assert.equal(tokenTotal(1_200_000), "1.20M Token");
  assert.equal(tokenTotal(860_923_892), "860.92M Token");
  assert.equal(tokenTotal(5_600_000_000), "5.60B Token");
  assert.equal(tokenTotal(null), "");
  assert.equal(tokenTotal(Number.NaN), "");
});

test("segmentedUsageBar / segmentedBar：左 █ 未用 + 紧邻 ▒ 周期消耗 + 右 ░ 已用，固定 16 格", () => {
  // used 50 → 未用 round(50%×16)=8 格 █；period 25 → 4 格 ▒；其余 4 格 ░
  const line = segmentedUsageBar(50, 25);
  assert.equal(line.slice(0, 16), "█".repeat(8) + "▒".repeat(4) + "░".repeat(4));
  assert.equal(line.slice(16), " -25.0%");
  assert.equal(segmentedBar(50, 25), line.slice(0, 16));
  // 85.4 / 1.4：未用 round(14.6%×16)=2 格 █ + ▒×1 + ░×13（用户样例）
  assert.equal(segmentedBar(85.4, 1.4), "██" + "▒" + "░".repeat(13));
  assert.equal(segmentedBar(85.4, 1.4).length, 16);
  // 85 / 10：▒ 向已用区延伸 2 格
  assert.equal(segmentedBar(85, 10), "██" + "▒▒" + "░".repeat(12));
  // 越界 clamp：▒ 不得越过可用格数
  const clamped = segmentedBar(90, 50).slice(0, 16);
  assert.equal(clamped, "██" + "▒".repeat(8) + "░".repeat(6));
  assert.equal(clamped.length, 16);
  // 未用满格 / 已用满格
  assert.equal(segmentedBar(0, 0), "█".repeat(16));
  assert.equal(segmentedBar(100, 0), "░".repeat(16));
  assert.equal(usageBar(100), "░".repeat(16));
  assert.equal(segmentedUsageBar(null, 20), "");
  // 小增量至少 1 格（0.1% 也要可见），且 0% 不画 ▒
  assert.equal(segmentedBar(85, 0.1), "██" + "▒" + "░".repeat(13));
  assert.equal(segmentedBar(85, 0), "██" + "░".repeat(14));
  // 原始差值未取整：0.0004%（显示 -0.0%）也要画 1 格
  assert.equal(segmentedBar(85.4, 0.0004), "██" + "▒" + "░".repeat(13));
  assert.equal(segmentedBar(85.4, 0.04), "██" + "▒" + "░".repeat(13));
  assert.equal(segmentedBar(85, 50), "██" + "▒".repeat(8) + "░".repeat(6)); // 50% → 8 格
  assert.equal(segmentedUsageBar(50, 0).slice(16), " -0.0%"); // 零消耗也带负号
});

test("sidebarLines：月额度 / 近7天消耗 / 近5h消耗 各自两行（标签+值），模型之后与周期之间留空行", () => {
  const now = new Date(SERIES_NOW);
  const lines = sidebarLines(buildMergedStatus(usageQuota, now, officialDocument, sampledPeriods, usageSeries), now.getTime());
  assert.deepEqual(lines, [
    "月额度 · 1d0h 后重置",
    usageBar(82.6) + " 17.4% 860.92M Token", // 百分比是剩余值（无前缀），与实心未用块一致
    lines[2], // 夜间倒计时（下面单独断言格式）
    "qwen4-max-preview 0.8 折",
    "qwen3.8-max 4 折",
    "qwen3.8-flash 4 折",
    "",
    "近7天消耗",
    segmentedBar(82.6, 72.6) + " -72.6% 106.04M Token",
    "",
    "近5h消耗",
    segmentedBar(82.6, 42.6) + " -42.6% 1.20M Token",
  ]);
  assert.equal(lines.length, 12); // 月2 + 夜间 + 3 模型 + "" + 7d2 + "" + 5h2
  assert.match(lines[2], /^夜间 .+ 后(开始|结束)$/);
  assert.ok(!/qwen|折/.test(lines[2]));
  // 值行独占一行后：bar 16 格、token 全称、行长 ≤ 40
  for (const line of [lines[1], lines[8], lines[11]]) {
    assert.ok(line.length <= 40, `侧栏行超宽(${line.length}): ${line}`);
    assert.match(line, /^[█▒░]{16} /); // 值行：16 格条 + 空格 + 数值
  }
  assert.match(lines[8], /-\d+\.\d% \d+\.\d{2}M Token$/);
  // 千级 token 保留 `K Token`；零消耗也带负号（`-0.0%`）
  const kilo = sidebarLines(
    buildMergedStatus(usageQuota, now, officialDocument, sampledPeriods, { fetchedAt: SERIES_NOW, tokens7d: 817_140_000, tokens5h: 18_400, source: "server" }),
    now.getTime(),
  );
  assert.equal(kilo[8], segmentedBar(82.6, 72.6) + " -72.6% 817.14M Token");
  assert.equal(kilo[11], segmentedBar(82.6, 42.6) + " -42.6% 18.40K Token");
  const zero = sidebarLines(
    buildMergedStatus(usageQuota, now, officialDocument, { week: { usedPercent: 0, since: null, samples: 1 }, fiveHour: { usedPercent: 0, since: null, samples: 1 } }, usageSeries),
    now.getTime(),
  );
  assert.match(zero[8], / -0\.0% 106\.04M Token$/);
  assert.match(zero[11], / -0\.0% 1\.20M Token$/);
  // 无本地样本：值行写「数据采集中」，token 段仍在
  const collecting = sidebarLines(buildMergedStatus(usageQuota, now, officialDocument, noSamples, usageSeries), now.getTime());
  assert.equal(collecting[8], "数据采集中 · 106.04M Token");
  assert.equal(collecting[11], "数据采集中 · 1.20M Token");
  // 无 token 数据：整段省略，不留占位符
  const noServer = sidebarLines(buildMergedStatus(usageQuota, now, officialDocument, sampledPeriods), now.getTime());
  assert.equal(noServer[8], segmentedBar(82.6, 72.6) + " -72.6%");
  assert.equal(noServer[11], segmentedBar(82.6, 42.6) + " -42.6%");
  assert.ok(!/Token/.test(noServer.join(" ")));
  // 月合计不可用：值行只剩 bar + 百分比
  const noMonth = sidebarLines(
    buildMergedStatus(usageQuota, now, officialDocument, sampledPeriods, { fetchedAt: SERIES_NOW, tokens7d: 106_040_000, tokens5h: 1_200_000, source: "server" }),
    now.getTime(),
  );
  assert.equal(noMonth[1], usageBar(82.6) + " 17.4%");
  // 加购行在最末（近5h 之后）
  const withAddon = buildMergedStatus(
    { ...usageQuota, addon: { totalCredits: 2000, remainingCredits: 1800, activeCount: null, usedPercent: 10 } },
    now,
    officialDocument,
    sampledPeriods,
    usageSeries,
  );
  const addonLines = sidebarLines(withAddon, now.getTime());
  assert.equal(addonLines.at(-1), "加购剩余 1,800 credits");
  assert.ok(addonLines.length <= 13);
  // 没有月度窗口时不产出周期行与空行
  assert.deepEqual(sidebarLines(buildMergedStatus(noQuota, now), now.getTime()), []);
});

test("isQuotaMeterLine：月额度值行按内容识别（不受行号影响），周期行/标签行不误判", () => {
  const now = new Date(SERIES_NOW);
  const lines = sidebarLines(buildMergedStatus(usageQuota, now, officialDocument, sampledPeriods, usageSeries), now.getTime());
  assert.equal(lines[0].startsWith("月额度"), true); // 标签行在第 0 行
  assert.equal(isQuotaMeterLine(lines[0]), false);
  assert.equal(isQuotaMeterLine(lines[1]), true); // 值行在第 1 行，必须识别为 meter
  assert.match(lines[1], /^[█▒░]{16} 17\.4% 860\.92M Token$/);
  assert.ok(!lines[1].includes("剩 "));
  assert.equal(isQuotaMeterLine(lines[7]), false); // 近7天消耗 标签
  assert.equal(isQuotaMeterLine(lines[8]), false); // 周期值行（带 `-N.N%`）
  assert.equal(isQuotaMeterLine(lines[11]), false); // 5h 值行
  // 直接按形状判断（16 格条：13 █ + 3 ░）
  assert.equal(isQuotaMeterLine("█████████████░░░ 84.0%"), true);
  assert.equal(isQuotaMeterLine("█████████████░░░ 84%"), true); // 整数百分比也兼容
  assert.equal(isQuotaMeterLine("█████████████░░░ -84.0%"), false);
  assert.equal(isQuotaMeterLine("夜间 26m 后开始"), false);
});

test("remainingOf：剩余一律由已用推导（round1(100−used)），已用+剩=100.0", () => {
  assert.equal(percent(84.04), "84.0%");
  assert.equal(percent(remainingOf(84.04)), "16.0%");
  assert.equal(percent(15.96), "16.0%");
  assert.equal(percent(remainingOf(15.96)), "84.0%");
  // 服务端两字段各自四舍五入造成的 99.9% 不再出现
  const drift = { window: "month", usedPercent: 84.04, remainingPercent: 15.9, resetTime: null, resetAtMs: null };
  const status = buildMergedStatus({ ...noQuota, ok: true, error: null, window: drift }, new Date(SERIES_NOW));
  const usage = quotaRows(status.quota, SERIES_NOW).find((row) => row.label === "月用量");
  assert.ok(usage.value.includes("剩 16.0%"));
  assert.ok(usage.value.includes("已用 84.0%"));
  assert.equal(footerLine(status).includes("剩 16.0%"), true);
  assert.ok(!usage.value.includes("剩 15.9%"));
});

test("rowLabelText：label 定宽 12 + 一个空格，超长 label 与 value 之间仍有分隔", () => {
  const longLabel = "夜间折扣 0.8–5 折 · 文源 2026-11-19"; // 超过 12 列
  const value = "22:00–08:00 · 00:10:49 后开始";
  assert.equal(rowLabelText(longLabel) + value, `${longLabel} ${value}`);
  assert.ok((rowLabelText(longLabel) + value).includes(`${longLabel} ${value}`));
  // 短 label 仍按 12 列对齐并留一个空格
  assert.equal(rowLabelText("月用量") + "x", `${"月用量".padEnd(12)} x`);
});

test("colorString：非字符串/空白色值一律回退，绝不把对象传给 fg（线上崩溃回归）", () => {
  assert.equal(colorString({}, "white"), "white");
  assert.equal(colorString(42, "gray"), "gray");
  assert.equal(colorString("   ", "gray"), "gray");
  assert.equal(colorString(null, "yellow"), "yellow");
  assert.equal(colorString("#e5c07b", "white"), "#e5c07b");
  // 主题整块是对象（RGBA）时：两个取色函数只返回字符串
  const broken = { text: { base: {}, muted: {}, feedback: { warning: { base: {} }, info: { base: {} } } } };
  for (const fg of [quotaSeverityFg(broken, "warning"), quotaSeverityFg(broken, null), overlayFg(broken, "week"), overlayFg(broken, "fiveHour")]) {
    assert.equal(typeof fg, "string");
  }
  assert.equal(quotaSeverityFg(broken, "warning"), "#E5C07B");
  assert.equal(quotaSeverityFg(broken, null), "#FFFFFF");
  assert.equal(overlayFg(broken, "week"), "#E5C07B");
  assert.equal(overlayFg(broken, "fiveHour"), "#56B6C2");
  // 正常字符串原样
  const ok = { text: { base: "#ffffff", feedback: { warning: { base: "#e5c07b" } } } };
  assert.equal(quotaSeverityFg(ok, "warning"), "#e5c07b");
  assert.equal(colorString(ok.text.base, "white"), "#ffffff");
});

test("parseMeter：月值行切成 bar / percent / suffix，bar 再分为未用(白)与已用(灰)", () => {
  const line = usageBar(85.4) + " 14.6% 3.63B Token";
  const parts = parseMeter(line);
  assert.ok(parts);
  assert.equal(parts.bar, usageBar(85.4));
  assert.equal(parts.percent, "14.6%");
  assert.equal(parts.suffix, " 3.63B Token");
  assert.deepEqual(
    barSegments(parts.bar).map((segment) => segment.kind),
    ["unused", "used"],
  );
  assert.equal(parseMeter("近7天消耗"), null);
  assert.equal(parseMeter(segmentedBar(85, 1.4) + " -1.4% 1.2M Token"), null); // 周期行带负号，不是 meter 行
  // percent 段的颜色来自 severity 的 hex
  const warning = quotaSeverityFg({ text: { base: "#FFFFFF", feedback: { warning: { base: "#FFFFFF" } } } }, "warning");
  assert.equal(warning, "#E5C07B");
});

test("overlayFg：7 天叠加段黄、5h 叠加段青，两者不同色（主题缺 info 时用回退 hex）", () => {
  const bare = { text: { base: "#ffffff", feedback: { warning: { base: "#ffffff" } } } };
  assert.equal(overlayFg(bare, "week"), "#E5C07B");
  assert.equal(overlayFg(bare, "fiveHour"), "#56B6C2");
  assert.notEqual(overlayFg(bare, "week"), overlayFg(bare, "fiveHour"));
  // 主题定义了 feedback 就用主题色
  const themed = { text: { base: "#ffffff", feedback: { warning: { base: "#e5c07b" }, info: { base: "#56b6c2" } } } };
  assert.equal(overlayFg(themed, "week"), "#e5c07b");
  assert.equal(overlayFg(themed, "fiveHour"), "#56b6c2");
  // 同一个 bar 切段后，两行 overlay 颜色确实不同
  const bar = segmentedBar(82.6, 72.6);
  const colorsFor = (period) =>
    barSegments(bar)
      .filter((segment) => segment.kind === "period")
      .map(() => overlayFg(bare, period));
  assert.deepEqual(colorsFor("week"), ["#E5C07B"]);
  assert.deepEqual(colorsFor("fiveHour"), ["#56B6C2"]);
  assert.notDeepEqual(colorsFor("week"), colorsFor("fiveHour"));
});

test("splitMeter：一位小数（84.0%）与整数（84%）都切得出长条段；非额度句为 null", () => {
  const decimal = splitMeter("月额度 " + "█".repeat(13) + "░".repeat(3) + " 84.0% · 10d2h 后重置");
  assert.deepEqual(decimal, ["月额度 ", "█".repeat(13) + "░".repeat(3) + " 84.0%", " · 10d2h 后重置"]);
  assert.deepEqual(splitMeter(usageBar(84) + " 84%"), ["", usageBar(84) + " 84%", ""]);
  assert.equal(splitMeter("近7天消耗"), null);
  assert.equal(splitMeter(segmentedUsageBar(82.6, 72.6) + " 106.04M TK"), null); // 周期条的 `+72.6%` 不匹配
});

test("quotaSeverityFg：主题 feedback 优先；近白/近灰/缺省时回退命名色，饱和色原样返回", () => {
  const theme = (warningBase) => ({
    text: { base: "#ffffff", feedback: { warning: { base: warningBase } } },
  });
  // 近白（不是与 text.base 完全相等）也要回退
  assert.equal(quotaSeverityFg(theme("#f5f5f5"), "warning"), "#E5C07B");
  assert.equal(quotaSeverityFg(theme("#ffffff"), "warning"), "#E5C07B");
  assert.equal(quotaSeverityFg(theme(undefined), "warning"), "#E5C07B");
  assert.equal(quotaSeverityFg(theme("#e5c07b"), "warning"), "#e5c07b"); // 饱和色原样
  assert.equal(quotaSeverityFg(theme("rgb(229, 192, 123)"), "warning"), "rgb(229, 192, 123)");
  // success/error 的饱和色也原样返回
  const green = { text: { base: "#ffffff", feedback: { success: { base: "#00ff00" }, error: { base: "red" } } } };
  assert.equal(quotaSeverityFg(green, "success"), "#00ff00");
  assert.equal(quotaSeverityFg(green, "error"), "red"); // 命名色直接采用
  // 无效档位 → 正文色
  assert.equal(quotaSeverityFg(theme("#e5c07b"), null), "#ffffff");
  // 近灰（低色度且高亮度）
  assert.equal(quotaSeverityFg({ text: { base: "#ffffff", feedback: { warning: { base: "rgb(230, 228, 226)" } } } }, "warning"), "#E5C07B");
});

test("quotaRows：月用量行后依次是近7天消耗 / 近5h消耗 灰色行（同单位同顺序）", () => {
  const rows = quotaRows(usageQuota, SERIES_NOW, sampledPeriods, usageSeries);
  const labels = rows.map((row) => row.label);
  const monthIndex = labels.indexOf("月用量");
  assert.equal(labels[monthIndex + 1], "近7天消耗");
  assert.equal(labels[monthIndex + 2], "近5h消耗");
  assert.equal(rows[monthIndex].value.includes("合计 860.92M Token"), true);
  assert.ok(rows[monthIndex].value.startsWith(usageBar(82.6, 10) + " · 剩 17.4% · 已用 82.6%")); // 先剩后已用，与条语义一致
  assert.ok(rows[monthIndex].value.includes("剩 17.4%"));
  assert.equal(rows[monthIndex + 1].muted, true);
  assert.equal(rows[monthIndex + 1].value, segmentedBar(82.6, 72.6) + " -72.6% 106.04M Token");
  assert.equal(rows[monthIndex + 2].value, segmentedBar(82.6, 42.6) + " -42.6% 1.20M Token");
  const collecting = quotaRows(usageQuota, SERIES_NOW, noSamples, usageSeries);
  assert.equal(collecting[monthIndex + 1].value, "数据采集中 · 106.04M Token");
  const noToken = quotaRows(usageQuota, SERIES_NOW, sampledPeriods);
  assert.equal(noToken[monthIndex + 1].value, segmentedBar(82.6, 72.6) + " -72.6%");
});

test("quotaRows：/tokenplan 面板保留未授权入口", () => {
  const rows = quotaRows(noQuota, Date.parse("2026-08-31T23:00:00+08:00"));
  assert.deepEqual(rows, [{ label: "状态", value: "未授权 · 打开 /tokenplan 授权" }]);
});

// ═════════════════ A6-1 网关请求构造（02 §B5/B6） ═════════════════

test("网关 URL：action/product/api/_v 齐备，Cookie 通道 data、Bearer 通道 cli", () => {
  const url = new URL(buildGatewayUrl(API.usage));
  assert.equal(url.pathname, "/data/api.json");
  assert.equal(url.searchParams.get("action"), "BroadScopeAspnGateway");
  assert.equal(url.searchParams.get("product"), "sfm_bailian");
  assert.equal(url.searchParams.get("api"), API.usage);
  assert.equal(url.searchParams.get("_v"), "");
  assert.equal(new URL(buildGatewayUrl(API.usage, "cli")).pathname, "/cli/api.json");
});

test("网关 body：params 内嵌 Api/V/Data+cornerstoneParam，另带 region=cn-beijing", () => {
  const form = new URLSearchParams(buildRequestBody(API.subscription, { queryInstanceInfoRequest: { commodityCode: COMMODITY.solo } }, undefined, "WVKaIwsFDkgBASQJiiBeMFoE"));
  assert.equal(form.get("region"), "cn-beijing");
  const params = JSON.parse(form.get("params"));
  assert.equal(params.Api, API.subscription);
  assert.equal(params.V, "1.0");
  assert.equal(params.Data.queryInstanceInfoRequest.commodityCode, "sfm_tokenplansolo_public_cn");
  const cs = params.Data.cornerstoneParam;
  assert.equal(cs.protocol, "V2");
  assert.equal(cs.console, "ONE_CONSOLE");
  assert.equal(cs.productCode, "p_efm");
  assert.equal(cs.switchUserType, 3); // 必须是数字
  assert.equal(cs.consoleSite, "BAILIAN_ALIYUN");
  assert.equal(cs.xsp_lang, "zh-CN");
  assert.equal(cs.domain, "bailian.console.aliyun.com");
  assert.equal(cs.feURL, PAGE_URL);
  assert.match(cs.feTraceId, /^[0-9a-f-]{36}$/i);
  assert.equal(cs["X-Anonymous-Id"], "WVKaIwsFDkgBASQJiiBeMFoE"); // 真实 cna 原样透传，不造假值
  // 每次调用都换埋点 id；同一浏览器的匿名 id 必须稳定
  const again = JSON.parse(new URLSearchParams(buildRequestBody(API.usage, {}, undefined, "WVKaIwsFDkgBASQJiiBeMFoE")).get("params")).Data.cornerstoneParam;
  assert.notEqual(again.feTraceId, cs.feTraceId);
  assert.equal(again["X-Anonymous-Id"], cs["X-Anonymous-Id"]);
});

test("网关头与 cornerstone：无 cna 不带 X-Anonymous-Id；UA 与 sec-ch-ua 自洽（不再自报脚本 UA）", () => {
  const bare = buildCornerstone();
  assert.equal("X-Anonymous-Id" in bare, false);
  assert.match(bare.feTraceId, /^[0-9a-f-]{36}$/i);
  assert.notEqual(buildCornerstone().feTraceId, bare.feTraceId);
  assert.equal(anonymousIdFromCookie("cna=AbC%2F123; other=1"), "AbC/123");
  assert.equal(anonymousIdFromCookie("other=1"), null);
  const headers = baseHeaders();
  assert.ok(!JSON.stringify(headers).includes("token-plan-quota"));
  assert.match(headers["User-Agent"], /^Mozilla\/5\.0 \((Windows NT|Macintosh|X11).*Chrome\/\d+/);
  assert.ok(headers["sec-ch-ua"].includes('"Chromium"'));
  assert.match(headers["sec-ch-ua-platform"], /^"(Windows|macOS|Linux)"$/);
  assert.equal(headers["sec-ch-ua-mobile"], "?0");
  assert.equal(headers.DNT, "1");
  // Edge UA → 提示头必须是 Edge 品牌 + 同主版本（与 Cookie 来源同一浏览器）
  const edge = baseHeaders("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0");
  assert.ok(edge["sec-ch-ua"].startsWith('"Microsoft Edge";v="159"'), edge["sec-ch-ua"]);
  assert.ok(edge["sec-ch-ua"].includes('"Chromium";v="159"'));
  assert.equal(edge["sec-ch-ua-platform"], '"Windows"');
  // Firefox UA 不发 Chrome 提示（真实 Firefox 也不发），但 DNT 照旧
  const ff = baseHeaders("Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0");
  assert.equal("sec-ch-ua" in ff, false);
  assert.equal(ff.DNT, "1");
});

// ═════════════════ A6-2 信封解包（02 §B7） ═════════════════

test("网关 body：可选 sec_token —— 传了才带；request.ts 不读 env", () => {
  assert.equal(new URLSearchParams(buildRequestBody(API.usage, {}, "tok-abc")).get("sec_token"), "tok-abc");
  process.env.ALIYUN_SEC_TOKEN = "env-should-not-leak";
  try {
    assert.equal(new URLSearchParams(buildRequestBody(API.usage, {})).get("sec_token"), null);
  } finally {
    delete process.env.ALIYUN_SEC_TOKEN;
  }
});

test("unwrap：code 数字/字符串都按 String 比较；data 命中返回 data", () => {
  assert.deepEqual(unwrap({ code: 200, data: { a: 1 } }), { a: 1 });
  assert.deepEqual(unwrap({ code: "200", data: { a: 2 } }), { a: 2 });
  assert.deepEqual(unwrap({ code: "200", successResponse: true, data: { a: 3 } }), { a: 3 });
});

test("unwrap：DataV2.data 优先于 data", () => {
  assert.deepEqual(unwrap({ code: "200", data: { DataV2: { data: { deep: true } }, other: 1 } }), { deep: true });
  assert.deepEqual(unwrap({ code: "200", data: { DataV2: {} } }), { DataV2: {} }); // 无 data → 退回 data 本体
});

test("unwrap：data=null 时返回整个 payload（不炸）", () => {
  assert.deepEqual(unwrap({ code: "200", data: null, extra: 1 }).extra, 1);
});

test("unwrap：DataV2.data 键存在但为 null 时返回 null（不回退整个信封）", () => {
  assert.equal(unwrap({ code: "200", data: { DataV2: { data: null }, other: 1 } }), null);
});

test("unwrap：非 200 且无 successResponse 抛错，消息取 message/errorMsg/code", () => {
  assert.throws(() => unwrap({ code: "500", message: "boom" }), /boom/);
  assert.throws(() => unwrap({ code: "E100", errorMsg: "bad" }), /bad/);
  assert.throws(() => unwrap({ code: "E101" }), /E101/);
});

test("unwrap：data.success=false 抛错（errorCode 优先）", () => {
  assert.throws(() => unwrap({ code: "200", data: { success: false, errorCode: "Forbidden.AuthorityPolicies.NoPermission" } }), /NoPermission/);
  assert.throws(() => unwrap({ code: "200", data: { success: false } }), /request failed/);
});

test("unwrap：服务端回显的凭证在抛出前被脱敏", () => {
  try {
    unwrap({ code: "500", message: "fail Authorization: Bearer abcdef0123456789xyz login=secretvalue1234" });
    assert.fail("应当抛错");
  } catch (e) {
    assert.ok(!/abcdef0123456789xyz/.test(e.message), "Bearer 值必须被抹掉");
    assert.ok(!/secretvalue1234/.test(e.message), "cookie 值必须被抹掉");
  }
});

// ═════════════════ A6-3 归一化（02 §B8，单位是关键） ═════════════════

test("ratioToPercent：0–1 比例 ×100，clamp 到 0–100，非数字 → null", () => {
  assert.equal(ratioToPercent(0.12), 12);
  assert.equal(ratioToPercent(1), 100);
  assert.equal(ratioToPercent(1.5), 100); // clamp
  assert.equal(ratioToPercent(-0.2), 0); // clamp
  assert.equal(ratioToPercent(0.123456), 12.35); // 2 位
  assert.equal(ratioToPercent("0.12"), null); // 字符串不猜
  assert.equal(ratioToPercent(undefined), null);
});

test("formatTs：>1e12 视为毫秒、否则按秒；null/空串 → '-'；他类型 String", () => {
  const ms = Date.UTC(2026, 10, 16, 4, 0, 0); // 2026-11-16 12:00 +08:00
  const expected = formatTs(ms);
  assert.match(expected, /^2026-11-16 12:00:00$/); // 本地时区（本机 Asia/Shanghai）
  assert.equal(formatTs(ms / 1000), expected); // 秒 → 同一时刻
  assert.equal(formatTs(null), "-");
  assert.equal(formatTs(""), "-");
  assert.equal(formatTs("2026/11/16"), "2026/11/16");
});

test("pickUsageWindow：week > month > 5h，取第一个「存在且为数字」的", () => {
  const week = pickUsageWindow({ per1WeekPercentage: 0.62, per1WeekResetTime: 1790000000000, per1MonthPercentage: 0.1 });
  assert.equal(week.window, "week");
  assert.equal(week.usedPercent, 62);
  assert.equal(week.remainingPercent, 38);
  assert.equal(week.resetAtMs, 1790000000000);
  assert.equal(week.resetTime, formatTs(1790000000000));

  const month = pickUsageWindow({ per1WeekPercentage: "n/a", per1MonthPercentage: 0.25 });
  assert.equal(month.window, "month"); // 非数字跳过，落到下一条
  assert.equal(month.usedPercent, 25);
  assert.equal(month.resetTime, null); // 无 resetTime → null

  const fiveH = pickUsageWindow({ usage: { per5HourPercentage: 0.2, per5HourResetTime: 1790000000 } });
  assert.equal(fiveH.window, "5h"); // 嵌套键 usage 也要认
  assert.equal(fiveH.usedPercent, 20);
  assert.equal(fiveH.remainingPercent, 80);
  assert.equal(fiveH.resetAtMs, 1790000000 * 1000); // 秒 → 毫秒

  assert.equal(pickUsageWindow({}), null);
  assert.equal(pickUsageWindow({ usage: {} }), null);
  assert.equal(pickUsageWindow(null), null);

  const clamped = pickUsageWindow({ per5HourPercentage: 1.4 });
  assert.equal(clamped.usedPercent, 100);
  assert.equal(clamped.remainingPercent, 0); // max(0, 100-used)
});

test("normalizePlan：嵌套 instanceInfo/instance/subscription 三档回退，单位是格式化串+毫秒", () => {
  const end = 1790000000000;
  const a = normalizePlan({ instanceInfo: { subStatus: "Normal", specCode: "sfm_tokenplansolo_public_cn", remainingDays: 12, endTime: end } });
  assert.equal(a.status, "Normal");
  assert.equal(a.specCode, "sfm_tokenplansolo_public_cn");
  assert.equal(a.remainingDays, 12);
  assert.equal(a.endAtMs, end);
  assert.equal(a.endTime, formatTs(end));

  const b = normalizePlan({ subscription: { status: "Expired", endTime: end / 1000 } });
  assert.equal(b.status, "Expired"); // 无 subStatus → status
  assert.equal(b.remainingDays, null);
  assert.equal(b.endAtMs, end);

  const c = normalizePlan({ instance: { subStatus: "Normal" } });
  assert.equal(c.endTime, null);
  assert.equal(c.endAtMs, null);
});

test("normalizePlan：status 优先于 subStatus（Python 只读 status）", () => {
  assert.equal(normalizePlan({ instanceInfo: { status: "Active", subStatus: "Normal" } }).status, "Active");
  assert.equal(normalizePlan({ instanceInfo: { subStatus: "Normal" } }).status, "Normal"); // 缺 status 才回退
});

test("normalizeAddon：usedPercent=(total-remaining)/total*100 两位小数，total≤0 → null", () => {
  const a = normalizeAddon({ summary: { totalCredits: 2000, remainingCredits: 760, activeCount: 1 } });
  assert.equal(a.totalCredits, 2000);
  assert.equal(a.remainingCredits, 760);
  assert.equal(a.activeCount, 1);
  assert.equal(a.usedPercent, 62);

  const b = normalizeAddon({ totalCredits: 3, remainingCredits: 2 });
  assert.equal(b.usedPercent, 33.33); // 1/3 → 33.33（Python round(...,2)）

  assert.equal(normalizeAddon({ summary: { totalCredits: 0, remainingCredits: 0 } }).usedPercent, null);
  assert.equal(normalizeAddon({ summary: { totalCredits: 100 } }).usedPercent, null); // remaining 缺失
  assert.equal(normalizeAddon({ summary: { totalCredits: 100, remainingCredits: 150 } }).usedPercent, 0); // 夹到 0
  assert.equal(normalizeAddon({ addonSummary: { totalCredits: 100, remainingCredits: 100 } }).usedPercent, 0);
});

test("normalizeQwenwork：credits 或 data.credits，缺失 → null", () => {
  assert.equal(normalizeQwenwork({ credits: 5 }).credits, 5);
  assert.equal(normalizeQwenwork({ data: { credits: 7 } }).credits, 7);
  assert.equal(normalizeQwenwork({}).credits, null);
  assert.equal(normalizeQwenwork(null).credits, null);
});

// ═════════════════ 真实网关信封（2026-11-16 本机抓取）：unwrap 后字段还在再下一层 data ═════════════════
// 结构逐字复刻：data.DataV2.data = { msg, code, data:{…}, requestId, success }（值里的账号无关字段已替换）。

const realSubscription = {
  code: "200",
  successResponse: true,
  data: {
    DataV2: {
      ret: [{ success: true, code: "200", msg: "success" }],
      data: {
        msg: "success",
        code: "200",
        data: {
          instanceCode: "sfm_tokenplansolo_public_cn_0f1e2d3c",
          specCode: "sfm_tokenplansolo_public_cn",
          remainingDays: 286,
          startTime: 1785289173000,
          endTime: 1819555200000,
          autoRenewFlag: false,
          status: "Normal",
        },
        requestId: "5f2a71c4-3b8e-4d16-9a77-1c2d3e4f5a6b",
        success: true,
      },
      success: true,
      httpStatus: 200,
      errorCode: "",
      api: API.subscription,
      errorMsg: "",
    },
  },
};

const realUsage = {
  code: "200",
  successResponse: true,
  data: {
    DataV2: {
      ret: [{ success: true, code: "200", msg: "success" }],
      data: {
        msg: "success",
        code: "200",
        data: { per1MonthPercentage: 0.8264117165333332, per1MonthResetTime: 1795968000000 },
        requestId: "7c4b2a90-6d1f-4e38-b5a2-9f8e7d6c5b4a",
        success: true,
      },
      success: true,
      httpStatus: 200,
      errorCode: "",
      api: API.usage,
      errorMsg: "",
    },
  },
};

// addon / qwenwork 真实信封本机没抓到，按同构形状构造（同样 data 多一层）。
const envelopedAddon = {
  code: "200",
  successResponse: true,
  data: {
    DataV2: {
      ret: [{ success: true, code: "200", msg: "success" }],
      data: {
        msg: "success",
        code: "200",
        data: { totalCredits: 2000, remainingCredits: 760, activeCount: 1 },
        requestId: "9e8d7c6b-5a4f-4321-8765-0f1e2d3c4b5a",
        success: true,
      },
      success: true,
      httpStatus: 200,
      errorCode: "",
      api: API.addon,
      errorMsg: "",
    },
  },
};

const envelopedQwenwork = {
  code: "200",
  successResponse: true,
  data: {
    DataV2: {
      ret: [{ success: true, code: "200", msg: "success" }],
      data: {
        msg: "success",
        code: "200",
        data: { credits: 240 },
        requestId: "1a2b3c4d-5e6f-4708-9a0b-c1d2e3f4a5b6",
        success: true,
      },
      success: true,
      httpStatus: 200,
      errorCode: "",
      api: API.qwenwork,
      errorMsg: "",
    },
  },
};

test("真实信封 subscription：normalizePlan 下钻一层 data 拿到套餐（此前全 null）", () => {
  const plan = normalizePlan(unwrap(realSubscription));
  assert.equal(plan.status, "Normal");
  assert.equal(plan.specCode, "sfm_tokenplansolo_public_cn");
  assert.equal(plan.remainingDays, 286);
  assert.ok(plan.endTime);
  assert.equal(plan.endAtMs, 1819555200000);
});

test("真实信封 usage：pickUsageWindow 下钻 data → month 窗口 82.64% 且重置时刻为毫秒", () => {
  const w = pickUsageWindow(unwrap(realUsage));
  assert.equal(w.window, "month");
  assert.ok(Math.abs(w.usedPercent - 82.64) <= 0.01, `usedPercent=${w.usedPercent}`);
  assert.equal(w.resetAtMs, 1795968000000);
});

test("老形状不受影响：instanceInfo 嵌套照旧解析，且优先于同层的 data", () => {
  const plan = normalizePlan({ instanceInfo: { status: "Active", specCode: "sfm_tokenplansolo_public_cn", remainingDays: 12, endTime: 1790000000000 } });
  assert.equal(plan.status, "Active");
  assert.equal(plan.remainingDays, 12);
  // 原键命中就不再下钻 data
  assert.equal(normalizePlan({ instanceInfo: { status: "Active" }, data: { status: "Expired" } }).status, "Active");
  // data 里没有目标字段时不采用 data，仍返回原值
  assert.equal(normalizePlan({ status: "Active", data: { foo: 1 } }).status, "Active");
  assert.equal(normalizeAddon({ totalCredits: 3, remainingCredits: 2 }).usedPercent, 33.33);
});

// ═════════════════ A6-4 失败模式与分类（02 §B9，r3 Δ6） ═════════════════

test("分类：ConsoleNeedLogin/NotLogined → unauthorized；NoPermission → parse", () => {
  assert.ok(isLoginInvalid("ConsoleNeedLogin"));
  let err = "";
  try {
    unwrap({ code: "ConsoleNeedLogin", successResponse: false });
  } catch (e) {
    err = e.message;
  }
  assert.equal(classifyError(Object.assign(new Error("x"), { name: "GatewayError", code: "ConsoleNeedLogin" })).kind, "unauthorized");
  assert.match(err, /ConsoleNeedLogin/);
  assert.equal(classifyError(new core.GatewayError("Forbidden.AuthorityPolicies.NoPermission", "Forbidden.AuthorityPolicies.NoPermission")).kind, "parse");
});

test("分类：HTTP 401/403 → unauthorized，5xx → network，非 JSON → parse，超时 → network", () => {
  assert.equal(classifyError(new core.GatewayError("HTTP 403: forbidden", "403")).kind, "unauthorized");
  assert.equal(classifyError(new core.GatewayError("HTTP 401: no", "401")).kind, "unauthorized");
  assert.equal(classifyError(new core.GatewayError("HTTP 500: oops", "500")).kind, "network");
  assert.equal(classifyError(new core.GatewayError("not JSON: <html>", "not-json")).kind, "parse");
  assert.equal(classifyError(Object.assign(new Error("aborted"), { name: "AbortError" })).kind, "network");
  assert.equal(classifyError(new TypeError("fetch failed")).kind, "network");
  assert.equal(classifyError(new Error("weird")).kind, "unknown");
  assert.ok(classifyError(new Error("x".repeat(400))).message.length <= 120);
});

test("redact：Bearer / JWT / cookie 串 / token 键值全部抹掉", () => {
  assert.match(redact("Authorization: Bearer abc.def-ghi_jkl123456"), /Bearer \*\*\*/);
  assert.ok(!/abc\.def-ghi_jkl123456/.test(redact("Authorization: Bearer abc.def-ghi_jkl123456")));
  assert.ok(!/eyJhbGciOiJIUzI1NiJ9\.eyJzdWIiOiIxIn0\.abcdefgh/.test(redact("token=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcdefgh")));
  assert.ok(!/LOGIN_TICKET_9f8e7d6c5b4a/.test(redact("Cookie: LOGIN_TICKET_9f8e7d6c5b4a; other=1")));
  assert.ok(!/sk_live_1234567890/.test(redact({ access_token: "sk_live_1234567890" })));
});

// ═════════════════ A6-5 fetchQuota 端到端（注入 deps，零网络） ═════════════════

const okEnvelope = (data) => ({ code: "200", successResponse: true, data });
const happyRequest = (api) => {
  if (api === API.subscription) return okEnvelope({ instanceInfo: { subStatus: "Normal", specCode: "sfm_tokenplansolo_public_cn", remainingDays: 9, endTime: 1790000000000 } });
  if (api === API.usage) return okEnvelope({ DataV2: { data: { per1WeekPercentage: 0.62, per1WeekResetTime: 1790000000000 } } });
  if (api === API.addon) return okEnvelope({ summary: { totalCredits: 2000, remainingCredits: 760, activeCount: 1 } });
  if (api === API.qwenwork) return okEnvelope({ data: { credits: 42 } });
  throw new Error("unexpected api " + api);
};
const deps = (over = {}) => ({
  credentialState: async () => "authorized",
  source: () => "browser-session",
  request: async (api, data, signal) => happyRequest(api),
  ...over,
});

test("fetchQuota 无凭证：ok=false + kind=none + 授权指引，不抛", async () => {
  const snap = await fetchQuota({ deps: deps({ credentialState: async () => "none" }) });
  assert.equal(snap.ok, false);
  assert.equal(snap.source, null);
  assert.equal(snap.error.kind, "none");
  assert.match(snap.error.message, /\/tokenplan/);
  assert.equal(snap.plan, null);
});

test("fetchQuota 已过期：kind=unauthorized（不等于「未授权」）", async () => {
  const snap = await fetchQuota({ deps: deps({ credentialState: async () => "expired" }) });
  assert.equal(snap.error.kind, "unauthorized");
});

test("fetchQuota 正常路径：4 个 API 全部归一（单位正确）", async () => {
  const snap = await fetchQuota({ deps: deps() });
  assert.equal(snap.ok, true);
  assert.equal(snap.source, "browser-session");
  assert.equal(snap.plan.specCode, "sfm_tokenplansolo_public_cn");
  assert.equal(snap.plan.remainingDays, 9);
  assert.equal(snap.window.window, "week");
  assert.equal(snap.window.usedPercent, 62);
  assert.equal(snap.addon.usedPercent, 62);
  assert.equal(snap.qwenwork.credits, 42);
  assert.equal(snap.error, null);
});

const realRequest = async (api) => {
  if (api === API.subscription) return realSubscription;
  if (api === API.usage) return realUsage;
  if (api === API.addon) return envelopedAddon;
  if (api === API.qwenwork) return envelopedQwenwork;
  throw new Error("unexpected api " + api);
};

test("fetchQuota 真实四路信封：ok=true、remainingDays 286、window 非空、addon/qwenwork 也归到 data.data", async () => {
  const snap = await fetchQuota({ deps: deps({ request: realRequest }) });
  assert.equal(snap.ok, true);
  assert.equal(snap.error, null);
  assert.equal(snap.plan.remainingDays, 286);
  assert.ok(snap.window);
  assert.equal(snap.window.window, "month");
  assert.equal(snap.addon.totalCredits, 2000);
  assert.equal(snap.qwenwork.credits, 240);
});

test("usageBar：真实合并快照的侧栏与月用量行均含长条和已用百分比", async () => {
  const quota = await fetchQuota({ deps: deps({ request: realRequest }) });
  const now = new Date("2026-11-16T12:00:00+08:00");
  const merged = buildMergedStatus(quota, now);
  const lines = sidebarLines(merged, now.getTime());
  assert.equal(lines[0].startsWith("月额度"), true); // 标签行
  const headline = lines[1]; // 值行：bar16 + 17.4%（剩余）
  assert.ok(headline.includes("███")); // 未用段（实心）
  assert.ok(headline.includes("17.4%"));
  assert.ok(!headline.includes("剩 "));
  assert.match(headline, /^[█▒░]{16} 17\.4%$/);
  const usage = quotaRows(quota, now.getTime()).find((row) => row.label === "月用量");
  assert.ok(usage);
  assert.match(usage.value, /^[█▒░]{10} · 剩 17\.4% · 已用 82\.6%/); // 面板：先剩后已用
});

test("sidebarLines：真实额度 + 真实文档时首行是额度长条，其后模型行 ≤3 且全为 qwen", async () => {
  const quota = await fetchQuota({ deps: deps({ request: realRequest }) });
  const now = new Date("2026-11-16T12:00:00+08:00");
  const merged = buildMergedStatus(quota, now, officialDocument);
  const lines = sidebarLines(merged, now.getTime());
  assert.match(lines[0], /^月额度/); // 标签行
  assert.ok(lines[1].includes("█")); // 值行：bar + 百分比
  assert.match(lines[2], /^夜间 .+ 后(开始|结束)$/); // 倒计时紧贴额度值行，且不带模型名
  assert.ok(!/qwen|折/.test(lines[2]));
  assert.ok(lines.length <= 7, `月2 + 1 倒计时 + 3 模型（+1 加购）: ${lines.join(" | ")}`);
  const modelLines = lines.filter((line) => /^[^\s]+ [\d.]+ 折/.test(line));
  assert.equal(modelLines.length, 3);
  assert.ok(modelLines.every((line) => line.startsWith("qwen")), modelLines.join(","));
  assert.ok(modelLines.every((line) => !/后(开始|结束)$/.test(line)), "模型行不再拼倒计时");
});

test("footerLine：只显示剩余额度或套餐状态，未授权与空数据不占位", async () => {
  const quota = await fetchQuota({ deps: deps({ request: realRequest }) });
  const now = new Date("2026-11-16T12:00:00+08:00");
  const merged = buildMergedStatus(quota, now);
  const footer = footerLine(merged);
  assert.ok(footer.includes("剩 17.4%"));
  assert.ok(!/夜间五折|后结束|后开始/.test(footer));
  assert.equal(footerLine({ ...merged, quota: { ...quota, window: null } }), "额度 套餐 Normal");
  assert.equal(footerLine(buildMergedStatus(noQuota, now)), "");
  assert.equal(footerLine(buildMergedStatus({ ...noQuota, ok: true, error: null }, now)), "");
});

test("fetchQuota 非致命降级：addon / qwenwork 失败不影响套餐与窗口", async () => {
  const snap = await fetchQuota({
    deps: deps({
      request: async (api) => {
        if (api === API.addon) throw new core.GatewayError("HTTP 500: addon down", "500");
        if (api === API.qwenwork) throw new Error("qwen broke");
        return happyRequest(api);
      },
    }),
  });
  assert.equal(snap.ok, true);
  assert.equal(snap.window.usedPercent, 62);
  assert.ok(snap.addon.error);
  assert.ok(snap.qwenwork.error);
});

test("fetchQuota 行级降级：addon 返回 200+data.success=false 只降 addon，plan/window 不毁", async () => {
  const snap = await fetchQuota({
    deps: deps({
      request: async (api) => {
        if (api === API.addon) {
          return { code: "200", successResponse: true, data: { success: false, errorCode: "Forbidden.AuthorityPolicies.NoPermission" } };
        }
        return happyRequest(api);
      },
    }),
  });
  assert.equal(snap.ok, true); // 整次快照不能被打成失败
  assert.equal(snap.plan.specCode, "sfm_tokenplansolo_public_cn");
  assert.equal(snap.window.usedPercent, 62);
  assert.ok(snap.addon.error);
  assert.equal(snap.qwenwork.credits, 42);
});

test("fetchQuota 五个失败模式：ConsoleNeedLogin / 非 JSON / HTTP 500 / 401 / 超时", async () => {
  const run = (request) => fetchQuota({ deps: deps({ request }) });

  const login = await run(async () => ({ code: "ConsoleNeedLogin", successResponse: false }));
  assert.equal(login.ok, false);
  assert.equal(login.error.kind, "unauthorized");

  const notJson = await run(async () => {
    throw new core.GatewayError("not JSON: <html>", "not-json");
  });
  assert.equal(notJson.error.kind, "parse");

  const http500 = await run(async () => {
    throw new core.GatewayError("HTTP 500: boom", "500");
  });
  assert.equal(http500.error.kind, "network");

  const http401 = await run(async () => {
    throw new core.GatewayError("HTTP 401: no", "401");
  });
  assert.equal(http401.error.kind, "unauthorized");

  const timeout = await run(async () => {
    throw Object.assign(new Error("The operation was aborted"), { name: "AbortError" });
  });
  assert.equal(timeout.error.kind, "network");
  for (const s of [login, notJson, http500, http401, timeout]) assert.equal(s.plan, null);
});

// ═════════════════ A6-6 缓存：无凭证（结构性保证） ═════════════════

test("quota-cache.json：原子写→读回，且不含任何凭证字段", () =>
  // 独占缓存目录 + 串行：其他用例（server 帧）也会写 quota-cache.json，共用就会读到别人的快照
  withIsolatedState({ ATP_STATE_DIR: "quota-cache-atomic" }, async () => {
  const snap = {
    ok: true,
    source: "browser-session",
    fetchedAt: "2026-11-16T12:00:00.000Z",
    plan: { status: "Normal", specCode: "s", remainingDays: 3, endTime: "2026-11-19 12:00:00", endAtMs: 1 },
    window: { window: "week", usedPercent: 62, remainingPercent: 38, resetTime: "2026-11-20 00:00:00", resetAtMs: 2 },
    addon: { totalCredits: 2000, remainingCredits: 760, activeCount: 1, usedPercent: 62 },
    qwenwork: { credits: 42 },
    error: null,
    // 故意塞入凭证形状的额外字段：结构化投影必须把它丢掉
    access_token: "SECRET_TOKEN_SHOULD_NOT_LEAK",
    cookie: "LOGIN_TICKET_SHOULD_NOT_LEAK",
  };
  assert.equal(await writeQuotaCache(snap), true);
  const raw = fs.readFileSync(quotaCachePath(), "utf8");
  assert.ok(!/SECRET_TOKEN_SHOULD_NOT_LEAK|LOGIN_TICKET_SHOULD_NOT_LEAK/.test(raw), "缓存里不得出现凭证");
  assert.ok(!/access_?token|cookie|bearer|authorization/i.test(raw), "缓存字段也不得出现凭证键名");
  const back = await readQuotaCache();
  assert.equal(back.window.usedPercent, 62);
  assert.equal(back.addon.usedPercent, 62);
  assert.equal(back.qwenwork.credits, 42);
  assert.equal(back.access_token, undefined);

  fs.writeFileSync(quotaCachePath(), JSON.stringify({ schemaVersion: 1, quota: { ok: true } }));
  assert.equal(await readQuotaCache(), null); // 旧 schema 不认
}));

test("quota-cache 回放：读回一律标 source=cache（陈旧数据不冒充实时）", () =>
  withIsolatedState({ ATP_STATE_DIR: "quota-cache-replay" }, async () => {
    await writeQuotaCache({ ok: true, source: "browser-session", fetchedAt: "2026-11-16T12:00:00.000Z", plan: null, window: null, addon: null, qwenwork: null, error: null });
    const back = await readQuotaCache();
    assert.equal(back.source, "cache");
  }));

test("凭证：401 后先试一次静默自愈，失败进 30 分钟冷却（recovery.json 落盘）；冷却过后成功即无感恢复", async () => {
  let restored = 0;
  let invalidated = 0;
  let recoveries = 0;
  const deadCred = { kind: "cookie", jar: "a=1; b=2", source: "browser-session" };
  const T0 = 1_700_000_000_000;
  const recoveryFile = path.join(process.env.ATP_STATE_ROOT, "recovery.json");
  const deps401 = {
    request: async () => {
      throw new core.GatewayError("HTTP 401: expired", "401");
    },
    restore: async () => {
      restored++;
      return deadCred;
    },
    invalidate: () => {
      invalidated++;
    },
    // 假「浏览器恢复」：测试绝不启动真浏览器、绝不读真实 profile
    recovery: async () => {
      recoveries++;
      return null;
    },
    now: () => T0,
  };
  try {
    await assert.rejects(core.consoleRequest(API.subscription, {}, new AbortController().signal, deps401));
    assert.equal(invalidated, 1, "落盘凭证必须被作废");
    assert.equal(await core.probeCredential(deps401), "expired"); // 修复前这里会重新读盘并回到 authorized
    assert.equal(recoveries, 1, "掉线后必须试一次静默自愈");
    assert.equal(restored, 1, "自愈失败不得再读盘");
    assert.equal(await core.probeCredential(deps401), "expired");
    assert.equal(recoveries, 1, "冷却期内不得重复自愈（不再起浏览器 / PowerShell）");
    assert.deepEqual(core.credentialRecoveryInfo(), { attemptedAt: T0, ok: false });
    assert.deepEqual(JSON.parse(fs.readFileSync(recoveryFile, "utf8")), { attemptedAt: T0, ok: false });
    // 29 分钟内仍冷却；31 分钟后允许再试一次
    deps401.now = () => T0 + 29 * 60_000;
    assert.equal(await core.probeCredential(deps401), "expired");
    assert.equal(recoveries, 1, "30 分钟冷却内不得重复自愈");
    // 冷却期过后这次成功 → 状态直接回到 authorized 并落盘，清掉失败标记与 recovery.json
    deps401.now = () => T0 + 31 * 60_000;
    deps401.recovery = async () => {
      recoveries++;
      return { kind: "cookie", jar: "fresh=1; cna=abc", source: "browser-session" };
    };
    assert.equal(await core.probeCredential(deps401), "authorized");
    assert.equal(recoveries, 2);
    assert.equal(core.credentialSource(), "browser-session");
    assert.deepEqual(core.credentialRecoveryInfo(), { attemptedAt: null, ok: null }); // 成功后清掉失败标记
    assert.equal(fs.existsSync(recoveryFile), false, "成功后应清掉 recovery.json");
  } finally {
    await core.forgetCredential();
  }
});

test("凭证自愈：recovery.json 跨重启可读，forgetCredential 清理", () =>
  withIsolatedState({ ATP_STATE_DIR: "recovery-persist-state", ATP_STATE_ROOT: "recovery-persist-root" }, async () => {
    const file = path.join(process.env.ATP_STATE_ROOT, "recovery.json");
    try {
      fs.mkdirSync(process.env.ATP_STATE_ROOT, { recursive: true });
      // 损坏/字段非法：容错为 null，不抛
      fs.writeFileSync(file, "{ corrupted");
      assert.deepEqual(core.credentialRecoveryInfo(), { attemptedAt: null, ok: null });
      fs.writeFileSync(file, JSON.stringify({ attemptedAt: "bad", ok: false }));
      assert.deepEqual(core.credentialRecoveryInfo(), { attemptedAt: null, ok: null });
      // 合法文件跨重启可读；恢复后损坏则沿用当前内存值
      fs.writeFileSync(file, JSON.stringify({ attemptedAt: 123_456_789, ok: false }));
      assert.deepEqual(core.credentialRecoveryInfo(), { attemptedAt: 123_456_789, ok: false });
      fs.writeFileSync(file, "{ corrupted again");
      assert.deepEqual(core.credentialRecoveryInfo(), { attemptedAt: 123_456_789, ok: false });
      await core.forgetCredential();
      assert.equal(fs.existsSync(file), false);
      assert.deepEqual(core.credentialRecoveryInfo(), { attemptedAt: null, ok: null });
    } finally {
      await core.forgetCredential();
    }
  }));

test("凭证 login：失败原因透传（profile 被占用 / 启动失败 / 登录超时），多适配器保留最后一次", async () => {
  const edge = { id: "edge", label: "Edge", exe: "edge.exe", userDataDir: null, family: "chromium" };
  const chrome = { ...edge, id: "chrome", label: "Chrome", exe: "chrome.exe" };
  const detectOf = (browsers, adapters) => async () => ({ browsers, adapters, preferred: adapters[0] ?? null });
  const runLogin = (deps, adapters = ["cdp-own-profile"]) =>
    core.login({ signal: new AbortController().signal, onProgress: () => {}, adapters, deps });
  const handle = { browserId: "edge", pid: 1, port: 1, child: {} };
  try {
    const busy = await runLogin({
      detect: detectOf([edge], ["cdp-own-profile", "manual-paste"]),
      launch: async () => {
        throw new Error("cdp-profile-busy");
      },
      close: async () => {},
    });
    assert.deepEqual(busy, {
      ok: false,
      kind: "browser-unavailable",
      message: "Token Plan 专用浏览器窗口正在运行 · 请先关闭它再重试",
    });

    for (const reason of ["cdp-launch-failed", "boom"]) {
      const failed = await runLogin({
        detect: detectOf([edge], ["cdp-own-profile"]),
        launch: async () => {
          throw new Error(reason);
        },
        close: async () => {},
      });
      assert.deepEqual(failed, {
        ok: false,
        kind: "browser-unavailable",
        message: "专用浏览器启动失败 · 请确认 Edge/Chrome 能正常打开后重试",
      });
    }

    let closed = 0;
    const timeout = await runLogin({
      detect: detectOf([edge], ["cdp-own-profile"]),
      launch: async () => handle,
      close: async () => {
        closed += 1;
      },
      waitForLogin: async () => null,
    });
    assert.deepEqual(timeout, { ok: false, kind: "login-timeout", message: "登录超时 · 未检测到登录成功，请重试" });
    assert.equal(closed, 1, "失败路径必须关闭自己启动的浏览器");

    let launches = 0;
    const multi = await runLogin({
      detect: detectOf([edge, chrome], ["cdp-own-profile"]),
      launch: async () => {
        launches += 1;
        if (launches === 1) throw new Error("cdp-profile-busy");
        return handle;
      },
      close: async () => {},
      waitForLogin: async () => null,
    });
    assert.equal(launches, 2);
    assert.equal(multi.kind, "login-timeout", "多适配器保留最后一次失败原因");

    const generic = await runLogin({ detect: detectOf([], ["manual-paste"]) }, ["manual-paste"]);
    assert.deepEqual(generic, {
      ok: false,
      kind: "browser-unavailable",
      message: "无法自动读取登录态 · 请在 /tokenplan 粘贴 Cookie",
    });

    // 取消：开始前已 abort 与等待中 abort 均返回 已取消授权（且清理已启动浏览器）
    const preAborted = new AbortController();
    preAborted.abort();
    const cancelledBefore = await core.login({
      signal: preAborted.signal,
      onProgress: () => {},
      adapters: ["cdp-own-profile"],
      deps: { detect: detectOf([edge], ["cdp-own-profile", "manual-paste"]) },
    });
    assert.deepEqual(cancelledBefore, { ok: false, kind: "none", message: "已取消授权" });

    const midAbort = new AbortController();
    let closingProgress = 0;
    let midClosed = 0;
    const cancelledMid = await core.login({
      signal: midAbort.signal,
      onProgress: (p) => {
        if (p.phase === "closing") closingProgress += 1;
      },
      adapters: ["cdp-own-profile"],
      deps: {
        detect: detectOf([edge], ["cdp-own-profile"]),
        launch: async () => handle,
        close: async () => {
          midClosed += 1;
        },
        waitForLogin: async () => {
          midAbort.abort();
          return null;
        },
      },
    });
    assert.deepEqual(cancelledMid, { ok: false, kind: "none", message: "已取消授权" });
    assert.equal(closingProgress, 1);
    assert.equal(midClosed, 1);
  } finally {
    await core.forgetCredential();
  }
});

test("browsers launchChromium：早退→cdp-profile-busy；两轮超时→cdp-launch-failed；取消→aborted", async () => {
  const browser = { id: "edge", label: "Edge", exe: "edge.exe", userDataDir: null, family: "chromium" };
  const fakeChild = (exitCode) => ({ pid: 4242, exitCode, signalCode: null });
  const baseDeps = { freePort: async () => 9222, sleep: async () => {}, close: async () => {} };

  // (a) 子进程提前退出（转交给既有实例）→ 第一次尝试即 cdp-profile-busy，不重试
  let spawnsA = 0;
  await assert.rejects(
    browsers.launchChromium(browser, new AbortController().signal, {
      ...baseDeps,
      spawn: () => {
        spawnsA += 1;
        return fakeChild(0);
      },
      cdpReady: async () => false,
      now: () => 0,
    }),
    /cdp-profile-busy/,
  );
  assert.equal(spawnsA, 1);

  // (b) 两轮都等到超时：closeChromium 杀死子进程会让 exitCode 变非 null，但不得误判为 cdp-profile-busy
  let spawnsB = 0;
  let closesB = 0;
  let nowB = 0;
  await assert.rejects(
    browsers.launchChromium(browser, new AbortController().signal, {
      ...baseDeps,
      spawn: () => {
        spawnsB += 1;
        return fakeChild(null);
      },
      cdpReady: async () => false,
      close: async (handle) => {
        closesB += 1;
        if (handle && handle.child) handle.child.exitCode = 1; // 模拟 closeChromium 杀进程后的状态
      },
      now: () => {
        nowB += 15_000;
        return nowB;
      },
    }),
    (error) => error.message === "cdp-launch-failed",
  );
  assert.equal(spawnsB, 2, "超时应重试一轮");
  assert.equal(closesB, 2);

  // (c) 取消 → aborted
  let closesC = 0;
  const controller = new AbortController();
  await assert.rejects(
    browsers.launchChromium(browser, controller.signal, {
      ...baseDeps,
      spawn: () => fakeChild(null),
      cdpReady: async () => false,
      close: async () => {
        closesC += 1;
      },
      sleep: async () => {
        controller.abort();
        throw new Error("aborted");
      },
      now: () => 0,
    }),
    /aborted/,
  );
  assert.equal(closesC, 1);
});

test("browsers ensureSessionRestore：创建/合并 Preferences 的 session.restore_on_startup=1，已是 1 不改写，坏 JSON 容错", () => {
  const dir = path.join(tmp, "session-restore-profile");
  fs.rmSync(dir, { recursive: true, force: true });
  const file = path.join(dir, "Default", "Preferences");
  browsers.ensureSessionRestore(dir);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { session: { restore_on_startup: 1 } });

  fs.writeFileSync(file, JSON.stringify({ browser: { x: 1 }, session: { keep: true } }));
  browsers.ensureSessionRestore(dir);
  let parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(parsed.browser.x, 1);
  assert.equal(parsed.session.keep, true);
  assert.equal(parsed.session.restore_on_startup, 1);

  fs.writeFileSync(file, '{ "session": { "restore_on_startup": 1 } }');
  browsers.ensureSessionRestore(dir);
  assert.equal(fs.readFileSync(file, "utf8"), '{ "session": { "restore_on_startup": 1 } }', "已是 1 不得改写");

  fs.writeFileSync(file, "{bad json");
  browsers.ensureSessionRestore(dir);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { session: { restore_on_startup: 1 } });

  fs.writeFileSync(file, JSON.stringify({ session: "oops", other: 2 }));
  browsers.ensureSessionRestore(dir);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { session: { restore_on_startup: 1 }, other: 2 });
  fs.rmSync(dir, { recursive: true, force: true });

  // 写失败（Default 被同名文件占用）必须静默吞掉，不阻断启动
  const badDir = path.join(tmp, "session-restore-bad");
  fs.rmSync(badDir, { recursive: true, force: true });
  fs.mkdirSync(badDir, { recursive: true });
  fs.writeFileSync(path.join(badDir, "Default"), "not a dir");
  assert.doesNotThrow(() => browsers.ensureSessionRestore(badDir));
  fs.rmSync(badDir, { recursive: true, force: true });
});

test("browsers launchChromium：参数含 --restore-last-session；quiet 先 --headless=new 失败后回退离屏窗口", async () => {
  const browser = { id: "edge", label: "Edge", exe: "edge.exe", userDataDir: null, family: "chromium" };
  const fakeChild = () => ({ pid: 1, exitCode: null, signalCode: null });

  let visibleArgs = null;
  await browsers.launchChromium(browser, new AbortController().signal, {
    freePort: async () => 9222,
    spawn: (_exe, args) => {
      visibleArgs = args;
      return fakeChild();
    },
    cdpReady: async () => true,
    close: async () => {},
    sleep: async () => {},
    now: () => 0,
  });
  assert.ok(visibleArgs.includes("--restore-last-session"));
  assert.ok(!visibleArgs.includes("--headless=new"));
  assert.ok(!visibleArgs.some((arg) => arg.startsWith("--window-position=")));

  const quietArgs = [];
  let spawnCount = 0;
  let t = 0;
  const handle = await browsers.launchChromium(browser, new AbortController().signal, {
    quiet: true,
    freePort: async () => 9333,
    spawn: (_exe, args) => {
      quietArgs.push(args);
      spawnCount += 1;
      return fakeChild();
    },
    cdpReady: async () => spawnCount >= 2,
    close: async () => {},
    sleep: async () => {},
    now: () => {
      t += spawnCount === 1 ? 15_000 : 0;
      return t;
    },
  });
  assert.equal(handle.port, 9333);
  assert.equal(spawnCount, 2);
  assert.ok(quietArgs[0].includes("--headless=new"));
  assert.ok(quietArgs[0].includes("--restore-last-session"));
  assert.ok(!quietArgs[0].some((arg) => arg.startsWith("--window-position=")));
  assert.ok(quietArgs[1].includes("--window-position=-32000,-32000"));
  assert.ok(quietArgs[1].includes("--window-size=900,700"));
  assert.ok(!quietArgs[1].includes("--headless=new"));

  // 启动参数不带 PAGE_URL（避免 --restore-last-session 恢复旧标签后又多开一个控制台标签）
  assert.ok(!visibleArgs.some((arg) => arg.includes("bailian.console.aliyun.com")));

  // quiet 下 headless 早退（不支持/沙箱）→ 回退离屏窗口（新 freePort），不是 profile 被占用
  const fallbackArgs = [];
  const fallbackPorts = [];
  let fallbackSpawns = 0;
  const fallback = await browsers.launchChromium(browser, new AbortController().signal, {
    quiet: true,
    freePort: async () => {
      const port = 9500 + fallbackSpawns;
      fallbackPorts.push(port);
      return port;
    },
    spawn: (_exe, args) => {
      fallbackSpawns += 1;
      fallbackArgs.push(args);
      return fallbackSpawns === 1 ? { pid: 1, exitCode: 0, signalCode: null } : fakeChild();
    },
    cdpReady: async () => fallbackSpawns >= 2,
    close: async () => {},
    sleep: async () => {},
    now: () => 0,
  });
  assert.equal(fallbackSpawns, 2, "headless 早退必须回退离屏窗口");
  assert.equal(fallback.port, 9501, "回退必须用新的 freePort");
  assert.deepEqual(fallbackPorts, [9500, 9501]);
  assert.ok(fallbackArgs[0].includes("--headless=new"));
  assert.ok(fallbackArgs[1].includes("--window-position=-32000,-32000"));
  assert.ok(!fallbackArgs[1].includes("--headless=new"));

  // 离屏也早退 → cdp-profile-busy（两轮都试过）
  let earlySpawns = 0;
  await assert.rejects(
    browsers.launchChromium(browser, new AbortController().signal, {
      quiet: true,
      freePort: async () => 9444,
      spawn: () => {
        earlySpawns += 1;
        return { pid: 1, exitCode: 0, signalCode: null };
      },
      cdpReady: async () => false,
      close: async () => {},
      sleep: async () => {},
      now: () => 0,
    }),
    /cdp-profile-busy/,
  );
  assert.equal(earlySpawns, 2, "headless 早退先回退离屏，离屏再早退才报 busy");
});

test("凭证 login：探针成功后等待 settleMs 重读 jar/UA，jar 变化再探针（成功用新 cred，失败/不变保留旧 cred）", async () => {
  await withIsolatedState({ ATP_STATE_DIR: "login-settle-state", ATP_STATE_ROOT: "login-settle-root" }, async () => {
    const edge = { id: "edge", label: "Edge", exe: "edge.exe", userDataDir: null, family: "chromium" };
    const handle = { browserId: "edge", pid: 1, port: 9222, child: {} };
    const run = async ({ reads, uas, probeResults, abortOnSettle = false }) => {
      let readIdx = 0;
      let uaIdx = 0;
      const sleeps = [];
      const probed = [];
      const controller = new AbortController();
      const result = await core.login({
        signal: controller.signal,
        onProgress: () => {},
        adapters: ["cdp-own-profile"],
        deps: {
          detect: async () => ({ browsers: [edge], adapters: ["cdp-own-profile"], preferred: "cdp-own-profile" }),
          launch: async () => handle,
          close: async () => {},
          readChromium: async () => reads[Math.min(readIdx++, reads.length - 1)],
          userAgent: async () => uas[Math.min(uaIdx++, uas.length - 1)],
          sleep: async (ms) => {
            sleeps.push(ms);
            if (abortOnSettle && ms === 42) {
              controller.abort();
              throw new Error("aborted");
            }
          },
          settleMs: 42,
          probe: async (c) => {
            probed.push({ jar: c.jar, ua: c.ua });
            return { ok: probeResults[Math.min(probed.length - 1, probeResults.length - 1)] };
          },
        },
      });
      return { result, readIdx, uaIdx, sleeps, probed };
    };
    try {
      // settle 后 jar/ua 变化 → 再探针成功 → 新 jar/ua 被使用（两次 probe 入参可证）
      const changed = await run({
        reads: ["jar-old", "jar-new"],
        uas: ["UA-old", "UA-new"],
        probeResults: [true, true],
      });
      assert.equal(changed.result.ok, true);
      assert.deepEqual(changed.probed, [
        { jar: "jar-old", ua: "UA-old" },
        { jar: "jar-new", ua: "UA-new" },
      ]);
      assert.ok(changed.sleeps.includes(42), "探针成功后必须等 settleMs 再关浏览器");
      assert.equal(changed.readIdx, 2, "settle 后要重读 Cookie");
      assert.equal(changed.uaIdx, 2, "settle 后要重读 UA");

      // settle 后 jar 不变 → 不重复探针
      const same = await run({ reads: ["jar-same", "jar-same"], uas: ["UA-1", "UA-1"], probeResults: [true] });
      assert.equal(same.result.ok, true);
      assert.deepEqual(same.probed, [{ jar: "jar-same", ua: "UA-1" }]);
      assert.ok(same.sleeps.includes(42));

      // settle 后 jar 变化但新探针失败 → 保留先前成功 cred（登录仍成功）
      const failedRetry = await run({
        reads: ["jar-1", "jar-2"],
        uas: ["UA-1", "UA-2"],
        probeResults: [true, false],
      });
      assert.equal(failedRetry.result.ok, true);
      assert.deepEqual(failedRetry.probed.map((p) => p.jar), ["jar-1", "jar-2"]);

      // settle 后 jar 变化但 UA 读不到（null）→ 保留旧 UA
      const uaFallback = await run({
        reads: ["jar-u1", "jar-u2"],
        uas: ["UA-keep", null],
        probeResults: [true, true],
      });
      assert.equal(uaFallback.result.ok, true);
      assert.deepEqual(uaFallback.probed, [
        { jar: "jar-u1", ua: "UA-keep" },
        { jar: "jar-u2", ua: "UA-keep" },
      ]);

      // settle 期间被取消：不再重读/重探针，保留已成功的首个 cred（登录仍成功）
      const abortedSettle = await run({
        reads: ["jar-a", "jar-b"],
        uas: ["UA-a", "UA-b"],
        probeResults: [true, true],
        abortOnSettle: true,
      });
      assert.equal(abortedSettle.result.ok, true);
      assert.deepEqual(abortedSettle.probed, [{ jar: "jar-a", ua: "UA-a" }]);
      assert.ok(abortedSettle.sleeps.includes(42));
      assert.equal(abortedSettle.readIdx, 1, "settle 被取消后不得重读 Cookie");
      assert.equal(abortedSettle.uaIdx, 1, "settle 被取消后不得重读 UA");
    } finally {
      await core.forgetCredential();
    }
  });
});

test("凭证 keepalive：12h 节流元数据落盘/损坏容错/未授权跳过/间隔判定/forget 清理", () =>
  withIsolatedState({ ATP_STATE_DIR: "keepalive-meta-state", ATP_STATE_ROOT: "keepalive-meta-root" }, async () => {
    const file = path.join(process.env.ATP_STATE_ROOT, "keepalive.json");
    try {
      await core.forgetCredential();
      fs.mkdirSync(process.env.ATP_STATE_ROOT, { recursive: true });
      fs.writeFileSync(file, "{bad");
      assert.deepEqual(core.keepaliveInfo(), { lastAttemptAt: null, lastOk: null });

      fs.writeFileSync(file, JSON.stringify({ lastAttemptAt: 1_000, lastOk: false }));
      assert.deepEqual(core.keepaliveInfo(), { lastAttemptAt: 1_000, lastOk: false });

      // 未授权：跳过且不写/不改状态
      assert.equal(
        await core.maybeKeepalive({
          now: () => 10_000,
          detect: async () => {
            throw new Error("unauthorized must not detect");
          },
        }),
        false,
      );
      assert.deepEqual(core.keepaliveInfo(), { lastAttemptAt: 1_000, lastOk: false });

      // 非自有 profile 来源（manual / firefox / bl）跳过：不探测、不起浏览器、不写状态
      for (const rawCred of [
        { kind: "cookie", jar: "m=1; n=2", source: "manual" },
        { kind: "cookie", jar: "f=1; g=2", source: "firefox" },
        { kind: "bearer", token: "tok", source: "bl" },
      ]) {
        await core.forgetCredential();
        await core.probeCredential({ restore: async () => rawCred });
        let detects = 0;
        const spy = {
          detect: async () => {
            detects += 1;
            return { browsers: [], adapters: [], preferred: null };
          },
        };
        assert.equal(await core.runKeepalive(spy), false);
        assert.equal(await core.maybeKeepalive({ ...spy, now: () => 10_000 }), false);
        assert.equal(detects, 0, `keepalive 不得为 ${rawCred.source} 来源探测/起浏览器`);
        assert.equal(fs.existsSync(file), false, `keepalive 跳过（${rawCred.source}）不得写 keepalive.json`);
      }

      // 已授权（browser-session cookie）+ 未满 12h → 跳过，不启动浏览器
      await core.forgetCredential(); // 清掉上一个 skip 用例的 bl 凭证（probeCredential 有 cred 就不再 restore）
      fs.writeFileSync(file, JSON.stringify({ lastAttemptAt: 1_000, lastOk: false }));
      await core.probeCredential({ restore: async () => ({ kind: "cookie", jar: "a=1; b=2", source: "browser-session" }) });
      let launches = 0;
      const notDue = await core.maybeKeepalive({
        now: () => 1_000 + core.KEEPALIVE_INTERVAL_MS - 1,
        launch: async () => {
          launches += 1;
          throw new Error("must not launch");
        },
      });
      assert.equal(notDue, false);
      assert.equal(launches, 0);

      // 满 12h → 进入 runKeepalive（无 chromium 适配器 → 失败并落盘 false）
      const dueAt = 1_000 + core.KEEPALIVE_INTERVAL_MS;
      const due = await core.maybeKeepalive({
        now: () => dueAt,
        detect: async () => ({ browsers: [], adapters: ["manual-paste"], preferred: "manual-paste" }),
      });
      assert.equal(due, false);
      assert.deepEqual(core.keepaliveInfo(), { lastAttemptAt: dueAt, lastOk: false });
      assert.equal(fs.existsSync(file), true);

      await core.forgetCredential();
      assert.equal(fs.existsSync(file), false, "forgetCredential 必须清掉 keepalive.json");
      assert.deepEqual(core.keepaliveInfo(), { lastAttemptAt: null, lastOk: null });
    } finally {
      await core.forgetCredential();
    }
  }));

test("凭证 keepalive：成功后替换 cred/persist 并记 lastOk；失败保留原 cred；未授权/忙碌跳过", async () => {
  await withIsolatedState({ ATP_STATE_DIR: "keepalive-run-state", ATP_STATE_ROOT: "keepalive-run-root" }, async () => {
    const edge = { id: "edge", label: "Edge", exe: "edge.exe", userDataDir: null, family: "chromium" };
    const handle = { browserId: "edge", pid: 1, port: 9222, child: {} };
    try {
      await core.forgetCredential();
      let detectCalls = 0;
      assert.equal(
        await core.runKeepalive({
          detect: async () => {
            detectCalls += 1;
            return { browsers: [edge], adapters: ["cdp-own-profile"], preferred: "cdp-own-profile" };
          },
        }),
        false,
      );
      assert.equal(detectCalls, 0, "未授权时 runKeepalive 不得探测/起浏览器");
      assert.deepEqual(core.keepaliveInfo(), { lastAttemptAt: null, lastOk: null });

      await core.probeCredential({ restore: async () => ({ kind: "cookie", jar: "old=1; b=2", source: "browser-session" }) });
      assert.equal(core.credentialSource(), "browser-session");
      assert.equal(core.credentialStorage(), "none");
      const recoveryFile = path.join(process.env.ATP_STATE_ROOT, "recovery.json");
      fs.mkdirSync(process.env.ATP_STATE_ROOT, { recursive: true });
      fs.writeFileSync(recoveryFile, JSON.stringify({ attemptedAt: 40_000, ok: false }));
      let launchOpts = null;
      let closed = 0;
      const probed = [];
      const ok = await core.runKeepalive({
        now: () => 50_000,
        detect: async () => ({ browsers: [edge], adapters: ["cdp-own-profile"], preferred: "cdp-own-profile" }),
        launch: async (_browser, _signal, opts) => {
          launchOpts = opts;
          return handle;
        },
        prime: async () => {},
        readChromium: async () => "new=1; c=2",
        userAgent: async () => "UA/9",
        probe: async (c) => {
          probed.push(c);
          return { ok: true };
        },
        sleep: async () => {},
        close: async () => {
          closed += 1;
        },
      });
      assert.equal(ok, true);
      assert.deepEqual(launchOpts, { quiet: true }, "保活必须静默启动");
      assert.deepEqual(probed, [{ kind: "cookie", jar: "new=1; c=2", source: "browser-session", ua: "UA/9" }]);
      assert.equal(core.credentialSource(), "browser-session", "成功后 cred 替换为新的 browser-session");
      assert.notEqual(core.credentialStorage(), "none", "保活成功必须 persist()");
      assert.equal(closed, 1, "finally 必须关闭自有浏览器");
      assert.deepEqual(core.keepaliveInfo(), { lastAttemptAt: 50_000, lastOk: true });
      assert.equal(fs.existsSync(recoveryFile), false, "保活成功（persist）必须清掉自愈冷却 recovery.json");
      assert.equal(fs.existsSync(path.join(process.env.ATP_STATE_ROOT, "keepalive.json")), true, "keepalive.json 独立落盘");

      // 失败：保留原 cred 不 invalidate，记录 lastOk false，finally 关闭浏览器
      await core.forgetCredential();
      await core.probeCredential({ restore: async () => ({ kind: "cookie", jar: "old=1; b=2", source: "browser-session" }) });
      assert.equal(core.credentialStorage(), "none");
      fs.mkdirSync(process.env.ATP_STATE_ROOT, { recursive: true });
      fs.writeFileSync(recoveryFile, JSON.stringify({ attemptedAt: 55_000, ok: false }));
      let failClosed = 0;
      const failed = await core.runKeepalive({
        now: () => 60_000,
        timeoutMs: 30,
        detect: async () => ({ browsers: [edge], adapters: ["cdp-own-profile"], preferred: "cdp-own-profile" }),
        launch: async () => handle,
        prime: async () => {},
        readChromium: async () => null,
        userAgent: async () => "UA/9",
        probe: async () => ({ ok: true }),
        close: async () => {
          failClosed += 1;
        },
      });
      assert.equal(failed, false);
      assert.equal(core.credentialSource(), "browser-session", "保活失败不得替换/作废现有凭证");
      assert.equal(core.credentialStorage(), "none", "保活失败不得 persist()");
      assert.equal(await core.probeCredential(), "authorized", "保活失败不得把授权状态推成 expired/none");
      assert.equal(failClosed, 1);
      assert.deepEqual(core.keepaliveInfo(), { lastAttemptAt: 60_000, lastOk: false });
      assert.equal(fs.existsSync(recoveryFile), true, "保活失败不得清/改自愈冷却 recovery.json（两文件独立）");

      // 启动后异常（prime 抛错）：finally 必须关闭浏览器、返回 false、不动 cred
      let errClosed = 0;
      const errored = await core.runKeepalive({
        now: () => 70_000,
        detect: async () => ({ browsers: [edge], adapters: ["cdp-own-profile"], preferred: "cdp-own-profile" }),
        launch: async () => handle,
        prime: async () => {
          throw new Error("boom");
        },
        close: async () => {
          errClosed += 1;
        },
      });
      assert.equal(errored, false);
      assert.equal(errClosed, 1, "异常路径 finally 必须关闭自有浏览器");
      assert.equal(core.credentialSource(), "browser-session", "异常不得改动现有凭证");
      assert.deepEqual(core.keepaliveInfo(), { lastAttemptAt: 70_000, lastOk: false });

      // login 进行中（忙碌）→ maybeKeepalive/runKeepalive 跳过，不探测
      let resolveDetect;
      const gate = new Promise((res) => {
        resolveDetect = res;
      });
      const loginPromise = core.login({
        signal: new AbortController().signal,
        onProgress: () => {},
        adapters: ["manual-paste"],
        deps: { detect: () => gate },
      });
      await new Promise((res) => setImmediate(res)); // login 先 await cancelKeepalive 再置 busy
      assert.equal(core.isAuthBusy(), true);
      let busyDetect = 0;
      const busyMock = {
        detect: async () => {
          busyDetect += 1;
          return { browsers: [], adapters: [], preferred: null };
        },
      };
      assert.equal(await core.maybeKeepalive({ ...busyMock, now: () => 10_000_000 }), false);
      assert.equal(await core.runKeepalive(busyMock), false);
      assert.equal(busyDetect, 0, "忙碌时不得开始保活");
      resolveDetect({ browsers: [], adapters: ["manual-paste"], preferred: "manual-paste" });
      await loginPromise;
      assert.equal(core.isAuthBusy(), false);
      // 上面的 login 走 manual-paste 把状态机停在 manual-needed；重新探针恢复 authorized（cred 仍在）
      assert.equal(await core.probeCredential(), "authorized");

      // login 显式 cancelKeepalive()：中止进行中的保活、关闭自有浏览器，互斥计数归零
      let cancelledClosed = 0;
      let cancelledLogin = null;
      const cancelled = await core.runKeepalive({
        now: () => 80_000,
        detect: async () => ({ browsers: [edge], adapters: ["cdp-own-profile"], preferred: "cdp-own-profile" }),
        launch: async () => {
          cancelledLogin = core.login({
            signal: new AbortController().signal,
            onProgress: () => {},
            adapters: ["manual-paste"],
            deps: { detect: async () => ({ browsers: [], adapters: ["manual-paste"], preferred: "manual-paste" }) },
          });
          return handle;
        },
        prime: async () => {},
        close: async () => {
          cancelledClosed += 1;
        },
      });
      assert.equal(cancelled, false, "被 login 取消的保活应返回 false");
      assert.equal(cancelledClosed, 1, "被 login 取消的保活必须关闭自有浏览器");
      assert.equal((await cancelledLogin).ok, false);
      assert.equal(core.isAuthBusy(), false, "保活与登录结束后互斥计数归零");
      assert.deepEqual(core.keepaliveInfo(), { lastAttemptAt: 80_000, lastOk: false });
    } finally {
      await core.forgetCredential();
    }
  });
});

test("凭证 recoverFromBrowser：首罐有效直接成功；jar 不变不重复探针；jar 变化才探针并返回", async () => {
  const chromium = { id: "edge", label: "Edge", exe: "edge.exe", userDataDir: null, family: "chromium" };
  const handle = { browserId: "edge", pid: 1, port: 9222, child: {} };
  const launchOpts = [];
  const baseDeps = (overrides) => ({
    detect: async () => ({ browsers: [chromium], adapters: ["cdp-own-profile"], preferred: "cdp-own-profile" }),
    launch: async (_browser, _signal, opts) => {
      launchOpts.push(opts);
      return handle;
    },
    prime: async () => {},
    userAgent: async () => "UA/1",
    ...overrides,
  });

  // (a) 首罐有效：一次读取/一次探针即成功，无 sleep
  let reads = 0;
  let probes = 0;
  let sleeps = 0;
  let closes = 0;
  let cred = await core.recoverFromBrowser(
    baseDeps({
      readChromium: async () => {
        reads += 1;
        return "a=1; b=2";
      },
      probe: async (c) => {
        probes += 1;
        assert.equal(c.jar, "a=1; b=2");
        return { ok: true };
      },
      sleep: async () => {
        sleeps += 1;
      },
      close: async () => {
        closes += 1;
      },
    }),
  );
  assert.deepEqual(cred, { kind: "cookie", jar: "a=1; b=2", source: "browser-session", ua: "UA/1" });
  assert.equal(reads, 1);
  assert.equal(probes, 1);
  assert.equal(sleeps, 0);
  assert.equal(closes, 1, "finally 必须关闭自有浏览器");
  assert.deepEqual(launchOpts[0], { quiet: true }, "自动恢复必须静默启动（无头/离屏，不弹窗）");

  // (b)(c) 首罐失败；jar 不变不重复探针；jar 变化后探针成功返回新 cred
  const jars = ["j1", "j1", "j2"];
  reads = 0;
  probes = 0;
  sleeps = 0;
  closes = 0;
  const probedJars = [];
  cred = await core.recoverFromBrowser(
    baseDeps({
      readChromium: async () => jars[Math.min(reads++, jars.length - 1)],
      probe: async (c) => {
        probes += 1;
        probedJars.push(c.jar);
        return { ok: c.jar === "j2" };
      },
      sleep: async () => {
        sleeps += 1;
      },
      close: async () => {
        closes += 1;
      },
    }),
  );
  assert.deepEqual(probedJars, ["j1", "j2"], "jar 不变不得重复探针");
  assert.equal(probes, 2);
  assert.equal(reads, 3);
  assert.equal(sleeps, 2);
  assert.deepEqual(cred, { kind: "cookie", jar: "j2", source: "browser-session", ua: "UA/1" });
  assert.equal(closes, 1);
});

test("凭证 recoverFromBrowser：超时返回 null 并关闭浏览器（finally）", async () => {
  const chromium = { id: "edge", label: "Edge", exe: "edge.exe", userDataDir: null, family: "chromium" };
  const handle = { browserId: "edge", pid: 1, port: 9222, child: {} };
  let closes = 0;
  const cred = await core.recoverFromBrowser({
    timeoutMs: 30,
    detect: async () => ({ browsers: [chromium], adapters: ["cdp-own-profile"], preferred: "cdp-own-profile" }),
    launch: async () => handle,
    prime: async () => {},
    readChromium: async () => "same=1",
    userAgent: async () => "UA/1",
    probe: async () => ({ ok: false, kind: "unauthorized", message: "x" }),
    close: async () => {
      closes += 1;
    },
  });
  assert.equal(cred, null);
  assert.equal(closes, 1, "超时路径也必须关闭自有浏览器");
});

test("凭证 recoverFromBrowser：firefox-sqlite 优先成功不启动浏览器；无 Cookie 时回退 cdp", async () => {
  const firefox = { id: "firefox", label: "Firefox", exe: "firefox.exe", userDataDir: "D:/ff", family: "firefox" };
  const chromium = { id: "edge", label: "Edge", exe: "edge.exe", userDataDir: null, family: "chromium" };
  const handle = { browserId: "edge", pid: 1, port: 9222, child: {} };
  let launched = 0;

  const ffCred = await core.recoverFromBrowser({
    detect: async () => ({ browsers: [firefox, chromium], adapters: ["firefox-sqlite", "cdp-own-profile"], preferred: "firefox-sqlite" }),
    readFirefox: async () => "ff=1; x=2",
    probe: async (c) => ({ ok: c.source === "firefox" }),
    launch: async () => {
      launched += 1;
      return handle;
    },
    close: async () => {},
  });
  assert.deepEqual(ffCred, { kind: "cookie", jar: "ff=1; x=2", source: "firefox" });
  assert.equal(launched, 0, "firefox 成功时不得启动浏览器");

  launched = 0;
  const fallback = await core.recoverFromBrowser({
    detect: async () => ({ browsers: [firefox, chromium], adapters: ["firefox-sqlite", "cdp-own-profile"], preferred: "cdp-own-profile" }),
    readFirefox: async () => null,
    probe: async (c) => ({ ok: c.source === "browser-session" }),
    launch: async () => {
      launched += 1;
      return handle;
    },
    prime: async () => {},
    readChromium: async () => "cd=1; y=2",
    userAgent: async () => null,
    sleep: async () => {},
    close: async () => {},
  });
  assert.equal(launched, 1, "firefox 无 Cookie 时回退 cdp 自有 profile");
  assert.deepEqual(fallback, { kind: "cookie", jar: "cd=1; y=2", source: "browser-session" });
});

test("凭证 keepalive：maybeKeepalive 不冻结时钟，18s 轮询窗口到点结束并关闭浏览器", () =>
  withIsolatedState({ ATP_STATE_DIR: "keepalive-clock-state", ATP_STATE_ROOT: "keepalive-clock-root" }, async () => {
    const edge = { id: "edge", label: "Edge", exe: "edge.exe", userDataDir: null, family: "chromium" };
    const handle = { browserId: "edge", pid: 1, port: 9222, child: {} };
    try {
      await core.forgetCredential();
      await core.probeCredential({ restore: async () => ({ kind: "cookie", jar: "a=1; b=2", source: "browser-session" }) });
      let clock = 100_000;
      let reads = 0;
      let closed = 0;
      const ran = await core.maybeKeepalive({
        now: () => clock,
        timeoutMs: 5_000, // 若 18s 截止失效会退化成撞这个超时（迭代次数暴涨）
        detect: async () => ({ browsers: [edge], adapters: ["cdp-own-profile"], preferred: "cdp-own-profile" }),
        launch: async () => handle,
        prime: async () => {},
        readChromium: async () => {
          reads += 1;
          return null;
        },
        sleep: async (ms) => {
          clock += ms; // 模拟 2s 轮询推进虚拟时钟
        },
        close: async () => {
          closed += 1;
        },
      });
      assert.equal(ran, false);
      assert.equal(reads, 9, "18s 窗口每 2s 读一次 → 9 次后结束（不得退化成 60s 超时）");
      assert.equal(clock, 100_000 + 18_000);
      assert.equal(closed, 1);
      assert.deepEqual(core.keepaliveInfo(), { lastAttemptAt: 100_000, lastOk: false });
    } finally {
      await core.forgetCredential();
    }
  }));

test("凭证 keepalive：forgetCredential 取消并等待在跑保活，不回写 cred/persist/keepalive.json", () =>
  withIsolatedState({ ATP_STATE_DIR: "keepalive-race-state", ATP_STATE_ROOT: "keepalive-race-root" }, async () => {
    const edge = { id: "edge", label: "Edge", exe: "edge.exe", userDataDir: null, family: "chromium" };
    const handle = { browserId: "edge", pid: 1, port: 9222, child: {} };
    try {
      await core.forgetCredential();
      await core.probeCredential({ restore: async () => ({ kind: "cookie", jar: "old=1; b=2", source: "browser-session" }) });
      let closed = 0;
      let releaseRead;
      const readGate = new Promise((res) => {
        releaseRead = res;
      });
      let probeCalls = 0;
      const running = core.runKeepalive({
        now: () => 80_000,
        timeoutMs: 5_000,
        detect: async () => ({ browsers: [edge], adapters: ["cdp-own-profile"], preferred: "cdp-own-profile" }),
        launch: async () => handle,
        prime: async () => {},
        readChromium: async () => {
          await readGate; // 卡在保活中
          return "new=1; c=2";
        },
        userAgent: async () => "UA/9",
        probe: async () => {
          probeCalls += 1;
          return { ok: true };
        },
        sleep: async () => {},
        close: async () => {
          closed += 1;
        },
      });
      await new Promise((res) => setImmediate(res)); // 让保活进入 readChromium 等待
      const forgetting = core.forgetCredential();
      releaseRead(); // 放行 read：即使读到新 cookie，epoch 已变不得回写
      await forgetting;
      assert.equal(await running, false);
      assert.equal(probeCalls, 0, "forget 后旧保活不得继续探针");
      assert.equal(closed, 1, "forget 必须等保活关闭自有浏览器");
      assert.equal(await core.probeCredential(), "none", "登出后不得被旧保活复活为 authorized");
      assert.equal(core.credentialSource(), null);
      assert.equal(core.credentialStorage(), "none");
      assert.deepEqual(core.keepaliveInfo(), { lastAttemptAt: null, lastOk: null });
      assert.equal(fs.existsSync(path.join(process.env.ATP_STATE_ROOT, "credential.json")), false);
      assert.equal(fs.existsSync(path.join(process.env.ATP_STATE_ROOT, "keepalive.json")), false);
    } finally {
      await core.forgetCredential();
    }
  }));

test("凭证 keepalive：epoch 变更后即使探针成功也不回写 cred/persist；无在跑保活时 cancelKeepalive 也 resolve", () =>
  withIsolatedState({ ATP_STATE_DIR: "keepalive-epoch-state", ATP_STATE_ROOT: "keepalive-epoch-root" }, async () => {
    const edge = { id: "edge", label: "Edge", exe: "edge.exe", userDataDir: null, family: "chromium" };
    const handle = { browserId: "edge", pid: 1, port: 9222, child: {} };
    try {
      await core.forgetCredential();
      // 无在跑保活：cancelKeepalive 必须立刻 resolve，不抛错
      await core.cancelKeepalive();
      assert.equal(core.isAuthBusy(), false);
      await core.probeCredential({ restore: async () => ({ kind: "cookie", jar: "old=1; b=2", source: "browser-session" }) });
      let releaseProbe;
      const probeGate = new Promise((res) => {
        releaseProbe = res;
      });
      let probeCalls = 0;
      let closed = 0;
      const running = core.runKeepalive({
        now: () => 90_000,
        timeoutMs: 5_000,
        detect: async () => ({ browsers: [edge], adapters: ["cdp-own-profile"], preferred: "cdp-own-profile" }),
        launch: async () => handle,
        prime: async () => {},
        readChromium: async () => "new=1; c=2",
        userAgent: async () => "UA/9",
        probe: async () => {
          probeCalls += 1;
          await probeGate; // 探针已发起并最终成功，但期间发生登出
          return { ok: true };
        },
        sleep: async () => {},
        close: async () => {
          closed += 1;
        },
      });
      await new Promise((res) => setImmediate(res)); // 让保活进入探针等待
      assert.equal(probeCalls, 1, "保活应已发起探针");
      let forgetResolved = false;
      const forgetting = core.forgetCredential().then(() => {
        forgetResolved = true;
      });
      await new Promise((res) => setImmediate(res));
      assert.equal(forgetResolved, false, "forgetCredential 必须等保活在跑的探针收尾后才完成");
      releaseProbe();
      await forgetting;
      assert.equal(await running, false, "epoch 变更后即使探针成功也必须返回 false");
      assert.equal(closed, 1, "必须关闭自有浏览器");
      assert.equal(await core.probeCredential(), "none", "登出后不得被旧保活复活为 authorized");
      assert.equal(core.credentialSource(), null);
      assert.equal(core.credentialStorage(), "none", "epoch 变更后旧保活不得 persist");
      assert.deepEqual(core.keepaliveInfo(), { lastAttemptAt: null, lastOk: null });
      assert.equal(fs.existsSync(path.join(process.env.ATP_STATE_ROOT, "credential.json")), false);
      assert.equal(fs.existsSync(path.join(process.env.ATP_STATE_ROOT, "keepalive.json")), false);
      assert.equal(core.isAuthBusy(), false);
    } finally {
      await core.forgetCredential();
    }
  }));

test("凭证 submitManualCookie：先取消并等待在跑保活收尾（abort 信号不触网），旧保活不得覆盖 cred/persist", () =>
  withIsolatedState({ ATP_STATE_DIR: "manual-cancel-state", ATP_STATE_ROOT: "manual-cancel-root" }, async () => {
    const edge = { id: "edge", label: "Edge", exe: "edge.exe", userDataDir: null, family: "chromium" };
    const handle = { browserId: "edge", pid: 1, port: 9222, child: {} };
    try {
      await core.forgetCredential();
      await core.probeCredential({ restore: async () => ({ kind: "cookie", jar: "old=1; b=2", source: "browser-session" }) });
      let releaseProbe;
      const probeGate = new Promise((res) => {
        releaseProbe = res;
      });
      let closed = 0;
      const running = core.runKeepalive({
        now: () => 91_000,
        timeoutMs: 5_000,
        detect: async () => ({ browsers: [edge], adapters: ["cdp-own-profile"], preferred: "cdp-own-profile" }),
        launch: async () => handle,
        prime: async () => {},
        readChromium: async () => "new=1; c=2",
        userAgent: async () => "UA/9",
        probe: async () => {
          await probeGate;
          return { ok: true };
        },
        sleep: async () => {},
        close: async () => {
          closed += 1;
        },
      });
      await new Promise((res) => setImmediate(res)); // 让保活进入探针等待
      const aborted = new AbortController();
      aborted.abort(); // 已中止信号：探针立刻失败，绝不触网
      let manualSettled = false;
      const manual = core.submitManualCookie("m=1; n=2", aborted.signal).then((r) => {
        manualSettled = true;
        return r;
      });
      await new Promise((res) => setImmediate(res));
      assert.equal(manualSettled, false, "submitManualCookie 必须先等保活收尾后才继续");
      releaseProbe();
      const result = await manual;
      assert.equal(result.ok, false);
      assert.equal(result.kind, "paste-invalid");
      assert.equal(await running, false, "被 submitManualCookie 取消的保活返回 false");
      assert.equal(closed, 1, "submitManualCookie 必须等保活关闭自有浏览器");
      assert.equal(core.credentialSource(), "browser-session", "旧保活不得覆盖现有 cred");
      assert.equal(core.credentialStorage(), "none", "旧保活不得 persist，手动探针失败也不落盘");
      assert.deepEqual(core.keepaliveInfo(), { lastAttemptAt: 91_000, lastOk: false });
      assert.equal(core.isAuthBusy(), false);
    } finally {
      await core.forgetCredential();
    }
  }));

test("凭证 recoverFromBrowser：先取消并等待在跑保活收尾，旧保活不得覆盖 cred/persist", () =>
  withIsolatedState({ ATP_STATE_DIR: "recover-cancel-state", ATP_STATE_ROOT: "recover-cancel-root" }, async () => {
    const chromium = { id: "edge", label: "Edge", exe: "edge.exe", userDataDir: null, family: "chromium" };
    const firefox = { id: "firefox", label: "Firefox", exe: "firefox.exe", userDataDir: "D:/ff", family: "firefox" };
    const handle = { browserId: "edge", pid: 1, port: 9222, child: {} };
    try {
      await core.forgetCredential();
      await core.probeCredential({ restore: async () => ({ kind: "cookie", jar: "old=1; b=2", source: "browser-session" }) });
      let releaseProbe;
      const probeGate = new Promise((res) => {
        releaseProbe = res;
      });
      let closed = 0;
      const running = core.runKeepalive({
        now: () => 95_000,
        timeoutMs: 5_000,
        detect: async () => ({ browsers: [chromium], adapters: ["cdp-own-profile"], preferred: "cdp-own-profile" }),
        launch: async () => handle,
        prime: async () => {},
        readChromium: async () => "new=1; c=2",
        userAgent: async () => "UA/9",
        probe: async () => {
          await probeGate;
          return { ok: true };
        },
        sleep: async () => {},
        close: async () => {
          closed += 1;
        },
      });
      await new Promise((res) => setImmediate(res)); // 让保活进入探针等待
      let recoverLaunched = 0;
      let recoverResolved = false;
      const recovering = core
        .recoverFromBrowser({
          detect: async () => ({ browsers: [firefox], adapters: ["firefox-sqlite"], preferred: "firefox-sqlite" }),
          readFirefox: async () => "ff=1; x=2",
          probe: async (c) => ({ ok: c.source === "firefox" }),
          launch: async () => {
            recoverLaunched += 1;
            return handle;
          },
          close: async () => {},
        })
        .then((c) => {
          recoverResolved = true;
          return c;
        });
      await new Promise((res) => setImmediate(res));
      assert.equal(recoverResolved, false, "recoverFromBrowser 必须先等保活收尾再开始恢复");
      releaseProbe();
      const recovered = await recovering;
      assert.deepEqual(recovered, { kind: "cookie", jar: "ff=1; x=2", source: "firefox" });
      assert.equal(recoverLaunched, 0);
      assert.equal(await running, false, "被 recoverFromBrowser 取消的保活返回 false");
      assert.equal(closed, 1, "recoverFromBrowser 必须等保活关闭自有浏览器");
      assert.equal(core.credentialSource(), "browser-session", "旧保活不得覆盖现有 cred");
      assert.equal(core.credentialStorage(), "none", "旧保活不得 persist");
      assert.deepEqual(core.keepaliveInfo(), { lastAttemptAt: 95_000, lastOk: false });
      assert.equal(core.isAuthBusy(), false);
    } finally {
      await core.forgetCredential();
    }
  }));

// ═════════════════ A6-7 detect()：候选表 + 假 home 目录 ═════════════════

function plant(rel, content = "") {
  const p = path.join(fakeHome, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  if (content === null) fs.mkdirSync(p, { recursive: true });
  else fs.writeFileSync(p, content);
}

test("detect()：只枚举存在的浏览器，按 win32 顺序，firefox 取第一个 profile 目录", async () => {
  // 假 home：Edge + Chrome + Firefox 存在，Brave/Vivaldi/Opera 缺失
  plant("AppData/Local/Microsoft/Edge/Application/msedge.exe", "x");
  plant("AppData/Local/Microsoft/Edge/User Data", null);
  plant("AppData/Local/Google/Chrome/Application/chrome.exe", "x");
  plant("AppData/Local/Google/Chrome/User Data", null);
  plant("Program Files/Mozilla Firefox/firefox.exe", "x");
  plant("AppData/Roaming/Mozilla/Firefox/Profiles/abc123.default/cookies.sqlite", "x");
  process.env.USERPROFILE = fakeHome;
  process.env.HOME = fakeHome;
  process.env.LOCALAPPDATA = path.join(fakeHome, "AppData", "Local");
  process.env.APPDATA = path.join(fakeHome, "AppData", "Roaming");
  process.env.ProgramFiles = path.join(fakeHome, "Program Files");
  process.env["ProgramFiles(x86)"] = path.join(fakeHome, "Program Files (x86)");

  // 钉住"无默认偏好"分支：列表顺序即平台表顺序
  const det = await detectCredentialAdapters(() => null);
  assert.deepEqual(det.browsers.map((b) => b.id), ["edge", "chrome", "firefox"]); // win32 顺序：edge → chrome → … → firefox
  assert.deepEqual(det.browsers.map((b) => b.family), ["chromium", "chromium", "firefox"]);
  for (const b of det.browsers) {
    assert.ok(path.isAbsolute(b.exe) && fs.existsSync(b.exe), `${b.id} 的 exe 必须是已存在的绝对路径`);
    assert.equal(typeof b.label, "string");
  }
  const ff = det.browsers.find((b) => b.id === "firefox");
  assert.match(ff.userDataDir, /abc123\.default$/);
  assert.equal(det.browsers.find((b) => b.id === "edge").userDataDir, null); // Chromium 永不暴露真实 profile
  // 适配器：CDP 只走自有 profile + 手动粘贴恒在；Firefox 只在第三方 sqlite 可用时才出现
  let canSqlite = false;
  try {
    await import(["node", "sqlite"].join(":"));
    canSqlite = true;
  } catch {
    try {
      await import(["bun", "sqlite"].join(":"));
      canSqlite = true;
    } catch {
      canSqlite = false;
    }
  }
  assert.deepEqual(det.adapters.filter((a) => a.startsWith("cdp-")), ["cdp-own-profile"]); // 只剩自有 profile 一条 CDP 路
  assert.ok(det.adapters.includes("manual-paste"));
  assert.equal(det.adapters.includes("firefox-sqlite"), canSqlite);
  assert.equal(det.adapters.includes("bl"), false); // 假 home 下没有 ~/.bailian/config.json
  assert.ok(det.adapters.lastIndexOf("manual-paste") >= det.adapters.length - 2); // 末位前
});

async function sqliteAvailable() {
  try {
    await import(["node", "sqlite"].join(":"));
    return true;
  } catch {
    try {
      await import(["bun", "sqlite"].join(":"));
      return true;
    } catch {
      return false;
    }
  }
}

test("detect(默认浏览器=Edge)：Edge 置顶，preferred 指向它的 CDP 适配器", async () => {
  const det = await detectCredentialAdapters(() => "edge");
  assert.equal(det.browsers[0].id, "edge");
  assert.equal(det.adapters[0], "cdp-own-profile");
  assert.equal(det.preferred, "cdp-own-profile");
});

test("detect(默认浏览器=Firefox)：Firefox 置顶，preferred 指向 firefox-sqlite", async () => {
  const det = await detectCredentialAdapters(() => "firefox");
  assert.equal(det.browsers[0].id, "firefox");
  const ok = await sqliteAvailable();
  assert.equal(det.preferred, ok ? "firefox-sqlite" : "cdp-own-profile"); // 缺 sqlite 能力时静默退到下一条可行路
  assert.equal(det.adapters[0], det.preferred);
});

test("detect(未知 ProgId)：顺序不变，首选仍是第一条可行适配器", async () => {
  const det = await detectCredentialAdapters(() => null);
  assert.deepEqual(det.browsers.map((b) => b.id), ["edge", "chrome", "firefox"]);
  assert.ok(det.preferred);
});

test("detect(resolver 抛错)：静默退回平台顺序，仍返回可用列表", async () => {
  const det = await detectCredentialAdapters(() => {
    throw new Error("reg 不可用");
  });
  assert.equal(det.browsers[0].id, "edge");
  assert.ok(det.adapters.includes("cdp-own-profile"));
});

test("默认浏览器标识映射：ProgId / bundle id / .desktop 名 → BrowserId", () => {
  assert.equal(identToBrowser("MSEdgeBHTML"), "edge");
  assert.equal(identToBrowser("ChromeHTML"), "chrome");
  assert.equal(identToBrowser("FirefoxURL-308046B0AF4A39CB"), "firefox");
  assert.equal(identToBrowser("OperaGXStable"), "opera-gx");
  assert.equal(identToBrowser("com.google.chrome"), "chrome");
  assert.equal(identToBrowser("microsoft-edge.desktop"), "edge");
  assert.equal(identToBrowser("google-chrome.desktop"), "chrome");
  assert.equal(identToBrowser("NoSuchBrowser"), null);
});

test("parseRegProgId：从 reg query 输出取 ProgId，报错输出 → null", () => {
  const out = "\r\nHKEY_CURRENT_USER\\SOFTWARE\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice\r\n    ProgId    REG_SZ    MSEdgeBHTML\r\n\r\n";
  assert.equal(parseRegProgId(out), "MSEdgeBHTML");
  assert.equal(parseRegProgId("错误: 系统找不到指定的注册表项或值。"), null);
});

test("detect()：无浏览器时只剩手动粘贴，且绝不抛", async () => {
  process.env.USERPROFILE = path.join(tmp, "empty-home");
  process.env.HOME = path.join(tmp, "empty-home");
  process.env.LOCALAPPDATA = path.join(tmp, "empty-home", "AppData", "Local");
  process.env.APPDATA = path.join(tmp, "empty-home", "AppData", "Roaming");
  process.env.ProgramFiles = path.join(tmp, "empty-home", "Program Files");
  process.env["ProgramFiles(x86)"] = path.join(tmp, "empty-home", "Program Files (x86)");
  const det = await detectCredentialAdapters(() => null); // 假 home 下绝不读真机注册表
  assert.deepEqual(det.browsers, []);
  assert.deepEqual(det.adapters, ["manual-paste"]);
  assert.equal(det.preferred, "manual-paste"); // 无浏览器时首选退到唯一可行项
  // 还原环境，避免影响后续人工运行
  for (const [k, v] of Object.entries(envBefore)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await detectCredentialAdapters();
});

// ═════════════════ Desktop GUI（Psychoscript 零构建插件）：gui/format.js / store.js / init.js / 清单 ═════════════════

const GUI_RPC_ID = "alibabatokenplan.quota";

/** 以最小 CJS 求值器加载 gui/**（仓内 package.json 是 type:module，不能直接 require）。 */
function loadGuiModule(entry, stubs = {}) {
  const cache = new Map();
  function load(file) {
    const cached = cache.get(file);
    if (cached) return cached.exports;
    const record = { exports: {} };
    cache.set(file, record);
    const code = fs.readFileSync(file, "utf8");
    const localRequire = (spec) => {
      if (spec === "@opencode/plugin") return stubs.plugin;
      if (spec === "@opencode/ui") return stubs.ui;
      if (spec.startsWith("./")) {
        const target = path.resolve(path.dirname(file), spec.endsWith(".js") ? spec : `${spec}.js`);
        return load(target);
      }
      throw new Error(`GUI 不允许 require(${spec})`);
    };
    new Function("require", "module", "exports", code)(localRequire, record, record.exports);
    return record.exports;
  }
  return load(path.resolve(entry));
}

const guiFormat = loadGuiModule("gui/format.js");
const guiStore = loadGuiModule("gui/store.js");

/** GUI 用例会替换 globalThis.task / Date.now，串行执行避免互相踩到。 */
let guiQueue = Promise.resolve();
function guiTest(name, fn) {
  test(name, () => {
    const run = guiQueue.then(fn);
    guiQueue = run.catch(() => {});
    return run;
  });
}

function rpcOk(output) {
  return { ok: true, status: 200, json: { output }, text: "" };
}
function rpcRaw(json) {
  return { ok: true, status: 200, json, text: "" };
}
function rpcErr(json, status = 500) {
  return { ok: false, status, json, text: "" };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** 最小 task 调度器：spawn 立即执行回调（与宿主契约一致），wait 由用例手动推进。 */
function makeGuiTask() {
  const waits = [];
  const handles = [];
  const cancelled = [];
  const task = {
    spawn(callback, ...args) {
      const handle = { cancelled: false, cancel() { this.cancelled = true; } };
      handles.push(handle);
      let out;
      try {
        out = callback(...args);
      } catch (error) {
        out = Promise.reject(error);
      }
      handle.done = Promise.resolve(out).catch(() => {});
      return handle;
    },
    wait(seconds) {
      let resolve;
      const promise = new Promise((res) => { resolve = res; });
      waits.push({ seconds, resolve });
      return promise;
    },
    cancel(handle) {
      if (handle) {
        handle.cancelled = true;
        cancelled.push(handle);
      }
    },
  };
  return {
    task,
    waits,
    handles,
    cancelled,
    flush: async () => {
      for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

async function advanceWait(harness, seconds) {
  const index = harness.waits.findIndex((w) => w.seconds === seconds);
  assert.ok(index >= 0, `没有 seconds=${seconds} 的 task.wait`);
  const [entry] = harness.waits.splice(index, 1);
  entry.resolve(entry.seconds);
  await harness.flush();
}

function sampleGuiPanel() {
  return {
    version: "0.4.4",
    fetchedAt: new Date(2026, 0, 2, 3, 4, 5).toISOString(),
    fromCache: false,
    auth: { state: "none", source: null, storage: "none", recovery: { attemptedAt: null, ok: null } },
    quota: {
      ok: true,
      source: "browser-session",
      plan: { status: "active" },
      window: { usedPercent: 42.5, resetTime: null, resetAtMs: null },
    },
    usage: {
      monthTokens: 1234,
      weekTokens: 100,
      fiveHourTokens: 10,
      weekUsedPercent: 12.3,
      fiveHourUsedPercent: 4.5,
      resetTime: null,
      resetAtMs: null,
    },
    offers: [
      {
        model: "qwen3.8-max",
        label: "夜间四折",
        factor: 0.4,
        baseFactor: 0.5,
        window: { start: "22:00", end: "08:00", tz: "Asia/Shanghai" },
        note: "官方文档",
        links: ["https://help.aliyun.com/x"],
      },
    ],
    credits: { total: 45000, used: 12345, remaining: 32655, exact: false, usedCredits: 12345, totalCredits: 45000 },
    monthCreditsExact: false,
    weekConsumedCredits: 120,
    fiveHourConsumedCredits: 20,
    periodSource: "local",
    notices: [],
  };
}

function sampleGuiDetection() {
  return { browsers: [], adapters: ["manual-paste"], preferred: "manual-paste" };
}

function defaultGuiOutput(method) {
  if (method === "status") return sampleGuiPanel();
  if (method === "detect") return sampleGuiDetection();
  if (method === "loginState") return { active: false, done: true, ok: false, message: "stub" };
  if (method === "submitCookie") return { ok: true, storage: "dpapi" };
  return { ok: true };
}

function createGuiStore(rpc) {
  const harness = makeGuiTask();
  const previousTask = globalThis.task;
  globalThis.task = harness.task;
  const rpcCalls = [];
  const toasts = [];
  const fires = [];
  let version = 0;
  const server = {
    RpcAsync: async (rpcId, method, input) => {
      rpcCalls.push({ rpcId, method, input });
      if (rpc) return rpc(rpcId, method, input, rpcCalls.length - 1);
      return rpcOk(defaultGuiOutput(method));
    },
  };
  const ctx = {
    GetService: (name) => {
      if (name === "Server") return server;
      if (name === "Toast") {
        return {
          Show: (spec) => {
            toasts.push(spec);
            return { Dismiss() {}, Update() {} };
          },
        };
      }
      throw new Error(`unexpected service ${name}`);
    },
    CreateSignal: () => ({
      Version: () => version,
      Fire: () => { version += 1; fires.push(version); },
      Connect: () => ({ Disconnect() {} }),
      Once: () => ({ Disconnect() {} }),
      Wait: () => new Promise(() => {}),
    }),
  };
  const store = guiStore.createStore(ctx);
  return {
    store,
    harness,
    rpcCalls,
    toasts,
    fires,
    version: () => version,
    calls: (method) => rpcCalls.filter((call) => call.method === method),
    cleanup() {
      store.dispose();
      globalThis.task = previousTask;
    },
  };
}

// ───────────── gui/format.js ─────────────

guiTest("GUI format：barParts 连续百分比（未用=100−used / 已用=used，零宽段跳过、夹取 0–100）", () => {
  const { barParts } = guiFormat;
  assert.deepEqual(barParts(0), [{ kind: "unused", percent: 100 }]);
  assert.deepEqual(barParts(50), [{ kind: "unused", percent: 50 }, { kind: "used", percent: 50 }]);
  assert.deepEqual(barParts(100), [{ kind: "used", percent: 100 }]);
  assert.deepEqual(barParts(-10), [{ kind: "unused", percent: 100 }]);
  assert.deepEqual(barParts(150), [{ kind: "used", percent: 100 }]);
  // 月额度剩 2.9% 的截图场景：未用段必须保留非零宽度
  const shot = barParts(97.06);
  assert.equal(shot.length, 2);
  assert.equal(shot[0].kind, "unused");
  assert.ok(Math.abs(shot[0].percent - 2.94) < 1e-9, String(shot[0].percent));
  assert.ok(Math.abs(shot[1].percent - 97.06) < 1e-9);
  assert.ok(Math.abs(shot.reduce((sum, part) => sum + part.percent, 0) - 100) < 1e-9, "分段宽度和应为 100");
  // 剩 1 个点数（44999/45000）：未用段仍 >0，不按格取整成 0
  const tiny = barParts((44999 / 45000) * 100);
  assert.equal(tiny[0].kind, "unused");
  assert.ok(tiny[0].percent > 0 && tiny[0].percent < 0.01, String(tiny[0].percent));
  for (const bad of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) assert.deepEqual(barParts(bad), []);
});

guiTest("GUI format：periodBarParts 连续百分比（周期=min(period, used)；track=used−period；minW 3 由 barNode 统一施加）", () => {
  const { periodBarParts } = guiFormat;
  const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 1e-9, `${label}: ${actual} != ${expected}`);
  const kinds = (parts) => parts.map((part) => part.kind);

  let parts = periodBarParts(50, 25);
  assert.deepEqual(kinds(parts), ["unused", "period", "used"]);
  near(parts[0].percent, 50, "unused");
  near(parts[1].percent, 25, "period");
  near(parts[2].percent, 25, "track");

  parts = periodBarParts(97.06, 14.2);
  assert.deepEqual(kinds(parts), ["unused", "period", "used"]);
  near(parts[0].percent, 2.94, "unused 97.06");
  near(parts[1].percent, 14.2, "period 14.2");
  near(parts[2].percent, 82.86, "track 82.86");

  // 极小周期：连续宽度（不按格取整；minW 3 由 barNode 统一施加）
  parts = periodBarParts(97.06, 0.0067);
  assert.deepEqual(kinds(parts), ["unused", "period", "used"]);
  near(parts[0].percent, 2.94, "unused");
  near(parts[1].percent, 0.0067, "tiny period");

  // 周期占已用空间的一部分（不是未用空间）；超过 100−unused(=used) 才夹到 used
  parts = periodBarParts(90, 50);
  assert.deepEqual(kinds(parts), ["unused", "period", "used"]);
  near(parts[0].percent, 10, "unused 90");
  near(parts[1].percent, 50, "period 90/50");
  near(parts[2].percent, 40, "track 90/50");
  parts = periodBarParts(50, 90);
  assert.deepEqual(kinds(parts), ["unused", "period"]);
  near(parts[1].percent, 50, "period clamped 50");
  parts = periodBarParts(50, 150);
  assert.deepEqual(kinds(parts), ["unused", "period"]);
  near(parts[1].percent, 50, "period clamped 100");

  // used=100：无未用段；used=0：全部未用，周期无空间
  parts = periodBarParts(100, 25);
  assert.deepEqual(kinds(parts), ["period", "used"]);
  near(parts[0].percent, 25, "period at used 100");
  near(parts[1].percent, 75, "track at used 100");
  assert.deepEqual(periodBarParts(100, 100), [{ kind: "period", percent: 100 }]);
  assert.deepEqual(periodBarParts(0, 10), [{ kind: "unused", percent: 100 }]);

  // period 缺失/非法/负数按 0 → 只剩未用 + 轨道
  for (const period of [0, null, undefined, Number.NaN, -5, Number.POSITIVE_INFINITY]) {
    parts = periodBarParts(50, period);
    assert.deepEqual(kinds(parts), ["unused", "used"]);
    near(parts[0].percent, 50, "unused");
    near(parts[1].percent, 50, "track");
  }
  for (const bad of [null, undefined, Number.NaN]) assert.deepEqual(periodBarParts(bad, 25), []);
  // used 越界夹取到 0–100；任意合法输入的分段宽度和恒为 100
  assert.deepEqual(periodBarParts(-10, 5), [{ kind: "unused", percent: 100 }]);
  parts = periodBarParts(150, 25);
  assert.deepEqual(kinds(parts), ["period", "used"]);
  near(parts[0].percent, 25, "period used>100");
  near(parts[1].percent, 75, "track used>100");
  for (const [used, period] of [
    [50, 25],
    [97.06, 14.2],
    [100, 25],
    [150, 60],
    [50, 90],
    [85.4, 0.04],
    [0, 0],
    [97.06, 0.0067],
  ]) {
    const sum = periodBarParts(used, period).reduce((acc, part) => acc + part.percent, 0);
    assert.ok(Math.abs(sum - 100) < 1e-9, `periodBarParts(${used}, ${period}) 宽度和 ${sum} 应为 100`);
  }
});

guiTest("GUI format：percent / remainingOf 一位小数与非法值兜底", () => {
  const { percent, remainingOf } = guiFormat;
  assert.equal(percent(42.56), "42.6%");
  assert.equal(percent(0), "0.0%");
  assert.equal(percent(-3.14), "-3.1%");
  for (const bad of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) assert.equal(percent(bad), "—");
  assert.equal(remainingOf(84.2), 15.8);
  assert.equal(remainingOf(0), 100);
  assert.equal(remainingOf(100), 0);
  assert.equal(remainingOf(84.0), 16);
});

guiTest("GUI format：consumedPercent 负号、一位小数，0 也带符号（-0.0%）", () => {
  const { consumedPercent } = guiFormat;
  assert.equal(consumedPercent(12.34), "-12.3%");
  assert.equal(consumedPercent(0), "-0.0%");
  assert.equal(consumedPercent(-5), "-5.0%");
  for (const bad of [null, undefined, Number.NaN]) assert.equal(consumedPercent(bad), "—");
});

guiTest("GUI format：severityColor 阈值 <70 success / 70–<90 warning / ≥90 danger / 非法 undefined", () => {
  const { severityColor } = guiFormat;
  assert.equal(severityColor(0), "status-success");
  assert.equal(severityColor(69.9), "status-success");
  assert.equal(severityColor(70), "status-warning");
  assert.equal(severityColor(89.99), "status-warning");
  assert.equal(severityColor(90), "status-danger");
  assert.equal(severityColor(100), "status-danger");
  for (const bad of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) assert.equal(severityColor(bad), undefined);
});

guiTest("GUI format：tokenTotal 使用全称 Token，K/M/B 两位小数，负值夹 0", () => {
  const { tokenTotal } = guiFormat;
  assert.equal(tokenTotal(0), "0 Token");
  assert.equal(tokenTotal(999.4), "999 Token");
  assert.equal(tokenTotal(999.6), "1000 Token");
  assert.equal(tokenTotal(1000), "1.00K Token");
  assert.equal(tokenTotal(1234567), "1.23M Token");
  assert.equal(tokenTotal(2_000_000_000), "2.00B Token");
  assert.equal(tokenTotal(-5), "0 Token");
  for (const bad of [null, undefined, Number.NaN]) assert.equal(tokenTotal(bad), "");
  assert.ok(!/tok(?!en)/i.test(tokenTotal(1234567).replace(/Token/g, "")));
});

guiTest("GUI format：consumedCredits / creditsPair 千分位、负号、缺失空串", () => {
  const { consumedCredits, creditsPair } = guiFormat;
  assert.equal(consumedCredits(4292.4), "-4,292");
  assert.equal(consumedCredits(0), "-0");
  assert.equal(consumedCredits(-1234.6), "-1,235");
  for (const bad of [null, undefined, Number.NaN]) assert.equal(consumedCredits(bad), "");
  assert.equal(creditsPair(40708, 45000), "40,708/45,000");
  assert.equal(creditsPair(0, 0), "0/0");
  assert.equal(creditsPair(null, 45000), "");
  assert.equal(creditsPair(40708, null), "");
  assert.equal(creditsPair(undefined, undefined), "");
});

guiTest("GUI format：discountFolds 折数换算（0.4→4 折，0.08→0.8 折）与非法值", () => {
  const { discountFolds } = guiFormat;
  assert.equal(discountFolds(0.4), "4 折");
  assert.equal(discountFolds(0.08), "0.8 折");
  assert.equal(discountFolds(0.85), "8.5 折");
  assert.equal(discountFolds(0.8), "8 折");
  assert.equal(discountFolds(1), "10 折");
  for (const bad of [0, -0.5, null, undefined, Number.NaN]) assert.equal(discountFolds(bad), "—");
});

guiTest("GUI format：shortDuration 与 core fmtShortDur 同规则（秒/分/时/天档位）", () => {
  const { shortDuration } = guiFormat;
  const cases = [0, -5, 1, 500, 1000, 59999, 60000, 90000, 3_599_999, 3_600_000, 3_660_000, 86_399_999, 86_400_000, 90_000_000, 12 * 3_600_000 + 5 * 60_000];
  for (const ms of cases) assert.equal(shortDuration(ms), fmtShortDur(ms), `ms=${ms}`);
  assert.equal(shortDuration(59999), "60s");
  assert.equal(shortDuration(60_000), "1m");
  assert.equal(shortDuration(3_600_000), "1h0m");
  assert.equal(shortDuration(86_400_000), "1d0h");
  assert.equal(shortDuration(90_000_000), "1d1h");
});

guiTest("GUI format：clockText 固定北京时间 HH:MM:SS 与非法值", () => {
  const { clockText } = guiFormat;
  assert.equal(clockText("2026-12-18T10:14:09.000Z"), "18:14:09");
  assert.equal(clockText("2026-12-18T16:30:00.000Z"), "00:30:00");
  assert.equal(clockText("not-a-date"), "—");
  assert.equal(clockText(""), "—");
  assert.equal(clockText(null), "—");
  assert.equal(clockText(undefined), "—");
  // 与宿主本地时区无关：模拟本地 getter 偏移 5 小时的宿主，输出仍是固定 UTC+8
  class ShiftedDate extends Date {
    getHours() {
      return (this.getUTCHours() + 5) % 24;
    }
    getMinutes() {
      return this.getUTCMinutes();
    }
    getSeconds() {
      return this.getUTCSeconds();
    }
  }
  const mod = { exports: {} };
  new Function("require", "module", "exports", "Date", fs.readFileSync("gui/format.js", "utf8"))(
    () => {
      throw new Error("unexpected require");
    },
    mod,
    mod.exports,
    ShiftedDate,
  );
  assert.equal(mod.exports.clockText("2026-12-18T10:14:09.000Z"), "18:14:09");
  assert.equal(mod.exports.clockText("2026-12-18T16:30:00.000Z"), "00:30:00");
});

guiTest("GUI format：credits 取整 + 千分位（与 TUI 一致）与非法值", () => {
  const { credits } = guiFormat;
  assert.equal(credits(2400.6), "2,401");
  assert.equal(credits(45000), "45,000");
  assert.equal(credits(0), "0");
  assert.equal(credits(-12.4), "-12");
  for (const bad of [null, undefined, Number.NaN]) assert.equal(credits(bad), "—");
});

guiTest("GUI format：storageLabel dpapi / session / 其他", () => {
  const { storageLabel } = guiFormat;
  assert.equal(storageLabel("dpapi"), "已加密保存（DPAPI）");
  assert.equal(storageLabel("session"), "仅本次会话");
  assert.equal(storageLabel("none"), "未保存");
  assert.equal(storageLabel(undefined), "未保存");
});

guiTest("GUI format：windowCountdown 北京时间、跨夜窗口与边界（进行中/未开始）", () => {
  const { windowCountdown } = guiFormat;
  const sh = (hour, minute) => Date.UTC(2026, 0, 10, hour, minute) - 8 * 3_600_000;
  const night = { start: "22:00", end: "08:00", tz: "Asia/Shanghai" };
  const day = { start: "09:00", end: "18:00", tz: "Asia/Shanghai" };
  assert.equal(windowCountdown(night, sh(23, 0)), "进行中 · 9h0m 后结束");
  assert.equal(windowCountdown(night, sh(3, 0)), "进行中 · 5h0m 后结束");
  assert.equal(windowCountdown(night, sh(12, 0)), "10h0m 后开始");
  assert.equal(windowCountdown(night, sh(22, 0)), "进行中 · 10h0m 后结束");
  assert.equal(windowCountdown(night, sh(8, 0)), "14h0m 后开始");
  assert.equal(windowCountdown(day, sh(10, 30)), "进行中 · 7h30m 后结束");
  assert.equal(windowCountdown(day, sh(8, 0)), "1h0m 后开始");
  assert.equal(windowCountdown(day, sh(18, 0)), "15h0m 后开始");
  assert.equal(windowCountdown({ start: "9:00", end: "18:00" }, sh(10, 30)), "进行中 · 7h30m 后结束");
  const shs = (hour, minute, second) => Date.UTC(2026, 0, 10, hour, minute, second) - 8 * 3_600_000;
  assert.equal(windowCountdown(night, shs(7, 59, 40)), "进行中 · 20s 后结束");
  assert.equal(windowCountdown(day, shs(8, 59, 40)), "20s 后开始");
  assert.equal(windowCountdown(day, shs(17, 59, 30)), "进行中 · 30s 后结束");
});

guiTest("GUI format：windowCountdown 非法/缺失窗口返回空串", () => {
  const { windowCountdown } = guiFormat;
  const now = Date.UTC(2026, 0, 10, 4, 0);
  assert.equal(windowCountdown(null, now), "");
  assert.equal(windowCountdown(undefined, now), "");
  assert.equal(windowCountdown({ start: "25:00", end: "08:00" }, now), "");
  assert.equal(windowCountdown({ start: "22:60", end: "08:00" }, now), "");
  assert.equal(windowCountdown({ start: "22:00" }, now), "");
  assert.equal(windowCountdown({ start: "", end: "" }, now), "");
});

// ───────────── gui/store.js ─────────────

guiTest("GUI store：RPC id 与 QuotaRpc.id 一致且不含 /，方法名与 server handler 一致", async () => {
  const rpcSrc = fs.readFileSync("src/shared/rpc.ts", "utf8");
  const rpcMethods = [...rpcSrc.matchAll(/^\s{4}(\w+): \{ input:/gm)].map((m) => m[1]);
  const serverSrc = fs.readFileSync("src/server/rpc.ts", "utf8");
  const serverMethods = [...serverSrc.matchAll(/^\s{4}(\w+): async/gm)].map((m) => m[1]);
  const storeSrc = fs.readFileSync("gui/store.js", "utf8");
  const storeRpcId = /const RPC_ID = "([^"]+)"/.exec(storeSrc)[1];
  const storeMethods = [...new Set([...storeSrc.matchAll(/\brpc\("(\w+)"/g)].map((m) => m[1]))];
  const rpcBundle = await build({
    entryPoints: ["src/shared/rpc.ts"],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    write: false,
    logLevel: "silent",
  });
  const { QuotaRpc } = await import(
    `data:text/javascript;base64,${Buffer.from(rpcBundle.outputFiles[0].text).toString("base64")}`
  );
  assert.equal(storeRpcId, QuotaRpc.id);
  assert.equal(storeRpcId, GUI_RPC_ID);
  assert.ok(!storeRpcId.includes("/"), "Desktop Server.RpcAsync 按单路径段取 rpcId，不能含 /");
  assert.equal(rpcMethods.length, 7);
  assert.deepEqual([...storeMethods].sort(), [...rpcMethods].sort());
  assert.deepEqual([...serverMethods].sort(), [...rpcMethods].sort());

  const env = createGuiStore();
  try {
    await env.harness.flush();
    for (const call of env.rpcCalls) {
      assert.equal(call.rpcId, storeRpcId);
      assert.ok(rpcMethods.includes(call.method), `store 调用了契约外方法 ${call.method}`);
    }
  } finally {
    env.cleanup();
  }
});

guiTest("GUI store：各方法入参与 rpc.ts 契约一致（status.force / loginStart.adapter / submitCookie.cookie 去空白）", async () => {
  const env = createGuiStore((_rpcId, method) =>
    method === "submitCookie" ? rpcOk({ ok: false, message: "bad" }) : rpcOk(defaultGuiOutput(method)),
  );
  try {
    await env.harness.flush();
    await env.store.refresh(true);
    await env.store.detect();
    await env.store.startLogin("cdp-own-profile");
    await env.harness.flush();
    await env.store.cancelLogin();
    await env.store.submitCookie("  a=1; b=2  ");
    await env.store.forget();
    await env.harness.flush();
    for (const call of env.rpcCalls) assert.equal(call.rpcId, GUI_RPC_ID);
    assert.deepEqual(env.calls("status").map((c) => c.input), [{ force: false }, { force: true }, { force: true }]);
    assert.deepEqual(env.calls("detect").map((c) => c.input), [{}]);
    assert.deepEqual(env.calls("loginStart").map((c) => c.input), [{ adapter: "cdp-own-profile" }]);
    assert.deepEqual(env.calls("loginState").map((c) => c.input), [{}]);
    assert.deepEqual(env.calls("loginCancel").map((c) => c.input), [{}]);
    assert.deepEqual(env.calls("submitCookie").map((c) => c.input), [{ cookie: "a=1; b=2" }]);
    assert.deepEqual(env.calls("forget").map((c) => c.input), [{}]);
  } finally {
    env.cleanup();
  }
});

guiTest("GUI store：status 成功解包 res.json.output 并清空错误、结束 refreshing", async () => {
  const panel = sampleGuiPanel();
  const env = createGuiStore((_rpcId, method) => (method === "status" ? rpcOk(panel) : rpcOk(defaultGuiOutput(method))));
  try {
    await env.harness.flush();
    assert.equal(env.store.state.data, panel);
    assert.equal(env.store.state.error, null);
    assert.equal(env.store.state.refreshing, false);
    assert.ok(env.fires.length >= 2, "状态变化应 Fire ScriptSignal");
    assert.equal(env.rpcCalls[0].method, "status");
    assert.deepEqual(env.rpcCalls[0].input, { force: false });
  } finally {
    env.cleanup();
  }
});

guiTest("GUI store：成功响应无 { output } 包裹时退回原始 body", async () => {
  const panel = sampleGuiPanel();
  const env = createGuiStore((_rpcId, method) => (method === "status" ? rpcRaw(panel) : rpcOk(defaultGuiOutput(method))));
  try {
    await env.harness.flush();
    assert.equal(env.store.state.data, panel);
    assert.equal(env.store.state.error, null);
  } finally {
    env.cleanup();
  }
});

guiTest("GUI store：非 2xx 按 res.json.message → res.json.data.message → 连接文案 取错误", async () => {
  const cases = [
    [{ message: "额度接口失败" }, "额度接口失败"],
    [{ data: { message: "内部错误" } }, "内部错误"],
    [{ message: "外层", data: { message: "内层" } }, "外层"],
    [{ message: "", data: { message: "回退内层" } }, "回退内层"],
    [{}, "Server 未连接，稍后重试"],
    [null, "Server 未连接，稍后重试"],
    [undefined, "Server 未连接，稍后重试"],
  ];
  for (const [json, expected] of cases) {
    const env = createGuiStore((_rpcId, method) => (method === "status" ? rpcErr(json, 500) : rpcOk(defaultGuiOutput(method))));
    try {
      await env.harness.flush();
      assert.equal(env.store.state.error, expected, JSON.stringify(json));
      assert.equal(env.store.state.data, null);
      assert.equal(env.store.state.refreshing, false);
      assert.equal(env.toasts.length, 0, "轮询失败不弹 toast");
    } finally {
      env.cleanup();
    }
  }
});

guiTest("GUI store：status 400/404 未就绪竞态短退避重试，成功前不显示错误", async () => {
  let attempts = 0;
  const env = createGuiStore((_rpcId, method) => {
    if (method !== "status") return rpcOk(defaultGuiOutput(method));
    attempts += 1;
    if (attempts === 1) return rpcErr({ message: "RPC not ready" }, 400);
    if (attempts === 2) return rpcErr({ message: "RPC not found" }, 404);
    return rpcOk(sampleGuiPanel());
  });
  try {
    await env.harness.flush();
    assert.equal(env.calls("status").length, 1);
    assert.equal(env.store.state.error, null);
    assert.equal(env.store.state.refreshing, true);
    assert.equal(env.harness.waits.filter((w) => w.seconds === 0.5).length, 1);
    await advanceWait(env.harness, 0.5);
    assert.equal(env.calls("status").length, 2);
    assert.equal(env.store.state.error, null);
    assert.equal(env.harness.waits.filter((w) => w.seconds === 1.5).length, 1);
    await advanceWait(env.harness, 1.5);
    assert.equal(env.calls("status").length, 3);
    await env.harness.flush();
    assert.equal(env.store.state.data.version, "0.4.4");
    assert.equal(env.store.state.error, null);
    assert.equal(env.store.state.refreshing, false);
    assert.equal(env.toasts.length, 0);
  } finally {
    env.cleanup();
  }
});

guiTest("GUI store：status 400 重试 2 次仍失败才显示错误；非 400/404 不重试", async () => {
  const env = createGuiStore((_rpcId, method) =>
    method === "status" ? rpcErr({ message: "not ready" }, 400) : rpcOk(defaultGuiOutput(method)),
  );
  try {
    await env.harness.flush();
    assert.equal(env.store.state.error, null);
    await advanceWait(env.harness, 0.5);
    assert.equal(env.store.state.error, null);
    await advanceWait(env.harness, 1.5);
    await env.harness.flush();
    assert.equal(env.calls("status").length, 3);
    assert.equal(env.store.state.error, "not ready");
    assert.equal(env.store.state.data, null);
    assert.equal(env.store.state.refreshing, false);
  } finally {
    env.cleanup();
  }
  const direct = createGuiStore((_rpcId, method) =>
    method === "status" ? rpcErr({ message: "boom" }, 500) : rpcOk(defaultGuiOutput(method)),
  );
  try {
    await direct.harness.flush();
    assert.equal(direct.calls("status").length, 1);
    assert.equal(direct.store.state.error, "boom");
    assert.equal(direct.store.state.refreshing, false);
  } finally {
    direct.cleanup();
  }
  // 退避等待期间 dispose：不再发起重试，也不写 error
  const disposedEnv = createGuiStore((_rpcId, method) =>
    method === "status" ? rpcErr({ message: "not ready" }, 400) : rpcOk(defaultGuiOutput(method)),
  );
  try {
    await disposedEnv.harness.flush();
    assert.equal(disposedEnv.calls("status").length, 1);
    assert.equal(disposedEnv.harness.waits.filter((w) => w.seconds === 0.5).length, 1);
    disposedEnv.store.dispose();
    const callsBefore = disposedEnv.calls("status").length;
    await advanceWait(disposedEnv.harness, 0.5);
    await disposedEnv.harness.flush();
    assert.equal(disposedEnv.calls("status").length, callsBefore);
    assert.equal(disposedEnv.store.state.error, null);
  } finally {
    disposedEnv.cleanup();
  }
});

guiTest("GUI store：RpcAsync reject → Server 未连接，稍后重试（不抛到调用方）", async () => {
  for (const mode of ["reject", "undefined"]) {
    const env = createGuiStore((_rpcId, method) => {
      if (method !== "status") return rpcOk(defaultGuiOutput(method));
      if (mode === "reject") throw new Error("transport down");
      return undefined;
    });
    try {
      await env.harness.flush();
      assert.equal(env.store.state.error, "Server 未连接，稍后重试");
      assert.equal(env.store.state.data, null);
      assert.equal(env.store.state.refreshing, false);
    } finally {
      env.cleanup();
    }
  }
});

guiTest("GUI store：refresh 进行中重入被忽略（不并发、不提前清 refreshing）", async () => {
  const first = deferred();
  let pending = first;
  const env = createGuiStore((_rpcId, method) => (method === "status" && pending ? pending.promise : rpcOk(defaultGuiOutput(method))));
  try {
    assert.equal(env.rpcCalls.length, 1);
    assert.equal(env.store.state.refreshing, true);
    await env.store.refresh(false);
    assert.equal(env.rpcCalls.length, 1);
    assert.equal(env.store.state.refreshing, true);
    first.resolve(rpcOk(sampleGuiPanel()));
    pending = null;
    await env.harness.flush();
    assert.equal(env.store.state.data.version, "0.4.4");
    assert.equal(env.store.state.refreshing, false);

    const second = deferred();
    pending = second;
    const p1 = env.store.refresh(true);
    const p2 = env.store.refresh(true);
    assert.equal(env.rpcCalls.length, 2);
    second.resolve(rpcOk(sampleGuiPanel()));
    await Promise.all([p1, p2]);
    await env.harness.flush();
    assert.equal(env.rpcCalls.length, 2);
    assert.equal(env.store.state.refreshing, false);
  } finally {
    env.cleanup();
  }
});

guiTest("GUI store：refresh 首帧 force=false，之后每 60s force=true", async () => {
  const env = createGuiStore();
  try {
    await env.harness.flush();
    assert.deepEqual(env.calls("status").map((c) => c.input), [{ force: false }]);
    const wait = env.harness.waits.find((w) => w.seconds === 60);
    assert.ok(wait, "首帧后应注册 60s task.wait");
    await advanceWait(env.harness, 60);
    assert.deepEqual(env.calls("status").map((c) => c.input), [{ force: false }, { force: true }]);
    assert.ok(env.harness.waits.some((w) => w.seconds === 60), "刷新后继续每 60s 轮询");
  } finally {
    env.cleanup();
  }
});

guiTest("GUI store：dispose 取消 status/login 循环任务并阻止后续 RPC 与 Fire", async () => {
  const env = createGuiStore((_rpcId, method) => {
    if (method === "status") return rpcOk(sampleGuiPanel());
    if (method === "loginStart") return rpcOk({ ok: true });
    if (method === "loginState") return rpcOk({ active: true, done: false });
    return rpcOk({ ok: true });
  });
  try {
    await env.harness.flush();
    await env.store.startLogin("cdp-own-profile");
    await env.harness.flush();
    assert.equal(env.harness.handles.length, 2);
    env.store.dispose();
    assert.equal(env.harness.cancelled.length, 2);
    assert.ok(env.harness.handles.every((h) => h.cancelled));
    const callsAfter = env.rpcCalls.length;
    const firesAfter = env.fires.length;
    await env.store.refresh(true);
    await env.store.detect();
    await env.store.startLogin("cdp-own-profile");
    await env.store.submitCookie("abc=1");
    await env.store.forget();
    await env.store.cancelLogin();
    for (const wait of env.harness.waits.splice(0)) wait.resolve(wait.seconds);
    await env.harness.flush();
    assert.equal(env.rpcCalls.length, callsAfter);
    assert.equal(env.fires.length, firesAfter);
    assert.equal(env.toasts.length, 0);
  } finally {
    env.cleanup();
  }
});

guiTest("GUI store：detect 成功/失败文案与 busy 重入保护", async () => {
  const pending = deferred();
  const env = createGuiStore((_rpcId, method) => (method === "detect" ? pending.promise : rpcOk(defaultGuiOutput(method))));
  try {
    await env.harness.flush();
    const p1 = env.store.detect();
    assert.equal(env.store.state.busy, true);
    assert.equal(env.store.state.authError, null);
    await env.store.detect(); // busy 重入被忽略
    assert.equal(env.calls("detect").length, 1);
    const detection = sampleGuiDetection();
    pending.resolve(rpcOk(detection));
    await p1;
    await env.harness.flush();
    assert.deepEqual(env.store.state.detection, detection);
    assert.equal(env.store.state.busy, false);
  } finally {
    env.cleanup();
  }
  for (const [name, reply] of [
    ["message", () => rpcErr({ message: "boom" })],
    ["reject", () => { throw new Error("net"); }],
  ]) {
    const bad = createGuiStore((_rpcId, method) => (method === "detect" ? reply() : rpcOk(defaultGuiOutput(method))));
    try {
      await bad.harness.flush();
      await bad.store.detect();
      await bad.harness.flush();
      assert.equal(
        bad.store.state.authError,
        name === "message" ? "无法检测浏览器：boom" : "无法检测浏览器：Server 未连接，稍后重试",
      );
      assert.equal(bad.store.state.busy, false);
      assert.equal(bad.store.state.detection, null);
    } finally {
      bad.cleanup();
    }
  }
});

guiTest("GUI store：startLogin 先 loginStart 再 1s 轮询 loginState，done 后停止并刷新", async () => {
  const states = [
    { active: true, done: false, phase: "waiting-login", secondsLeft: 179 },
    { active: true, done: false, phase: "verifying" },
    { active: false, done: true, ok: true, storage: "dpapi" },
  ];
  let index = 0;
  const env = createGuiStore((_rpcId, method) => {
    if (method === "status") return rpcOk(sampleGuiPanel());
    if (method === "loginStart") return rpcOk({ ok: true });
    if (method === "loginState") return rpcOk(states[Math.min(index++, states.length - 1)]);
    return rpcOk({ ok: true });
  });
  try {
    await env.harness.flush();
    await env.store.startLogin("cdp-own-profile");
    assert.deepEqual(env.store.state.login, { active: true, done: false, phase: "launching" });
    assert.equal(env.store.state.busy, true);
    await env.harness.flush();
    assert.equal(env.calls("loginState").length, 1);
    assert.deepEqual(env.calls("loginState")[0].input, {});
    assert.deepEqual(env.store.state.login, states[0]);
    assert.equal(env.harness.waits.filter((w) => w.seconds === 1).length, 1);
    await advanceWait(env.harness, 1);
    assert.equal(env.calls("loginState").length, 2);
    assert.deepEqual(env.store.state.login, states[1]);
    await advanceWait(env.harness, 1);
    assert.equal(env.calls("loginState").length, 3);
    assert.equal(env.store.state.login, null);
    assert.equal(env.store.state.busy, false);
    assert.deepEqual(env.toasts.at(-1), {
      title: "Token Plan",
      description: "授权成功 · 已加密保存（DPAPI）",
      variant: "success",
    });
    assert.deepEqual(env.calls("status").at(-1).input, { force: true });
    assert.equal(env.harness.waits.filter((w) => w.seconds === 1).length, 0, "done 后不再轮询");
  } finally {
    env.cleanup();
  }
});

guiTest("GUI store：login 成功 toast 文案（DPAPI / 仅本次会话 / 无 storage）", async () => {
  const cases = [
    ["dpapi", "授权成功 · 已加密保存（DPAPI）"],
    ["session", "授权成功 · 仅本次会话"],
    [undefined, "授权成功"],
  ];
  for (const [storage, description] of cases) {
    const env = createGuiStore((_rpcId, method) => {
      if (method === "status") return rpcOk(sampleGuiPanel());
      if (method === "loginStart") return rpcOk({ ok: true });
      if (method === "loginState") return rpcOk({ active: false, done: true, ok: true, ...(storage ? { storage } : {}) });
      return rpcOk({ ok: true });
    });
    try {
      await env.harness.flush();
      await env.store.startLogin("cdp-own-profile");
      await env.harness.flush();
      assert.deepEqual(env.toasts.at(-1), { title: "Token Plan", description, variant: "success" });
      assert.equal(env.store.state.login, null);
      assert.equal(env.store.state.busy, false);
      assert.deepEqual(env.calls("status").at(-1).input, { force: true });
    } finally {
      env.cleanup();
    }
  }
});

guiTest("GUI store：login 失败（ok:false / message 缺省）写 authError 并清 login/busy", async () => {
  const cases = [
    [{ active: false, done: true, ok: false, message: "登录超时" }, "登录超时"],
    [{ active: false, done: true, ok: false }, "授权失败"],
    [{ active: false, done: true, ok: false, message: null }, "授权失败"],
  ];
  for (const [loginState, expected] of cases) {
    const env = createGuiStore((_rpcId, method) => {
      if (method === "status") return rpcOk(sampleGuiPanel());
      if (method === "loginStart") return rpcOk({ ok: true });
      if (method === "loginState") return rpcOk(loginState);
      return rpcOk({ ok: true });
    });
    try {
      await env.harness.flush();
      await env.store.startLogin("cdp-own-profile");
      await env.harness.flush();
      assert.equal(env.store.state.authError, expected);
      assert.equal(env.store.state.login, null);
      assert.equal(env.store.state.busy, false);
      assert.equal(env.toasts.length, 0);
      assert.equal(env.harness.waits.filter((w) => w.seconds === 1).length, 0);
    } finally {
      env.cleanup();
    }
  }
});

guiTest("GUI store：loginStart 失败（reject / ok:false / 非 2xx）文案与状态", async () => {
  const cases = [
    [() => { throw new Error("x"); }, "无法启动授权：Server 未连接，稍后重试"],
    [() => rpcOk({ ok: false, message: "授权已在进行中" }), "授权已在进行中"],
    [() => rpcOk({ ok: false }), "无法启动授权"],
    [() => rpcErr({ message: "登录启动失败" }), "无法启动授权：登录启动失败"],
  ];
  for (const [reply, expected] of cases) {
    const env = createGuiStore((_rpcId, method) => (method === "loginStart" ? reply() : rpcOk(defaultGuiOutput(method))));
    try {
      await env.harness.flush();
      await env.store.startLogin("cdp-own-profile");
      await env.harness.flush();
      assert.equal(env.store.state.authError, expected);
      assert.equal(env.store.state.login, null);
      assert.equal(env.store.state.busy, false);
      assert.equal(env.calls("loginState").length, 0);
      assert.equal(env.harness.waits.filter((w) => w.seconds === 1).length, 0);
    } finally {
      env.cleanup();
    }
  }
});

guiTest("GUI store：loginState 连续 3 次（非 400/404）失败才停止轮询并写授权状态查询失败", async () => {
  const env = createGuiStore((_rpcId, method) => {
    if (method === "status") return rpcOk(sampleGuiPanel());
    if (method === "loginStart") return rpcOk({ ok: true });
    if (method === "loginState") return rpcErr({ message: "boom" });
    return rpcOk({ ok: true });
  });
  try {
    await env.harness.flush();
    await env.store.startLogin("cdp-own-profile");
    await env.harness.flush();
    assert.equal(env.calls("loginState").length, 1);
    assert.equal(env.store.state.authError, null); // 第 1 次失败容忍
    assert.equal(env.store.state.busy, true);
    await advanceWait(env.harness, 1);
    assert.equal(env.calls("loginState").length, 2);
    assert.equal(env.store.state.authError, null); // 第 2 次失败容忍
    await advanceWait(env.harness, 1);
    assert.equal(env.calls("loginState").length, 3); // 第 3 次失败停止
    assert.equal(env.store.state.authError, "授权状态查询失败：boom");
    assert.equal(env.store.state.login, null);
    assert.equal(env.store.state.busy, false);
    assert.equal(env.harness.waits.filter((w) => w.seconds === 1).length, 0);
  } finally {
    env.cleanup();
  }
});

guiTest("GUI store：loginState 瞬时失败与 400 未就绪不打断轮询，成功后失败计数清零", async () => {
  const replies = [
    rpcErr({ message: "RPC not ready" }, 400), // 未就绪：不计失败
    rpcErr({ message: "boom1" }, 500), // 失败 1
    rpcOk({ active: true, done: false, phase: "waiting-login", secondsLeft: 100 }), // 成功清零
    rpcErr({ message: "boom2" }, 500), // 失败 1
    rpcErr({ message: "boom3" }, 500), // 失败 2
    rpcErr({ message: "boom4" }, 500), // 失败 3 → 停
  ];
  let index = 0;
  const env = createGuiStore((_rpcId, method) => {
    if (method === "status") return rpcOk(sampleGuiPanel());
    if (method === "loginStart") return rpcOk({ ok: true });
    if (method === "loginState") return replies[Math.min(index++, replies.length - 1)];
    return rpcOk({ ok: true });
  });
  try {
    await env.harness.flush();
    await env.store.startLogin("cdp-own-profile");
    await env.harness.flush();
    assert.equal(env.calls("loginState").length, 1);
    assert.deepEqual(env.store.state.login, { active: true, done: false, phase: "launching" });
    assert.equal(env.store.state.busy, true);
    await advanceWait(env.harness, 1); // poll 2: boom1（容忍）
    assert.equal(env.calls("loginState").length, 2);
    assert.equal(env.store.state.busy, true);
    await advanceWait(env.harness, 1); // poll 3: 成功 → 计数清零
    assert.equal(env.calls("loginState").length, 3);
    assert.deepEqual(env.store.state.login, replies[2].json.output);
    await advanceWait(env.harness, 1); // poll 4: boom2（1）
    await advanceWait(env.harness, 1); // poll 5: boom3（2）
    assert.equal(env.store.state.authError, null);
    assert.equal(env.store.state.busy, true);
    await advanceWait(env.harness, 1); // poll 6: boom4（3）→ 停
    assert.equal(env.calls("loginState").length, 6);
    assert.equal(env.store.state.authError, "授权状态查询失败：boom4");
    assert.equal(env.store.state.login, null);
    assert.equal(env.store.state.busy, false);
    assert.equal(env.harness.waits.filter((w) => w.seconds === 1).length, 0);
  } finally {
    env.cleanup();
  }
});

guiTest("GUI store：login 超过 5 分钟停止轮询并报授权超时（边界 > 5min）", async () => {
  const realNow = Date.now;
  let now = 1_000_000;
  Date.now = () => now;
  try {
    const env = createGuiStore((_rpcId, method) => {
      if (method === "status") return rpcOk(sampleGuiPanel());
      if (method === "loginStart") return rpcOk({ ok: true });
      if (method === "loginState") return rpcOk({ active: true, done: false });
      return rpcOk({ ok: true });
    });
    try {
      await env.harness.flush();
      await env.store.startLogin("cdp-own-profile");
      await env.harness.flush();
      assert.equal(env.calls("loginState").length, 1);
      now = 1_000_000 + 5 * 60_000; // 恰好 5 分钟：仍在轮询
      await advanceWait(env.harness, 1);
      assert.equal(env.calls("loginState").length, 2);
      now += 1;
      await advanceWait(env.harness, 1);
      assert.equal(env.calls("loginState").length, 2);
      assert.equal(env.store.state.authError, "授权超时，请重试");
      assert.equal(env.store.state.busy, false);
      assert.equal(env.store.state.login, null);
      assert.equal(env.harness.waits.filter((w) => w.seconds === 1).length, 0);
    } finally {
      env.cleanup();
    }
  } finally {
    Date.now = realNow;
  }
});

guiTest("GUI store：cancelLogin toast 已取消授权，代际递增并停止后续轮询", async () => {
  const env = createGuiStore((_rpcId, method) => {
    if (method === "status") return rpcOk(sampleGuiPanel());
    if (method === "loginStart") return rpcOk({ ok: true });
    if (method === "loginState") return rpcOk({ active: true, done: false });
    if (method === "loginCancel") return rpcOk({ ok: true });
    return rpcOk({ ok: true });
  });
  try {
    await env.harness.flush();
    await env.store.startLogin("cdp-own-profile");
    await env.harness.flush();
    assert.equal(env.calls("loginState").length, 1);
    await env.store.cancelLogin();
    await env.harness.flush();
    assert.deepEqual(env.toasts.at(-1), { title: "Token Plan", description: "已取消授权", variant: "success" });
    assert.equal(env.store.state.busy, false);
    assert.equal(env.store.state.login, null);
    assert.deepEqual(env.calls("loginCancel").map((c) => c.input), [{}]);
    if (env.harness.waits.some((w) => w.seconds === 1)) await advanceWait(env.harness, 1);
    await env.harness.flush();
    assert.equal(env.calls("loginState").length, 1, "取消后轮询不得继续");
  } finally {
    env.cleanup();
  }

  const failing = createGuiStore((_rpcId, method) => {
    if (method === "status") return rpcOk(sampleGuiPanel());
    if (method === "loginStart") return rpcOk({ ok: true });
    if (method === "loginState") return rpcOk({ active: true, done: false });
    if (method === "loginCancel") return rpcErr({ message: "取消失败" });
    return rpcOk({ ok: true });
  });
  try {
    await failing.harness.flush();
    await failing.store.startLogin("cdp-own-profile");
    await failing.harness.flush();
    await failing.store.cancelLogin();
    await failing.harness.flush();
    assert.equal(failing.store.state.authError, "取消授权失败：取消失败");
    assert.equal(failing.store.state.busy, false);
    assert.equal(failing.store.state.login, null);
    assert.equal(failing.toasts.length, 0);
  } finally {
    failing.cleanup();
  }
});

guiTest("GUI store：submitCookie 空白拒绝（Cookie 为空），去空白后提交并成功 toast+刷新", async () => {
  for (const blank of ["", "   ", null, undefined]) {
    const env = createGuiStore();
    try {
      await env.harness.flush();
      await env.store.submitCookie(blank);
      assert.equal(env.store.state.authError, "Cookie 为空");
      assert.equal(env.store.state.busy, false);
      assert.equal(env.calls("submitCookie").length, 0);
    } finally {
      env.cleanup();
    }
  }
  const ok = createGuiStore((_rpcId, method) => {
    if (method === "status") return rpcOk(sampleGuiPanel());
    if (method === "submitCookie") return rpcOk({ ok: true, storage: "dpapi" });
    return rpcOk(defaultGuiOutput(method));
  });
  try {
    await ok.harness.flush();
    await ok.store.submitCookie("  c=1; d=2  ");
    await ok.harness.flush();
    assert.deepEqual(ok.calls("submitCookie").map((c) => c.input), [{ cookie: "c=1; d=2" }]);
    assert.deepEqual(ok.toasts.at(-1), {
      title: "Token Plan",
      description: "授权成功 · 已加密保存（DPAPI）",
      variant: "success",
    });
    assert.equal(ok.store.state.busy, false);
    assert.deepEqual(ok.calls("status").at(-1).input, { force: true });
  } finally {
    ok.cleanup();
  }
});

guiTest("GUI store：submitCookie 失败/异常写 authError（不 toast）并复位 busy", async () => {
  const cases = [
    [() => rpcOk({ ok: false, message: "Cookie 无效" }), "Cookie 无效"],
    [() => rpcOk({ ok: false }), "授权失败"],
    [() => rpcErr({ message: "网关拒绝" }), "提交 Cookie 失败：网关拒绝"],
    [() => { throw new Error("net"); }, "提交 Cookie 失败：Server 未连接，稍后重试"],
  ];
  for (const [reply, expected] of cases) {
    const env = createGuiStore((_rpcId, method) => (method === "submitCookie" ? reply() : rpcOk(defaultGuiOutput(method))));
    try {
      await env.harness.flush();
      await env.store.submitCookie("c=1");
      await env.harness.flush();
      assert.equal(env.store.state.authError, expected);
      assert.equal(env.store.state.busy, false);
      assert.equal(env.toasts.length, 0);
    } finally {
      env.cleanup();
    }
  }
});

guiTest("GUI store：forget 成功 toast 已退出登录并强制刷新；异常文案", async () => {
  const env = createGuiStore((_rpcId, method) => {
    if (method === "status") return rpcOk(sampleGuiPanel());
    if (method === "forget") return rpcOk({ ok: true });
    return rpcOk(defaultGuiOutput(method));
  });
  try {
    await env.harness.flush();
    await env.store.forget();
    await env.harness.flush();
    assert.deepEqual(env.toasts.at(-1), {
      title: "Token Plan",
      description: "已退出登录，凭证已清除",
      variant: "success",
    });
    assert.equal(env.store.state.busy, false);
    assert.deepEqual(env.calls("status").at(-1).input, { force: true });
  } finally {
    env.cleanup();
  }
  const bad = createGuiStore((_rpcId, method) => (method === "forget" ? rpcErr({ message: "清除失败" }) : rpcOk(defaultGuiOutput(method))));
  try {
    await bad.harness.flush();
    await bad.store.forget();
    await bad.harness.flush();
    assert.equal(bad.store.state.authError, "退出登录失败：清除失败");
    assert.equal(bad.store.state.busy, false);
    assert.equal(bad.toasts.length, 0);
  } finally {
    bad.cleanup();
  }
  const declined = createGuiStore((_rpcId, method) => {
    if (method === "status") return rpcOk(sampleGuiPanel());
    if (method === "forget") return rpcOk({ ok: false, message: "清除凭证失败 · 请重试" });
    return rpcOk(defaultGuiOutput(method));
  });
  try {
    await declined.harness.flush();
    const statusBefore = declined.calls("status").length;
    await declined.store.forget();
    await declined.harness.flush();
    assert.equal(declined.store.state.authError, "清除凭证失败 · 请重试");
    assert.equal(declined.store.state.busy, false);
    assert.equal(declined.toasts.length, 0, "ActionResult.ok=false 不得 toast 已退出登录");
    assert.equal(declined.calls("status").length, statusBefore, "ActionResult.ok=false 不得触发刷新");
  } finally {
    declined.cleanup();
  }
  const bare = createGuiStore((_rpcId, method) => (method === "forget" ? rpcOk({ ok: false }) : rpcOk(defaultGuiOutput(method))));
  try {
    await bare.harness.flush();
    await bare.store.forget();
    await bare.harness.flush();
    assert.equal(bare.store.state.authError, "退出登录失败");
    assert.equal(bare.toasts.length, 0);
  } finally {
    bare.cleanup();
  }
});

guiTest("GUI store：busy 期间 startLogin/detect/submitCookie/forget 全部重入被忽略", async () => {
  const gate = deferred();
  const env = createGuiStore((_rpcId, method) => (method === "detect" ? gate.promise : rpcOk(defaultGuiOutput(method))));
  try {
    await env.harness.flush();
    const pending = env.store.detect();
    assert.equal(env.store.state.busy, true);
    assert.equal(env.calls("detect").length, 1);
    await env.store.startLogin("cdp-own-profile");
    await env.store.submitCookie("abc=1");
    await env.store.submitCookie("");
    await env.store.forget();
    await env.store.detect();
    await env.harness.flush();
    assert.equal(env.calls("detect").length, 1);
    assert.equal(env.calls("loginStart").length, 0);
    assert.equal(env.calls("submitCookie").length, 0);
    assert.equal(env.calls("forget").length, 0);
    assert.equal(env.store.state.authError, null, "busy 时空白 Cookie 不得覆盖 authError");
    assert.equal(env.store.state.busy, true);
    gate.resolve(rpcOk(sampleGuiDetection()));
    await pending;
    await env.harness.flush();
    assert.equal(env.store.state.busy, false);
    assert.deepEqual(env.store.state.detection, sampleGuiDetection());
  } finally {
    env.cleanup();
  }
});

guiTest("GUI store：setView 更新视图状态并 Fire；dispose 后不再 Fire", async () => {
  const env = createGuiStore();
  try {
    await env.harness.flush();
    const before = env.version();
    env.store.setView({ showCookie: true, showAdapters: true });
    assert.equal(env.store.state.showCookie, true);
    assert.equal(env.store.state.showAdapters, true);
    assert.equal(env.version(), before + 1);
    assert.equal(env.store.version(), env.version());
    env.store.dispose();
    const afterDispose = env.version();
    env.store.setView({ showCookie: false });
    assert.equal(env.store.state.showCookie, false);
    assert.equal(env.version(), afterDispose);
  } finally {
    env.cleanup();
  }
});

guiTest("GUI store：quickAuth 首选非 manual-paste 直接 startLogin；manual-paste/无首选/detect 失败展开列表", async () => {
  const run = async (detection, detectError) => {
    const env = createGuiStore((_rpcId, method) => {
      if (method === "status") return rpcOk(sampleGuiPanel());
      if (method === "detect") return detectError ? detectError() : rpcOk(detection);
      if (method === "loginStart") return rpcOk({ ok: true });
      if (method === "loginState") return rpcOk({ active: true, done: false, phase: "waiting-login" });
      return rpcOk({ ok: true });
    });
    try {
      await env.harness.flush();
      await env.store.quickAuth();
      await env.harness.flush();
      return {
        detect: env.calls("detect").length,
        loginStart: env.calls("loginStart").map((c) => c.input),
        showAdapters: env.store.state.showAdapters,
        authError: env.store.state.authError,
        busy: env.store.state.busy,
      };
    } finally {
      env.cleanup();
    }
  };

  const preferred = await run({ browsers: [], adapters: ["cdp-own-profile", "manual-paste"], preferred: "cdp-own-profile" });
  assert.equal(preferred.detect, 1);
  assert.deepEqual(preferred.loginStart, [{ adapter: "cdp-own-profile" }]);
  assert.equal(preferred.showAdapters, false);
  assert.equal(preferred.busy, true);

  for (const detection of [
    { browsers: [], adapters: ["manual-paste"], preferred: "manual-paste" },
    { browsers: [], adapters: ["manual-paste"], preferred: null },
    { browsers: [], adapters: [], preferred: null },
  ]) {
    const res = await run(detection);
    assert.equal(res.detect, 1);
    assert.deepEqual(res.loginStart, []);
    assert.equal(res.showAdapters, true);
    assert.equal(res.busy, false);
  }

  const failed = await run(null, () => rpcErr({ message: "detect boom" }));
  assert.equal(failed.detect, 1);
  assert.deepEqual(failed.loginStart, []);
  assert.equal(failed.showAdapters, true, "detect 失败也展开列表让用户看到错误");
  assert.equal(failed.authError, "无法检测浏览器：detect boom");

  // 双击/重入：detect 进行中 busy=true，第二次 quickAuth / reauthorize 不得再发 RPC
  const gate = deferred();
  let detectCalls = 0;
  const busyEnv = createGuiStore((_rpcId, method) => {
    if (method === "status") return rpcOk(sampleGuiPanel());
    if (method === "detect") {
      detectCalls += 1;
      return gate.promise;
    }
    return rpcOk(defaultGuiOutput(method));
  });
  try {
    await busyEnv.harness.flush();
    const first = busyEnv.store.quickAuth();
    assert.equal(busyEnv.store.state.busy, true);
    await busyEnv.store.quickAuth();
    await busyEnv.store.reauthorize();
    assert.equal(detectCalls, 1);
    assert.equal(busyEnv.calls("loginStart").length, 0);
    gate.resolve(rpcOk({ browsers: [], adapters: ["manual-paste"], preferred: "manual-paste" }));
    await first;
    await busyEnv.harness.flush();
    assert.equal(busyEnv.store.state.busy, false);
    assert.equal(busyEnv.store.state.showAdapters, true);
  } finally {
    busyEnv.cleanup();
  }
});

guiTest("GUI store：reauthorize 先 forget 再 detect→首选自动 startLogin；forget 失败保留错误不继续", async () => {
  const env = createGuiStore((_rpcId, method) => {
    if (method === "status") return rpcOk(sampleGuiPanel());
    if (method === "forget") return rpcOk({ ok: true });
    if (method === "detect") return rpcOk({ browsers: [], adapters: ["cdp-own-profile", "manual-paste"], preferred: "cdp-own-profile" });
    if (method === "loginStart") return rpcOk({ ok: true });
    if (method === "loginState") return rpcOk({ active: true, done: false });
    return rpcOk({ ok: true });
  });
  try {
    await env.harness.flush();
    await env.store.reauthorize();
    await env.harness.flush();
    const order = env.rpcCalls.filter((c) => ["forget", "detect", "loginStart"].includes(c.method)).map((c) => c.method);
    assert.deepEqual(order.slice(0, 3), ["forget", "detect", "loginStart"]);
    assert.deepEqual(env.calls("loginStart").map((c) => c.input), [{ adapter: "cdp-own-profile" }]);
    assert.equal(env.store.state.showAdapters, false);
  } finally {
    env.cleanup();
  }

  for (const [reply, expected] of [
    [() => rpcOk({ ok: false, message: "清除凭证失败 · 请重试" }), "清除凭证失败 · 请重试"],
    [() => rpcErr({ message: "清除失败" }), "退出登录失败：清除失败"],
  ]) {
    const bad = createGuiStore((_rpcId, method) => {
      if (method === "status") return rpcOk(sampleGuiPanel());
      if (method === "forget") return reply();
      return rpcOk(defaultGuiOutput(method));
    });
    try {
      await bad.harness.flush();
      await bad.store.reauthorize();
      await bad.harness.flush();
      assert.equal(bad.store.state.authError, expected);
      assert.equal(bad.calls("detect").length, 0, "forget 失败不得继续 detect/登录");
      assert.equal(bad.calls("loginStart").length, 0);
      assert.equal(bad.store.state.showAdapters, false);
    } finally {
      bad.cleanup();
    }
  }

  // forget 成功但首选是 manual-paste → 展开列表
  const list = createGuiStore((_rpcId, method) => {
    if (method === "status") return rpcOk(sampleGuiPanel());
    if (method === "forget") return rpcOk({ ok: true });
    if (method === "detect") return rpcOk({ browsers: [], adapters: ["manual-paste"], preferred: "manual-paste" });
    return rpcOk(defaultGuiOutput(method));
  });
  try {
    await list.harness.flush();
    await list.store.reauthorize();
    await list.harness.flush();
    assert.equal(list.calls("loginStart").length, 0);
    assert.equal(list.store.state.showAdapters, true);
  } finally {
    list.cleanup();
  }
});

// ───────────── gui/init.js ─────────────

function walkUi(value, visit) {
  if (Array.isArray(value)) {
    for (const item of value) walkUi(item, visit);
    return;
  }
  if (!value || typeof value !== "object") return;
  if (value.__ui) {
    visit(value);
    for (const arg of value.args) walkUi(arg, visit);
  }
}

function uiStrings(root) {
  const out = [];
  walkUi(root, (node) => {
    if (node.__ui === "text" && typeof node.args[0] === "string") out.push(node.args[0]);
  });
  return out;
}

function uiButtons(root) {
  const out = [];
  walkUi(root, (node) => {
    if (node.__ui === "button") out.push(node.args[0]);
  });
  return out;
}

function createGuiInitEnv(rpc) {
  const harness = makeGuiTask();
  const events = [];
  const uiNodes = [];
  const registered = { panels: [], settingsPages: [], commands: [], dialogs: [] };
  const disposers = [];
  const contribution = { Withdraw() {}, Refresh() {} };
  let routed = null;
  let version = 0;
  const defaultRpc = (_rpcId, method) => rpcOk(defaultGuiOutput(method));
  const services = {
    Server: {
      RpcAsync: async (rpcId, method, input) => {
        events.push(["rpc", rpcId, method, input]);
        return rpc ? rpc(rpcId, method, input) : defaultRpc(rpcId, method);
      },
    },
    Toast: { Show: (spec) => (events.push(["toast", spec.description]), { Dismiss() {}, Update() {} }) },
    Layout: {
      OpenPanel: (id, options) => events.push(["OpenPanel", id, options]),
      OpenSettings: (id) => events.push(["OpenSettings", id]),
    },
    Sessions: { Routed: () => routed },
    Dialog: { Open: (id) => events.push(["DialogOpen", id]), Close: () => events.push(["DialogClose"]) },
    System: { OpenExternal: (url) => events.push(["OpenExternal", url]) },
  };
  const ui = new Proxy(
    { hex: (color) => color },
    {
      get(target, prop) {
        if (prop in target) return target[prop];
        return (...args) => {
          const node = { __ui: String(prop), args };
          uiNodes.push(node);
          return node;
        };
      },
    },
  );
  const ctx = {
    CreateSignal: () => ({
      Version: () => version,
      Fire: () => { version += 1; },
      Connect: () => ({ Disconnect() {} }),
      Once: () => ({ Disconnect() {} }),
      Wait: () => new Promise(() => {}),
    }),
    CreateEditor: (initial) => {
      let text = initial || "";
      return { Text: () => text, SetText: (next) => { text = String(next); }, Version: () => 0 };
    },
    GetService: (name) => {
      assert.ok(name in services, `init.js 请求了未知服务 ${name}`);
      return services[name];
    },
    AddPanel: (spec) => (registered.panels.push(spec), contribution),
    AddSettingsPage: (spec) => (registered.settingsPages.push(spec), contribution),
    AddCommand: (spec) => (registered.commands.push(spec), contribution),
    AddDialog: (spec) => (registered.dialogs.push(spec), contribution),
    Disposing: { Connect: (callback) => (disposers.push(callback), { Disconnect() {} }) },
  };
  return {
    harness,
    events,
    uiNodes,
    registered,
    disposers,
    ctx,
    ui,
    pluginStub: { defineWindow: (setup) => ({ setup }) },
    setRouted: (session) => { routed = session; },
    version: () => version,
    cleanup(previousTask) {
      for (const dispose of disposers) dispose("window-close");
      globalThis.task = previousTask;
    },
  };
}

async function setupGuiInit(options = {}) {
  const previousTask = globalThis.task;
  const env = createGuiInitEnv(options.rpc);
  globalThis.task = env.harness.task;
  const half = loadGuiModule("gui/init.js", { plugin: env.pluginStub, ui: env.ui });
  await half.setup(env.ctx);
  await env.harness.flush();
  return { ...env, half, restore: () => env.cleanup(previousTask) };
}

guiTest("GUI init：defineWindow 注册 Panel / SettingsPage / Dialog 形状与 settings entries", async () => {
  const env = await setupGuiInit();
  try {
    assert.equal(typeof env.half.setup, "function");
    assert.equal(env.registered.panels.length, 1);
    const panel = env.registered.panels[0];
    assert.equal(panel.id, "dashboard");
    assert.equal(panel.title, "Token Plan");
    assert.ok(typeof panel.description === "string" && panel.description.length > 0);
    assert.equal(panel.width, 340);
    assert.equal(panel.first, true);
    assert.deepEqual(panel.mobile, { title: "Token Plan", order: 1, kind: "tab" });
    assert.equal(typeof panel.render, "function");

    assert.equal(env.registered.settingsPages.length, 1);
    const page = env.registered.settingsPages[0];
    assert.equal(page.id, "tokenplan");
    assert.equal(page.title, "Token Plan");
    assert.deepEqual(page.entries.map((entry) => entry.id), ["quota", "discounts", "auth"]);
    for (const entry of page.entries) {
      assert.ok(entry.title);
      assert.ok(entry.description);
    }
    assert.equal(typeof page.render, "function");

    assert.equal(env.registered.dialogs.length, 1);
    const dialog = env.registered.dialogs[0];
    assert.equal(dialog.id, "authorize");
    assert.equal(dialog.title, "Token Plan 授权");
    assert.equal(dialog.size, "normal");
    assert.equal(typeof dialog.render, "function");
    assert.equal(typeof dialog.onDismiss, "function");
    assert.equal(env.disposers.length, 1);
  } finally {
    env.restore();
  }
});

guiTest("GUI init：命令 open（有会话→面板，无会话→设置页）与 authorize（mod+shift+t→dialog）", async () => {
  const env = await setupGuiInit();
  try {
    assert.equal(env.registered.commands.length, 2);
    const open = env.registered.commands.find((c) => c.id === "open");
    const authorize = env.registered.commands.find((c) => c.id === "authorize");
    assert.ok(open && authorize);
    assert.equal(open.title, "打开 Token Plan");
    assert.equal(open.group, "Token Plan");
    assert.equal(open.suggested, true);
    assert.equal(authorize.title, "Token Plan 授权");
    assert.equal(authorize.bind, "mod+shift+t");
    assert.equal(authorize.group, "Token Plan");
    assert.equal(authorize.suggested, true);
    env.setRouted(null);
    open.run();
    env.setRouted({ id: "ses_1" });
    open.run();
    authorize.run();
    const relevant = env.events.filter((e) => ["OpenPanel", "OpenSettings", "DialogOpen"].includes(e[0]));
    assert.deepEqual(relevant, [
      ["OpenSettings", "tokenplan"],
      ["OpenPanel", "dashboard", { sessionId: "ses_1" }],
      ["DialogOpen", "authorize"],
    ]);
  } finally {
    env.restore();
  }
});

guiTest("GUI init：面板/设置页/dialog 渲染同步返回 ui 节点，Memo key/version 正确且含版本号", async () => {
  const env = await setupGuiInit();
  try {
    const memoCalls = [];
    const view = {
      dark: true,
      reducedMotion: false,
      Memo(key, version, build) {
        memoCalls.push({ key, version });
        return build();
      },
      Handler: (fn) => fn,
    };
    const panelNode = env.registered.panels[0].render(view, {
      sessionId: "s",
      directory: "D:/x",
      active: true,
      placement: "side",
      width: 340,
      height: 700,
    });
    assert.ok(panelNode && typeof panelNode === "object" && typeof panelNode.then !== "function", "render 必须同步返回节点");
    assert.equal(panelNode.__ui, "col");
    assert.equal(memoCalls.length, 1);
    assert.equal(memoCalls[0].key, "tokenplan-dashboard");
    assert.equal(memoCalls[0].version, env.version());
    assert.ok(memoCalls[0].version >= 1);
    const panelText = uiStrings(panelNode).join("\n");
    for (const expected of ["Token Plan", "v0.4.4", "套餐", "月额度", "近 7 天", "近 5 小时", "模型折扣", "授权"]) {
      assert.ok(panelText.includes(expected), `面板缺少文案 ${expected}`);
    }
    assert.ok(panelText.includes("≈32,655/45,000"), "credits.exact=false 应带 ≈");

    const settingsNode = env.registered.settingsPages[0].render(view, {});
    assert.ok(settingsNode && settingsNode.__ui === "col" && typeof settingsNode.then !== "function");
    assert.equal(memoCalls[1].key, "tokenplan-settings");
    assert.equal(memoCalls[1].version, env.version());
    assert.ok(uiStrings(settingsNode).join("\n").includes("月额度"));

    const dialogNode = env.registered.dialogs[0].render(view, {});
    assert.ok(dialogNode && dialogNode.__ui === "col" && typeof dialogNode.then !== "function");
    assert.equal(memoCalls[2].key, "tokenplan-authorize");
    assert.equal(memoCalls[2].version, env.version());
    const dialogText = uiStrings(dialogNode).join("\n");
    assert.ok(dialogText.includes("授权状态、重新授权与粘贴 Cookie"));
    assert.ok(uiButtons(dialogNode).some((button) => button.text === "关闭"));

    // onDismiss 触发 refresh(true) → 状态变化 → signal version 递增，下次 Memo 版本变大
    const before = env.version();
    env.registered.dialogs[0].onDismiss();
    await env.harness.flush();
    assert.ok(env.version() > before);
    env.registered.dialogs[0].render(view, {});
    assert.equal(memoCalls.at(-1).version, env.version());
  } finally {
    env.restore();
  }
});

guiTest("GUI init：周期数据缺失（valueColor 未定义）时 muted 节点不带 color: undefined 键", async () => {
  const panel = sampleGuiPanel();
  panel.usage.weekUsedPercent = null;
  panel.usage.fiveHourUsedPercent = undefined;
  const env = await setupGuiInit({ rpc: (_rpcId, method) => rpcOk(method === "status" ? panel : defaultGuiOutput(method)) });
  try {
    const view = { dark: true, reducedMotion: false, Memo: (_k, _v, build) => build(), Handler: (fn) => fn };
    const node = env.registered.panels[0].render(view, { sessionId: "s" });
    assert.ok(node && node.__ui === "col");
    assert.ok(uiStrings(node).join("\n").includes("数据采集中"), "应走 mutedValue（valueColor 未定义）分支");
    let checkedProps = 0;
    let mutedText = null;
    walkUi(node, (uiNode) => {
      for (const arg of uiNode.args) {
        if (arg && typeof arg === "object" && !Array.isArray(arg) && !arg.__ui) {
          if (Object.prototype.hasOwnProperty.call(arg, "color")) {
            checkedProps += 1;
            assert.notEqual(arg.color, undefined, `${uiNode.__ui} 的 props 含显式 color: undefined`);
          }
        }
      }
      if (uiNode.__ui === "text" && uiNode.args[0] === "数据采集中" && uiNode.args[1] && uiNode.args[1].size === 13) {
        mutedText = uiNode;
      }
    });
    assert.ok(checkedProps > 0);
    assert.ok(mutedText, "找不到 mutedValue 文本节点");
    assert.ok(!Object.prototype.hasOwnProperty.call(mutedText.args[1], "color"), "mutedValue 节点不应带 color 键");
  } finally {
    env.restore();
  }
});

guiTest("GUI init：套餐卡渲染 套餐/剩余/到期/加购/Qwenwork（对齐 TUI），位于三张指标卡之前", async () => {
  const panel = sampleGuiPanel();
  panel.quota.plan = { status: "VALID", specCode: "essential", remainingDays: 286, endTime: "2026-09-30 00:00:00", endAtMs: 1 };
  panel.quota.addon = { totalCredits: 5000, remainingCredits: 2400.6, usedPercent: 52, activeCount: 2 };
  panel.quota.qwenwork = { credits: 42.6 };
  const env = await setupGuiInit({ rpc: (_rpcId, method) => rpcOk(method === "status" ? panel : defaultGuiOutput(method)) });
  try {
    const view = { dark: true, reducedMotion: false, Memo: (_k, _v, build) => build(), Handler: (fn) => fn };
    const node = env.registered.panels[0].render(view, { sessionId: "s" });
    const strings = uiStrings(node);
    for (const expected of [
      "套餐",
      "VALID · essential",
      "剩余",
      "286 天 · 到期 2026-09-30 00:00:00",
      "加购",
      "2,401 / 5,000 credits · 已用 52.0% · 2 个在效",
      "Qwenwork",
      "43 credits",
    ]) {
      assert.ok(strings.includes(expected), `面板缺少文案 ${expected}`);
    }
    assert.ok(strings.indexOf("套餐") < strings.indexOf("月额度"), "套餐卡应在三张指标卡之前");
    assert.ok(!/null|undefined|NaN/.test(strings.join("\n")));
  } finally {
    env.restore();
  }
});

guiTest("GUI init：套餐卡空字段省略、错误串透传；无套餐数据时不渲染", async () => {
  const view = { dark: true, reducedMotion: false, Memo: (_k, _v, build) => build(), Handler: (fn) => fn };
  const renderWith = async (mutate) => {
    const panel = sampleGuiPanel();
    mutate(panel.quota);
    const env = await setupGuiInit({ rpc: (_rpcId, method) => rpcOk(method === "status" ? panel : defaultGuiOutput(method)) });
    try {
      return uiStrings(env.registered.panels[0].render(view, { sessionId: "s" }));
    } finally {
      env.restore();
    }
  };

  // 无 remainingDays → 到期行；状态 null → —；加购可选字段为 null 省略；Qwenwork 错误串
  const partial = await renderWith((quota) => {
    quota.plan = { status: null, specCode: null, remainingDays: null, endTime: "2026-12-31 00:00:00", endAtMs: null };
    quota.addon = { totalCredits: null, remainingCredits: null, usedPercent: null, activeCount: null };
    quota.qwenwork = { error: "qwenwork 接口失败" };
  });
  for (const expected of ["套餐", "—", "到期", "2026-12-31 00:00:00", "加购", "— / — credits", "Qwenwork", "qwenwork 接口失败"]) {
    assert.ok(partial.includes(expected), `缺少文案 ${expected}`);
  }
  assert.ok(!partial.includes("剩余") && !partial.some((s) => s.includes("已用")) && !partial.some((s) => s.includes("个在效")));

  // 加购错误串 + Qwenwork credits 缺失 → — credits
  const errored = await renderWith((quota) => {
    quota.plan = null;
    quota.addon = { error: "加购接口失败" };
    quota.qwenwork = { credits: null };
  });
  for (const expected of ["加购", "加购接口失败", "Qwenwork", "— credits"]) assert.ok(errored.includes(expected), `缺少文案 ${expected}`);
  assert.ok(!errored.includes("套餐") && !errored.includes("到期"));

  // 三块都缺失 → 不渲染套餐卡
  const empty = await renderWith((quota) => {
    quota.plan = null;
    quota.addon = null;
    quota.qwenwork = null;
  });
  assert.ok(!empty.includes("套餐") && !empty.includes("加购") && !empty.includes("Qwenwork"));

  // 有 remainingDays 无 endTime → 「N 天」不带「到期」
  const noEnd = await renderWith((quota) => {
    quota.plan = { status: "VALID", specCode: "essential", remainingDays: 10, endTime: null };
    quota.addon = null;
    quota.qwenwork = null;
  });
  assert.ok(noEnd.includes("10 天") && !noEnd.includes("到期"), "无 endTime 时剩余行不应带 到期");

  // quota.ok=false → 即使 plan/addon/qwenwork 有数据也不渲染套餐卡
  const failed = await renderWith((quota) => {
    quota.ok = false;
    quota.plan = { status: "VALID", specCode: "essential", remainingDays: 10, endTime: "2026-12-31 00:00:00" };
    quota.addon = { totalCredits: 100, remainingCredits: 50, usedPercent: 50, activeCount: 1 };
    quota.qwenwork = { credits: 5 };
  });
  assert.ok(
    !failed.includes("套餐") && !failed.includes("剩余") && !failed.includes("到期") && !failed.includes("加购") && !failed.includes("Qwenwork"),
    "quota.ok=false 时不得渲染套餐卡",
  );
});

guiTest("GUI init：折扣行显示现价/原价（effective/regular），缺失回退 原 X 折且不重复", async () => {
  const panel = sampleGuiPanel();
  const windowSpec = { start: "22:00", end: "08:00", tz: "Asia/Shanghai" };
  panel.offers = [
    {
      model: "qwen4-max-preview",
      label: "Token Plan 预览二折 · 夜间再四折",
      factor: 0.08,
      baseFactor: 0.2,
      effective: "0.08x",
      regular: "0.2x",
      window: windowSpec,
      note: "官方文档",
      links: [],
    },
    {
      model: "qwen3.8-max",
      label: "Token Plan 夜间四折",
      factor: 0.4,
      effective: "0.4x",
      window: windowSpec,
      note: "官方文档",
      links: [],
    },
    {
      model: "legacy-model",
      label: "Token Plan 夜间五折",
      factor: 0.5,
      baseFactor: 0.8,
      window: windowSpec,
      note: "官方文档",
      links: [],
    },
    {
      model: "regular-only",
      label: "Token Plan 夜间六折",
      factor: 0.6,
      regular: "1.0x",
      window: windowSpec,
      note: "官方文档",
      links: [],
    },
  ];
  const env = await setupGuiInit({ rpc: (_rpcId, method) => rpcOk(method === "status" ? panel : defaultGuiOutput(method)) });
  try {
    const view = { dark: true, reducedMotion: false, Memo: (_k, _v, build) => build(), Handler: (fn) => fn };
    const node = env.registered.panels[0].render(view, { sessionId: "s" });
    const strings = uiStrings(node);
    assert.ok(strings.includes("现价 0.08x / 原价 0.2x"));
    assert.ok(strings.includes("现价 0.4x"));
    assert.ok(strings.includes("原价 1.0x"));
    assert.ok(strings.includes("原 8 折"), "无 effective/regular 时应回退 原 X 折");
    assert.ok(!strings.includes("原 2 折"), "新字段存在时不得重复显示 baseFactor 原价");
    const pills = [];
    walkUi(node, (uiNode) => {
      if (uiNode.__ui === "pill") pills.push(uiNode.args[0].text);
    });
    for (const fold of ["0.8 折", "4 折", "5 折", "6 折"]) assert.ok(pills.includes(fold), `缺少折数 pill ${fold}`);
  } finally {
    env.restore();
  }
});

guiTest("GUI init：进度条为满宽分段 row（ui.box 百分比宽度 sum≈100%，语义色 surface-inverse/surface-3/周期色）", async () => {
  const panel = sampleGuiPanel();
  panel.quota.window.usedPercent = 50;
  panel.usage.weekUsedPercent = 25;
  panel.usage.fiveHourUsedPercent = 4.5;
  const env = await setupGuiInit({ rpc: (_rpcId, method) => rpcOk(method === "status" ? panel : defaultGuiOutput(method)) });
  try {
    const view = { dark: true, reducedMotion: false, Memo: (_k, _v, build) => build(), Handler: (fn) => fn };
    const node = env.registered.panels[0].render(view, { sessionId: "s" });
    const bars = [];
    walkUi(node, (uiNode) => {
      if (uiNode.__ui === "row" && uiNode.args[0] && uiNode.args[0].w === "full" && uiNode.args[0].h === 8) {
        bars.push(uiNode);
      }
    });
    assert.equal(bars.length, 3, "三张指标卡各一条满宽进度条");
    for (const bar of bars) {
      assert.equal(bar.args[0].radius, 4);
      assert.equal(bar.args[0].clip, 4);
      assert.equal(bar.args[0].gap, 0);
      const boxes = bar.args[1];
      assert.ok(Array.isArray(boxes) && boxes.length > 0);
      let sum = 0;
      for (const box of boxes) {
        assert.equal(box.__ui, "box");
        assert.equal(box.args[0].h, 8);
        assert.match(box.args[0].w, /^\d+\.\d{4}%$/);
        sum += Number.parseFloat(box.args[0].w);
        // 所有非 0 段（未用/周期/已用）都必须带 minW 3
        assert.equal(box.args[0].minW, 3);
      }
      assert.ok(Math.abs(sum - 100) < 0.01, `宽度和 ${sum} 应≈100`);
    }
    const fills = bars.map((bar) => bar.args[1].map((box) => box.args[0].fill));
    assert.deepEqual(fills[0], ["surface-inverse", "surface-3"]);
    assert.deepEqual(fills[1], ["surface-inverse", "status-warning", "surface-3"]);
    assert.deepEqual(fills[2], ["surface-inverse", "#56B6C2", "surface-3"]);
    const widths = (index) => bars[index].args[1].map((box) => Number.parseFloat(box.args[0].w));
    assert.deepEqual(widths(0), [50, 50]);
    assert.deepEqual(widths(1), [50, 25, 25]);
    assert.deepEqual(widths(2), [50, 4.5, 45.5]);
    // 进度条不再用 ui.rich 画 █/▒/░ 字符条（仅来源链接可用 rich）
    let charBars = 0;
    walkUi(node, (uiNode) => {
      if (uiNode.__ui === "rich" && Array.isArray(uiNode.args[0])) {
        if (uiNode.args[0].some((seg) => seg && typeof seg === "object" && /[█▒░]/.test(String(seg.text ?? "")))) charBars += 1;
      }
    });
    assert.equal(charBars, 0);

    // 要求 contract 1.20：不得出现 progressBar 节点；box props 不得带显式 undefined（宿主会告警）
    let progressBars = 0;
    let undefinedProps = 0;
    walkUi(node, (uiNode) => {
      if (uiNode.__ui === "progressBar") progressBars += 1;
      if (uiNode.__ui === "box" && uiNode.args[0]) {
        for (const value of Object.values(uiNode.args[0])) if (value === undefined) undefinedProps += 1;
      }
    });
    assert.equal(progressBars, 0);
    assert.equal(undefinedProps, 0);

    // 非整百分比边界：usedPercent 12.6 / week 1.2 / 5h 35.6（周期超过剩余 → 夹到剩余并列）的连续段宽
    const p2 = sampleGuiPanel();
    p2.quota.window.usedPercent = 12.6;
    p2.usage.weekUsedPercent = 1.2;
    p2.usage.fiveHourUsedPercent = 35.6;
    const env2 = await setupGuiInit({ rpc: (_rpcId, method) => rpcOk(method === "status" ? p2 : defaultGuiOutput(method)) });
    try {
      const node2 = env2.registered.panels[0].render(view, { sessionId: "s" });
      const bars2 = [];
      walkUi(node2, (uiNode) => {
        if (uiNode.__ui === "row" && uiNode.args[0] && uiNode.args[0].w === "full" && uiNode.args[0].h === 8) {
          bars2.push(uiNode);
        }
      });
      assert.equal(bars2.length, 3);
      const widths2 = (index) => bars2[index].args[1].map((box) => Number.parseFloat(box.args[0].w));
      assert.deepEqual(widths2(0), [87.4, 12.6]);
      assert.deepEqual(widths2(1), [87.4, 1.2, 11.4]);
      assert.deepEqual(widths2(2), [87.4, 12.6]);
      assert.deepEqual(bars2[0].args[1].map((box) => box.args[0].fill), ["surface-inverse", "surface-3"]);
      assert.deepEqual(bars2[1].args[1].map((box) => box.args[0].fill), ["surface-inverse", "status-warning", "surface-3"]);
      assert.deepEqual(bars2[2].args[1].map((box) => box.args[0].fill), ["surface-inverse", "#56B6C2"]);
      for (const bar of bars2) {
        const sum = bar.args[1].reduce((acc, box) => acc + Number.parseFloat(box.args[0].w), 0);
        assert.ok(Math.abs(sum - 100) < 0.01, `宽度和 ${sum} 应≈100`);
      }
    } finally {
      env2.restore();
    }
  } finally {
    env.restore();
  }
});

guiTest("GUI init：进度条连续百分比 + 所有非 0 段 minW 3（剩 2.9% / 0.1% / 1 点 / 0；周期段极小也 minW 3）", async () => {
  const view = { dark: true, reducedMotion: false, Memo: (_k, _v, build) => build(), Handler: (fn) => fn };
  const renderBars = async (mutate) => {
    const panel = sampleGuiPanel();
    mutate(panel);
    const env = await setupGuiInit({ rpc: (_rpcId, method) => rpcOk(method === "status" ? panel : defaultGuiOutput(method)) });
    try {
      const node = env.registered.panels[0].render(view, { sessionId: "s" });
      const bars = [];
      walkUi(node, (uiNode) => {
        if (uiNode.__ui === "row" && uiNode.args[0] && uiNode.args[0].w === "full" && uiNode.args[0].h === 8) {
          bars.push(uiNode);
        }
      });
      assert.equal(bars.length, 3);
      const grid = bars.map((bar) =>
        bar.args[1].map((box) => ({ ...box.args[0], pct: Number.parseFloat(box.args[0].w) })),
      );
      for (const boxes of grid) {
        assert.ok(boxes.length > 0);
        for (const box of boxes) {
          assert.equal(box.minW, 3, `所有非 0 段（${box.fill}）都必须 minW 3`);
          assert.ok(box.pct > 0, `零宽段不得渲染：${box.w}`);
        }
      }
      return grid;
    } finally {
      env.restore();
    }
  };

  // 截图场景：月额度 used 97.06 → 剩 2.94% 未用盒；7d period 14.2；5h period 极小 0.0067；各段均 minW 3
  let bars = await renderBars((panel) => {
    panel.quota.window.usedPercent = 97.06;
    panel.usage.weekUsedPercent = 14.2;
    panel.usage.fiveHourUsedPercent = 0.0067;
  });
  const month = bars[0];
  assert.equal(month.length, 2);
  assert.equal(month[0].fill, "surface-inverse");
  assert.ok(Math.abs(month[0].pct - 2.94) < 1e-9, `unused w=${month[0].w}`);
  assert.equal(month[0].minW, 3);
  assert.equal(month[1].fill, "surface-3");
  assert.ok(Math.abs(month[1].pct - 97.06) < 1e-9);
  assert.equal(month[1].minW, 3);
  const week = bars[1];
  assert.equal(week.length, 3);
  assert.equal(week[0].minW, 3);
  assert.ok(Math.abs(week[0].pct - 2.94) < 1e-9);
  assert.equal(week[1].fill, "status-warning");
  assert.ok(Math.abs(week[1].pct - 14.2) < 1e-9);
  assert.equal(week[1].minW, 3);
  assert.ok(Math.abs(week[2].pct - 82.86) < 1e-9);
  assert.equal(week[2].minW, 3);
  assert.ok(Math.abs(week.reduce((sum, box) => sum + box.pct, 0) - 100) < 1e-6);
  const five = bars[2];
  assert.equal(five.length, 3);
  assert.equal(five[1].fill, "#56B6C2");
  assert.ok(five[1].pct > 0, `period 极小仍须非零：${five[1].w}`);
  assert.match(five[1].w, /^\d+\.\d{4}%$/, "宽度不得用科学计数法");
  assert.equal(five[1].w, "0.0067%", "0.0067% 周期段应原样保留四位小数宽度");
  assert.equal(five[1].minW, 3, "周期段极小也 minW 3");
  assert.equal(five[0].minW, 3);

  // 剩 0.1% → 未用盒 0.1% + minW 3
  bars = await renderBars((panel) => {
    panel.quota.window.usedPercent = 99.9;
    panel.usage.weekUsedPercent = 0;
    panel.usage.fiveHourUsedPercent = null;
  });
  assert.equal(bars[0][0].minW, 3);
  assert.ok(Math.abs(bars[0][0].pct - 0.1) < 1e-9);

  // 剩 1 点（1/45000 ≈ 0.0022%）：未用盒 w 非零（不四舍五入成 0）+ minW 3
  bars = await renderBars((panel) => {
    panel.quota.window.usedPercent = (44999 / 45000) * 100;
    panel.usage.weekUsedPercent = 0;
    panel.usage.fiveHourUsedPercent = 0;
  });
  assert.equal(bars[0].length, 2);
  assert.ok(bars[0][0].pct > 0, `1 点剩余的未用盒不能被舍成 0：${bars[0][0].w}`);
  assert.match(bars[0][0].w, /^\d+\.\d{4}%$/);
  assert.equal(bars[0][0].w, "0.0022%", "1/45000 剩余应写成 0.0022%");
  assert.equal(bars[0][0].minW, 3);

  // 极小正宽落进 toFixed(4) 的 0.0000 时归到 0.0001%（不归零、非科学计数法）+ minW 3
  bars = await renderBars((panel) => {
    panel.quota.window.usedPercent = 99.99996;
    panel.usage.weekUsedPercent = 0;
    panel.usage.fiveHourUsedPercent = 0;
  });
  assert.equal(bars[0].length, 2);
  assert.equal(bars[0][0].fill, "surface-inverse");
  assert.equal(bars[0][0].w, "0.0001%", `极小正宽不得写成 0%：${bars[0][0].w}`);
  assert.equal(bars[0][0].minW, 3);
  assert.equal(bars[0][1].fill, "surface-3");
  assert.equal(bars[0][1].w, "100.0000%");
  assert.equal(bars[0][1].minW, 3);
  assert.doesNotMatch(`${bars[0][0].w}${bars[0][1].w}`, /e[+-]?\d/i, "宽度不得用科学计数法");

  // 剩 0（usedPercent 100）→ 只渲染已用盒（surface-3 + minW 3），不渲染未用盒
  bars = await renderBars((panel) => {
    panel.quota.window.usedPercent = 100;
    panel.usage.weekUsedPercent = 0;
    panel.usage.fiveHourUsedPercent = 0;
  });
  assert.equal(bars[0].length, 1);
  assert.equal(bars[0][0].fill, "surface-3");
  assert.ok(Math.abs(bars[0][0].pct - 100) < 1e-9);
  assert.equal(bars[0][0].minW, 3);

  // 剩 100%（usedPercent 0）→ 只渲染未用盒（surface-inverse + minW 3），不渲染已用盒
  bars = await renderBars((panel) => {
    panel.quota.window.usedPercent = 0;
    panel.usage.weekUsedPercent = 0;
    panel.usage.fiveHourUsedPercent = 0;
  });
  assert.equal(bars[0].length, 1);
  assert.equal(bars[0][0].fill, "surface-inverse");
  assert.ok(Math.abs(bars[0][0].pct - 100) < 1e-9);
  assert.equal(bars[0][0].minW, 3);

  // 周期超过剩余 → 夹到 used 空间（50% 剩余 + 90% 周期 → 周期 50%，无轨道盒）；period 无数据 → 无 period 盒
  bars = await renderBars((panel) => {
    panel.quota.window.usedPercent = 50;
    panel.usage.weekUsedPercent = 90;
    panel.usage.fiveHourUsedPercent = null;
  });
  assert.equal(bars[1].length, 2);
  assert.equal(bars[1][1].fill, "status-warning");
  assert.ok(Math.abs(bars[1][1].pct - 50) < 1e-9, "周期超过剩余时夹到剩余宽度");
  assert.equal(bars[1][0].minW, 3);
  assert.equal(bars[1][1].minW, 3);
  assert.equal(bars[2].length, 2);
  assert.deepEqual(bars[2].map((box) => box.fill), ["surface-inverse", "surface-3"]);
  assert.deepEqual(bars[2].map((box) => box.minW), [3, 3]);
});

guiTest("GUI init：授权/重新授权一键拉起首选适配器，更多授权方式展开列表，粘贴 Cookie 仍可切换", async () => {
  const view = { dark: true, reducedMotion: false, Memo: (_k, _v, build) => build(), Handler: (fn) => fn };
  const detection = { browsers: [], adapters: ["cdp-own-profile", "manual-paste"], preferred: "cdp-own-profile" };
  const env = await setupGuiInit({
    rpc: (_rpcId, method) => {
      if (method === "status") return rpcOk(sampleGuiPanel());
      if (method === "detect") return rpcOk(detection);
      if (method === "loginStart") return rpcOk({ ok: true });
      if (method === "loginState") return rpcOk({ active: true, done: false, phase: "waiting-login" });
      return rpcOk({ ok: true });
    },
  });
  try {
    let node = env.registered.panels[0].render(view, { sessionId: "s" });
    const authBtn = uiButtons(node).find((button) => button.text === "授权");
    assert.ok(authBtn, "找不到授权按钮");
    authBtn.onPress();
    await env.harness.flush();
    const loginStarts = env.events.filter((e) => e[0] === "rpc" && e[2] === "loginStart").map((e) => e[3]);
    assert.deepEqual(loginStarts, [{ adapter: "cdp-own-profile" }], "一键授权应直接 startLogin(preferred)");
    assert.equal(env.events.some((e) => e[0] === "rpc" && e[2] === "detect"), true);

    node = env.registered.panels[0].render(view, { sessionId: "s" });
    const cancelBtn = uiButtons(node).find((button) => button.text === "取消");
    assert.ok(cancelBtn, "登录中应显示取消");
    cancelBtn.onPress();
    await env.harness.flush();

    node = env.registered.panels[0].render(view, { sessionId: "s" });
    const moreBtn = uiButtons(node).find((button) => button.text === "更多授权方式");
    assert.ok(moreBtn, "找不到更多授权方式");
    moreBtn.onPress();
    await env.harness.flush();
    node = env.registered.panels[0].render(view, { sessionId: "s" });
    const texts = uiButtons(node).map((b) => b.text).join("|");
    assert.match(texts, /启动浏览器登录（推荐）/);
    assert.match(texts, /粘贴 Cookie/);

    uiButtons(node).find((button) => button.text === "粘贴 Cookie").onPress();
    node = env.registered.panels[0].render(view, { sessionId: "s" });
    let field = null;
    walkUi(node, (uiNode) => {
      if (uiNode.__ui === "field") field = uiNode;
    });
    assert.ok(field, "粘贴 Cookie 应展开输入框");
  } finally {
    env.restore();
  }
});

guiTest("GUI init：已授权卡「重新授权」一键走 forget→detect→startLogin(preferred)，「更多授权方式」非破坏性展开列表", async () => {
  const view = { dark: true, reducedMotion: false, Memo: (_k, _v, build) => build(), Handler: (fn) => fn };
  const makePanel = () => {
    const panel = sampleGuiPanel();
    panel.auth = { state: "authorized", source: "browser-session", storage: "dpapi", recovery: { attemptedAt: null, ok: null } };
    return panel;
  };
  const detection = { browsers: [], adapters: ["cdp-own-profile", "manual-paste"], preferred: "cdp-own-profile" };
  const env = await setupGuiInit({
    rpc: (_rpcId, method) => {
      if (method === "status") return rpcOk(makePanel());
      if (method === "forget") return rpcOk({ ok: true });
      if (method === "detect") return rpcOk(detection);
      if (method === "loginStart") return rpcOk({ ok: true });
      if (method === "loginState") return rpcOk({ active: true, done: false, phase: "waiting-login" });
      return rpcOk({ ok: true });
    },
  });
  try {
    let node = env.registered.panels[0].render(view, { sessionId: "s" });
    const reauthBtn = uiButtons(node).find((button) => button.text === "重新授权");
    assert.ok(reauthBtn, "找不到重新授权按钮");
    reauthBtn.onPress();
    await env.harness.flush();
    const methods = env.events.filter((e) => e[0] === "rpc").map((e) => e[2]);
    const forgetAt = methods.indexOf("forget");
    const detectAt = methods.indexOf("detect");
    const startAt = methods.indexOf("loginStart");
    assert.ok(forgetAt >= 0 && detectAt > forgetAt && startAt > detectAt, "顺序应为 forget → detect → loginStart");
    assert.deepEqual(
      env.events.filter((e) => e[0] === "rpc" && e[2] === "loginStart").map((e) => e[3]),
      [{ adapter: "cdp-own-profile" }],
    );
  } finally {
    env.restore();
  }

  // 更多授权方式（已授权卡）：非破坏性 detect + 展开列表，不清凭证、不自动登录
  const env2 = await setupGuiInit({
    rpc: (_rpcId, method) => {
      if (method === "status") return rpcOk(makePanel());
      if (method === "detect") return rpcOk(detection);
      if (method === "loginStart") return rpcOk({ ok: true });
      if (method === "loginState") return rpcOk({ active: true, done: false, phase: "waiting-login" });
      return rpcOk({ ok: true });
    },
  });
  try {
    let node = env2.registered.panels[0].render(view, { sessionId: "s" });
    const moreBtn = uiButtons(node).find((button) => button.text === "更多授权方式");
    assert.ok(moreBtn, "找不到更多授权方式");
    await moreBtn.onPress();
    await env2.harness.flush();
    assert.equal(env2.events.some((e) => e[0] === "rpc" && e[2] === "forget"), false, "更多授权方式不得隐式退出登录");
    assert.equal(env2.events.some((e) => e[0] === "rpc" && e[2] === "detect"), true);
    assert.equal(env2.events.some((e) => e[0] === "rpc" && e[2] === "loginStart"), false);
    node = env2.registered.panels[0].render(view, { sessionId: "s" });
    let buttons = uiButtons(node);
    let texts = buttons.map((b) => b.text).join("|");
    assert.match(texts, /启动浏览器登录（推荐）/);
    assert.match(texts, /粘贴 Cookie/);
    // 已授权分支同样显示已授权文案（非破坏性）
    assert.match(uiStrings(node).join("\n"), /已授权 · browser-session/);
    // manual-paste 适配器 → 切到 Cookie 输入（已授权分支也渲染 Cookie 输入块）
    buttons.find((b) => b.text === "粘贴 Cookie").onPress();
    node = env2.registered.panels[0].render(view, { sessionId: "s" });
    let field = null;
    walkUi(node, (uiNode) => {
      if (uiNode.__ui === "field") field = uiNode;
    });
    assert.ok(field, "已授权分支选择粘贴 Cookie 后应显示输入框");
    // 再展开列表并点击 cdp 适配器 → startLogin(adapter)
    await uiButtons(node).find((button) => button.text === "更多授权方式").onPress();
    await env2.harness.flush();
    node = env2.registered.panels[0].render(view, { sessionId: "s" });
    buttons = uiButtons(node);
    const cdpAdapter = buttons.find((b) => b.text.startsWith("启动浏览器登录"));
    assert.ok(cdpAdapter, "找不到启动浏览器登录适配器");
    cdpAdapter.onPress();
    await env2.harness.flush();
    assert.deepEqual(
      env2.events.filter((e) => e[0] === "rpc" && e[2] === "loginStart").map((e) => e[3]),
      [{ adapter: "cdp-own-profile" }],
    );
    assert.equal(env2.events.some((e) => e[0] === "rpc" && e[2] === "forget"), false);
  } finally {
    env2.restore();
  }

  // 已授权卡「更多授权方式」detect 失败：showAdapters 保持 true，authError 在已授权分支可见
  const env3 = await setupGuiInit({
    rpc: (_rpcId, method) => {
      if (method === "status") return rpcOk(makePanel());
      if (method === "detect") return rpcErr({ message: "detect boom" });
      return rpcOk(defaultGuiOutput(method));
    },
  });
  try {
    let node = env3.registered.panels[0].render(view, { sessionId: "s" });
    await uiButtons(node).find((button) => button.text === "更多授权方式").onPress();
    await env3.harness.flush();
    node = env3.registered.panels[0].render(view, { sessionId: "s" });
    const text = uiStrings(node).join("\n");
    assert.match(text, /无法检测浏览器：detect boom/);
    assert.match(text, /未检测到可用浏览器，请使用粘贴 Cookie。/);
    assert.equal(env3.events.some((e) => e[0] === "rpc" && e[2] === "forget"), false);
    // 「退出登录」是唯一（显式）清凭证按钮：点击后才发 forget
    const logoutBtn = uiButtons(node).find((button) => button.text === "退出登录");
    assert.ok(logoutBtn, "找不到退出登录按钮");
    logoutBtn.onPress();
    await env3.harness.flush();
    assert.equal(env3.events.filter((e) => e[0] === "rpc" && e[2] === "forget").length, 1);
  } finally {
    env3.restore();
  }
});

guiTest("GUI init：dialog 关闭按钮调用 Dialog.Close 并强制刷新；onDismiss 也强制刷新", async () => {
  const env = await setupGuiInit();
  try {
    const view = { dark: true, reducedMotion: false, Memo: (_k, _v, build) => build(), Handler: (fn) => fn };
    const dialogNode = env.registered.dialogs[0].render(view, {});
    const close = uiButtons(dialogNode).find((button) => button.text === "关闭");
    assert.ok(close, "找不到关闭按钮");
    env.events.length = 0;
    close.onPress();
    await env.harness.flush();
    assert.deepEqual(env.events.filter((e) => e[0] === "DialogClose"), [["DialogClose"]]);
    const statusAfterClose = env.events.filter((e) => e[0] === "rpc" && e[2] === "status").map((e) => e[3]);
    assert.deepEqual(statusAfterClose, [{ force: true }]);
    env.events.length = 0;
    env.registered.dialogs[0].onDismiss();
    await env.harness.flush();
    assert.deepEqual(env.events.filter((e) => e[0] === "rpc" && e[2] === "status").map((e) => e[3]), [{ force: true }]);
  } finally {
    env.restore();
  }
});

guiTest("GUI init：Disposing 回调调用 store.dispose，取消后台循环任务并停止后续 RPC", async () => {
  const env = await setupGuiInit();
  try {
    assert.equal(env.harness.handles.length, 1);
    const before = env.events.filter((e) => e[0] === "rpc").length;
    for (const dispose of env.disposers) dispose("window-close");
    assert.ok(env.harness.handles.every((h) => h.cancelled));
    assert.equal(env.harness.cancelled.length, 1);
    env.registered.dialogs[0].onDismiss();
    await env.harness.flush();
    assert.equal(env.events.filter((e) => e[0] === "rpc").length, before);
  } finally {
    env.restore();
  }
});

// ───────────── GUI 静态卫生 / 清单 / 产物 ─────────────

guiTest("GUI 静态：gui/*.js 只 require @opencode/plugin / @opencode/ui / ./ 相对模块，无 node:/src/定时器全局", () => {
  const files = fs.readdirSync("gui").filter((name) => name.endsWith(".js"));
  assert.ok(files.length >= 4, "gui/*.js 缺失");
  for (const file of files) {
    const text = fs.readFileSync(path.join("gui", file), "utf8");
    assert.ok(!/\bimport\s+[\s\S]*?\bfrom\b/.test(text), `${file} 不应有 ESM import`);
    for (const match of text.matchAll(/require\(\s*["']([^"']+)["']\s*\)/g)) {
      const spec = match[1];
      assert.ok(
        spec === "@opencode/plugin" || spec === "@opencode/ui" || spec.startsWith("./"),
        `${file} 非法 require: ${spec}`,
      );
      assert.ok(!spec.startsWith("node:") && !spec.startsWith("src/") && !spec.startsWith("../"), `${file} 越界 require: ${spec}`);
    }
    assert.ok(!/\bnode:[a-z]/.test(text), `${file} 引用 node:*`);
    assert.ok(!/\b(setTimeout|setInterval|clearTimeout|clearInterval|process\.env|Buffer\.)\b/.test(text), `${file} 使用 Node/定时器全局`);
  }
});

guiTest("GUI 静态：无 TODO/FIXME，gui/*.js 均可按 CommonJS 正文解析（new Function）", () => {
  const files = fs.readdirSync("gui").filter((name) => name.endsWith(".js"));
  for (const file of files) {
    const text = fs.readFileSync(path.join("gui", file), "utf8");
    assert.ok(!/\b(TODO|FIXME|XXX)\b/.test(text), `${file} 留有 TODO/FIXME`);
    assert.doesNotThrow(() => new Function("require", "module", "exports", text), `${file} 不是合法 CJS`);
  }
});

guiTest("GUI 静态：format/store/dashboard 导出与返回方法均被其他 gui 模块引用（无明显死导出）", () => {
  const read = (file) => fs.readFileSync(path.join("gui", file), "utf8");
  const formatSrc = read("format.js");
  const exportBlock = /module\.exports = \{([\s\S]*?)\};/.exec(formatSrc)[1];
  const formatNames = exportBlock
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  assert.ok(formatNames.length >= 10);
  const formatConsumers = `${read("dashboard.js")}\n${read("store.js")}`;
  for (const name of formatNames) {
    assert.ok(new RegExp(`\\b${name}\\b`).test(formatConsumers), `format.${name} 未被引用`);
  }
  const storeSrc = read("store.js");
  const returned = /return \{\n([\s\S]*?)\n  \};/.exec(storeSrc)?.[1] ?? "";
  const storeKeys = returned
    .split("\n")
    .map((line) => line.trim().replace(/,$/, ""))
    .filter(Boolean)
    .map((line) => line.split(":")[0].trim());
  assert.ok(storeKeys.includes("dispose") && storeKeys.includes("state"));
  const storeConsumers = `${read("dashboard.js")}\n${read("init.js")}`;
  for (const key of storeKeys) {
    assert.ok(new RegExp(`store\\.${key}\\b`).test(storeConsumers), `store.${key} 未被引用`);
  }
  const dashboardExports = [.../module\.exports = \{([\s\S]*?)\};/.exec(read("dashboard.js"))[1].matchAll(/\b(\w+)\b/g)].map((m) => m[1]);
  const initSrc = read("init.js");
  for (const name of dashboardExports) assert.ok(new RegExp(`\\b${name}\\b`).test(initSrc), `dashboard.${name} 未被引用`);
  assert.ok(/\bcreateStore\b/.test(read("init.js")), "store.createStore 未被引用");
});

guiTest("GUI 清单：gui/plugin.toml 通过 plugin.schema.json 校验且 version 与 package.json 一致", () => {
  const schema = JSON.parse(fs.readFileSync("node_modules/@opencode/plugin/gui-experimental/plugin.schema.json", "utf8"));
  const toml = fs.readFileSync("gui/plugin.toml", "utf8");
  const fields = {};
  for (const rawLine of toml.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^([a-z_]+)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    const [, key, value] = match;
    if (value.startsWith("[")) fields[key] = [...value.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
    else if (value.startsWith('"')) fields[key] = JSON.parse(value);
    else fields[key] = value;
  }
  for (const key of Object.keys(fields)) {
    assert.ok(key in schema.properties, `plugin.toml 未知字段 ${key}（additionalProperties=false）`);
  }
  for (const key of schema.required) assert.ok(key in fields, `plugin.toml 缺必需字段 ${key}`);
  for (const key of ["id", "version", "contract", "entry", "app"]) {
    if (fields[key] !== undefined) {
      assert.match(fields[key], new RegExp(schema.properties[key].pattern), `${key} 不满足 schema pattern`);
    }
  }
  const capEnum = schema.properties.capabilities.items.enum;
  for (const capability of fields.capabilities || []) {
    assert.ok(capEnum.includes(capability), `capability 非法: ${capability}`);
  }
  assert.deepEqual(fields.capabilities, ["server-write"]);
  assert.equal(fields.id, "tokenplan");
  assert.equal(fields.contract, "1.20");
  const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
  assert.equal(fields.version, pkg.version);
  assert.ok(fs.existsSync(path.join("gui", fields.entry || "init.js")), "plugin.toml entry 文件不存在");
});

guiTest("GUI 清单：package.json 指向 Psychoscript 插件，无旧 Vite/Electron 依赖与清单", () => {
  const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
  assert.equal(pkg.version, "0.4.4");
  assert.equal(pkg.exports["./gui-experimental"]?.default, "./gui/plugin.toml");
  assert.ok(pkg.files.includes("gui"));
  assert.ok(!pkg.files.includes("dist/gui-experimental.cjs"));
  const allDeps = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies };
  for (const banned of ["electron", "vite", "vite-plugin-solid"]) {
    assert.ok(!(banned in allDeps), `残留依赖 ${banned}`);
  }
  assert.equal(pkg.devDependencies["@opencode/plugin"], "2.6.4");
  assert.equal(pkg.peerDependencies["@opencode/plugin"], ">=2.6.0 <3");
  for (const file of [
    "gui/plugin.toml",
    "gui/init.js",
    "gui/store.js",
    "gui/dashboard.js",
    "gui/format.js",
    "dist/server.js",
    "dist/tui.js",
  ]) {
    assert.ok(fs.existsSync(file), `${file} 缺失`);
  }
});

guiTest("GUI 产物：dist/gui-experimental.cjs 不存在，dist/tui.js 与 dist/server.js 含当前版本", () => {
  const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
  assert.ok(!fs.existsSync("dist/gui-experimental.cjs"), "旧 GUI 预构建产物仍在");
  for (const file of ["dist/tui.js", "dist/server.js"]) {
    const text = fs.readFileSync(file, "utf8");
    assert.ok(text.includes(`"${pkg.version}"`) || text.includes(`'${pkg.version}'`), `${file} 未注入版本 ${pkg.version}`);
  }
});
