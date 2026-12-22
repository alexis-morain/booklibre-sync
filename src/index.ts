// L'entrée du Worker : les dépendances réelles, puis `traiter` pour une
// requête, ou le cron du jour.

import type { Env } from "./config";
import type { Dependances } from "./contexte";
import { CRON_JOUR, CRON_QUART, passageDuJour, passageDuQuart } from "./crons";
import { traiter } from "./routes";

function dependances(attendre: (p: Promise<unknown>) => void): Dependances {
  return {
    maintenant: () => new Date(),
    journal: (ligne) => console.log(ligne),
    attendre,
  };
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return traiter(req, env, dependances((p) => ctx.waitUntil(p)));
  },
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const deps = dependances((p) => ctx.waitUntil(p));
    if (controller.cron === CRON_JOUR) await passageDuJour(env, deps);
    else if (controller.cron === CRON_QUART) await passageDuQuart(env, deps);
    else deps.journal(JSON.stringify({ cron: "inconnu" }));
  },
} satisfies ExportedHandler<Env>;
