/** @jsxImportSource solid-js */
// GUI 入口：./gui-experimental 的 default export。宿主按 server 插件 id 调用 setup，
// 窗口里注册 Panel（侧栏 tab）、Command（命令面板）与 SettingsPage（Settings > Extensions 兜底入口）。
// 这里只 import @opencode/plugin/gui 与 solid-js；数据一律走 QuotaRpc（serve 端由 A 实现）。

import { Command, Panel, Plugin, SettingsPage } from "@opencode/plugin/gui";
import { AuthorizationPanel, Dashboard } from "./dashboard";
import { createQuotaStore } from "./store";

const PANEL_ID = "dashboard";
const SETTINGS_PAGE_ID = "tokenplan";

export default Plugin.define({
  setup(ctx) {
    const store = createQuotaStore(ctx);

    const disposePanel = ctx.add(Panel, {
      id: PANEL_ID,
      region: "side",
      width: 340,
      mobile: { title: "Token Plan", order: 1, kind: "tab" },
      list: () => [{ id: PANEL_ID, title: "Token Plan", pinned: true }],
      render: () => <Dashboard ctx={ctx} store={store} mode="panel" />,
    });

    const disposeSettings = ctx.add(SettingsPage, {
      id: SETTINGS_PAGE_ID,
      title: "Token Plan",
      entries: [
        { id: "quota", title: "额度与消耗", description: "月额度、近 7 天、近 5 小时" },
        { id: "discounts", title: "模型折扣", description: "按官方页面顺序的折扣窗口" },
        { id: "auth", title: "授权状态", description: "授权 / 重新授权 / 退出登录" },
      ],
      render: () => (
        <ctx.ui.SettingsLayout
          title="Token Plan"
          description="阿里云百炼 Token Plan：额度、近 7 天 / 近 5 小时消耗与模型折扣"
        >
          <Dashboard ctx={ctx} store={store} mode="settings" />
        </ctx.ui.SettingsLayout>
      ),
    });

    const disposeCommand = ctx.add(Command, {
      id: "open",
      title: "打开 Token Plan",
      group: "Token Plan",
      suggested: true,
      run: () => {
        const session = ctx.sessions.current();
        if (session) ctx.layout.open(`${ctx.id}:${PANEL_ID}`, session);
        else ctx.layout.settings(SETTINGS_PAGE_ID);
      },
    });

    // 快捷授权：命令面板 / mod+shift+t 直接弹出授权窗口，复用面板同一份 store 与授权组件。
    const disposeAuthorize = ctx.add(Command, {
      id: "authorize",
      title: "Token Plan 授权",
      description: "打开 Token Plan 面板并授权",
      group: "Token Plan",
      bind: "mod+shift+t",
      suggested: true,
      run: () => {
        ctx.dialogs.open((dialog) => (
          <ctx.ui.Dialog
            title="Token Plan 授权"
            description="授权状态、重新授权与粘贴 Cookie"
            size="normal"
            closable={true}
            footer={
              <ctx.ui.Button
                variant="neutral"
                onClick={() => {
                  dialog.close();
                  void store.refresh(true);
                }}
              >
                关闭
              </ctx.ui.Button>
            }
          >
            <AuthorizationPanel store={store} heading={false} />
          </ctx.ui.Dialog>
        ));
      },
    });

    return () => {
      disposeAuthorize();
      disposeCommand();
      disposeSettings();
      disposePanel();
      store.dispose();
    };
  },
});
