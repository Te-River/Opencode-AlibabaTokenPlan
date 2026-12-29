# AGENTS.md

面向在本仓库工作的 AI agent。只写「不看就会踩坑」的事实；通用规范不重复。

## 仓库 / 产物

- 包：`@te-river/opencode-alibabatokenplan`，一个包三个宿主入口：
  - `"."` → `dist/server.js`（server 部分，注册 `QuotaRpc`）
  - `"./tui"` → `dist/tui.js`（TUI 部分，`{ id, setup }`）
  - `"./gui-experimental"` → `gui/plugin.toml`（Desktop 2.6.0 Psychoscript GUI，零构建；`gui/init.js` + `gui/*.js`）
- `dist/**` 受 git 跟踪。改源码后必须重新构建再提交，不要手改产物；`gui/**` 是直接交付的源码（无构建步骤）。
- `dist/core.mjs` 仅测试用，不在 exports。

## 构建（顺序不能反）

```powershell
npm run build   # 删除 dist → Babel(solid JSX @opentui) → esbuild(tui/server/core) → 校验 gui/plugin.toml + gui/init.js
```

- `scripts/build.mjs` 先 `rmSync("dist")`，再 esbuild 产出 `dist/{tui,server}.js` 与 `dist/core.mjs`，最后校验 `dist/tui.js`、`dist/server.js`、`gui/plugin.toml`、`gui/init.js` 存在且 `gui/plugin.toml` 的 `version` 与 `package.json` 一致。
- Desktop GUI 不再经过 Vite：旧的 `src/gui/**`、`vite.config.ts`、`dist/gui-experimental.cjs` 已删除。
- `@opencode/plugin` 必须与目标 Desktop 版本一致（当前 **2.6.4**，Desktop 2.6.4；peer `>=2.6.0 <3`）。`package.json.overrides` 用于压平 `@opentui/*` 冲突，**不要删**，否则 `npm install` ERESOLVE。
- Desktop 2.6.4 的 Psychoscript 规范只做增量（manifest contract 1.22：`entry`/`app` 支持 `.js|.jsx|.ts|.tsx`；capabilities 新增 `server-rpc`、`shaders`；新增 ui.canvas/chart/progressBar 等节点与服务）。本插件仍用 `contract = "1.20"` + `capabilities = ["server-write"]`（2.6.4 的 `Server.RpcAsync` 标注 `server-rpc`，但「Also satisfied by server-write」），Desktop 2.6.0–2.6.4 均可加载。
- Node `>=22.5.0`。`electron` / `vite` / `vite-plugin-solid` 已不在 devDependencies。

## 测试

```powershell
npm run typecheck              # tsc --noEmit
npm run build                  # 必须先 build：test 读 dist/core.mjs
node scripts/test.mjs          # 183 条，自定义 runner + node:test assert，零网络/零宿主
node scripts/smoke.mjs         # TUI 加载形状 + gui/plugin.toml 字段 + gui/init.js stub 加载/注册/首帧渲染
npm run publish:check          # build + test + smoke + npm pack --dry-run
```

- 测试通过 `ATP_STATE_DIR` / `ATP_STATE_ROOT` + 假 home 隔离；不要让它落真实 `%LOCALAPPDATA%`。
- 单跑某条：`node --test --test-name-pattern="<子串>" scripts/test.mjs`（已验证可按名称过滤）。
- `scripts/smoke.mjs` 通过 stub 裸 import 真跑 `dist/tui.js`，并以 stub 的 `@opencode/plugin` / `@opencode/ui` / `task` 真跑 `gui/init.js`，不要用「文件里有字符串」代替。

## 三宿主注册（最容易错）

| 宿主 | 配置位置 | 说明 |
|---|---|---|
| TUI | `~/.config/opencode/cli.json` `plugins[]` | 只认 `./tui` 子路径；`tui.json` 的 `plugin[]` 不是 V2 注册点 |
| Desktop 2.6.0+ | `~/.config/opencode/opencode.jsonc` `plugins[]` | Desktop 只读 `opencode.jsonc`；从 active server plugin 加载 `./gui-experimental`（→ `gui/plugin.toml`） |
| server/RPC | 与 Desktop 同一 `opencode.jsonc` 条目 | 包名注册即可，RPC 自动可用 |

- 不要把 TUI-only 的旧配置写进 `opencode.jsonc`；也不要只写 `tui.json`。
- 安装/更新后必须**完全退出**对应宿主再重启：TUI 进程、Desktop 应用。
- 验证：TUI `/plugins` 的 TUI 段有插件；Desktop `Settings > Extensions > Plugins` 有 `Token Plan`；面板标题带 `v<version>`。
- Desktop 2.6.0 首次加载 Psychoscript GUI 时会请求批准 `server-write` capability（`gui/plugin.toml` 声明，RPC 必需）；拒绝后 GUI 不加载、server 打 warning，server 与 TUI 仍正常。
- `opencode plugin add` 会向 `opencode.jsonc` 写条目（Desktop 需要）；若同时维护 TUI，确保 `cli.json` 仍有钉版，避免重复/未安装的 `@latest`。

