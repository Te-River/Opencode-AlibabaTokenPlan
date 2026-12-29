# Changelog

All notable changes to this project will be documented in this file.
格式参照 https://keepachangelog.com/zh-CN/1.1.0/

## [0.4.4] - 2026-12-29

### Added
- 自有 Edge/Chromium profile 会话保持：启动前把 `Default/Preferences` 的 `session.restore_on_startup` 设为 `1`，并加 `--restore-last-session`（与普通 Edge 一样随浏览器重启恢复含 `login_aliyunid_ticket` 的会话 Cookie）；写回原子且容忍缺失/损坏 Preferences
- 12h 静默保活：`runKeepalive`/`maybeKeepalive`/`keepaliveInfo`（`src/core/quota/credentials.ts`），server 启动 60s 首检 + 每 10min 检查；用无头（CDP 失败退离屏窗口）自有 profile 访问控制台刷新会话（≤18s 轮询、探针 ≤8s），成功替换 cred 并 `persist()`，失败保留原 cred 不动；元数据落盘 `keepalive.json`（`{lastAttemptAt, lastOk}`，不含凭证，`forgetCredential` 清理）
- 共享 `authBusy` 互斥锁（`isAuthBusy()`）：`login`/`recoverFromBrowser`/`runKeepalive` 串行，保活遇忙跳过，用户登录会 `cancelKeepalive()`

### Changed
- 登录成功后等待约 6s（`LOGIN_SETTLE_MS` / `LoginDeps.settleMs`）再关浏览器，让 SSO 重定向/会话 Cookie 落盘；settle 后重读 jar/UA，变化则再探针（成功用新 cred，失败保留先前 cred）
- `recoverFromBrowser` 改用静默启动（`--headless=new` 优先，失败退离屏 `--window-position=-32000,-32000`），过期自愈不再弹可见窗口；`login()` 仍为可见窗口
- 版本 0.4.4（`package.json` / `package-lock.json` / `gui/plugin.toml`）；测试 183 条

### Fixed
- 保活修正：`maybeKeepalive` 不再冻结时钟（18s 轮询窗口正常到期，不退化成 60s 超时）；`cancelKeepalive()` 推进 epoch 并返回收尾 Promise，`forgetCredential`/`submitManualCookie`/`login`/`recoverFromBrowser` 先取消并等待在跑保活（登出后旧保活不得回写 cred/persist 或复活授权，profile 可正常删除）；保活只对自有 profile 的 `browser-session` cookie 生效（manual/firefox/bl 跳过）
- `launchChromium`：`--headless=new` 早退回退离屏窗口（新 freePort），仅离屏/可见早退才报 `cdp-profile-busy`；启动参数不再带 PAGE_URL（`--restore-last-session` 恢复旧标签后不再每次多开控制台标签，无恢复标签时由 `createPageTarget` 打开）；登录 settle 后 UA 读取为 null 时保留旧 UA

## [0.4.3] - 2026-12-27

### Changed
- Desktop GUI 进度条非 0 段最小宽度 5pt → **3pt**（`BAR_MIN_WIDTH = 3`，`minW: 3`）：1.6% 剩余等极小段不再出现明显白块；仍对未用/周期/已用所有非 0 段生效，=0 不渲染；连续百分比宽度、颜色与 TUI 字符条规则不变
- 版本 0.4.3（`package.json` / `package-lock.json` / `gui/plugin.toml`）；测试 173 条

## [0.4.2] - 2026-12-27

### Fixed
- Desktop GUI 进度条改为**连续百分比宽度**（`fmt.barParts` / `fmt.periodBarParts`，4 位小数、非科学计数法、极小正宽不归零）：不再按 16 字符 `round(pct/100*16)` 取整，月额度剩 2.9% / 0.1% / 1 个点数时不再因取整变 0 而丢失未用段
- **所有非 0 段（未用/周期/已用）均带 `minW: 5`**（至少 5pt 可见，除非为 0）；`=0` 的段不渲染（剩余为 0 → 无未用段；used=0 → 无已用段）；周期段改连续宽度后同样至少 5pt（不再放大成一整格，也不因极小被舍成 0）

### Changed
- `gui/format.js` 移除 `usageBar`/`segmentedBar`/`barSegments` 三个 16 字符导出，改为 `barParts`/`periodBarParts`（仅 GUI 路径）；TUI 的 `src/tui/format.ts` 16 字符 `█/▒/░` 规则与测试保持不变
- 版本 0.4.2（`package.json` / `package-lock.json` / `gui/plugin.toml`）；测试 173 条

## [0.4.1] - 2026-12-27

