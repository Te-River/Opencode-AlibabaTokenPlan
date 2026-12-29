// server 入口（包根 "."）：Desktop/CLI 的 server 运行时加载它，注册 quota RPC。
// TUI 入口在 ./tui，两个入口互不 import。

import { Plugin } from "@opencode/plugin";
import { cancelKeepalive, maybeKeepalive } from "../core/quota/credentials";
import { PLUGIN_ID } from "../shared/id";
import { QuotaRpc } from "../shared/rpc";
import { createQuotaHandlers, disposeQuotaServer } from "./rpc";

const KEEPALIVE_FIRST_MS = 60_000; // 启动后 60s 先查一次是否已到期
const KEEPALIVE_CHECK_MS = 10 * 60_000; // 之后每 10 分钟检查一次（maybeKeepalive 自己按 12h 节流）

export default Plugin.define({
  id: PLUGIN_ID,
  async setup(context) {
    const registration = await context.rpc.register(QuotaRpc, createQuotaHandlers());
    let checkTimer: ReturnType<typeof setInterval> | null = null;
    const firstTimer = setTimeout(() => {
      void maybeKeepalive().catch(() => {});
      checkTimer = setInterval(() => {
        void maybeKeepalive().catch(() => {});
      }, KEEPALIVE_CHECK_MS);
      checkTimer.unref?.();
    }, KEEPALIVE_FIRST_MS);
    firstTimer.unref?.();
    return async () => {
      clearTimeout(firstTimer);
      if (checkTimer) clearInterval(checkTimer);
      cancelKeepalive();
      disposeQuotaServer();
      await registration.dispose();
    };
  },
});
