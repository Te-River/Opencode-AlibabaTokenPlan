// Dashboard：Desktop 面板、Settings 页与授权 dialog 共用。数据全部来自 store 的 DTO；
// 这里只做展示与交互编排，不接触 core / Node。颜色用语义 token（深浅主题通用），仅 5 小时周期用固定青色。

const ui = require("@opencode/ui");
const fmt = require("./format");

const CYAN = ui.hex("#56B6C2");
const WARNING = "status-warning";
const DANGER = "status-danger";
/** 进度条配色：未用=进度条填充（surface-inverse）、已用=轨道（surface-3）、周期=periodColor。 */
const BAR_UNUSED = "surface-inverse";
const BAR_USED = "surface-3";
/** 进度条每段最小宽度（逻辑点）：所有非 0 段（未用/周期/已用）至少 3pt 可见，=0 的段不渲染。 */
const BAR_MIN_WIDTH = 3;

/** 共享样式对象冻结后由宿主解码一次（同 UiLayoutProps 约定）。 */
const CARD = Object.freeze({
  pad: 12,
  gap: 8,
  fill: "surface-1",
  border: "border-weak",
  radius: 10,
});
const SECTION = Object.freeze({ gap: 8, minW: 0 });
const MUTED = Object.freeze({ size: 11, color: "text-weaker" });
const ROOT = Object.freeze({ gap: 12, w: "full", maxW: 1100, minW: 0 });

const ADAPTER_LABEL = Object.freeze({
  "cdp-own-profile": "启动浏览器登录",
  "firefox-sqlite": "读取 Firefox 会话",
  "manual-paste": "粘贴 Cookie",
  bl: "百炼旁路（bl）",
});
const PHASE_LABEL = Object.freeze({
  launching: "正在启动浏览器…",
  "waiting-login": "等待浏览器内登录…",
  verifying: "正在校验凭证…",
  closing: "正在关闭浏览器…",
});

const MAX_OFFERS = 8;
/** 既无活动名又无时段的折扣落进同一个空 key 桶；组头没有任何可显示信息时才用它兜底。 */
const OTHERS_LABEL = "其他优惠";

function storageText(storage) {
  if (storage === "dpapi") return "凭证已加密保存";
  if (storage === "session") return "仅本次会话";
  return "凭证未保存";
}

/** 自动恢复失败：ok=true/null/缺失均不显示。 */
function recoveryFailed(auth) {
  const recovery = auth && auth.recovery;
  return Boolean(recovery) && recovery.ok === false && recovery.attemptedAt !== null && recovery.attemptedAt !== undefined;
}

/** 百分比宽度：4 位小数（toFixed 永不输出科学计数法）；极小正值至少写 0.0001% 而不是 0%。 */
function barWidth(percent) {
  const text = percent.toFixed(4);
  return text === "0.0000" && percent > 0 ? "0.0001" : text;
}

/**
 * 满宽分段进度条：连续百分比宽度的 ui.box（不依赖宿主布局宽度，也不按 16 字符格取整）。
 * 未用 → surface-inverse、周期 → periodColor、其余已用 → surface-3；所有非 0 段都带 minW 3（零宽段已由 parts 跳过）。
 */
function barNode(parts, periodColor) {
  const boxes = parts.map((part) => {
    const fill = part.kind === "unused" ? BAR_UNUSED : part.kind === "period" ? periodColor || BAR_UNUSED : BAR_USED;
    return ui.box({ w: `${barWidth(part.percent)}%`, h: 8, fill, minW: BAR_MIN_WIDTH });
  });
  return ui.row({ w: "full", h: 8, radius: 4, clip: 4, gap: 0, minW: 0 }, boxes);
}

function emptyCard(title, message) {
  return ui.col(CARD, { grow: 1, minW: 240 }, [
    ui.text(title, { size: 13, weight: "semibold", color: "text-strong" }),
    message ? ui.text(message, { size: 12, color: "text-weak" }) : null,
  ]);
}

