// 构建：Babel(solid JSX + TS) → esbuild（ESM, packages:external）→ dist/{tui,server}.js + dist/core.mjs。
// Desktop GUI 已改为零构建 Psychoscript 插件（gui/plugin.toml + gui/init.js），不再经过 Vite。

import { build } from "esbuild";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { transformAsync } from "@babel/core";

rmSync("dist", { recursive: true, force: true });
mkdirSync("dist", { recursive: true });

const pkg = JSON.parse(readFileSync("package.json", "utf8"));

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
  define: { __ATP_VERSION__: JSON.stringify(pkg.version) },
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

for (const file of ["dist/tui.js", "dist/server.js", "gui/plugin.toml", "gui/init.js"]) {
  if (!existsSync(file)) throw new Error(`[build] 缺少产物 ${file}`);
}

// plugin.toml 的版本号必须与 package.json 同步（面板/宿主都用它识别版本）。
const manifest = readFileSync("gui/plugin.toml", "utf8");
const manifestVersion = /^version\s*=\s*"([^"]+)"/m.exec(manifest)?.[1];
if (manifestVersion !== pkg.version) {
  throw new Error(`[build] gui/plugin.toml version (${manifestVersion}) 与 package.json (${pkg.version}) 不一致`);
}

console.log("[build] dist/tui.js dist/server.js gui/plugin.toml gui/init.js OK");
