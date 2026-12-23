// Les deux crons. Toutes les 15 minutes : les réservations expirées, les
// orphelins de `u/` et les effacements en attente (Y24, Y32). Chaque jour à
// 03:00 UTC : les purges D1, les effacements en attente et la réconciliation
// des photos et des albums (Y31), les versions d'album et les photos que plus
// rien ne cite (Y41, Y44). Le cycle de vie à six mois (`src/cycle.ts`) passe dans les deux.

import { passageAlbums } from "./albums";
import { ALBUMS, COMPTEURS_GARDES_H, DEFIS_GARDES_H, EFFACEMENTS_PAR_PASSAGE, lireConfig, PHOTOS, SESSION_ABSOLUE_J, SESSION_GLISSANTE_J, SUPPRESSIONS_GARDEES_J, type Env } from "./config";
import { effacerCompte, etapesEffacement, signalerAlertes, type Budget } from "./compte";
import { passageCycle } from "./cycle";
import { creerCtx, JOUR_S, plus, type Ctx, type Dependances } from "./contexte";
import { cleAlbum } from "./stockage";

export const CRON_JOUR = "0 3 * * *";
export const CRON_QUART = "*/15 * * * *";

/** Les comptes en `suppression_demandee`, 50 par passage, sous le budget R2. */
async function effacementsEnAttente(c: Ctx, budget: Budget): Promise<{ effaces: number; reportes: number }> {
  const enAttente = await c.db
    .prepare("SELECT account_id FROM accounts WHERE state = 'suppression_demandee' ORDER BY suppression_demandee_le LIMIT ?")
    .bind(EFFACEMENTS_PAR_PASSAGE)
    .all<{ account_id: string }>();
  let effaces = 0;
  let reportes = 0;
  for (const { account_id } of enAttente.results) {
    try {
      if (await effacerCompte(c.db, c.cfg.poivre, account_id, c.iso, etapesEffacement(c.stockage, budget))) effaces++;
    } catch {
      reportes++;
    }
  }
  return { effaces, reportes };
}

/** Y32 : chaque envoi expiré rend sa réservation et perd son objet
 *  provisoire. La condition `expire_le` est relue dans la transaction : un
 *  `commit` qui vient de prendre son bail n'est pas touché. */
async function relacherExpires(c: Ctx, budget: Budget): Promise<number> {
  const expires = await c.db
    .prepare("SELECT upload_id, account_id FROM envois WHERE expire_le <= ? ORDER BY expire_le LIMIT ?")
    .bind(c.iso, PHOTOS.expiresParPassage)
    .all<{ upload_id: string; account_id: string }>();
  if (expires.results.length === 0) return 0;
  const instructions = expires.results.flatMap((e) => [
    c.db
      .prepare(
        `UPDATE accounts SET octets_reserves = MAX(0, octets_reserves - COALESCE((SELECT taille FROM envois WHERE upload_id = ?1 AND expire_le <= ?2), 0))
         WHERE account_id = ?3`,
      )
      .bind(e.upload_id, c.iso, e.account_id),
    c.db.prepare("DELETE FROM envois WHERE upload_id = ? AND expire_le <= ?").bind(e.upload_id, c.iso),
  ]);
  const r = await c.db.batch(instructions);
  const cles = expires.results.filter((_, i) => r[2 * i + 1]!.meta.changes === 1).map((e) => `u/${e.account_id}/${e.upload_id}`);
  if (cles.length) {
    budget.restant -= Math.ceil(cles.length / 1000);
    await c.stockage.supprimer(cles);
  }
  return cles.length;
}

/** Y32 : un objet de `u/` de plus de 3 h sans envoi vivant est un orphelin
 *  (PUT après l'expiration, re-PUT après le `commit`, clé hors motif). */
async function ramasserOrphelins(c: Ctx, budget: Budget): Promise<number> {
  const limite = new Date(c.maintenant.getTime() - PHOTOS.orphelinS * 1000);
  let curseur: string | undefined;
  let n = 0;
  while (budget.restant >= 2) {
    budget.restant -= 1;
    const page = await c.stockage.lister("u/", curseur);
    const vieux = page.objets.filter((o) => o.depose <= limite);
    if (vieux.length) {
      const ids = vieux.map((o) => o.cle.match(/^u\/[0-9a-f]{32}\/([0-9a-f]{32})$/)?.[1] ?? "");
      const vivants = await c.db
        .prepare("SELECT upload_id FROM envois WHERE upload_id IN (SELECT value FROM json_each(?))")
        .bind(JSON.stringify(ids.filter(Boolean)))
        .all<{ upload_id: string }>();
      const garde = new Set(vivants.results.map((v) => v.upload_id));
      const cles = vieux.filter((_, i) => !garde.has(ids[i]!)).map((o) => o.cle);
      if (cles.length) {
        budget.restant -= 1;
        await c.stockage.supprimer(cles);
        n += cles.length;
      }
    }
    if (!page.curseur) break;
    curseur = page.curseur;
  }
  return n;
}

