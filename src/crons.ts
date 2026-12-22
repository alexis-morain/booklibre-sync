// Le cron du jour (03:00 UTC) : purges et effacements en attente. Le cycle
// de vie à six mois (J-30, J-7, effacement) viendra en S-s5.

import { COMPTEURS_GARDES_H, DEFIS_GARDES_H, EFFACEMENTS_PAR_PASSAGE, lireConfig, SESSION_ABSOLUE_J, SESSION_GLISSANTE_J, SUPPRESSIONS_GARDEES_J, type Env } from "./config";
import { effacerCompte } from "./compte";
import { JOUR_S, plus, type Dependances } from "./contexte";

export const CRON_JOUR = "0 3 * * *";

export async function passageDuJour(env: Env, deps: Dependances): Promise<void> {
  const cfg = lireConfig(env);
  if (!cfg) {
    deps.journal(JSON.stringify({ cron: CRON_JOUR, etat: "indisponible" }));
    return;
  }
  const db = env.DB;
  const maintenant = deps.maintenant();
  const iso = maintenant.toISOString();
  const r = await db.batch([
    db.prepare("DELETE FROM compteurs WHERE cree_le < ?").bind(plus(maintenant, -COMPTEURS_GARDES_H * 3600)),
    db.prepare("DELETE FROM challenges WHERE expire_le < ?").bind(plus(maintenant, -DEFIS_GARDES_H * 3600)),
    db.prepare("DELETE FROM sessions WHERE last_used <= ? OR cree_le <= ?").bind(
      plus(maintenant, -SESSION_GLISSANTE_J * JOUR_S),
      plus(maintenant, -SESSION_ABSOLUE_J * JOUR_S),
    ),
    db.prepare("DELETE FROM suppressions WHERE efface_le < ?").bind(plus(maintenant, -SUPPRESSIONS_GARDEES_J * JOUR_S)),
    db.prepare("DELETE FROM alertes WHERE quand < ?").bind(plus(maintenant, -30 * JOUR_S)),
  ]);
  const enAttente = await db
    .prepare("SELECT account_id FROM accounts WHERE state = 'suppression_demandee' ORDER BY suppression_demandee_le LIMIT ?")
    .bind(EFFACEMENTS_PAR_PASSAGE)
    .all<{ account_id: string }>();
  let effaces = 0;
  let reportes = 0;
  for (const { account_id } of enAttente.results) {
    try {
      if (await effacerCompte(db, cfg.poivre, account_id, iso)) effaces++;
    } catch {
      reportes++;
    }
  }
  deps.journal(
    JSON.stringify({
      cron: CRON_JOUR,
      purges: r.map((x) => x.meta.changes),
      effaces,
      reportes,
    }),
  );
}
