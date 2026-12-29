# 安装指南（用户 / AI Agent 通用）

插件：`@te-river/opencode-alibabatokenplan`
适用：**OpenCode V2 TUI** 与 **OpenCode Desktop 2.6.0+**（Windows / macOS / Linux）
作用：TUI 侧栏 / `/tokenplan` 与 Desktop 侧栏 `Token Plan` 标签 / Settings 设置页 / 授权 dialog，显示百炼 Token Plan 的额度、近 7 天 / 近 5 小时消耗与模型折扣。

> 本文里的命令可以直接复制执行。AI Agent 请完整阅读「Agent 专用提示词」一节后再动手。

---

## 一、用户安装

### 1. 安装指定版本

```powershell
opencode plugin add "@te-river/opencode-alibabatokenplan@0.4.4"
```

> 如果提示 404 / tarball Not found，是 npm registry 还在同步，等 2–5 分钟重试。

### 2. 注册到正确位置（重要）

包有三个入口：`.`（server）、`./tui`（TUI）、`./gui-experimental`（Desktop GUI，指向 `gui/plugin.toml`）。
Desktop 与 TUI 读不同的配置文件，两个都写可以共存：

| 场景 | 文件 | 注册键 |
|---|---|---|
| Desktop 2.6.0+ | `~/.config/opencode/opencode.jsonc` | `plugins` |
| TUI | `~/.config/opencode/cli.json` | `plugins` |

```jsonc
// ~/.config/opencode/opencode.jsonc —— Desktop（server + GUI）
{
  "plugins": ["@te-river/opencode-alibabatokenplan@0.4.4"]
}
```

```jsonc
// ~/.config/opencode/cli.json —— TUI
{
  "plugins": ["@te-river/opencode-alibabatokenplan@0.4.4"]
}
```

`tui.json` 的 `plugin[]` 保持为空即可（V2 不以它作为插件注册点）。

> 0.3.8 起 Desktop GUI 是 OpenCode 2.6.0 的 Psychoscript 插件（`gui/plugin.toml` + `gui/init.js`，
> 零构建），旧的 `dist/gui-experimental.cjs` 预构建产物已移除；Desktop 需 2.6.0+。

> 0.2.x 及更早版本是 TUI-only，文档曾要求「不要写进 opencode.jsonc」。0.3.0 的根导出是真正的
> server 插件，`opencode.jsonc` 里的条目是 Desktop 的必要配置，不再是故障来源。

### 3. 完全重启并验证

Desktop：

1. 完全退出 Desktop（不是只关窗口）后重新打开；
2. 首次加载 GUI 时 Desktop 会请求批准 `server-write` capability（`gui/plugin.toml` 声明，RPC 需要），选择允许；
3. **Settings > Extensions** 里应出现 **Token Plan**（版本、授权状态、退出登录）；
4. 侧栏出现 **Token Plan** 标签，或命令面板搜索「打开 Token Plan」；命令面板「Token Plan 授权」或 `mod+shift+t` 弹出授权 dialog；用量条为满宽连续百分比，所有非 0 段（未用/周期/已用）至少 3pt 可见，=0 不渲染；
5. 首次使用在设置页按「授权」：自动拉起首选浏览器的登录窗；要换方式点「更多授权方式」选浏览器，或用「粘贴 Cookie」。
   授权失败会在卡片里显示原因（专用浏览器窗口被占用 / 启动失败 / 登录超时）。

TUI：

- `/plugins` → **TUI 段**有该插件；
- `/tokenplan` → 标题显示 `Token Plan 额度与优惠 · v0.4.4`；
- 侧栏出现额度条与模型折扣；首次使用在面板里按 `a` 授权。

首次授权后凭证用 DPAPI 加密保存在 `%LOCALAPPDATA%\alibabatokenplan\`，升级/重启不会丢失。

---

## 二、Agent 专用提示词（整段复制给 agent）

```text
你是负责在本机安装 OpenCode 插件 @te-river/opencode-alibabatokenplan 的 AI agent。
目标：让用户在 OpenCode V2 TUI 与 OpenCode Desktop 中看到额度与优惠面板，且不破坏其它插件配置。

环境
- 配置目录：~/.config/opencode/（Windows: %USERPROFILE%\.config\opencode\）
- 插件缓存：~/.cache/opencode/npm/@te-river/

硬规则（违反会导致插件不显示或被标 failed）
1. 0.3.0 起三个入口：. = server（Desktop）、./tui = TUI、./gui-experimental = Desktop GUI（0.3.8 起指向 gui/plugin.toml）；不要把入口互换。
2. Desktop 2.6.0+ 注册在 opencode.jsonc 的 plugins[]；TUI 注册在 cli.json 的 plugins[]。两个文件都写是正常配置，不是故障。
3. tui.json 的 plugin[] 不是 V2 注册点，保持为空。
4. 优先安装钉住版本（如 0.4.4），不要依赖 @latest（registry 元数据经常滞后）。
5. 安装后必须让用户完全退出对应宿主（Desktop / TUI）再重开；新会话不会重载插件。
6. Desktop 2.6.0 首次加载 GUI 会请求批准 server-write capability（gui/plugin.toml 声明，RPC 必需）；必须让用户允许，拒绝后面板/设置页/dialog 都不出现。
7. 不要删除 ~/.local/share/... 或 %LOCALAPPDATA%\alibabatokenplan\：凭证/本地用量历史/浏览器 profile 在里面。

