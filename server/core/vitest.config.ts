import { cloudflareTest } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
    }),
  ],
  test: {
    // 各ファイルで最初に部屋（Durable Object）に触るテストは、立ち上がりの時間を含む。
    // 負荷の無い状態でも最初の1件は約1.4秒かかり（2件目以降は数十ms）、全件を並行で流して
    // 負荷がかかると既定の5秒を超えて落ちた（実測、2026-11-19）。確かめる中身は変えず、上限だけを延ばす
    testTimeout: 20_000,
  },
});
