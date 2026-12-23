// Les tests tournent dans workerd (miniflare), D1 locale, sans réseau :
// `remoteBindings: false`, et un poivre et un jeton R2 de test qui remplacent
// tout ce qu'un `.dev.vars` porterait. R2 est le bucket local de miniflare.
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";
import { POIVRE_TEST, R2_CLE_TEST, R2_SECRET_TEST } from "./test/secrets-de-test.ts";

export default defineConfig(async () => {
  const migrations = await readD1Migrations("migrations");
  return {
    plugins: [
      cloudflareTest({
        remoteBindings: false,
        wrangler: { configPath: "./wrangler.toml", environment: "sandbox" },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            CODE_PEPPER: POIVRE_TEST,
            R2_ACCESS_KEY_ID: R2_CLE_TEST,
            R2_SECRET_ACCESS_KEY: R2_SECRET_TEST,
          },
        },
      }),
    ],
    // Large : sur un Mac chargé, un test de cron dépasse vite les 5 s par défaut.
    test: { setupFiles: ["./test/setup.ts"], testTimeout: 120_000 },
  };
});