## 版本 / 发布

- npm `latest` 经常滞后或卡在 staged；优先安装**钉住版本**（`@x.y.z`），发布后等 2–5 分钟再 `plugin add`。
- 版本号有两处必须同步：`package.json` 与 `gui/plugin.toml`（后者构建时校验）；TUI/server 的面板版本号仍是构建期注入（`__ATP_VERSION__`）。
- 发布：`npm run publish:check` → `npm publish` → `opencode plugin add "@te-river/opencode-alibabatokenplan@<ver>"` → 清 `opencode.jsonc` 重复条目（保留一处）→ 重启验证 → `git push origin main`。
- 面板标题的版本号是构建期注入（`__ATP_VERSION__`），可用来判断宿主是否真的加载了新版本。

## GUI 插件约束

- Desktop 2.6.0 GUI 是 Psychoscript 插件（零构建 CommonJS）：`gui/plugin.toml`（id `tokenplan`、contract `1.20`、`capabilities = ["server-write"]`）+ `gui/init.js`（`plugin.defineWindow(...)` + `ctx.Add*`）+ 辅助 `gui/*.js`。
- 窗口进程**没有 Node/fs**：`gui/*.js` 只允许 `require("@opencode/plugin")`、`require("@opencode/ui")` 与相对 `./` 模块；禁止 `node:*`、`src/core/**` 运行时 import、第三方包。`gui/*.js` 是 `package.json` `"type": "module"` 包里的 CommonJS（宿主自行求值，不要用 Node `import` 当加载器）。
- 数据只经 `Server.RpcAsync("alibabatokenplan.quota", method, input)`（RPC id 取 `src/shared/rpc.ts` 的 `QuotaRpc.id`，不含 `/`：Desktop 2.6.0 按 `/api/rpc/{rpcId}/{method}` 单路径段取段，含 `/` 会报 `invalid rpcId or method segment`；方法与 DTO 同见 `src/shared/rpc.ts`；成功体在 `res.json.output`，非 2xx 看 `res.json.message`/`data.message`）；凭证/浏览器/DPAPI 只在 server 侧。
- 渲染回调同步：`render(view, props) => UiNode`；自己的状态用 `ctx.CreateSignal()`（改值后 `.Fire()`，把 `.Version()` 放进 `view.Memo(key, version, build)` 的 version）；颜色用语义 token（`text-weak`、`status-warning`、`surface-1`…），必要时 `ui.hex("#RRGGBB")`。
- 没有 Node 定时器：轮询用全局 `task`（`task.spawn` + `task.wait`），随 `ctx.Disposing` 取消；被 `Add*` 注册的贡献在插件卸载时自动撤回。
- RPC 输出 schema 必须是宽容的 `{ type: "object" }`（宿主 `nE` 校验，过严会报 `rpc.invalid_output`）；输入保持严格。
- 进度条（GUI）：`dashboard.js` 的 `barNode` 用 `fmt.barParts` / `fmt.periodBarParts` 返回的**连续百分比**（不按 16 字符格取整）生成满宽 `ui.row({ w:"full", h:8, radius:4, clip:4, gap:0 })` + `ui.box({ w:"<pct>%", fill, minW:3 })`（4 位小数，非科学计数法，极小正宽不归零）；**所有非 0 段（未用/周期/已用）均 `minW: 3`**，`=0` 的段不渲染；未用 `surface-inverse` / 已用 `surface-3` / 周期 `status-warning` 或 `ui.hex("#56B6C2")`；不要用 `ui.rich` 字符条或 `ui.progressBar`（1.22-only，contract 1.20）。TUI 仍是 16 字符 `█/▒/░` 规则（`src/tui/format.ts` 不动）。
- 授权：`store.quickAuth()` / `reauthorize()` 先 `detect()`，`preferred` 非 `manual-paste` 就直接 `startLogin(preferred)`，否则展开适配器列表；「更多授权方式」保留旧列表入口（已授权卡非破坏性展开，**不得调 `forget()`**，只有「退出登录」/`reauthorize()` 清凭证）；`detect` 失败也展开列表让用户看到 `authError`。
- 容错：GUI `refresh` 对 `status` 的 400/404（插件加载竞态）退避重试 0.5s/1.5s；`loginState` 轮询容忍 400/404 与连续 2 次瞬时错误（第 3 次才停）。
- 授权/自愈：`launchChromium` 子进程提前退出 = profile 被专用浏览器窗口占用 → 抛 `cdp-profile-busy`；`login()` 透传「窗口正在运行 / 启动失败 / 登录超时(login-timeout)」文案；所有自有 profile 启动前 `ensureSessionRestore` 写 `Default/Preferences` 的 `session.restore_on_startup = 1`，参数带 `--restore-last-session`（会话 Cookie 随浏览器重启恢复）；登录探针成功后等 6s（`LOGIN_SETTLE_MS`/`LoginDeps.settleMs`）重读 jar/UA，变了再探针（失败保留旧 cred）再关浏览器；`login`/`recoverFromBrowser`/`runKeepalive` 共享 `authBusy` 互斥（`isAuthBusy()`），`login` 会 `cancelKeepalive()`；`recoverFromBrowser` 用 `{ quiet: true }`（`--headless=new` 优先，CDP 起不来退离屏 `--window-position=-32000,-32000 --window-size=900,700`，不弹窗）导航控制台页 + 2s 轮询（单探针 ≤8s、总超时 60s），失败冷却 30 分钟落盘 `recovery.json`（`forgetCredential` 清）。
- 静默保活（`runKeepalive` / `maybeKeepalive` / `keepaliveInfo`，`src/server/index.ts` 调度：启动 60s 首检 + 每 10min 检查）：距上次 `lastAttemptAt` ≥12h（`KEEPALIVE_INTERVAL_MS`）且已授权且不忙时，静默启动自有 profile 访问控制台（≤18s 轮询，jar 变化探针 ≤8s），成功替换 cred 并 `persist()`（清自愈冷却）记 `lastOk:true`，失败保留原 cred 记 `lastOk:false`；`keepalive.json` 与 `recovery.json` 独立；插件 dispose 清定时器并 `cancelKeepalive()`。
- 本地调试 GUI：改 `gui/*.js` 后重启 Desktop（或整包热重载）；`node scripts/smoke.mjs` 覆盖 GUI 加载/注册/首帧渲染。

