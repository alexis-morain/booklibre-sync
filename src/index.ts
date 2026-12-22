// L'entrée du Worker. Échafaudage : aucune route encore.

import { lireConfig, type Env } from "./config";

const ENTETES = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
} as const;

export default {
  async fetch(_req: Request, env: Env): Promise<Response> {
    if (!lireConfig(env)) return new Response(JSON.stringify({ erreur: "indisponible" }), { status: 503, headers: ENTETES });
    return new Response(JSON.stringify({ erreur: "introuvable" }), { status: 404, headers: ENTETES });
  },
} satisfies ExportedHandler<Env>;
