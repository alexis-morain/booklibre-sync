// Le cycle de vie d'une copie serveur (Y45, Y46, Y52, Y64) : six mois sans
// synchronisation, deux rappels, l'effacement de la copie, puis celui du
// compte vidé. Et l'e-mail d'une suspension (Y47).
//
// Trois règles tiennent tout le reste :
// - une synchronisation remet tous les repères à zéro dans l'instruction qui
//   l'écrit (`REARME`), et chaque geste d'ici relit ses conditions dans
//   l'UPDATE qui le prend : ce qui arrive entre la lecture et la prise gagne ;
// - un rappel n'est « parti » que si l'envoi a été accepté ; l'effacement exige
//   les deux, et sept jours depuis le second ;
// - un retard (cron sauté, quota, panne) repousse l'échéance, jamais l'inverse.

import { CYCLE } from "./config";
import { effacerStockage, signalerAlertes, type Budget } from "./compte";
import { JOUR_S, plus, type Ctx } from "./contexte";
import { envoyer, type Courriel } from "./courriels";
import type { AlbumRappel } from "./courriels/rappels";
import type { Langue } from "./entrees";
import { compteSuspendu, indisponible, Refus } from "./http";
import { base64url, sha256Hex } from "./ident";
import { prendre, rendre, trancheJour, type Compteur } from "./plafonds";
import { REARME } from "./rearme";

/** D'où partent les six mois : la dernière synchronisation, ou la création. */
const BASE = "COALESCE(last_sync_at, cree_le)";
const SERT = "state = 'actif' AND gele_le IS NULL AND purge_le IS NULL";

/**
 * Toute synchronisation de tout appareil (Q24, Y45), écrite AVANT le geste
 * qu'elle couvre. Écrite après, un effacement pourrait passer entre les deux et
 * emporter ce que la réponse dit enregistré. Ici, soit elle gagne et la copie
 * n'est plus échue, soit l'effacement (ou la suspension) a gagné et rien ne
 * commence : 503 ou 403.
 */
export async function synchronise(c: Ctx, accountId: string): Promise<void> {
  const r = await c.db.prepare(`UPDATE accounts SET last_sync_at = ?, ${REARME} WHERE account_id = ? AND ${SERT}`).bind(c.iso, accountId).run();
  if (r.meta.changes) return;
  const a = await c.db.prepare("SELECT gele_le FROM accounts WHERE account_id = ?").bind(accountId).first<{ gele_le: string | null }>();
  throw new Refus(a?.gele_le ? compteSuspendu() : indisponible());
}

const max = (a: string, b: string) => (a > b ? a : b);
const dans = (iso: string, jours: number) => plus(new Date(iso), jours * JOUR_S);

// ---------------------------------------------------------------------------
// « Garder ma copie » (Y64)

export const FORME_JETON_GARDE = /^[A-Za-z0-9_-]{43}$/;

async function lienNeuf(c: Ctx, accountId: string, base: string, langue: Langue): Promise<{ url: string; sha: string }> {
  const jeton = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const sha = await sha256Hex(jeton);
  await c.db.prepare("INSERT INTO liens_garde (jeton_sha256, account_id, base, cree_le) VALUES (?, ?, ?, ?)").bind(sha, accountId, base, c.iso).run();
  return { url: `${c.cfg.adressePublique}/${langue === "en" ? "keep" : "garder"}/${jeton}`, sha };
}

/** `a_garder` : le lien peut encore servir ; `gardee` : la copie est gardée
 *  jusqu'à ce jour (par ce lien ou par une synchronisation) ; `perime` : lien
 *  inconnu, copie effacée ou en cours d'effacement, compte suspendu. */
export type EtatGarde = { etat: "a_garder" } | { etat: "gardee"; jusqu: string } | { etat: "perime" };