function metricCard(opts) {
  const valueProps = {
    size: opts.mutedValue ? 13 : 16,
    weight: opts.mutedValue ? "regular" : "semibold",
    opacity: opts.mutedValue ? 0.6 : 1,
    noWrap: true,
    // 未指定颜色时不带 color 键，避免宿主对显式 undefined 属性告警。
    ...(opts.valueColor ? { color: opts.valueColor } : {}),
  };
  const children = [
    ui.row({ align: "center", justify: "between", gap: 8 }, [
      ui.text(opts.label, { size: 13, color: "text-weak" }),
      ui.text(opts.value, valueProps),
    ]),
  ];
  if (opts.bar) children.push(barNode(opts.bar.parts, opts.bar.periodColor));
  for (const row of opts.infoRows || []) {
    if (!row.left && !row.right) continue;
    children.push(
      ui.row({ align: "center", justify: "between", gap: 8, minW: 0 }, [
        row.left
          ? ui.text(row.left, { size: 12, color: "text-weak", noWrap: true, truncate: true, grow: 1, shrink: true, minW: 0 })
          : null,
        row.right
          ? ui.text(row.right, { size: 12, mono: true, noWrap: true, color: row.rightColor || "text-weak" })
          : null,
      ]),
    );
  }
  return ui.col(CARD, { grow: 1, minW: 240 }, children);
}

/** 套餐 / 剩余 / 到期 / 加购 / Qwenwork 行（对齐 TUI quotaRows；空字段不渲染）。 */
function planRows(quota) {
  const rows = [];
  const plan = quota.plan;
  if (plan) {
    const status = plan.status !== null && plan.status !== undefined ? plan.status : "—";
    rows.push({ label: "套餐", value: [status, plan.specCode || ""].filter(Boolean).join(" · ") });
    if (plan.remainingDays !== null && plan.remainingDays !== undefined) {
      rows.push({ label: "剩余", value: `${plan.remainingDays} 天${plan.endTime ? ` · 到期 ${plan.endTime}` : ""}` });
    } else if (plan.endTime) {
      rows.push({ label: "到期", value: plan.endTime });
    }
  }
  const addon = quota.addon;
  if (addon) {
    rows.push({
      label: "加购",
      value: "error" in addon
        ? addon.error
        : [
            `${fmt.credits(addon.remainingCredits)} / ${fmt.credits(addon.totalCredits)} credits`,
            addon.usedPercent === null || addon.usedPercent === undefined ? "" : `已用 ${fmt.percent(addon.usedPercent)}`,
            addon.activeCount === null || addon.activeCount === undefined ? "" : `${addon.activeCount} 个在效`,
          ]
            .filter(Boolean)
            .join(" · "),
    });
  }
  const qwenwork = quota.qwenwork;
  if (qwenwork) {
    rows.push({
      label: "Qwenwork",
      value: "error" in qwenwork ? qwenwork.error : `${fmt.credits(qwenwork.credits)} credits`,
    });
  }
  return rows;
}

/** 套餐信息卡（放在三张指标卡之前）：仅当配额成功且至少有一行时渲染。 */
function planCard(data) {
  if (!data || !data.quota || !data.quota.ok) return null;
  const rows = planRows(data.quota);
  if (rows.length === 0) return null;
  return ui.col(
    CARD,
    rows.map((row) =>
      ui.row({ align: "start", justify: "between", gap: 8, minW: 0 }, [
        ui.text(row.label, { size: 12, color: "text-weak", noWrap: true }),
        ui.text(row.value, {
          size: 12,
          color: "text-base",
          grow: 1,
          shrink: true,
          minW: 0,
          wrap: true,
          textAlign: "end",
        }),
      ]),
    ),
  );
}