### Fixed
- 近 7 天 / 近 5 小时周期消耗基线：`periodUsage` 改为「当前累计 − 窗口起点前最近累计样本」（整段历史里 `at <= 窗口起点` 取最近；仅当没有起点前样本才退化为窗口内最早样本）。掉授权/重启/离线跨过窗口起点后不再把窗口内首条当基线（修复 5h 卡片刚恢复授权时显示 `-0.0%` / `-3` 的问题）；无窗口内样本仍是 `samples=0` /「数据采集中」
- 7 天 / 5h「合计 xx Token」仍来自服务端遥测尾点，月合计为服务端日点求和推算（`usage-series.ts` 未改）；进度条渲染与 16 字符规则未改（保持 0.4.0 满宽 `ui.box` 分段条）

### Changed
- 版本 0.4.1（`package.json` / `package-lock.json` / `gui/plugin.toml`）；测试 173 条

## [0.4.0] - 2026-12-27

### Fixed
- Desktop 面板进度条改为满宽分段条（`ui.row({ w:"full", h:8 })` + 百分比宽度的 `ui.box`，未用 `surface-inverse` / 已用 `surface-3` / 周期段黄、青）；修复 16 字符 `ui.rich` 条只占卡片一小截的问题，`format.js` 16 字符规则与 TUI 不变
- 授权失败原因不再被吞：自有 profile 被占用（子进程提前退出）→「Token Plan 专用浏览器窗口正在运行 · 请先关闭它再重试」；启动失败 →「专用浏览器启动失败 · 请确认 Edge/Chrome 能正常打开后重试」；180s 未完成登录 → `login-timeout`「登录超时 · 未检测到登录成功，请重试」；多适配器保留最后原因
- 启动竞态与轮询容错：GUI `status` 遇 400/404（插件刚加载）短退避重试 0.5s/1.5s，耗尽才报「Server 未连接」；`loginState` 轮询容忍 400/404 与瞬时错误（连续 3 次才停并报错），不再误杀进行中的登录
- 会话过期自愈：CDP 就绪后主动导航控制台页（`Page.enable` + `Page.navigate`）并每 2s 轮询 Cookie（jar 变化才探针，单探针 ≤8s，总超时 20s→60s）；`CDP_READY_MS` 6s→12s
- 自愈冷却 30 分钟（原 6 小时仅内存）并落盘 `recovery.json`（`{attemptedAt, ok}`，跨插件重载/重启生效，成功/退出登录清理）

### Changed
- Desktop 授权改为「一键授权」：「授权」/「重新授权」先 `detect()`，首选适配器非 `manual-paste` 就直接拉起浏览器登录，否则展开适配器列表；新增「更多授权方式」次级入口（已授权卡也非破坏性展开列表，不清凭证），`粘贴 Cookie` 不变；dialog 复用同一面板
- 版本 0.4.0（`package.json` / `package-lock.json` / `gui/plugin.toml`）；测试 171 条；TUI 授权与展示未改动

## [0.3.9] - 2026-12-18

### Added
- Desktop 面板补齐 TUI `/tokenplan` 已有信息：新增「套餐」卡（套餐 `状态 · 规格`、剩余天数 / 到期时间、加购 `credits` + `已用 %` + `N 个在效`、Qwenwork `credits`；错误串透传，空字段省略），位于三张用量指标卡之前
- 模型折扣行新增 `现价 / 原价`（`现价 0.08x / 原价 0.2x`，与 TUI 同口径）；`src/shared/rpc.ts` 的 `QuotaOffer` 增加可选 `effective`/`regular` 字符串，server `toPanelData()` 从时窗模型的 `effective/regular` 匹配填充（缺匹配不填；新字段存在时不再重复显示 `原 X 折` 回退）
- 新增 GUI `credits()` 格式化（取整 + 千分位，与 TUI 一致）

### Fixed
- Desktop 面板数据源时间改为固定北京时间（UTC+8）：Psychoscript 宿主的本地时区 getter 返回 UTC，此前本地 18:14 会显示成 10:14；`clockText` 现与窗口倒计时同口径，不依赖宿主时区

### Changed
- 版本 0.3.9（`package.json` / `package-lock.json` / `gui/plugin.toml`）；测试 157 条
- 对齐 OpenCode Desktop **2.6.4**（`@opencode/plugin` devDependency → 2.6.4）：2.6.4 的 Psychoscript 规范仅增量（manifest contract 1.22：`entry`/`app` 支持 `.js/.jsx/.ts/.tsx`、capabilities 新增 `server-rpc`/`shaders`、新增 `ui.canvas`/`ui.chart`/`ui.progressBar` 等节点）；本插件仍 `contract = "1.20"` + `capabilities = ["server-write"]`（2.6.4 的 `Server.RpcAsync` 标注 `server-rpc` 且「Also satisfied by server-write」），Desktop 2.6.0–2.6.4 均可加载