/** L'état d'un lien, sans rien écrire : tout ce que fait le GET. */
export async function lireGarde(c: Ctx, jeton: string): Promise<EtatGarde> {
  const r = await c.db
    .prepare(
      `SELECT COALESCE(a.last_sync_at, a.cree_le) AS base, l.base AS du_lien, a.videe_le FROM liens_garde l
       JOIN accounts a ON a.account_id = l.account_id
       WHERE l.jeton_sha256 = ? AND a.state = 'actif' AND a.gele_le IS NULL AND a.purge_le IS NULL AND a.videe_le IS NULL`,
    )
    .bind(await sha256Hex(jeton))
    .first<{ base: string; du_lien: string }>();
  if (!r) return { etat: "perime" };
  return r.base === r.du_lien ? { etat: "a_garder" } : { etat: "gardee", jusqu: dans(r.base, CYCLE.effacementJ) };
}

/** Le clic : six mois de plus. Rejoué, il ne change rien : la synchronisation
 *  que le lien prolonge n'est plus la dernière. */
export async function garder(c: Ctx, jeton: string): Promise<EtatGarde> {
  await c.db
    .prepare(
      `UPDATE accounts SET last_sync_at = ?1, ${REARME}
       WHERE ${SERT} AND videe_le IS NULL
         AND EXISTS (SELECT 1 FROM liens_garde l WHERE l.jeton_sha256 = ?2 AND l.account_id = accounts.account_id AND l.base = COALESCE(accounts.last_sync_at, accounts.cree_le))`,
    )
    .bind(c.iso, await sha256Hex(jeton))
    .run();
  return lireGarde(c, jeton);
}

// ---------------------------------------------------------------------------
// Les e-mails

type GenreCycle = "suspension" | "copie_effacee" | "rappel_j7" | "rappel_j30";

interface Pris {
  account_id: string;
  email: string;
  langue: Langue;
  base: string;
  echeance_le: string | null;
  videe_le: string | null;
  gele_le: string | null;
  gele_motif: string | null;
}

/** Qui attend cet e-mail. `?1` : la borne de temps du genre. */
const DU: Record<GenreCycle, string> = {
  suspension: "state = 'actif' AND gele_le IS NOT NULL AND gele_mail_le IS NULL AND gele_le <= ?1",
  copie_effacee: `${SERT} AND videe_mail_du <= ?1`,
  rappel_j7: `${SERT} AND videe_le IS NULL AND j30_le IS NOT NULL AND j7_le IS NULL AND echeance_le <= ?1`,
  rappel_j30: `${SERT} AND videe_le IS NULL AND j30_le IS NULL AND ${BASE} <= ?1`,
};
/** Libre d'envoi : personne ne le tient, il reste des essais, et le dernier
 *  échec date d'un autre jour. `?2` : l'instant d'avant lequel réessayer. */
const LIBRE = `envoi_pris_le IS NULL AND envoi_essais < ${CYCLE.essaisEnvoi} AND (envoi_echec_le IS NULL OR envoi_echec_le <= ?2)`;

function borne(c: Ctx, genre: GenreCycle): string {
  switch (genre) {
    case "suspension":
    case "copie_effacee":
      return c.iso;
    case "rappel_j7":
      // Une heure de jeu : le cron de 03:00 ne tombe jamais à la seconde.
      return plus(c.maintenant, CYCLE.avantJ7 * JOUR_S + 3600);
    case "rappel_j30":
      return plus(c.maintenant, -(CYCLE.effacementJ - CYCLE.avantJ30) * JOUR_S);
  }
}

/** Les albums de la copie, pour le rappel : les plus récents, et le reste en
 *  une ligne. */
async function albumsDuRappel(c: Ctx, accountId: string, langue: Langue): Promise<AlbumRappel[]> {
  const r = await c.db
    .prepare(
      `SELECT v.titre, json_array_length(v.refs) AS photos,
              v.taille + COALESCE((SELECT SUM(p.taille) FROM json_each(v.refs) j JOIN photos p ON p.account_id = v.account_id AND p.sha256 = j.value), 0) AS octets
       FROM album_versions v JOIN albums a ON a.account_id = v.account_id AND a.album_id = v.album_id AND a.version = v.version
       WHERE v.account_id = ? AND a.supprime_le IS NULL ORDER BY v.cree_le DESC, v.album_id`,
    )
    .bind(accountId)
    .all<AlbumRappel>();
  const sansTitre = langue === "fr" ? "Album sans titre" : "Untitled album";
  const tous = r.results.map((a) => ({ ...a, titre: a.titre.trim() === "" ? sansTitre : a.titre }));
  if (tous.length <= CYCLE.albumsParRappel) return tous;
  const reste = tous.slice(CYCLE.albumsParRappel - 1);
  const somme = (f: (a: AlbumRappel) => number) => reste.reduce((n, a) => n + f(a), 0);
  return [
    ...tous.slice(0, CYCLE.albumsParRappel - 1),
    { titre: langue === "fr" ? `Et ${reste.length} autres albums` : `And ${reste.length} more albums`, photos: somme((a) => a.photos), octets: somme((a) => a.octets) },
  ];
}