function usageCards(store) {
  const data = store.state.data;
  if (!data) return emptyCard("加载中…");
  const quota = data.quota || {};
  if (!quota.ok) {
    const unauthorized = (quota.error && quota.error.kind === "unauthorized") || quota.source === null;
    return emptyCard(unauthorized ? "未授权" : "暂无数据", quota.error && quota.error.message);
  }
  const w = quota.window;
  if (!w) return emptyCard("暂无额度数据", quota.plan && quota.plan.status ? `套餐 ${quota.plan.status}` : undefined);

  const usage = data.usage || {};
  const credits = data.credits && typeof data.credits === "object" ? data.credits : null;
  const monthTotal = fmt.tokenTotal(usage.monthTokens);
  const weekday = usage.weekUsedPercent;
  const fiveHour = usage.fiveHourUsedPercent;
  // 周期无样本（缺字段 / null / NaN）时只画未用 + 已用，数值写「数据采集中」。
  const weekdayMissing = weekday === undefined || !Number.isFinite(weekday);
  const fiveHourMissing = fiveHour === undefined || !Number.isFinite(fiveHour);

  const now = Date.now();
  const monthReset = w.resetTime
    ? `重置 ${w.resetTime.slice(0, 16)}`
    : w.resetAtMs !== null && w.resetAtMs !== undefined
      ? `重置 ${fmt.shortDuration(Math.max(0, w.resetAtMs - now))} 后`
      : "";
  const creditsText = credits ? fmt.creditsPair(credits.remaining, credits.total) : "";
  // 服务端绝对值（exact）直接显示；退回档位估算时带 `≈`。
  const creditsValue = creditsText ? (credits && credits.exact === false ? `≈${creditsText}` : creditsText) : undefined;
  const weekTokens = fmt.tokenTotal(usage.weekTokens);
  const fiveHourTokens = fmt.tokenTotal(usage.fiveHourTokens);
  const weekConsumed = fmt.consumedCredits(data.weekConsumedCredits);
  const fiveHourConsumed = fmt.consumedCredits(data.fiveHourConsumedCredits);
  const monthColor = fmt.severityColor(w.usedPercent);

  return ui.row({ gap: 12, wrap: true, align: "stretch" }, [
    metricCard({
      label: "月额度",
      value: fmt.percent(fmt.remainingOf(w.usedPercent)),
      ...(monthColor ? { valueColor: monthColor } : {}),
      bar: { parts: fmt.barParts(w.usedPercent) },
      infoRows: [
        { left: monthReset || undefined, right: creditsValue },
        { left: monthTotal ? `合计 ${monthTotal}` : undefined },
      ],
    }),
    metricCard({
      label: "近 7 天",
      value: weekdayMissing ? "数据采集中" : fmt.consumedPercent(weekday),
      ...(weekdayMissing ? {} : { valueColor: WARNING }),
      mutedValue: weekdayMissing,
      bar: { parts: fmt.periodBarParts(w.usedPercent, weekday), periodColor: WARNING },
      infoRows: [
        { left: weekTokens ? `合计 ${weekTokens}` : undefined, right: weekConsumed || undefined, rightColor: WARNING },
      ],
    }),
    metricCard({
      label: "近 5 小时",
      value: fiveHourMissing ? "数据采集中" : fmt.consumedPercent(fiveHour),
      ...(fiveHourMissing ? {} : { valueColor: CYAN }),
      mutedValue: fiveHourMissing,
      bar: { parts: fmt.periodBarParts(w.usedPercent, fiveHour), periodColor: CYAN },
      infoRows: [
        { left: fiveHourTokens ? `合计 ${fiveHourTokens}` : undefined, right: fiveHourConsumed || undefined, rightColor: CYAN },
      ],
    }),
  ]);
}

/** 同活动 + 同时段 + 同折扣归一组；组序 = server 数组首次出现顺序，绝不按折扣重排。 */
function groupOffers(offers) {
  const groups = new Map();
  for (const offer of offers) {
    const window = offer.window;
    const key = `${offer.label || ""}\u0000${window && window.start ? window.start : ""}\u0000${
      window && window.end ? window.end : ""
    }\u0000${offer.factor === undefined ? "" : offer.factor}`;
    let group = groups.get(key);
    if (!group) {
      group = { key, label: offer.label || "", window, note: offer.note, links: [], offers: [] };
      groups.set(key, group);
    }
    group.offers.push(offer);
    for (const link of offer.links || []) if (!group.links.includes(link)) group.links.push(link);
    if (group.window === undefined || group.window === null) group.window = window;
    if (group.note === undefined || group.note === null) group.note = offer.note;
  }
  return Array.from(groups.values());
}

/** 组头：折扣名 · 时段 · 倒计时；无任何可显示信息时兜底「其他优惠」。 */
function headParts(group, nowMs) {
  const parts = [];
  if (group.label) parts.push(group.label);
  if (group.window && (group.window.start || group.window.end)) {
    parts.push(`${group.window.start || ""}–${group.window.end || ""}`);
    const countdown = fmt.windowCountdown(group.window, nowMs);
    if (countdown) parts.push(countdown);
  }
  return parts.length > 0 ? parts : [OTHERS_LABEL];
}