function ctxDuCron(env: Env, deps: Dependances, nom: string): Ctx | null {
  const cfg = lireConfig(env);
  if (!cfg) {
    deps.journal(JSON.stringify({ cron: nom, etat: "indisponible" }));
    return null;
  }
  return creerCtx(cfg, env.DB, deps);
}

export async function passageDuQuart(env: Env, deps: Dependances): Promise<void> {
  const c = ctxDuCron(env, deps, CRON_QUART);
  if (!c) return;
  const budget: Budget = { restant: PHOTOS.operationsR2ParPassage };
  const expires = await relacherExpires(c, budget);
  const orphelins = await ramasserOrphelins(c, budget);
  const { effaces, reportes } = await effacementsEnAttente(c, budget);
  const cycle = await passageCycle(c, budget, false);
  deps.journal(JSON.stringify({ cron: CRON_QUART, expires, orphelins, effaces, reportes, cycle }));
}

export interface Reconciliation {
  /** Comptes dont un compteur ne vaut pas la somme de ses lignes. */
  compteurs: number;
  /** Objets de `a/` sans ligne, lignes sans objet, tailles différentes,
   *  clés hors motif. */
  objets: number;
  /** Objets de `a/` d'un compte qui n'existe plus : effacés. */
  effaces: number;
  /** Objets d'album sans ligne de plus d'une heure (l'écriture qui a perdu
   *  un 412, Y39, ou une purge dont la suppression R2 a échoué) : effacés. */
  albumsOrphelins: number;
  /** Photos dont le compte de références ne vaut pas le nombre de versions
   *  gardées qui les citent (Y44) : alerte, rien ne se corrige. */
  references: number;
  /** Comptes dont la réservation dépassait la somme de leurs envois vivants,
   *  sans `begin` depuis 2 h : ramenée à cette somme (seule correction). */
  reserves: number;
  /** La liste de `a/` est-elle allée au bout dans son budget ? */
  complete: boolean;
}

/**
 * Y31 : compteurs ↔ sommes en D1, puis préfixe `a/` ↔ lignes `photos`,
 * compte par compte (R2 liste dans l'ordre des clés : la mémoire ne tient
 * qu'un compte à la fois). Un objet de moins d'une heure n'est pas jugé : un
 * `commit` copie avant d'écrire sa ligne. Les objets d'un compte effacé
 * s'effacent ; le reste ne se corrige pas, il s'alerte.
 */