/** L'e-mail, et ce qui s'écrit quand il est parti. Les échéances annoncées
 *  sont celles qui s'appliqueront : jamais plus tôt, retard compris. */
async function preparer(c: Ctx, genre: GenreCycle, p: Pris): Promise<{ courriel: Courriel; succes: (parti: string) => [string, ...string[]]; lien: string | null }> {
  switch (genre) {
    case "suspension":
      return { courriel: { genre, motif: p.gele_motif ?? "", depuis: p.gele_le! }, succes: (t) => ["gele_mail_le = ?", t], lien: null };
    case "copie_effacee":
      // `videe_le` vide : le compte a resservi (ou a été dégelé) depuis. Une
      // date à venir, jamais plus tôt que ce qui s'appliquera.
      return { courriel: { genre, compteSupprimeLe: dans(p.videe_le ?? c.iso, CYCLE.compteVideJ) }, succes: () => ["videe_mail_du = NULL"], lien: null };
    case "rappel_j7":
    case "rappel_j30": {
      const j30 = genre === "rappel_j30";
      const echeance = j30 ? max(dans(p.base, CYCLE.effacementJ), dans(c.iso, CYCLE.avantJ30)) : max(p.echeance_le!, dans(c.iso, CYCLE.avantJ7));
      const albums = await albumsDuRappel(c, p.account_id, p.langue);
      const { url, sha } = await lienNeuf(c, p.account_id, p.base, p.langue);
      return {
        courriel: j30
          ? { genre, depuis: p.base, echeance, dernierRappel: dans(echeance, -CYCLE.avantJ7), lien: url, albums }
          : { genre, echeance, lien: url, albums },
        succes: (t) => [`${j30 ? "j30_le" : "j7_le"} = ?, echeance_le = ?`, t, echeance],
        lien: sha,
      };
    }
  }
}

/** Le quota d'envoi du compte Cloudflare est vide : rien à reprocher à
 *  l'adresse, le reste attend demain. */
const QUOTA_VIDE = new Set(["E_DAILY_LIMIT_EXCEEDED", "E_RATE_LIMIT_EXCEEDED"]);

interface BilanEnvois {
  partis: number;
  echecs: number;
  /** Le plafond du jour, ou le quota de Cloudflare, a arrêté le passage. */
  plafond: boolean;
}