/** 组底来源：优先 note（core 侧 note 自带「官方文档 · …」），无 note 但有链接时落回「官方文档」。 */
function groupSource(group) {
  if (group.note !== undefined && group.note !== null) return group.note;
  return group.links[0] ? "官方文档" : undefined;
}

function discountSection(store, system) {
  const offers = (store.state.data && store.state.data.offers) || [];
  const visible = offers.slice(0, MAX_OFFERS);
  const hidden = Math.max(0, offers.length - MAX_OFFERS);
  const groups = groupOffers(visible);
  const nowMs = Date.now();
  const children = [
    ui.row({ align: "center", justify: "between", gap: 8 }, [
      ui.text("模型折扣", { size: 13, weight: "semibold", color: "text-strong" }),
      ui.text("官方顺序", MUTED),
    ]),
  ];
  if (visible.length === 0) {
    children.push(ui.text("暂无折扣窗口数据", MUTED));
  } else {
    const groupNodes = groups.map((group) => {
      const source = groupSource(group);
      const link = group.links[0];
      const offerRows = group.offers.map((offer) => {
        const rowChildren = [
          ui.text(offer.model, {
            mono: true,
            size: 13,
            color: "text-base",
            grow: 1,
            shrink: true,
            minW: 0,
            noWrap: true,
            truncate: true,
          }),
        ];
        if (offer.factor !== undefined) rowChildren.push(ui.pill({ text: fmt.discountFolds(offer.factor) }));
        const prices = [
          offer.effective ? `现价 ${offer.effective}` : "",
          offer.regular ? `原价 ${offer.regular}` : "",
        ]
          .filter(Boolean)
          .join(" / ");
        if (prices) {
          rowChildren.push(ui.text(prices, { size: 11, color: "text-weaker", noWrap: true }));
        } else if (offer.baseFactor !== undefined && offer.baseFactor !== offer.factor) {
          // 旧 DTO（无 effective/regular）回退到折数写法；新字段存在时不重复显示原价。
          rowChildren.push(ui.text(`原 ${fmt.discountFolds(offer.baseFactor)}`, { size: 11, color: "text-weaker", noWrap: true }));
        }
        return ui.row({ align: "center", gap: 8, minW: 0 }, rowChildren);
      });
      const groupChildren = [
        ui.text(headParts(group, nowMs).join(" · "), { size: 11, color: "text-weaker", noWrap: true, truncate: true }),
        ui.col({ gap: 4, mt: 2, minW: 0 }, offerRows),
      ];
      if (source) {
        if (link) {
          groupChildren.push(
            ui.rich([{ text: source, color: "text-weaker", underline: true, size: 11, href: link }], {
              size: 11,
              noWrap: true,
              truncate: true,
              mt: 2,
              onLink: (event) => {
                if (event && event.href) system.OpenExternal(event.href);
              },
            }),
          );
        } else {
          groupChildren.push(ui.text(source, { size: 11, color: "text-weaker", noWrap: true, truncate: true, mt: 2 }));
        }
      }
      return ui.col({ gap: 2, grow: 1, minW: 280, shrink: true }, groupChildren);
    });
    children.push(ui.row({ gap: 10, wrap: true, align: "start" }, groupNodes));
    if (hidden > 0) children.push(ui.text(`还有 ${hidden} 项`, MUTED));
  }
  return ui.col(SECTION, children);
}

function readCookieAndSubmit(store, editor) {
  const value = editor.Text();
  editor.SetText("");
  void store.submitCookie(value);
}

/** 适配器列表块（未授权与已授权分支共用）：manual-paste 切到 Cookie 输入，其余直接 startLogin。 */
function adapterListBlock(store, state, busy) {
  const adapters = (state.detection && state.detection.adapters) || [];
  const preferred = state.detection && state.detection.preferred;
  const children = [ui.text("选择授权方式：", MUTED)];
  if (adapters.length > 0) {
    children.push(
      ui.row(
        { gap: 6, wrap: true, align: "center" },
        adapters.map((adapter) =>
          ui.button({
            text: `${ADAPTER_LABEL[adapter] || adapter}${preferred === adapter ? "（推荐）" : ""}`,
            variant: "outline",
            size: "small",
            disabled: busy,
            onPress: () => {
              if (adapter === "manual-paste") {
                store.setView({ showAdapters: false, showCookie: true });
              } else {
                store.setView({ showAdapters: false });
                void store.startLogin(adapter);
              }
            },
          }),
        ),
      ),
    );
  } else {
    children.push(ui.text("未检测到可用浏览器，请使用粘贴 Cookie。", MUTED));
  }
  return ui.col({ gap: 6, mt: 4 }, children);
}

