// ./gui-experimental 的构建：@opencode/plugin/gui/vite 编译 Solid JSX，
// 打成单文件 CJS。宿主提供 solid-js 与 @opencode/plugin/gui，其它模块一律外置/报错。
import { defineConfig } from "vite";
import { gui } from "@opencode/plugin/gui/vite";

export default defineConfig({
  plugins: [gui({ entry: "src/gui/index.tsx", outFile: "dist/gui-experimental.cjs" })],
  // scripts/build.mjs 先产出 TUI/server；Vite 最后写 GUI，不能清空 dist。
  build: { emptyOutDir: false },
});
