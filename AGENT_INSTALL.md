# 给 AI Agent 的安装提示词

把这个文件直接交给 agent，或复制下面「提示词正文」整段。

---

## 提示词正文（复制给 agent）

你是负责在本机安装 OpenCode 插件 `@te-river/opencode-alibabatokenplan` 的 AI agent。目标是让用户在
OpenCode **V2 TUI** 与 **OpenCode Desktop 2.6.0+** 里看到额度与优惠面板，并且不破坏其它插件配置。

### 环境前提

- Windows；OpenCode 2.x（TUI）与/或 OpenCode Desktop 2.6.0+
- 配置目录：`C:\Users\<用户>\.config\opencode\`
- 插件缓存：`C:\Users\<用户>\.cache\opencode\npm\@te-river\`

### 包入口（0.3.8 起）

| 入口 | 产物 | 用途 |
|---|---|---|
| `.` | `dist/server.js` | Desktop 的 server 插件（额度 / 授权 RPC） |
| `./tui` | `dist/tui.js` | TUI（侧栏 / `/tokenplan`） |
| `./gui-experimental` | `gui/plugin.toml`（+ `gui/init.js`、`gui/*.js`） | Desktop 2.6.0 GUI，**Psychoscript 插件，零构建 CommonJS**；窗口运行时不加载 Node |

`./gui-experimental` 必须指向发布包里的 `gui/plugin.toml`（仓库内 `gui/` 直接交付，无构建步骤）；
旧的 `dist/gui-experimental.cjs` 已移除。`plugin.toml` 声明 `capabilities = ["server-write"]`，
Desktop 2.6.0 首次加载时会请求用户批准。

### 硬规则（违反会导致插件不显示或被标 failed）

1. **Desktop 注册在 `opencode.jsonc` 的 `plugins[]`；TUI 注册在 `cli.json` 的 `plugins[]`**。两个文件都写是正常配置，不是故障。
2. 三个入口不要互换：Desktop 依赖 `.`（server）与 `./gui-experimental`（GUI，`gui/plugin.toml`），TUI 依赖 `./tui`。
3. `tui.json` 的 `plugin[]` **不是 V2 的注册点**，不要依赖它（留空即可）。
4. 优先安装**钉住版本**（如 `@0.4.4`）而不是 `@latest`：registry 的 `latest` 元数据经常滞后。
5. 安装后必须让用户**完全退出对应宿主再重开**；Desktop 只关窗口不算退出，TUI 只开新会话不会重载。
6. Desktop 2.6.0 首次加载 GUI 会请求批准 `server-write` capability（`gui/plugin.toml` 声明，RPC 必需）；让用户选择允许，拒绝后面板/设置页/dialog 不出现。
7. 不要删除或迁移 `%LOCALAPPDATA%\alibabatokenplan\`（凭证、本地用量历史、浏览器 profile 都在这里）。

### 安装步骤

1. 备份配置：
   ```powershell
   $cfg="$env:USERPROFILE\.config\opencode"; $stamp=Get-Date -Format yyyyMMdd-HHmmss
   Copy-Item "$cfg\cli.json" "$cfg\cli.json.bak-$stamp" -Force
   Copy-Item "$cfg\opencode.jsonc" "$cfg\opencode.jsonc.bak-$stamp" -Force
   ```
2. 联网安装钉版（示例版本 `0.4.4`，以实际发布为准）：
   ```powershell
   opencode plugin add "@te-river/opencode-alibabatokenplan@0.4.4"
   ```
   - 若报 404 / tarball Not found：registry 还在传播，等 2–5 分钟后重试；不要改用本地目录长期运行。
3. **按宿主注册**（`plugin add` 可能只写一处，按下面补齐）：
   - Desktop 2.6.0+：`opencode.jsonc` 的 `plugins[]` 含 `@te-river/opencode-alibabatokenplan@0.4.4`：
     ```jsonc
     { "plugins": ["@te-river/opencode-alibabatokenplan@0.4.4"] }
     ```
   - TUI：`cli.json` 的 `plugins[]` 含同一钉版；`tui.json` 的 `plugin[]` 留空。
   - 两个都写是允许的。**0.3.0 起 `opencode.jsonc` 条目是 Desktop 的必要配置，不要按 0.2.x 的旧规则删除。**
4. 验证安装产物：
   ```powershell
   $pkg = "$env:USERPROFILE\.cache\opencode\npm\@te-river\opencode-alibabatokenplan@0.4.4"
   Get-ChildItem "$pkg\gui","$pkg\dist" -ErrorAction SilentlyContinue
   opencode plugin list   # 应出现 @te-river/opencode-alibabatokenplan@0.4.4
   ```
   发布包内应同时存在 `gui/plugin.toml`、`gui/init.js`、`dist/server.js`、`dist/tui.js`（不再有 `dist/gui-experimental.cjs`）。

### 让用户做的验收（agent 无法替代）

**Desktop：** 让用户**完全退出 Desktop 2.6.0+ 并重新打开**，然后检查：

1. 首次加载 GUI 时批准 `server-write` capability。
2. **Settings > Extensions** 里出现 **Token Plan**（显示版本 `v0.4.4` 与授权状态）。
3. 侧栏出现 **Token Plan** 标签，或命令面板搜索「打开 Token Plan」能打开；命令面板「Token Plan 授权」（或 `mod+shift+t`）弹出授权 dialog，底部「关闭」按钮可关闭。
4. 三条用量可见：月额度（满宽进度条：连续百分比宽度，所有非 0 段至少 3pt、未用亮色 / 已用轨道灰、百分比按用量变色）、近 7 天（周期段黄）、近 5 小时（周期段青；未用/周期/已用所有非 0 段均至少 3pt），以及模型折扣（官方顺序、窗口倒计时、现价/原价折扣、来源链接）。
5. 首次使用在设置页按「授权」：自动拉起首选浏览器登录；要换方式点「更多授权方式」选浏览器，或用「粘贴 Cookie」（不回显）。授权失败卡片会显示具体原因。

**TUI：** 让用户**完全退出 OpenCode TUI 并重新打开**，然后检查：

1. `/plugins`：**TUI 段**出现该插件。
2. `/tokenplan`：标题含版本号（例：`Token Plan 额度与优惠 · v0.4.4`）。
3. 侧栏顺序与内容：
   ```
   月额度 · <N>d<N>h 后重置
   ████████████░░░ 84.0% <月 Token 合计>
   夜间 <倒计时> 后开始
   qwen4-max-preview 0.8 折
   qwen3.8-flash 4 折
   qwen3.8-max 4 折

   近7天消耗
   ████████████▓▓░ -N.N% <7d Token>

   近5h消耗
   ████████████▓░░ -N.N% <5h Token>
   ```
4. 颜色：月百分比按用量变色（<70% 绿 / 70–90% 黄 / ≥90% 红）；7d 叠加段黄色、5h 叠加段青色。

### 常见故障速查

**Desktop：**

| 现象 | 原因 | 处理 |
|---|---|---|
| Settings > Extensions 里没有 Token Plan | `opencode.jsonc` 未注册，或 Desktop 未完全重启 | 补 `plugins[]` 条目，完全退出 Desktop 后重开 |
| 面板/设置页/dialog 都不出现，日志有 GUI 被忽略的 warning | Desktop < 2.6.0，或装的包 < 0.3.8（旧 CJS GUI） | 升级 Desktop 2.6.0+ 并安装 0.3.8+ |
| 面板/设置页没有，但 server 正常 | 首次加载时用户拒绝了 `server-write` capability | 在 Desktop 插件设置里重新允许（或卸载重装后批准），重启 Desktop |
| 面板显示「Server 未连接」 | server 插件未加载 | 检查 opencode.jsonc 条目与 server 段状态，重启 Desktop |
| 点「授权」提示「专用浏览器窗口正在运行」 | 自有 profile 正被一个 Token Plan 专用浏览器窗口占用 | 先关闭该专用 Edge/Chrome 窗口再点「重新授权」，或点「更多授权方式」/「粘贴 Cookie」 |
| 显示「自动恢复失败 · 请重新授权」 | 会话（约 48h）过期后自愈失败（60s 内未完成登录） | 冷却 30 分钟后会自动再试；急用可重新授权 |
| `/api/plugin` 里该插件 failed | 装的仍是 0.2.x（根导出是 TUI，会被 server 标 failed） | 升级到 0.3.0+ |

**仅 TUI（旧 TUI-only 故障表，0.2.x 及更早适用）：**

| 现象 | 原因 | 处理 |
|---|---|---|
| `/plugins` 里 Server 段红色 failed | 旧版包被写进 `opencode.jsonc plugins[]` | ≤0.2.x 删除该条只留 `cli.json`；或升级 0.3.0 |
| `/plugins` 完全看不到插件 | 只写了 `tui.json` | 移到 `cli.json plugins[]` |
| `plugin add` 报 404 tarball | registry 传播滞后 | 等待后重试，或换钉版号 |
| 界面还是旧版 | TUI 进程未重启 | 结束进程后重开，确认 `/tokenplan` 版本号 |
| 授权在升级后丢失 | 旧版本把凭证放在 opencode 目录 | ≥0.2.4 已迁移到 `%LOCALAPPDATA%\alibabatokenplan\` |

### 开发本仓库（仅当 agent 需要改代码）

```powershell
cd D:\Github\Opencode-AlibabaTokenPlan
npm install
npm run typecheck
npm test          # node scripts/test.mjs（183 条）
npm run build     # esbuild: dist/tui.js + dist/server.js + dist/core.mjs；校验 gui/plugin.toml + gui/init.js
npm run smoke     # TUI 加载形状 + gui 加载/注册/首帧渲染
```

发布前必须四项全绿：`typecheck` / `test` / `build` / `smoke`。`gui/plugin.toml` 的 version 需与
`package.json` 一致（构建时校验）。发布用 `npm publish`，随后用 `opencode plugin add @…@<新版本>` 安装。

---

## 备注

- 本文件覆盖双宿主：Desktop 只读 `opencode.jsonc`，TUI 读 `cli.json`；0.2.x 的「TUI-only」规则已作废。
- 0.3.8 起 Desktop GUI 需要 OpenCode Desktop 2.6.0+（Psychoscript 插件：`./gui-experimental` → `gui/plugin.toml`）。
- 近 7 天 / 近 5 小时消耗 = 当前累计百分比 − 窗口起点前最近本地累计样本（8 天保留）；掉授权/离线不丢基线；窗口内无样本时显示「数据采集中」；「合计 xx Token」来自服务端遥测。
- 会话保持/保活：自有 profile 写 `session.restore_on_startup=1` + `--restore-last-session`；登录成功后等 6s 落盘；每 12h 静默保活访问（无头/离屏，不弹窗）；过期恢复也静默；状态根新增 `keepalive.json`（节流元数据，不含凭证）。
- 若 OpenCode 后续版本改变插件注册方式，以官方文档 `opencode.ai/docs/plugins` 为准。
