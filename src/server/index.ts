// server 入口（包根 "."）：Desktop/CLI 的 server 运行时加载它，注册 quota RPC。
// TUI 入口在 ./tui，两个入口互不 import。

import { Plugin } from "@opencode/plugin";
import { PLUGIN_ID } from "../shared/id";
import { QuotaRpc } from "../shared/rpc";
import { createQuotaHandlers, disposeQuotaServer } from "./rpc";

export default Plugin.define({
  id: PLUGIN_ID,
  async setup(context) {
    const registration = await context.rpc.register(QuotaRpc, createQuotaHandlers());
    return async () => {
      disposeQuotaServer();
      await registration.dispose();
    };
  },
});
