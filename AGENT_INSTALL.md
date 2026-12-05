# 给 AI Agent 的安装提示词

把这个文件直接交给 agent，或复制下面「提示词正文」整段。

---

## 提示词正文（复制给 agent）

你是负责在本机安装 OpenCode 插件 `@te-river/opencode-alibabatokenplan` 的 AI agent。目标是让用户在
OpenCode **V2 TUI** 与 **OpenCode Desktop 2.4.5+** 里看到额度与优惠面板，并且不破坏其它插件配置。

### 环境前提

- Windows；OpenCode 2.x（TUI）与/或 OpenCode Desktop 2.4.5+
- 配置目录：`C:\Users\<用户>\.config\opencode\`
- 插件缓存：`C:\Users\<用户>\.cache\opencode\npm\@te-river\`

### 包入口（0.3.0 起）

| 入口 | 产物 | 用途 |
|---|---|---|
| `.` | `dist/server.js` | Desktop 的 server 插件（额度 / 授权 RPC） |
| `./tui` | `dist/tui.js` | TUI（侧栏 / `/tokenplan`） |
| `./gui-experimental` | `dist/gui-experimental.cjs` | Desktop GUI，**Vite 预构建的 CJS**；窗口运行时不加载 Node |

`./gui-experimental` 必须是发布包里预构建好的单文件 CJS；缺失或不是 CJS 说明发布产物不完整，
不要让用户用源码目录长期运行。

### 硬规则（违反会导致插件不显示或被标 failed）

1. **Desktop 注册在 `opencode.jsonc` 的 `plugins[]`；TUI 注册在 `cli.json` 的 `plugins[]`**。两个文件都写是正常配置，不是故障。
2. 三个入口不要互换：Desktop 依赖 `.`（server）与 `./gui-experimental`（GUI），TUI 依赖 `./tui`。
3. `tui.json` 的 `plugin[]` **不是 V2 的注册点**，不要依赖它（留空即可）。
4. 优先安装**钉住版本**（如 `@0.3.0`）而不是 `@latest`：registry 的 `latest` 元数据经常滞后。
5. 安装后必须让用户**完全退出对应宿主再重开**；Desktop 只关窗口不算退出，TUI 只开新会话不会重载。
6. 不要删除或迁移 `%LOCALAPPDATA%\alibabatokenplan\`（凭证、本地用量历史、浏览器 profile 都在这里）。

### 安装步骤

1. 备份配置：
   ```powershell
   $cfg="$env:USERPROFILE\.config\opencode"; $stamp=Get-Date -Format yyyyMMdd-HHmmss
   Copy-Item "$cfg\cli.json" "$cfg\cli.json.bak-$stamp" -Force
   Copy-Item "$cfg\opencode.jsonc" "$cfg\opencode.jsonc.bak-$stamp" -Force
   ```
2. 联网安装钉版（示例版本 `0.3.0`，以实际发布为准）：
   ```powershell
   opencode plugin add "@te-river/opencode-alibabatokenplan@0.3.0"
   ```
   - 若报 404 / tarball Not found：registry 还在传播，等 2–5 分钟后重试；不要改用本地目录长期运行。
3. **按宿主注册**（`plugin add` 可能只写一处，按下面补齐）：
   - Desktop：`opencode.jsonc` 的 `plugins[]` 含 `@te-river/opencode-alibabatokenplan@0.3.0`：
     ```jsonc
     { "plugins": ["@te-river/opencode-alibabatokenplan@0.3.0"] }
     ```
   - TUI：`cli.json` 的 `plugins[]` 含同一钉版；`tui.json` 的 `plugin[]` 留空。
   - 两个都写是允许的。**0.3.0 起 `opencode.jsonc` 条目是 Desktop 的必要配置，不要按 0.2.x 的旧规则删除。**
4. 验证安装产物：
   ```powershell
   Get-ChildItem "$env:USERPROFILE\.cache\opencode\npm\@te-river\opencode-alibabatokenplan@0.3.0" -Directory
   opencode plugin list   # 应出现 @te-river/opencode-alibabatokenplan@0.3.0
   ```
   发布包内应同时存在 `dist/server.js`、`dist/tui.js`、`dist/gui-experimental.cjs`。

### 让用户做的验收（agent 无法替代）

**Desktop：** 让用户**完全退出 Desktop 并重新打开**，然后检查：

1. **Settings > Extensions** 里出现 **Token Plan**（显示版本 `v0.3.0` 与授权状态）。
2. 侧栏出现 **Token Plan** 标签，或命令面板搜索「打开 Token Plan」能打开。
3. 三条用量可见：月额度（未用白实心 / 已用灰虚 / 百分比按用量变色）、近 7 天（周期段黄）、近 5 小时（周期段青），以及模型折扣（qwen 优先）。
4. 首次使用在设置页按「授权」→ 选浏览器登录，或用「粘贴控制台 Cookie」（不回显）。

**TUI：** 让用户**完全退出 OpenCode TUI 并重新打开**，然后检查：

1. `/plugins`：**TUI 段**出现该插件。
2. `/tokenplan`：标题含版本号（例：`Token Plan 额度与优惠 · v0.3.0`）。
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
| 侧栏/命令没有 Token Plan，但设置页有 | `dist/gui-experimental.cjs` 缺失或宿主 < 2.4.5 | 重新安装 0.3.0+；确认 Desktop 版本 |
| `/api/plugin` 里该插件 failed | 装的仍是 0.2.x（根导出是 TUI，会被 server 标 failed） | 升级到 0.3.0+ |
| 面板显示「Server 未连接」 | server 插件未加载 | 检查 opencode.jsonc 条目与 server 段状态，重启 Desktop |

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
npm test          # node scripts/test.mjs
npm run build     # esbuild: dist/tui.js + dist/server.js -> Vite: dist/gui-experimental.cjs
npm run smoke     # 加载形状：TUI default = { id, setup }
```

发布前必须四项全绿：`typecheck` / `test` / `build` / `smoke`。发布用 `npm publish`，随后用
`opencode plugin add @…@<新版本>` 安装。

---

## 备注

- 本文件覆盖双宿主：Desktop 只读 `opencode.jsonc`，TUI 读 `cli.json`；0.2.x 的「TUI-only」规则已作废。
- 若 OpenCode 后续版本改变插件注册方式，以官方文档 `opencode.ai/docs/plugins` 为准。
