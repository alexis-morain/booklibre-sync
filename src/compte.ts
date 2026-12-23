// Les défis (codes), les sessions et l'effacement d'un compte.

import { CODE_DUREE_S, CODE_ESSAIS, PLAFONDS, SESSION_ABSOLUE_J, SESSION_GLISSANTE_J, SESSIONS_PAR_COMPTE } from "./config";
import { JOUR_S, plus, type Ctx } from "./contexte";
import { envoyer, envoyerAlerte } from "./courriels";
import type { Langue, Plateforme } from "./entrees";
import { codeRefuse, compteSuspendu, indisponible, Refus, tropDeDemandes } from "./http";
import {
  cleDuJour,
  codeNeuf,
  defiNeuf,
  egauxEnTempsConstant,
  FORME_CODE,
  FORME_DEFI,
  hmacCode,
  ipComptee,
  jetonNeuf,
  jetonPresente,
  sha256Hex,
  traceSuppression,
} from "./ident";
import { prefixeCompte, type Stockage } from "./stockage";
import { ajouter, lire, prendre, prendreIntervalle, rendre, trancheHeure, trancheJour, type Compteur } from "./plafonds";

export type TypeDefi = "connexion" | "suppression";

/** L'IP de la requête, telle que les compteurs la comptent. */
export function ipDe(req: Request): string {
  return ipComptee(req.headers.get("cf-connecting-ip") ?? "absente");
}

/** Une alerte de plafond global, une fois par jour et par genre (Y9). */
export async function signalerAlertes(c: Ctx, genres: readonly string[]): Promise<void> {
  for (const genre of genres) {
    const r = await c.db
      .prepare("INSERT INTO alertes (jour, genre, quand) VALUES (?, ?, ?) ON CONFLICT (jour, genre) DO NOTHING")
      .bind(c.iso.slice(0, 10), genre, c.iso)
      .run();
    if (r.meta.changes !== 1) continue;
    c.deps.journal(JSON.stringify({ alerte: genre }));
    if (c.cfg.alerteDestinataire) c.deps.attendre(envoyerAlerte(c.envoi, c.cfg.alerteDestinataire, genre));
  }
}

/** Les compteurs d'un e-mail parti vers une adresse : par adresse (jour)
 *  et global. Un e-mail de nouvel appareil les prend aussi (Y17). */
async function compteursEnvoi(c: Ctx, email: string): Promise<Compteur[]> {
  const jour = trancheJour(c.maintenant);
  return [
    { cle: await cleDuJour(c.cfg.poivre, jour, `start-email:${email}`), tranche: jour, limite: PLAFONDS.startParEmailJour },
    { cle: "emails-global", tranche: jour, limite: c.cfg.emailsParJour, global: "emails_global" },
  ];
}

/**
 * Une demande de code (`start` et `account/delete/start`) : les plafonds,
 * puis un défi neuf qui rend tous les autres de l'adresse caducs (un seul
 * valide, Y8), puis l'e-mail après la réponse. Le travail ne dépend jamais de
 * l'existence d'un compte (Y7) : `accounts` n'est pas lu.
 */
export async function demanderCode(c: Ctx, type: TypeDefi, email: string, langue: Langue, ip: string): Promise<Response | { challengeId: string }> {
  const jour = trancheJour(c.maintenant);
  const heure = trancheHeure(c.maintenant);
  const p = c.cfg.poivre;
  const [parAdresse, global] = await compteursEnvoi(c, email);
  const compteurs: Compteur[] = [
    { cle: await cleDuJour(p, jour, `start-email:${email}`), tranche: heure, limite: PLAFONDS.startParEmailHeure },
    parAdresse!,
    { cle: await cleDuJour(p, jour, `start-ip:${ip}`), tranche: heure, limite: PLAFONDS.startParIpHeure },
    { cle: await cleDuJour(p, jour, `start-ip:${ip}`), tranche: jour, limite: PLAFONDS.startParIpJour },
    global!,
  ];
  const prise = await prendre(c.db, compteurs, c.maintenant);
  if (!prise.ok) return prise.global ? indisponible() : tropDeDemandes();
  if (!(await prendreIntervalle(c.db, await cleDuJour(p, jour, `start-email:${email}`), c.maintenant, PLAFONDS.startParEmailSecondes))) {
    await rendre(c.db, prise.prises);
    return tropDeDemandes();
  }
  const challengeId = defiNeuf();
  const code = codeNeuf();
  const h = await hmacCode(p, challengeId, email, code);
  await c.db.batch([
    c.db.prepare("UPDATE challenges SET used = 1 WHERE email = ? AND used = 0").bind(email),
    c.db
      .prepare("INSERT INTO challenges (challenge_id, type, email, code_hmac, essais, cree_le, expire_le, used) VALUES (?, ?, ?, ?, 0, ?, ?, 0)")
      .bind(challengeId, type, email, h, c.iso, plus(c.maintenant, CODE_DUREE_S)),
  ]);
  c.deps.attendre(envoyer(c.envoi, email, { genre: type === "connexion" ? "code_connexion" : "code_suppression", code }, langue));
  await signalerAlertes(c, prise.alertes);
  return { challengeId };
}