async function envoyerGenre(c: Ctx, genre: GenreCycle, bilan: BilanEnvois, alertes: Set<string>): Promise<void> {
  const limites = [borne(c, genre), plus(c.maintenant, -CYCLE.entreEssaisS)] as const;
  const dus = await c.db
    .prepare(`SELECT account_id, videe_mail_du FROM accounts WHERE ${DU[genre]} AND ${LIBRE} ORDER BY ${BASE} LIMIT ${CYCLE.comptesParPassage}`)
    .bind(...limites)
    .all<{ account_id: string; videe_mail_du: string | null }>();
  const compteur: Compteur = { cle: "rappels-global", tranche: trancheJour(c.maintenant), limite: c.cfg.rappelsParJour, global: "rappels_global" };
  for (const { account_id, videe_mail_du } of dus.results) {
    const place = await prendre(c.db, [compteur], c.maintenant);
    if (!place.ok) {
      bilan.plafond = true;
      return;
    }
    // La prise relit tout : une synchronisation, une suspension ou l'autre
    // cron passés entre-temps gagnent. « Copie effacée » perd son dû dès la
    // prise : une synchronisation rend la prise, pas le dû, il ne part jamais
    // deux fois. Seul un échec certain le rend.
    const pris = await c.db
      .prepare(
        `UPDATE accounts SET envoi_pris_le = ?3${genre === "copie_effacee" ? ", videe_mail_du = NULL" : ""} WHERE account_id = ?4 AND ${DU[genre]} AND ${LIBRE}
         RETURNING account_id, email, langue, ${BASE} AS base, echeance_le, videe_le, gele_le, gele_motif`,
      )
      .bind(...limites, c.iso, account_id)
      .first<Pris>();
    if (!pris) {
      await rendre(c.db, place.prises);
      continue;
    }
    for (const a of place.alertes) alertes.add(a);
    const { courriel, succes, lien } = await preparer(c, genre, pris);
    const r = await envoyer(c.envoi, pris.email, courriel, pris.langue);
    if (r.ok) {
      const [colonnes, ...valeurs] = succes(c.deps.maintenant().toISOString());
      await c.db
        .prepare(`UPDATE accounts SET ${colonnes}, envoi_pris_le = NULL, envoi_essais = 0, envoi_echec_le = NULL WHERE account_id = ? AND envoi_pris_le = ?`)
        .bind(...valeurs, account_id, c.iso)
        .run();
      bilan.partis++;
      continue;
    }
    if (lien) await c.db.prepare("DELETE FROM liens_garde WHERE jeton_sha256 = ?").bind(lien).run();
    if (genre === "copie_effacee") await c.db.prepare("UPDATE accounts SET videe_mail_du = ? WHERE account_id = ?").bind(videe_mail_du, account_id).run();
    if (QUOTA_VIDE.has(r.code)) {
      await c.db.prepare("UPDATE accounts SET envoi_pris_le = NULL WHERE account_id = ? AND envoi_pris_le = ?").bind(account_id, c.iso).run();
      alertes.add("quota_envoi");
      bilan.plafond = true;
      return;
    }
    const essais = await c.db
      .prepare(
        "UPDATE accounts SET envoi_pris_le = NULL, envoi_essais = envoi_essais + 1, envoi_echec_le = ? WHERE account_id = ? AND envoi_pris_le = ? RETURNING envoi_essais",
      )
      .bind(c.iso, account_id, c.iso)
      .first<number>("envoi_essais");
    if ((essais ?? 0) >= CYCLE.essaisEnvoi) alertes.add("rappel_en_echec");
    bilan.echecs++;
  }
}

async function envoyerCycle(c: Ctx, genres: readonly GenreCycle[], alertes: Set<string>): Promise<BilanEnvois> {
  const bilan: BilanEnvois = { partis: 0, echecs: 0, plafond: false };
  // Un envoi pris et jamais rendu : parti ou non, on ne sait pas. Il ne
  // repart pas (jamais deux fois) et n'autorise rien ; il s'alerte.
  const perdus = await c.db
    .prepare(`UPDATE accounts SET envoi_essais = ${CYCLE.essaisEnvoi} WHERE envoi_pris_le <= ? AND envoi_essais < ${CYCLE.essaisEnvoi}`)
    .bind(plus(c.maintenant, -3600))
    .run();
  if (perdus.meta.changes) alertes.add("rappel_incertain");
  for (const g of genres) {
    if (bilan.plafond) break;
    await envoyerGenre(c, g, bilan, alertes);
  }
  return bilan;
}

// ---------------------------------------------------------------------------
// L'effacement de la copie (Y46) et du compte vidé (Y52)

/**
 * Efface les copies échues, compte par compte, 50 au plus. La prise vérifie
 * tout en une instruction et ferme le compte à la synchronisation (503) :
 * une photo remise pendant l'effacement tomberait avec les anciennes, sa clé
 * R2 étant la même. R2 d'abord, les lignes ensuite, comme `effacerCompte` ; ce
 * qui s'arrête en route est repris une fois le bail passé.
 */
