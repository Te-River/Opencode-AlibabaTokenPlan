// Desktop GUI 入口（Psychoscript，零构建 CommonJS）：./gui-experimental → gui/plugin.toml → 本文件。
// 窗口侧没有 Node：只 require 宿主提供的 @opencode/plugin 与 @opencode/ui（dashboard 内）以及相对 ./ 模块。
// 注册侧栏面板、Settings 页、两个命令与授权 dialog，全部复用同一份 store。

const plugin = require("@opencode/plugin");
const { createStore } = require("./store");
const { buildDashboard, buildAuthorizeDialog } = require("./dashboard");

const PANEL_ID = "dashboard";
const SETTINGS_PAGE_ID = "tokenplan";
const DIALOG_ID = "authorize";
const PAGE_DESCRIPTION = "阿里云百炼 Token Plan：额度、近 7 天 / 近 5 小时消耗与模型折扣";

module.exports = plugin.defineWindow((ctx) => {
  const store = createStore(ctx);
  const Layout = ctx.GetService("Layout");
  const Sessions = ctx.GetService("Sessions");
  const Dialog = ctx.GetService("Dialog");
  const System = ctx.GetService("System");

  const dashboardEditor = ctx.CreateEditor();
  const dialogEditor = ctx.CreateEditor();

  ctx.AddPanel({
    id: PANEL_ID,
    title: "Token Plan",
    description: PAGE_DESCRIPTION,
    width: 340,
    first: true,
    mobile: { title: "Token Plan", order: 1, kind: "tab" },
    render: (view) =>
      view.Memo("tokenplan-dashboard", store.version(), () => buildDashboard(store, dashboardEditor, System, "panel")),
  });

  ctx.AddSettingsPage({
    id: SETTINGS_PAGE_ID,
    title: "Token Plan",
    description: PAGE_DESCRIPTION,
    entries: [
      { id: "quota", title: "额度与消耗", description: "月额度、近 7 天、近 5 小时" },
      { id: "discounts", title: "模型折扣", description: "按官方页面顺序的折扣窗口" },
      { id: "auth", title: "授权状态", description: "授权 / 重新授权 / 退出登录" },
    ],
    render: (view) =>
      view.Memo("tokenplan-settings", store.version(), () => buildDashboard(store, dashboardEditor, System, "settings")),
  });

  ctx.AddCommand({
    id: "open",
    title: "打开 Token Plan",
    group: "Token Plan",
    suggested: true,
    run: () => {
      const session = Sessions.Routed();
      if (session) Layout.OpenPanel(PANEL_ID, { sessionId: session.id });
      else Layout.OpenSettings(SETTINGS_PAGE_ID);
    },
  });

  // 快捷授权：命令面板 / mod+shift+t 直接弹出授权窗口，复用面板同一份 store 与授权组件。
  ctx.AddCommand({
    id: "authorize",
    title: "Token Plan 授权",
    description: "打开 Token Plan 面板并授权",
    group: "Token Plan",
    bind: "mod+shift+t",
    suggested: true,
    run: () => Dialog.Open(DIALOG_ID),
  });

  ctx.AddDialog({
    id: DIALOG_ID,
    title: "Token Plan 授权",
    size: "normal",
    onDismiss: () => { void store.refresh(true); },
    render: (view) =>
      view.Memo("tokenplan-authorize", store.version(), () =>
        buildAuthorizeDialog(store, dialogEditor, () => {
          Dialog.Close();
          void store.refresh(true);
        }),
      ),
  });

  ctx.Disposing.Connect(() => store.dispose());
});