## 凭证与状态（禁止误删）

- 状态根：`%LOCALAPPDATA%\alibabatokenplan\`（Linux/macOS `~/.config/alibabatokenplan/`）：
  - `credential.json`（DPAPI 密文）、`usage-history.json`（8 天本地采样）、`recovery.json`（自愈节流元数据 `{attemptedAt, ok}`，不含凭证）、`keepalive.json`（静默保活元数据 `{lastAttemptAt, lastOk}`，不含凭证）、`browsers/<id>/profile`（插件自有登录态，`Default/Preferences` 开启 session restore）
- 凭证只允许存在于 `src/core/quota/credentials.ts`；不得进入日志、toast、缓存、RPC DTO、错误串。
- 不要删除/清空该目录，否则用户需要重新授权；测试不得读写真实目录。

## 关键模块

- `src/core/**`：纯 Node 数据层（额度、折扣文档解析、token 序列、本地历史、凭证/浏览器）。
- `src/core/usage-history.ts`：本地累计采样（保留 8 天 / 最多 2000 条，schema v1：at/usedPercent/remainingPercent）。`periodUsage` 基线 = 历史里 `at <= windowStart` 的最近一条（无起点前样本才退化为窗口内最早样本），delta = 当前累计 − 基线（≥0）；掉授权/离线跨过窗口起点不得把基线重置成窗口内首条；无窗口内样本 → `samples=0`/null（「数据采集中」）。7 天 / 5h「合计 xx Token」来自服务端遥测（`usage-series.ts` 尾点），月合计为服务端日点求和。
- `src/server/**`：server 插件 + 7 个 RPC handler + 30s 缓存/聚合 + 静默保活调度（`maybeKeepalive` 每 10min 检查一次，12h 节流；dispose 时清定时器/cancelKeepalive）。
- `src/shared/rpc.ts`：server↔GUI 唯一契约（方法/入参/出参/events）。
- `src/tui/**`：TUI 表面（侧栏/页脚/`/tokenplan`）。
- `gui/**`：Desktop 表面（Psychoscript：Panel/Command/SettingsPage/Dialog）；面板含套餐卡（套餐/剩余/到期/加购/Qwenwork）、月额度/近 7 天/近 5 小时三卡（满宽连续百分比进度条，所有非 0 段（未用/周期/已用）均 `minW: 3`，=0 不渲染）、模型折扣（官方顺序、窗口倒计时、现价/原价、来源链接）与授权（一键授权 + 更多授权方式）；数据源时间与窗口倒计时固定北京时间 UTC+8（不依赖宿主时区）。`gui/format.js` 的百分比/点数/Token 文案与 TUI 一致（`Token` 全称，一位小数，周期负号），进度条用连续分段（不按字符取整）；TUI 的 16 字符 `█` 未用 / `▒` 周期 / `░` 已用 规则只在 `src/tui/format.ts`。

## 文档

- 用户/Agent 安装：`INSTALL.md`；Agent 精简提示：`AGENT_INSTALL.md`；变更记录：`CHANGELOG.md`。
- 改注册方式或构建链时同步这三份文档，避免再次出现「TUI-only」旧说明。