步骤
1) 备份配置：
   cp ~/.config/opencode/cli.json ~/.config/opencode/cli.json.bak-$(date +%s)
   cp ~/.config/opencode/opencode.jsonc ~/.config/opencode/opencode.jsonc.bak-$(date +%s)
   （Windows 用 Copy-Item，时间戳用 Get-Date -Format yyyyMMdd-HHmmss）

2) 安装：
   opencode plugin add "@te-river/opencode-alibabatokenplan@0.4.4"
   若 404/tarball Not found：等待 2–5 分钟重试，不要改用本地目录长期运行。

3) 按宿主注册：
   - Desktop 2.6.0+：opencode.jsonc 的 plugins[] 含 "@te-river/opencode-alibabatokenplan@0.4.4"。
   - TUI：cli.json 的 plugins[] 含同一钉版；tui.json 的 plugin[] 为空。
   - 两个都写是允许的；不要按 0.2.x 的旧规则删除 opencode.jsonc 条目。

4) 验证安装：
   opencode plugin list        # 应出现 @te-river/opencode-alibabatokenplan@0.4.4
   检查缓存目录存在：~/.cache/opencode/npm/@te-river/opencode-alibabatokenplan@0.4.4/
   发布包应含 gui/plugin.toml、gui/init.js、dist/server.js、dist/tui.js（不再有 dist/gui-experimental.cjs）。

5) 让用户完全退出并重开对应宿主，然后检查：
   Desktop：
   - 首次加载批准 server-write capability；
   - Settings > Extensions > Token Plan：显示版本 v0.4.4 与授权状态；
   - 侧栏 Token Plan 标签 / 命令面板「打开 Token Plan」可用；命令「Token Plan 授权」（mod+shift+t）弹出授权 dialog；
   - 三条用量与模型折扣可见，授权按钮可点。
   TUI：
   - /plugins：TUI 段有该插件；
   - /tokenplan：标题含版本号 v0.4.4；
   - 侧栏：月额度条（未用白色实心、已用灰色虚、百分比按用量变色），近7天/近5h 消耗条（周期段黄/青）。

常见故障
- Desktop 看不到 Token Plan：opencode.jsonc 没写该包，或 Desktop 未完全重启；检查 Settings > Extensions。
- Desktop 日志提示忽略 GUI / 面板与设置页都不出现：Desktop < 2.6.0，或装的仍是 0.3.0–0.3.6（旧 CJS GUI）；升级 Desktop 2.6.0+ 与 0.3.8+。首次加载拒绝 server-write capability 也会导致 GUI 不加载，让用户在插件设置里重新允许。
- TUI 看不到插件：只写了 tui.json，移到 cli.json。
- Server 段红色 failed：确认装的是 0.3.0+（0.2.x 的根导出是 TUI，会被标 failed）。
- 界面还是旧版：宿主进程未真正退出，看版本号确认。
- 授权在升级后丢失：0.2.4+ 已把凭证迁到 %LOCALAPPDATA%\alibabatokenplan\，重新授权一次即可持久。
- 侧栏颜色全白：终端/主题不支持该色值，反馈给插件作者（不要自行改配色）。

限制
- 不要用 computeruse 驱动用户桌面；不要打印任何 cookie/token。
- 不要修改与本插件无关的插件配置。
```

---

## 三、更新 / 回退

```powershell
# 更新：显式安装新钉版（推荐）
opencode plugin add "@te-river/opencode-alibabatokenplan@<新版本>"
# 然后把 cli.json（TUI）与 opencode.jsonc（Desktop）里的版本号改成一致，完全重启宿主

# 回退：把两个配置里的版本改为已安装的旧版本，重启宿主
# 已安装版本列表：
Get-ChildItem "$env:USERPROFILE\.cache\opencode\npm\@te-river" -Directory
```

---

## 四、开发与发布（仓库维护者）

```powershell
npm install
npm run typecheck   # tsc --noEmit
npm test            # node scripts/test.mjs（183 条）
npm run build       # esbuild: dist/tui.js + dist/server.js + dist/core.mjs，校验 gui/plugin.toml + gui/init.js
npm run smoke       # TUI 加载形状 + gui 加载/注册/首帧渲染
```

发布前四项必须全绿。`gui/plugin.toml` 的 version 必须与 `package.json` 一致（构建时校验）。
发布后把 `cli.json`（TUI）与 `opencode.jsonc`（Desktop）钉到新版本，并完全重启宿主验证。

---

## 五、数据与隐私

- 凭证：Windows DPAPI 加密存于 `%LOCALAPPDATA%\alibabatokenplan\credential.json`，永不进入日志/UI/缓存。
- Desktop GUI 只拿额度/授权状态的 DTO，不接触 Cookie、凭证或浏览器路径；授权操作全部在 server 进程完成。
- 本地用量历史：`usage-history.json`（8 天、仅 at/usedPercent/remainingPercent）；近 7 天 / 近 5 小时消耗按「当前累计 − 窗口起点前最近累计样本」实时计算，掉授权/离线不丢基线。
- Token 合计：来自百炼官方控制台接口（`getModelMonitorDataWithOss`），不保存原始数据。
- 会话保持与静默保活：自有 profile 启用 `session.restore_on_startup` + `--restore-last-session`；登录成功后等待 6s 落盘；每 12h 用无头（失败退离屏）静默访问控制台刷新会话，过期恢复同样静默不弹窗；状态根新增 `keepalive.json`（仅 `{lastAttemptAt, lastOk}` 元数据，不含凭证，退出登录清理）。
