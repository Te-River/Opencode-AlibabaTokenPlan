# AGENTS.md

面向在本仓库工作的 AI agent。只写「不看就会踩坑」的事实；通用规范不重复。

## 仓库 / 产物

- 包：`@te-river/opencode-alibabatokenplan`，一个包三个宿主入口：
  - `"."` → `dist/server.js`（server 部分，注册 `QuotaRpc`）
  - `"./tui"` → `dist/tui.js`（TUI 部分，`{ id, setup }`）
  - `"./gui-experimental"` → `dist/gui-experimental.cjs`（Desktop GUI，预构建 CJS）
- `dist/**` 受 git 跟踪。改源码后必须重新构建再提交，不要手改产物。
- `dist/core.mjs` 仅测试用，不在 exports。

## 构建（顺序不能反）

```powershell
npm run build   # 删除 dist → Babel(solid JSX @opentui) → esbuild(tui/server/core) → vite build(GUI CJS)
```

- `scripts/build.mjs` 先 `rmSync("dist")`，再 esbuild，最后 `vite build({ build: { emptyOutDir: false } })`。GUI 的 `emptyOutDir` 必须为 false，否则会清掉 TUI/server 产物。
- `vite.config.ts` 缺失时构建直接失败（GUI 预设 `@opencode/plugin/gui/vite`，entry `src/gui/index.tsx`，out `dist/gui-experimental.cjs`）。
- `@opencode/plugin` 必须与目标 Desktop 版本一致（当前 **2.4.5**，Desktop 2.4.5）。`package.json.overrides` 用于压平 `@opentui/*` 冲突，**不要删**，否则 `npm install` ERESOLVE。
- Electron 仅类型/peer 用途，安装可 `ELECTRON_SKIP_BINARY_DOWNLOAD=1`。Node `>=22.5.0`。

## 测试

```powershell
npm run typecheck              # tsc --noEmit
npm run build                  # 必须先 build：test 读 dist/core.mjs
node scripts/test.mjs          # 95 条，自定义 runner + node:test assert，零网络/零宿主
node scripts/smoke.mjs         # TUI 加载形状：default = { id, setup }
npm run publish:check          # build + test + smoke + npm pack --dry-run
```

- 测试通过 `ATP_STATE_DIR` / `ATP_STATE_ROOT` + 假 home 隔离；不要让它落真实 `%LOCALAPPDATA%`。
- 单跑某条：`node --test --test-name-pattern="<子串>" scripts/test.mjs`（已验证可按名称过滤）。
- `scripts/smoke.mjs` 通过 stub 裸 import 真跑 `dist/tui.js`，不要用「文件里有字符串」代替。

## 三宿主注册（最容易错）

| 宿主 | 配置位置 | 说明 |
|---|---|---|
| TUI | `~/.config/opencode/cli.json` `plugins[]` | 只认 `./tui` 子路径；`tui.json` 的 `plugin[]` 不是 V2 注册点 |
| Desktop | `~/.config/opencode/opencode.jsonc` `plugins[]` | Desktop 只读 `opencode.jsonc`；从 active server plugin 加载 `./gui-experimental` |
| server/RPC | 与 Desktop 同一 `opencode.jsonc` 条目 | 包名注册即可，RPC 自动可用 |

- 不要把 TUI-only 的旧配置写进 `opencode.jsonc`；也不要只写 `tui.json`。
- 安装/更新后必须**完全退出**对应宿主再重启：TUI 进程、Desktop 应用。
- 验证：TUI `/plugins` 的 TUI 段有插件；Desktop `Settings > Extensions > Plugins` 有 `Token Plan`；面板标题带 `v<version>`。
- `opencode plugin add` 会向 `opencode.jsonc` 写条目（Desktop 需要）；若同时维护 TUI，确保 `cli.json` 仍有钉版，避免重复/未安装的 `@latest`。

## 版本 / 发布

- npm `latest` 经常滞后或卡在 staged；优先安装**钉住版本**（`@x.y.z`），发布后等 2–5 分钟再 `plugin add`。
- 发布：`npm run publish:check` → `npm publish` → `opencode plugin add "@te-river/opencode-alibabatokenplan@<ver>"` → 清 `opencode.jsonc` 重复条目（保留一处）→ 重启验证 → `git push origin main`。
- 面板标题的版本号是构建期注入（`__ATP_VERSION__`），可用来判断宿主是否真的加载了新版本。

## GUI 插件约束

- 窗口进程**没有 Node/Electron/fs**：`src/gui/**` 禁止 `node:*`、`electron`、`src/core/**` 运行时 import（只允许 `import type`）。
- 数据只经 `ctx.client.rpc(QuotaRpc)`（`src/shared/rpc.ts`）；凭证/浏览器/DPAPI 只在 server 侧。
- RPC 输出 schema 必须是宽容的 `{ type: "object" }`（宿主 `nE` 校验，过严会报 `rpc.invalid_output`）；输入保持严格。
- GUI bundle 只允许宿主提供的模块：`solid-js`、`solid-js/web`、`@opencode/plugin/gui`。产物必须单文件 CJS，`node --check` 通过。
- 本地开发可用 `vite build --watch`（Desktop 会热重载 GUI，但 server 入口不重启）。

## 凭证与状态（禁止误删）

- 状态根：`%LOCALAPPDATA%\alibabatokenplan\`（Linux/macOS `~/.config/alibabatokenplan/`）：
  - `credential.json`（DPAPI 密文）、`usage-history.json`（8 天本地采样）、`browsers/<id>/profile`（插件自有登录态）
- 凭证只允许存在于 `src/core/quota/credentials.ts`；不得进入日志、toast、缓存、RPC DTO、错误串。
- 不要删除/清空该目录，否则用户需要重新授权；测试不得读写真实目录。

## 关键模块

- `src/core/**`：纯 Node 数据层（额度、折扣文档解析、token 序列、本地历史、凭证/浏览器）。
- `src/server/**`：server 插件 + 7 个 RPC handler + 30s 缓存/聚合。
- `src/shared/rpc.ts`：server↔GUI 唯一契约（方法/入参/出参/events）。
- `src/tui/**`：TUI 表面（侧栏/页脚/`/tokenplan`）。
- `src/gui/**`：Desktop 表面（Panel/Command/SettingsPage），格式与 TUI 独立实现但字符规则一致（`█` 未用 / `▒` 周期 / `░` 已用，`Token` 全称，一位小数，周期负号）。

## 文档

- 用户/Agent 安装：`INSTALL.md`；Agent 精简提示：`AGENT_INSTALL.md`；变更记录：`CHANGELOG.md`。
- 改注册方式或构建链时同步这三份文档，避免再次出现「TUI-only」旧说明。
