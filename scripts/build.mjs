// 构建：Babel(solid JSX + TS) → esbuild（ESM, packages:external）→ dist/{tui,server}.js + dist/core.mjs
// 最后交给 Vite 产 GUI 预构建 CJS（dist/gui-experimental.cjs）。顺序不可反转：
// Vite 的 emptyOutDir 必须关闭，否则会清掉先产出的 TUI/server 产物。

import { build } from "esbuild";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { transformAsync } from "@babel/core";

rmSync("dist", { recursive: true, force: true });
mkdirSync("dist", { recursive: true });

// @opentui/solid 的 JSX 运行期：generate:"universal" + moduleName 决定 _$ 助手的 import 来源。
const solidJsx = {
  name: "solid-jsx",
  setup(buildApi) {
    buildApi.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const transformed = await transformAsync(readFileSync(args.path, "utf8"), {
        filename: args.path,
        babelrc: false,
        configFile: false,
        presets: [
          ["@babel/preset-typescript", { isTSX: true, allExtensions: true }],
          ["babel-preset-solid", { moduleName: "@opentui/solid", generate: "universal" }],
        ],
      });
      if (!transformed?.code) throw new Error(`[build] babel 无输出: ${args.path}`);
      return { contents: transformed.code, loader: "js", resolveDir: dirname(args.path) };
    });
  },
};

const common = {
  bundle: true,
  packages: "external",
  platform: "node",
  format: "esm",
  target: "node22",
  legalComments: "none",
  logLevel: "info",
  // 插件版本只在构建期定：面板标题/RPC DTO 用它，运行时不读 package.json。
  define: { __ATP_VERSION__: JSON.stringify(JSON.parse(readFileSync("package.json", "utf8")).version) },
};

// TUI 入口：宿主只加载纯 ESM，JSX 已在打包期编译。
await build({ ...common, entryPoints: ["src/tui/index.tsx"], outfile: "dist/tui.js", plugins: [solidJsx] });

// server 入口：包根 "."，注册 quota RPC；Node 能力只在 server/core 侧。
await build({ ...common, entryPoints: ["src/server/index.ts"], outfile: "dist/server.js" });

// 纯 node 侧入口，只给 scripts/test*.mjs 用，不进 exports、不进宿主加载路径（设计 03 §7）。
await build({ ...common, entryPoints: ["src/core/index.ts"], outfile: "dist/core.mjs" });

// 公开类型只有 default export 的插件定义。
copyFileSync("src/tui/plugin.d.ts", "dist/tui.d.ts");
copyFileSync("src/server/plugin.d.ts", "dist/server.d.ts");

// GUI：B 维护 vite.config.ts；这里强制 emptyOutDir=false，保护已产出的 tui/server。
if (!existsSync("vite.config.ts")) {
  throw new Error("[build] 缺少 vite.config.ts：GUI 预构建配置由 B 提供，无法生成 dist/gui-experimental.cjs");
}
const { build: viteBuild } = await import("vite");
await viteBuild({ build: { emptyOutDir: false } });

for (const file of ["dist/tui.js", "dist/server.js", "dist/gui-experimental.cjs"]) {
  if (!existsSync(file)) throw new Error(`[build] 缺少产物 ${file}`);
}

console.log("[build] dist/tui.js dist/server.js dist/gui-experimental.cjs OK");