/** Un défi dont le code est juste : `marquer` le sert, une seule fois, par
 *  un UPDATE atomique (Y8) ; faux si une autre vérification l'a servi avant. */
export interface Essai {
  email: string;
  marquer: () => Promise<boolean>;
}

/**
 * Un essai de code (Y8, Y11, Y12). L'essai se compte d'abord, atomiquement,
 * et seulement sur un défi du bon type, non servi, non expiré, sous cinq
 * essais ; le HMAC se calcule dans tous les cas, puis se compare en temps
 * constant. Mauvais code, défi inconnu, expiré, épuisé ou servi : la même
 * réponse.
 */
export async function essayerCode(c: Ctx, type: TypeDefi, challengeId: unknown, code: unknown): Promise<Essai | Response> {
  const forme = typeof challengeId === "string" && FORME_DEFI.test(challengeId) && typeof code === "string" && FORME_CODE.test(code);
  const ligne = forme
    ? await c.db
        .prepare(
          `UPDATE challenges SET essais = essais + 1
           WHERE challenge_id = ? AND type = ? AND used = 0 AND essais < ? AND expire_le > ?
           RETURNING email, code_hmac`,
        )
        .bind(challengeId, type, CODE_ESSAIS, c.iso)
        .first<{ email: string; code_hmac: string }>()
    : null;
  const calcule = await hmacCode(
    c.cfg.poivre,
    forme ? (challengeId as string) : "x".repeat(22),
    ligne?.email ?? "personne@booklibre.invalid",
    forme ? (code as string) : "000000",
  );
  const juste = egauxEnTempsConstant(calcule, ligne?.code_hmac ?? "");
  if (!ligne) return codeRefuse();
  const jour = trancheJour(c.maintenant);
  const cleEchecs = await cleDuJour(c.cfg.poivre, jour, `echecs:${ligne.email}`);
  // Dix échecs dans l'heure sur cette adresse : plus aucun essai ne compte.
  if ((await lire(c.db, cleEchecs, trancheHeure(c.maintenant))) >= PLAFONDS.echecsParEmailHeure) return tropDeDemandes();
  if (!juste) {
    await ajouter(c.db, cleEchecs, trancheHeure(c.maintenant), c.maintenant);
    return codeRefuse();
  }
  const id = challengeId as string;
  return {
    email: ligne.email,
    marquer: async () => {
      const r = await c.db.prepare("UPDATE challenges SET used = 1 WHERE challenge_id = ? AND used = 0").bind(id).run();
      return r.meta.changes === 1;
    },
  };
}

/** Les plafonds d'une vérification, par IP (Y9). */
export async function prendreVerification(c: Ctx, ip: string): Promise<Response | null> {
  const jour = trancheJour(c.maintenant);
  const p = await prendre(
    c.db,
    [{ cle: await cleDuJour(c.cfg.poivre, jour, `verif-ip:${ip}`), tranche: trancheHeure(c.maintenant), limite: PLAFONDS.verificationsParIpHeure }],
    c.maintenant,
  );
  return p.ok ? null : tropDeDemandes();
}

