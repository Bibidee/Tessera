import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { readdirSync, statSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Generates dist/sw.js precaching EVERY built asset (app shell, JS, CSS, icons). No CDN, no runtime caching of RPC/writes. */
function precache(): Plugin {
  return {
    name: "tessera-precache",
    apply: "build",
    closeBundle() {
      const dist = join(__dirname, "dist");
      const files: string[] = [];
      const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); statSync(p).isDirectory() ? walk(p) : files.push(p); } };
      walk(dist);
      const urls = files.map((f) => "./" + f.slice(dist.length + 1)).filter((u) => u !== "./sw.js");
      const rev = String(Date.now());
      const tpl = readFileSync(join(__dirname, "public/sw.template.js"), "utf8");
      writeFileSync(join(dist, "sw.js"), tpl.replace("__REV__", rev).replace("__URLS__", JSON.stringify(["./", ...urls])));
    },
  };
}
export default defineConfig({ base: "./", plugins: [react(), precache()], build: { target: "es2022", sourcemap: false } });