## [0.3.8] - 2026-12-17

### Changed
- Desktop GUI 迁移到 OpenCode 2.6.0 的 Psychoscript 插件运行时：`./gui-experimental` 改为指向 `gui/plugin.toml`，由 `gui/init.js`（CommonJS，零构建）注册侧栏 `Token Plan` 面板、Settings 页 `tokenplan`、命令「打开 Token Plan」/「Token Plan 授权」（`mod+shift+t`）与授权 dialog
- GUI 通过 `Server.RpcAsync` 调 server RPC（id `alibabatokenplan.quota`，方法见 `src/shared/rpc.ts`）；`gui/plugin.toml` 声明 `capabilities = ["server-write"]`，Desktop 首次加载需用户批准
- 面板/设置页/dialog 功能保持不变：月额度、近 7 天 / 近 5 小时用量（`█`/`▒`/`░` 字符条与分档着色）、模型折扣（官方顺序、窗口倒计时、现价/原价折扣、来源链接）、授权状态与恢复提示、浏览器适配器登录 / 粘贴 Cookie / 退出登录
- 要求 OpenCode Desktop **2.6.0+**：`@opencode/plugin` 升到 `2.6.0`，peerDependencies 调整为 `>=2.6.0 <3`
- `scripts/build.mjs` 去掉 Vite 步骤，改为校验 `gui/plugin.toml` + `gui/init.js`（并与 `package.json` 版本一致）、`dist/tui.js`、`dist/server.js`；`scripts/smoke.mjs` 增加 GUI 加载/注册/首帧渲染冒烟

### Fixed
- RPC id 由 `@te-river/opencode-alibabatokenplan.quota` 改为不含 `/` 的 `alibabatokenplan.quota`（Desktop 2.6.0 的 `Server.RpcAsync` 按 `/api/rpc/{rpcId}/{method}` 单路径段取段，含 `/` 会报 `invalid rpcId or method segment`）；server 插件 id 仍为 `@te-river/opencode-alibabatokenplan`
- GUI 授权流程边界修正：凭证清除返回 `ok:false` 时不再误报「已退出登录」；优惠窗口倒计时精确到秒；`busy` 时空白 Cookie 不再覆盖 `authError`；`disposed` 后 `cancelLogin` 不再发 RPC

### Removed
- 移除旧 SolidJS/Vite GUI 源码与配置：`src/gui/**`、`vite.config.ts`、`dist/gui-experimental.cjs`
- 移除不再使用的 devDependencies：`electron`、`vite`、`vite-plugin-solid`

## [0.2.14] - 2026-11-19

### Added
- 服务端小时级用量：通过 `getModelMonitorDataWithOss` 拉取近 7 天 / 近 5 小时 Token 合计（月合计用计费月起点查询）
- 侧栏/面板显示三段用量：月额度、近 7 天消耗、近 5 小时消耗；周期消耗来自本地 credit 采样，Token 合计来自服务端
- 7 天/5 小时叠加段使用不同颜色（黄/青），本月已用段为灰色

### Changed
- 侧栏改为两行式指标（标题行 + 条/数值行），顺序：月额度 → 倒计时 → 模型优惠 → 近7天 → 近5h
- 百分比固定一位小数；周期消耗显示为负号（`-0.0%`）；Token 单位使用 `Token`

### Fixed
- 侧栏 `span` 取色属性（`fg`）与小数百分比识别，额度色不再回退为白色
- 面板行 label 超长时与 value 黏连

## [0.2.9] - 2026-11-19

### Added
- 侧栏与 `/tokenplan` 新增三条用量进度条：**月额度 → 近 7 天 → 近 5h**；周期用量以叠加段（`▓`）显示在月度条上，并标注 `+N.N%`
- 近 7 天 / 近 5h 用量使用**本地采样**（每次成功刷新落一条，保留 8 天；无历史时显示“数据采集中”）；服务端无对应时间序列接口（已实测：`usage` 仅月窗口，`subscription` 无 `codingPlanQuotaInfo`）
- 面板标题显示构建版本（`Token Plan 额度与优惠 · vX.Y.Z`），可据此判断 TUI 是否加载了新版本

### Changed
- 侧栏顺序固定为：月额度 → 优惠窗口倒计时 → 近 7 天 → 近 5h → 模型优惠（≤3）→ 加购
- 百分比固定一位小数（如 `82.6%`、`17.4%`）
- 额度进度条与百分比按用量分档着色：`<70%` 绿、`70–90%` 黄、`≥90%` 红；模型优惠保持灰色小字
- 面板优惠段显示窗口内全部模型，qwen 优先排在最前
- 侧栏模型优惠最多 3 行，qwen 优先，不足时用其他品牌补齐