export async function reconcilier(c: Ctx, pages: number): Promise<Reconciliation> {
  const compteurs =
    (await c.db
      .prepare(
        `SELECT COUNT(*) AS n FROM accounts a
         WHERE a.octets_utilises <> COALESCE((SELECT SUM(taille) FROM photos p WHERE p.account_id = a.account_id), 0)
                                   + COALESCE((SELECT SUM(taille) FROM album_versions v WHERE v.account_id = a.account_id), 0)
            OR a.octets_reserves <> COALESCE((SELECT SUM(taille) FROM envois e WHERE e.account_id = a.account_id), 0)`,
      )
      .first<number>("n")) ?? 0;
  // Une réservation sans envoi (isolat tué entre la réservation et l'insertion
  // des envois, Y29) ne se rendrait jamais : le cron rend envoi par envoi. Elle
  // se ramène à la somme des envois vivants, à la baisse seulement, pour un
  // compte sans synchronisation depuis 2 h (un `begin` écrit last_sync_at dans
  // le batch de ses envois). Fenêtre résiduelle : un `begin` en vol à la
  // milliseconde du passage ; au pire une réservation sous-comptée d'un lot.
  const reserves =
    (
      await c.db
        .prepare(
          `UPDATE accounts SET octets_reserves = COALESCE((SELECT SUM(taille) FROM envois e WHERE e.account_id = accounts.account_id), 0)
           WHERE octets_reserves > COALESCE((SELECT SUM(taille) FROM envois e WHERE e.account_id = accounts.account_id), 0)
             AND (last_sync_at IS NULL OR last_sync_at <= ?)`,
        )
        .bind(plus(c.maintenant, -PHOTOS.reservationS))
        .run()
    ).meta.changes ?? 0;
  // Le compte de références de chaque photo contre les versions gardées.
  const references =
    (await c.db
      .prepare(
        `WITH r AS (SELECT v.account_id, j.value AS sha256, COUNT(*) AS n FROM album_versions v, json_each(v.refs) j GROUP BY v.account_id, j.value)
         SELECT (SELECT COUNT(*) FROM photos p LEFT JOIN r ON r.account_id = p.account_id AND r.sha256 = p.sha256 WHERE p.refs_n <> COALESCE(r.n, 0))
              + (SELECT COUNT(*) FROM r WHERE NOT EXISTS (SELECT 1 FROM photos p WHERE p.account_id = r.account_id AND p.sha256 = r.sha256)) AS n`,
      )
      .first<number>("n")) ?? 0;
  const recent = new Date(c.maintenant.getTime() - 3600 * 1000);
  const orphelinAlbum = new Date(c.maintenant.getTime() - ALBUMS.orphelinS * 1000);
  const r: Reconciliation = { compteurs, objets: 0, effaces: 0, albumsOrphelins: 0, references, reserves, complete: false };
  const vus: string[] = [];

  type Objets = Map<string, { octets: number; depose: Date }>;
  const juger = async (compte: string, objets: Objets, albums: Objets) => {
    vus.push(compte);
    const existe = await c.db.prepare("SELECT 1 AS x FROM accounts WHERE account_id = ?").bind(compte).first();
    if (!existe) {
      const cles = [
        ...[...objets].filter(([, o]) => o.depose <= recent).map(([sha]) => `a/${compte}/p/${sha}`),
        ...[...albums].filter(([, o]) => o.depose <= recent).map(([cle]) => cle),
      ];
      await c.stockage.supprimer(cles);
      r.effaces += cles.length;
      return;
    }
    // Les versions d'album : une ligne sans objet est un écart ; un objet
    // sans ligne, l'écriture qui a perdu, se ramasse passé une heure.
    const versions = await c.db
      .prepare("SELECT album_id, version, alea, taille FROM album_versions WHERE account_id = ?")
      .bind(compte)
      .all<{ album_id: string; version: number; alea: string; taille: number }>();
    for (const v of versions.results) {
      const cle = cleAlbum(compte, v.album_id, v.version, v.alea);
      const o = albums.get(cle);
      if (!o || o.octets !== v.taille) r.objets++;
      albums.delete(cle);
    }
    const orphelins = [...albums].filter(([, o]) => o.depose <= orphelinAlbum).map(([cle]) => cle);
    if (orphelins.length) {
      await c.stockage.supprimer(orphelins);
      r.albumsOrphelins += orphelins.length;
    }
    const lignes = await c.db.prepare("SELECT sha256, taille FROM photos WHERE account_id = ?").bind(compte).all<{ sha256: string; taille: number }>();
    for (const l of lignes.results) {
      const o = objets.get(l.sha256);
      if (!o || o.octets !== l.taille) r.objets++;
      objets.delete(l.sha256);
    }
    for (const o of objets.values()) if (o.depose <= recent) r.objets++;
  };

  let curseur: string | undefined;
  let courant: string | null = null;
  let objets: Objets = new Map();
  let albums: Objets = new Map();
  for (let p = 0; p < pages; p++) {
    const page = await c.stockage.lister("a/", curseur);
    for (const o of page.objets) {
      const m = o.cle.match(/^a\/([0-9a-f]{32})\/(?:p\/([0-9a-f]{64})|alb\/[0-9a-f-]{36}\/[1-9][0-9]*-[0-9a-f]{32}\.json)$/);
      if (!m) {
        r.objets++;
        continue;
      }
      if (m[1] !== courant) {
        if (courant) await juger(courant, objets, albums);
        courant = m[1]!;
        objets = new Map();
        albums = new Map();
      }
      if (m[2]) objets.set(m[2], { octets: o.octets, depose: o.depose });
      else albums.set(o.cle, { octets: o.octets, depose: o.depose });
    }
    if (!page.curseur) {
      r.complete = true;
      break;
    }
    curseur = page.curseur;
  }
  if (r.complete) {
    if (courant) await juger(courant, objets, albums);
    // Les lignes des comptes dont R2 n'a aucun objet.
    r.objets +=
      (await c.db
        .prepare(
          `SELECT (SELECT COUNT(*) FROM photos WHERE account_id NOT IN (SELECT value FROM json_each(?1)))
                + (SELECT COUNT(*) FROM album_versions WHERE account_id NOT IN (SELECT value FROM json_each(?1))) AS n`,
        )
        .bind(JSON.stringify(vus))
        .first<number>("n")) ?? 0;
  }
  return r;
}

export async function passageDuJour(env: Env, deps: Dependances): Promise<void> {
  const c = ctxDuCron(env, deps, CRON_JOUR);
  if (!c) return;
  const { db, maintenant } = c;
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
  const budget: Budget = { restant: PHOTOS.operationsR2ParPassage };
  // Le cycle d'abord : un compte vidé qu'il condamne s'efface dans la foulée.
  const cycle = await passageCycle(c, budget, true);
  const { effaces, reportes } = await effacementsEnAttente(c, budget);
  // Les albums avant la réconciliation : ce qu'ils libèrent est relu juste après.
  const albums = await passageAlbums(c, budget);
  const rec = await reconcilier(c, PHOTOS.pagesReconciliation);
  const alertes = [];
  if (rec.compteurs || rec.objets || rec.reserves || rec.references) alertes.push("ecart_stockage");
  if (!rec.complete) alertes.push("reconciliation_incomplete");
  await signalerAlertes(c, alertes);
  deps.journal(
    JSON.stringify({
      cron: CRON_JOUR,
      purges: r.map((x) => x.meta.changes),
      effaces,
      reportes,
      cycle,
      albums,
      reconciliation: rec,
    }),
  );
}