/** Les plafonds d'une création de compte (Y10). */
export async function prendreCreation(c: Ctx, ip: string): Promise<{ ok: true; prises: Compteur[] } | { ok: false; reponse: Response }> {
  const jour = trancheJour(c.maintenant);
  const p = await prendre(
    c.db,
    [
      { cle: await cleDuJour(c.cfg.poivre, jour, `comptes-ip:${ip}`), tranche: jour, limite: PLAFONDS.comptesParIpJour },
      { cle: "comptes-global", tranche: jour, limite: PLAFONDS.comptesGlobalJour, global: "comptes_global" },
    ],
    c.maintenant,
  );
  if (!p.ok) return { ok: false, reponse: p.global ? indisponible() : tropDeDemandes() };
  await signalerAlertes(c, p.alertes);
  return { ok: true, prises: p.prises };
}

/** L'e-mail de nouvel appareil (Y17), compté dans les plafonds d'envoi ;
 *  au plafond, il ne part pas et le journal le dit. */
export async function signalerNouvelAppareil(c: Ctx, email: string, appareil: string, plateforme: Plateforme, langue: Langue): Promise<void> {
  const p = await prendre(c.db, await compteursEnvoi(c, email), c.maintenant);
  if (!p.ok) {
    c.deps.journal(JSON.stringify({ evt: "nouvel_appareil_plafonne" }));
    return;
  }
  c.deps.attendre(envoyer(c.envoi, email, { genre: "nouvel_appareil", appareil, plateforme, quand: c.iso }, langue));
  await signalerAlertes(c, p.alertes);
}

/** Une session neuve (Y15) : le jeton n'est rendu qu'une fois, la base ne
 *  garde que son SHA-256. Une session par appareil : si l'app présente encore
 *  son ancien jeton (`Authorization`, même expiré, tant qu'il est connu), cette
 *  session-là tombe dans la même transaction (arbitrage du 22/12). Sinon, au-delà
 *  de vingt, la plus ancienne tombe. */