## [0.2.4] - 2026-11-19

### Added
- 优惠与模型折扣改为**实时解析官方文档**（`help.aliyun.com/.../token-plan-personal-overview`）：模型、折扣、时段随官方页面变化，不再使用过期静态快照（当前实测 qwen3.8-max/flash 4 折、DeepSeek 4 款 5 折、qwen4-max-preview 叠加 0.8 折）
- 侧栏与面板额度用量增加终端长条进度条（`█/░`，固定 16 格，按实时百分比绘制）
- 登录/粘贴授权成功后显示凭证存储状态：`已加密保存` 或 `仅本次会话（重启后需重新授权）`

### Changed
- 页脚只显示剩余额度（`额度 月 剩 17%`），不再挤占优惠窗口文字
- 窗口内多档折扣并存时标题显示区间（如 `夜间折扣 0.8–5 折`），不再取第一条规则误标为单一档位

### Fixed
- **授权在 OpenCode 升级/重启后丢失**：凭证与自有浏览器 profile 迁移到 `%LOCALAPPDATA%\alibabatokenplan`（脱离宿主数据目录），旧路径自动一次性迁移且幂等；DPAPI 改用绝对路径调用 PowerShell，落盘失败不再静默降级
- 优惠面板不再展示过期静态模型价目表；无实时文档时不编造优惠行

## [0.2.3] - 2026-11-16

### Changed
- 面板“优惠窗口”段改为动态选取当前最相关窗口：qwen 模型优先、最多 3 行，移除全量静态价格表
- 不足 1 分钟的倒计时显示为秒（`47s`），不再出现 `0m`
- 侧栏无真实数据行时整块不渲染（删除“额度数据待刷新 / 额度 载入中”占位）

## [0.2.2] - 2026-11-16

### Fixed
- 额度数据解析：真实网关信封的 `DataV2.data.data` 下钻一层（`normalize_*`），修复“面板全 `-` 但数据源 browser-session”
- 面板“数据源”时间改为本地时区显示
- 优惠窗口长行加 `truncate`，不再溢出面板边界

## [0.2.1] - 2026-11-16

### Fixed
- V2 server 运行时用没有 `keymap` 的上下文调用 `setup` 时直接 no-op；此前抛 `TypeError` 导致插件被标 failed、TUI 侧栏与 `/tokenplan` 全部不可用
- 按官方文档，TUI-only 插件登记在 `cli.json` 的 `plugins[]`

## [0.2.0] - 2026-11-16

### Added

- OpenCode v2 TUI 插件入口（`Plugin.define({ id, setup })`，`@opencode/plugin` 2.0.16）
- `/tokenplan` 单面板双段：个人套餐额度（套餐状态/规格/剩余天数/到期/用量窗口百分比/加购积分/Qwenwork credits）+ 优惠窗口雷达（时段/倒计时/模型现价原价/文本模型价格/公告）
- `sidebar.content`（≤3 行摘要）、`home.footer.status` 与 `prompt.footer.status`（同款单行摘要）三个表面
- 外接浏览器授权：CDP 拉起插件自有 profile 的 Chromium 系浏览器（Edge/Chrome/Brave/Chromium/Vivaldi/Opera），Firefox 直读明文 `cookies.sqlite`，兜底「粘贴控制台 Cookie」
- 系统默认浏览器优先：Windows 注册表 UserChoice / macOS `defaults read` / Linux `xdg-settings`
- 额度查询每 60 秒一次；另有首帧立即刷新与会话结束 15s 去抖刷新
- `quota-cache.json` 缓存（`schemaVersion: 2`，字段白名单投影，无任何凭证字段）

### Removed

- server 插件入口与 web 面板（`dashboard.autoOpen`、本地端口、edge `--app` 窗口）
- `status.json` 落盘与 v1 工具、启动 toast

### Changed

- 从 0.1.x 迁移：必须从 `~/.config/opencode/cli.json` 的 `plugins[]` 删除本包，否则 CLI 加载器继续报 `Invalid V2 TUI plugin module`；`tui.json` 的 `plugin[]` 保留

### Security

- 凭证（Cookie/Bearer）永不进入日志、界面文字、toast 或缓存文件
- 凭证落盘使用 Windows DPAPI（当前用户）加密；系统加密不可用时仅留内存
- 只清理插件自己启动的浏览器进程与自有 profile 目录，绝不触碰用户日常浏览器
