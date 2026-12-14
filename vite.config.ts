import fs from "node:fs";
import path from "node:path";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

export default defineConfig({
  root: "src/ui",
  plugins: [
    viteSingleFile(),
    {
      name: "emit-ui-html",
      closeBundle() {
        const distDir = path.resolve(__dirname, "dist");
        const srcHtml = path.join(distDir, "index.html");
        const destHtml = path.join(distDir, "ui.html");
        if (fs.existsSync(srcHtml)) {
          fs.renameSync(srcHtml, destHtml);
        }
      },
    },
  ],
  build: {
    outDir: "../../dist",
    emptyOutDir: false,
    target: "es2022",
  },
});