/** 粘贴 Cookie 输入块（两个分支共用；showCookie 为 true 时渲染）。 */
function cookieBlock(store, editor, busy) {
  return ui.col({ gap: 6, mt: 4 }, [
    ui.field({
      key: "cookie-field",
      editor,
      placeholder: "粘贴控制台 Cookie（不回显）",
      secure: true,
      disabled: busy,
      onSubmit: () => { readCookieAndSubmit(store, editor); },
    }),
    ui.row({ gap: 6 }, [
      ui.button({
        text: "提交 Cookie",
        variant: "outline",
        size: "small",
        disabled: busy,
        onPress: () => { readCookieAndSubmit(store, editor); },
      }),
    ]),
  ]);
}

function authErrorBlock(state) {
  return state.authError ? ui.text(state.authError, { size: 12, color: DANGER, mt: 4 }) : null;
}

function authorizationPanel(store, editor, heading) {
  const state = store.state;
  const auth = state.data && state.data.auth;
  const login = state.login;
  const authorized = Boolean(auth) && auth.state === "authorized";
  const busy = state.busy;
  const children = [];
  if (heading) children.push(ui.text("授权", { size: 13, weight: "semibold", color: "text-strong" }));

  if (login) {
    const phase = PHASE_LABEL[login.phase || "waiting-login"] || PHASE_LABEL["waiting-login"];
    children.push(
      ui.row(CARD, { align: "center", justify: "between", gap: 8 }, [
        ui.col({ gap: 2, minW: 0, grow: 1 }, [
          ui.text(phase, { size: 12, color: "text-base" }),
          login.secondsLeft !== undefined ? ui.text(`约 ${login.secondsLeft}s 后超时`, MUTED) : null,
        ]),
        ui.button({ text: "取消", variant: "outline", size: "small", onPress: () => { void store.cancelLogin(); } }),
      ]),
    );
  } else if (authorized) {
    const cardChildren = [
      ui.text(`已授权 · ${auth.source || "—"} · ${storageText(auth.storage)}`, {
        size: 12,
        color: "text-weak",
        noWrap: true,
        truncate: true,
      }),
    ];
    if (recoveryFailed(auth)) cardChildren.push(ui.text("自动恢复失败 · 请重新授权", { size: 11, color: WARNING }));
    cardChildren.push(
      ui.row({ gap: 8, wrap: true, align: "center", mt: 4 }, [
        ui.button({
          text: busy ? "处理中…" : "重新授权",
          variant: "primary",
          size: "small",
          disabled: busy,
          onPress: () => { void store.reauthorize(); },
        }),
        ui.button({
          text: "更多授权方式",
          variant: "ghost",
          size: "small",
          disabled: busy,
          onPress: async () => {
            // 非破坏性：不清凭证，只探测并展开适配器列表（换方式成功才覆盖新凭证）。
            store.setView({ showAdapters: true, showCookie: false, authError: null });
            await store.detect();
          },
        }),
        ui.button({
          text: "退出登录",
          variant: "outline",
          size: "small",
          disabled: busy,
          onPress: () => { void store.forget(); },
        }),
      ]),
    );
    if (state.showAdapters) cardChildren.push(adapterListBlock(store, state, busy));
    if (state.showCookie) cardChildren.push(cookieBlock(store, editor, busy));
    if (state.authError) cardChildren.push(authErrorBlock(state));
    children.push(ui.col(CARD, cardChildren));
  } else {
    const cardChildren = [
      ui.text(auth && auth.state === "expired" ? "授权已过期" : "未授权", { size: 13, weight: "semibold", color: "text-strong" }),
      ui.text("授权后读取百炼 Token Plan 额度与折扣；凭证只保存在本机，不回显。", { size: 12, color: "text-weak" }),
    ];
    if (recoveryFailed(auth)) cardChildren.push(ui.text("自动恢复失败 · 请重新授权", { size: 11, color: WARNING }));
    cardChildren.push(
      ui.row({ gap: 8, wrap: true, align: "center", mt: 4 }, [
        ui.button({
          text: busy ? "授权中…" : "授权",
          variant: "primary",
          size: "small",
          disabled: busy,
          onPress: () => { void store.quickAuth(); },
        }),
        ui.button({
          text: "更多授权方式",
          variant: "ghost",
          size: "small",
          disabled: busy,
          onPress: () => {
            store.setView({ showAdapters: true, showCookie: false, authError: null });
            void store.detect();
          },
        }),
        ui.button({
          text: "粘贴 Cookie",
          variant: "outline",
          size: "small",
          onPress: () => { store.setView({ showCookie: !state.showCookie }); },
        }),
      ]),
    );

    if (state.showAdapters) cardChildren.push(adapterListBlock(store, state, busy));
    if (state.showCookie) cardChildren.push(cookieBlock(store, editor, busy));
    if (state.authError) cardChildren.push(authErrorBlock(state));
    children.push(ui.col(CARD, cardChildren));
  }

  return ui.col(SECTION, children);
}