async function viderCopies(c: Ctx, budget: Budget): Promise<{ videes: number; reportees: number }> {
  let videes = 0;
  let reportees = 0;
  while (videes + reportees < CYCLE.comptesParPassage && budget.restant >= 4) {
    const pris = await c.db
      .prepare(
        `UPDATE accounts SET purge_le = ?1 WHERE account_id = (
           SELECT account_id FROM accounts
           WHERE (${SERT} AND videe_le IS NULL AND envoi_pris_le IS NULL AND j30_le IS NOT NULL
                  AND j7_le <= ?2 AND echeance_le <= ?1 AND ${BASE} <= ?3)
              OR (state = 'actif' AND gele_le IS NULL AND purge_le <= ?4)
           ORDER BY purge_le IS NULL, echeance_le LIMIT 1)
         RETURNING account_id`,
      )
      .bind(c.iso, plus(c.maintenant, -CYCLE.avantJ7 * JOUR_S), plus(c.maintenant, -CYCLE.effacementJ * JOUR_S), plus(c.maintenant, -CYCLE.bailPurgeS))
      .first<{ account_id: string }>();
    if (!pris) break;
    const id = pris.account_id;
    try {
      await effacerStockage(c.stockage, budget)(c.db, id);
      const tenu = "account_id = (SELECT account_id FROM accounts WHERE account_id = ?1 AND purge_le = ?2)";
      await c.db.batch([
        ...["envois", "photos", "album_versions", "albums", "liens_garde"].map((t) => c.db.prepare(`DELETE FROM ${t} WHERE ${tenu}`).bind(id, c.iso)),
        c.db
          .prepare(`UPDATE accounts SET ${REARME}, octets_utilises = 0, octets_reserves = 0, videe_le = ?3, videe_mail_du = ?3, purge_le = NULL WHERE account_id = ?1 AND purge_le = ?2`)
          .bind(id, c.iso, c.iso),
      ]);
      videes++;
    } catch {
      reportees++;
    }
  }
  return { videes, reportees };
}

/** Les comptes vidés depuis 30 jours et sans connexion depuis : ils prennent
 *  le chemin de toute suppression de compte (`effacementsEnAttente`). */
async function condamnerComptesVides(c: Ctx): Promise<number> {
  const limite = plus(c.maintenant, -CYCLE.compteVideJ * JOUR_S);
  const r = await c.db
    .prepare(
      `UPDATE accounts SET state = 'suppression_demandee', suppression_demandee_le = ?1 WHERE account_id IN (
         SELECT account_id FROM accounts a WHERE ${SERT} AND videe_le <= ?2
           AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.account_id = a.account_id AND s.last_used > ?2)
           AND (connecte_le IS NULL OR connecte_le <= ?2)
         ORDER BY videe_le LIMIT ${CYCLE.comptesParPassage})
       RETURNING account_id`,
    )
    .bind(c.iso, limite)
    .all();
  return r.results.length;
}

export interface BilanCycle {
  videes: number;
  reportees: number;
  condamnes: number;
  envois: BilanEnvois;
}

/**
 * Le cycle, dans les deux crons. Le quart d'heure reprend les effacements et
 * envoie ce qui n'attend pas (suspension, copie effacée) ; les rappels et les
 * comptes vidés ne se regardent qu'une fois par jour. `PURGE_ENABLED` faux :
 * les e-mails partent, rien ne s'efface.
 */
export async function passageCycle(c: Ctx, budget: Budget, jour: boolean): Promise<BilanCycle> {
  const alertes = new Set<string>();
  let copies = { videes: 0, reportees: 0 };
  let condamnes = 0;
  if (c.cfg.purgeActive) {
    copies = await viderCopies(c, budget);
    if (jour) condamnes = await condamnerComptesVides(c);
  } else if (jour && (await c.db.prepare("SELECT 1 AS x FROM accounts WHERE purge_le IS NOT NULL LIMIT 1").first())) {
    alertes.add("purge_interrompue");
  }
  const envois = await envoyerCycle(c, jour ? ["suspension", "copie_effacee", "rappel_j7", "rappel_j30"] : ["suspension", "copie_effacee"], alertes);
  if (jour) {
    // Un lien dont la synchronisation n'est plus la dernière ne sert qu'à
    // redire la date : 60 jours suffisent.
    await c.db
      .prepare("DELETE FROM liens_garde WHERE cree_le <= ? AND base <> (SELECT COALESCE(last_sync_at, cree_le) FROM accounts a WHERE a.account_id = liens_garde.account_id)")
      .bind(plus(c.maintenant, -60 * JOUR_S))
      .run();
  }
  await signalerAlertes(c, [...alertes]);
  return { ...copies, condamnes, envois };
}
