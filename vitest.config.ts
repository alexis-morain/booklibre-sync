// Les tests tournent dans workerd (miniflare), D1 locale, sans réseau :
// `remoteBindings: false`, et un poivre de test qui remplace tout ce qu'un
// `.dev.vars` porterait.
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";
import { POIVRE_TEST } from "./test/secrets-de-test.ts";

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
          },
        },
      }),
    ],
    test: { setupFiles: ["./test/setup.ts"] },
  };
});
