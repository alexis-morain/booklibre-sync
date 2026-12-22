import type { D1Migration } from "cloudflare:test";
import type { Env as EnvSync } from "../src/config";

declare global {
  namespace Cloudflare {
    interface Env extends EnvSync {
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}