function header(store, mode) {
  const state = store.state;
  const data = state.data;
  const source = data
    ? data.auth && data.auth.source !== null && data.auth.source !== undefined
      ? data.auth.source
      : data.quota && data.quota.source !== null && data.quota.source !== undefined
        ? data.quota.source
        : "—"
    : "—";
  const version = data && data.version ? data.version : "—";
  const fetched = data ? fmt.clockText(data.fetchedAt) : "—";
  const cached = Boolean(data && data.fromCache === true);
  const refreshing = state.refreshing;
  return ui.row({ align: "start", justify: "between", gap: 12, minW: 0 }, [
    ui.col({ gap: 2, minW: 0, grow: 1, shrink: true }, [
      mode === "panel" ? ui.text("Token Plan", { size: 18, weight: "semibold", color: "text-strong" }) : null,
      ui.text(`v${version} · 数据源 ${source} · ${fetched}${cached ? " · 缓存" : ""}`, {
        size: 12,
        color: "text-weak",
        noWrap: true,
        truncate: true,
      }),
    ]),
    ui.button({
      text: refreshing ? "刷新中…" : "刷新",
      variant: "outline",
      size: "small",
      loading: refreshing,
      disabled: refreshing,
      onPress: () => { void store.refresh(true); },
    }),
  ]);
}

function buildDashboard(store, editor, system, mode) {
  const state = store.state;
  const children = [header(store, mode)];
  const notices = ((state.data && state.data.notices) || []).filter((notice) => notice && notice.text).slice(0, 2);
  if (notices.length > 0) {
    children.push(
      ui.col(
        { gap: 2, minW: 0 },
        notices.map((notice) => ui.text(notice.text, { size: 12, color: "text-weak", noWrap: true, truncate: true })),
      ),
    );
  }
  if (state.error) {
    children.push(
      ui.row(CARD, { align: "center", justify: "between", gap: 8, border: "status-danger" }, [
        ui.text(`Server 未连接：${state.error}`, {
          size: 12,
          color: DANGER,
          grow: 1,
          shrink: true,
          minW: 0,
          noWrap: true,
          truncate: true,
        }),
        ui.button({ text: "重试", variant: "outline", size: "small", onPress: () => { void store.refresh(true); } }),
      ]),
    );
  }
  const plan = planCard(state.data);
  if (plan) children.push(plan);
  children.push(usageCards(store));
  children.push(discountSection(store, system));
  if (state.data) children.push(authorizationPanel(store, editor, true));
  if (mode === "panel") {
    return ui.col(ROOT, { pad: 16, h: "full", scrollY: true }, children);
  }
  return ui.col(ROOT, children);
}

function buildAuthorizeDialog(store, editor, onClose) {
  return ui.col({ gap: 12, pad: 16 }, [
    ui.text("授权状态、重新授权与粘贴 Cookie", { size: 12, color: "text-weak" }),
    authorizationPanel(store, editor, false),
    ui.row({ justify: "end", gap: 8 }, [
      ui.button({ text: "关闭", variant: "neutral", onPress: () => { onClose(); } }),
    ]),
  ]);
}

module.exports = { buildDashboard, buildAuthorizeDialog };