export async function ouvrirSession(c: Ctx, accountId: string, appareil: string, plateforme: Plateforme, ancien: string | null): Promise<string> {
  const jeton = jetonNeuf();
  await c.db.batch([
    // Détenir le jeton suffit à le révoquer, quel que soit son compte.
    c.db.prepare("DELETE FROM sessions WHERE jeton_sha256 = ?").bind(ancien ? await sha256Hex(ancien) : ""),
    c.db
      .prepare("INSERT INTO sessions (jeton_sha256, account_id, appareil, plateforme, cree_le, last_used) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(await sha256Hex(jeton), accountId, appareil, plateforme, c.iso, c.iso),
    c.db
      .prepare(
        `DELETE FROM sessions WHERE account_id = ? AND jeton_sha256 NOT IN
           (SELECT jeton_sha256 FROM sessions WHERE account_id = ? ORDER BY cree_le DESC, jeton_sha256 LIMIT ?)`,
      )
      .bind(accountId, accountId, SESSIONS_PAR_COMPTE),
  ]);
  return jeton;
}

export interface Session {
  accountId: string;
  jetonSha256: string;
  email: string;
  /** Le nom et la plateforme de l'appareil de la session : ce qu'un conflit
   *  d'album montre (Y39). */
  appareil: string;
  plateforme: string;
}

/**
 * La session d'une requête (Y15, Y19) : `Authorization: Bearer` seul, un
 * compte actif, 90 jours depuis le dernier usage, 365 depuis la création.
 * Une session expirée s'efface. L'`account_id` ne vient que d'ici.
 */
export async function authentifier(c: Ctx, req: Request): Promise<Session | null> {
  const jeton = jetonPresente(req);
  if (!jeton) return null;
  const sha = await sha256Hex(jeton);
  const s = await c.db
    .prepare(
      `SELECT s.account_id, s.cree_le, s.last_used, s.appareil, s.plateforme, a.state, a.email, a.gele_le, a.purge_le
       FROM sessions s JOIN accounts a ON a.account_id = s.account_id WHERE s.jeton_sha256 = ?`,
    )
    .bind(sha)
    .first<{ account_id: string; cree_le: string; last_used: string; appareil: string; plateforme: string; state: string; email: string; gele_le: string | null; purge_le: string | null }>();
  if (!s) return null;
  const glissante = plus(c.maintenant, -SESSION_GLISSANTE_J * JOUR_S);
  const absolue = plus(c.maintenant, -SESSION_ABSOLUE_J * JOUR_S);
  if (s.last_used <= glissante || s.cree_le <= absolue || s.state !== "actif") {
    await c.db.prepare("DELETE FROM sessions WHERE jeton_sha256 = ?").bind(sha).run();
    return null;
  }
  // Suspendu (Y47) : aucune route ne sert, pas même la suppression. Copie en
  // cours d'effacement (Y46) : l'app réessaie un peu plus tard.
  if (s.gele_le !== null) throw new Refus(compteSuspendu());
  if (s.purge_le !== null) throw new Refus(indisponible());
  await c.db.prepare("UPDATE sessions SET last_used = ? WHERE jeton_sha256 = ?").bind(c.iso, sha).run();
  return { accountId: s.account_id, jetonSha256: sha, email: s.email, appareil: s.appareil, plateforme: s.plateforme };
}

/**
 * Les étapes d'effacement hors D1, dans l'ordre, avant les lignes D1. Une
 * étape qui lève arrête l'effacement : le compte reste `suppression_demandee`
 * et le cron reprend. `ETAPES_EFFACEMENT` porte les étapes fixes (les tests y
 * ajoutent une panne) ; l'effacement R2 se compose par `etapesEffacement`,
 * qui a besoin du bucket.
 */
export type EtapeEffacement = (db: D1Database, accountId: string) => Promise<void>;
export const ETAPES_EFFACEMENT: EtapeEffacement[] = [];

/** Les opérations R2 qu'un effacement peut encore faire dans cette
 *  invocation (listes et suppressions), partagées entre les comptes. */
export interface Budget {
  restant: number;
}

/** L'effacement de tout `a/<id>/` et `u/<id>/`, par lots de 1 000 clés (§2
 *  point 8 de S-s3). Budget épuisé : lève, et le cron reprend là où la liste
 *  en est (les clés effacées ne reviennent pas). */
export function effacerStockage(stockage: Stockage, budget: Budget): EtapeEffacement {
  return async (_db, accountId) => {
    for (const prefixe of prefixeCompte(accountId)) {
      for (;;) {
        if (budget.restant < 2) throw new Error("effacement R2 à reprendre");
        budget.restant -= 1;
        const { objets } = await stockage.lister(prefixe);
        if (objets.length === 0) break;
        budget.restant -= 1;
        await stockage.supprimer(objets.map((o) => o.cle));
      }
    }
  };
}

export function etapesEffacement(stockage: Stockage, budget: Budget): EtapeEffacement[] {
  return [effacerStockage(stockage, budget), ...ETAPES_EFFACEMENT];
}

/** Efface un compte en `suppression_demandee` (Y24) : les étapes, puis ses
 *  sessions, ses défis et sa ligne, et la trace HMAC de son identifiant. Vrai
 *  si le compte est effacé. */
export async function effacerCompte(db: D1Database, poivre: string, accountId: string, iso: string, etapes = ETAPES_EFFACEMENT): Promise<boolean> {
  const a = await db
    .prepare("SELECT email FROM accounts WHERE account_id = ? AND state = 'suppression_demandee'")
    .bind(accountId)
    .first<{ email: string }>();
  if (!a) return false;
  for (const etape of etapes) await etape(db, accountId);
  await db.batch([
    db.prepare("DELETE FROM sessions WHERE account_id = ?").bind(accountId),
    db.prepare("DELETE FROM envois WHERE account_id = ?").bind(accountId),
    db.prepare("DELETE FROM photos WHERE account_id = ?").bind(accountId),
    db.prepare("DELETE FROM album_versions WHERE account_id = ?").bind(accountId),
    db.prepare("DELETE FROM albums WHERE account_id = ?").bind(accountId),
    db.prepare("DELETE FROM liens_garde WHERE account_id = ?").bind(accountId),
    db.prepare("DELETE FROM challenges WHERE email = ?").bind(a.email),
    db.prepare("DELETE FROM accounts WHERE account_id = ? AND state = 'suppression_demandee'").bind(accountId),
    db.prepare("INSERT INTO suppressions (account_hmac, efface_le) VALUES (?, ?) ON CONFLICT (account_hmac) DO NOTHING").bind(
      await traceSuppression(poivre, accountId),
      iso,
    ),
  ]);
  return true;
}
