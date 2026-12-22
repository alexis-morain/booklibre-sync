// Les photos d'un compte (S-s3, Y26 à Y34) : `begin` réserve et signe des PUT,
// `commit` relit, vérifie et range, `urls` signe des GET, `quota` dit la
// place. Le client ne donne que des empreintes et des identifiants d'envoi,
// passés à leur motif ; toute clé R2 est construite ici (Y27), toujours sous
// le compte de la session (Y19, Y26).

import { PHOTOS } from "./config";
import { signalerAlertes, type Session } from "./compte";
import { plus, type Ctx } from "./contexte";
import { indisponible, json, lireCorps, nonAuthentifie, requeteInvalide, seulement, tropDeDemandes } from "./http";
import { cleDuJour, hex } from "./ident";
import { prendre, rendre, trancheHeure, trancheJour } from "./plafonds";
import { formatDe, OCTETS_DE_TETE } from "./signatures";
import { cleFinale, cleProvisoire, FORME_ENVOI, FORME_SHA256 } from "./stockage";

/** Les corps des lots : 100 × `{"sha256":…,"size":…}` tiennent en 10 Ko. */
const CORPS_BEGIN = 16 * 1024;
const CORPS_LOT = 8 * 1024;

type Objet = Record<string, unknown>;
const estObjet = (v: unknown): v is Objet => typeof v === "object" && v !== null && !Array.isArray(v);

/** Une liste d'identifiants : 1 à `max`, tous au motif, sans doublon. */
function lireListe(v: unknown, max: number, motif: RegExp): string[] | null {
  if (!Array.isArray(v) || v.length < 1 || v.length > max) return null;
  const vus = new Set<string>();
  for (const x of v) {
    if (typeof x !== "string" || !motif.test(x) || vus.has(x)) return null;
    vus.add(x);
  }
  return [...vus];
}

export interface Quota {
  used_bytes: number;
  reserved_bytes: number;
  limit_bytes: number;
  photos: number;
}

export async function lireQuota(c: Ctx, accountId: string): Promise<Quota> {
  const r = await c.db
    .prepare(
      `SELECT octets_utilises AS u, octets_reserves AS r, (SELECT COUNT(*) FROM photos WHERE account_id = ?1) AS n
       FROM accounts WHERE account_id = ?1`,
    )
    .bind(accountId)
    .first<{ u: number; r: number; n: number }>();
  return { used_bytes: r?.u ?? 0, reserved_bytes: r?.r ?? 0, limit_bytes: PHOTOS.quotaCompte, photos: r?.n ?? 0 };
}

/** Tout appel réussi aux routes de photos est une synchronisation (Q24, Y45). */
export function synchronise(c: Ctx, accountId: string): D1PreparedStatement {
  return c.db.prepare("UPDATE accounts SET last_sync_at = ? WHERE account_id = ?").bind(c.iso, accountId);
}

export async function compteurDuCompte(c: Ctx, quoi: string, accountId: string, limite: number, pas: number) {
  const jour = trancheJour(c.maintenant);
  return { cle: await cleDuJour(c.cfg.poivre, jour, `${quoi}:${accountId}`), tranche: trancheHeure(c.maintenant), limite, pas };
}

/** Rend une réservation (un envoi refusé ou abandonné), en une instruction. */
function relacherReservation(c: Ctx, accountId: string, octets: number): D1PreparedStatement {
  return c.db.prepare("UPDATE accounts SET octets_reserves = MAX(0, octets_reserves - ?) WHERE account_id = ?").bind(octets, accountId);
}

/**
 * POST /v1/photos/begin `{ photos: [{ sha256, size }] }`, 1 à 100.
 *
 * Une photo déjà prête du compte : `present`. Un envoi en cours de la même
 * empreinte et de la même taille : repris (même `upload_id`, URL neuve,
 * réservation rallongée), sans réserver deux fois : c'est la reprise après
 * une coupure. Le reste réserve sa taille en **une** instruction D1, compte
 * et plafond global ensemble (Y29) ; un lot qui dépasse est refusé entier,
 * avec la place restante (507), ou 503 au plafond global (Y33). Rien n'est
 * signé avant la réservation.
 */
export async function begin(c: Ctx, s: Session, req: Request): Promise<Response> {
  const lu = await lireCorps(req, CORPS_BEGIN);
  if (!lu.ok) return lu.reponse;
  if (!seulement(lu.corps, ["photos"])) return requeteInvalide();
  const liste = lu.corps.photos;
  if (!Array.isArray(liste) || liste.length < 1 || liste.length > PHOTOS.lotBegin) return requeteInvalide();
  const items: { sha256: string; taille: number }[] = [];
  const vus = new Set<string>();
  for (const x of liste) {
    if (!estObjet(x) || !seulement(x, ["sha256", "size"])) return requeteInvalide();
    const { sha256, size } = x;
    if (typeof sha256 !== "string" || !FORME_SHA256.test(sha256) || vus.has(sha256)) return requeteInvalide();
    if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 1) return requeteInvalide();
    if (size > PHOTOS.tailleMax) return json(413, { error: "photo_too_large", max_bytes: PHOTOS.tailleMax });
    vus.add(sha256);
    items.push({ sha256, taille: size });
  }

  // Y34 : 600 photos annoncées par heure et par compte, le lot entier.
  const prise = await prendre(c.db, [await compteurDuCompte(c, "photos-annoncees", s.accountId, PHOTOS.annonceesHeure, items.length)], c.maintenant);
  if (!prise.ok) return tropDeDemandes();

  const empreintes = JSON.stringify(items.map((i) => i.sha256));
  const [presentes, enCours] = await c.db.batch<{ sha256: string; upload_id?: string; taille?: number }>([
    c.db.prepare("SELECT sha256 FROM photos WHERE account_id = ? AND sha256 IN (SELECT value FROM json_each(?))").bind(s.accountId, empreintes),
    c.db
      .prepare(
        `SELECT upload_id, sha256, taille FROM envois
         WHERE account_id = ? AND etat = 'attente' AND expire_le > ? AND sha256 IN (SELECT value FROM json_each(?))
         ORDER BY expire_le DESC`,
      )
      .bind(s.accountId, c.iso, empreintes),
  ]);
  const present = new Set(presentes!.results.map((r) => r.sha256));
  const tailles = new Map(items.map((i) => [i.sha256, i.taille]));
  const reprises = new Map<string, string>();
  for (const r of enCours!.results) {
    if (!reprises.has(r.sha256) && r.taille === tailles.get(r.sha256)) reprises.set(r.sha256, r.upload_id!);
  }
  const neufs = items.filter((i) => !present.has(i.sha256) && !reprises.has(i.sha256)).map((i) => ({ ...i, uploadId: hex(crypto.getRandomValues(new Uint8Array(16))) }));
  const total = neufs.reduce((n, i) => n + i.taille, 0);

  if (total > 0) {
    // Y29 et Y33 : une seule instruction, donc rien ne se glisse entre la
    // vérification et la prise ; deux lots concurrents ne dépassent jamais.
    const reserve = await c.db
      .prepare(
        `UPDATE accounts SET octets_reserves = octets_reserves + ?1
         WHERE account_id = ?2 AND state = 'actif'
           AND octets_utilises + octets_reserves + ?1 <= ?3
           AND (SELECT COALESCE(SUM(octets_utilises + octets_reserves), 0) FROM accounts) + ?1 <= ?4
         RETURNING octets_reserves`,
      )
      .bind(total, s.accountId, PHOTOS.quotaCompte, PHOTOS.plafondGlobal)
      .first();
    if (!reserve) {
      await rendre(c.db, prise.prises);
      const etat = await c.db
        .prepare("SELECT octets_utilises + octets_reserves AS n, state FROM accounts WHERE account_id = ?")
        .bind(s.accountId)
        .first<{ n: number; state: string }>();
      // Un compte qui vient de demander sa suppression : ni quota ni alerte.
      if (!etat || etat.state !== "actif") return nonAuthentifie();
      const disponible = Math.max(0, PHOTOS.quotaCompte - etat.n);
      if (total <= disponible) {
        await signalerAlertes(c, ["stockage_global"]);
        return indisponible();
      }
      return json(507, { error: "quota_exceeded", available_bytes: disponible, requested_bytes: total });
    }
    const global = await c.db.prepare("SELECT COALESCE(SUM(octets_utilises + octets_reserves), 0) AS n FROM accounts").first<number>("n");
    if ((global ?? 0) >= PHOTOS.plafondGlobal * 0.8) await signalerAlertes(c, ["stockage_global"]);
  }

  const expire = plus(c.maintenant, PHOTOS.reservationS);
  try {
    await c.db.batch([
      ...neufs.map((n) =>
        c.db
          .prepare("INSERT INTO envois (upload_id, account_id, sha256, taille, etat, cree_le, expire_le) VALUES (?, ?, ?, ?, 'attente', ?, ?)")
          .bind(n.uploadId, s.accountId, n.sha256, n.taille, c.iso, expire),
      ),
      ...[...reprises.values()].map((id) =>
        c.db.prepare("UPDATE envois SET expire_le = MAX(expire_le, ?) WHERE upload_id = ? AND etat = 'attente'").bind(expire, id),
      ),
      synchronise(c, s.accountId),
    ]);
  } catch (e) {
    if (total > 0) await relacherReservation(c, s.accountId, total).run();
    throw e;
  }

  const ids = new Map<string, string>([...reprises, ...neufs.map((n) => [n.sha256, n.uploadId] as [string, string])]);
  const expiresAt = plus(c.maintenant, PHOTOS.urlPutS);
  const photos = [];
  for (const i of items) {
    const id = ids.get(i.sha256);
    if (!id) {
      photos.push({ sha256: i.sha256, state: "present" });
      continue;
    }
    // Y28 : l'URL ne se garde ni ne se journalise ; elle ne vit que dans la réponse.
    const t = await c.stockage.urlPut(cleProvisoire(s.accountId, id), i.taille);
    photos.push({ sha256: i.sha256, state: "upload", upload_id: id, url: t.url, headers: t.entetes, expires_at: expiresAt });
  }
  return json(200, { photos, quota: await lireQuota(c, s.accountId) });
}

type Issue =
  | { state: "ready"; sha256: string }
  | { state: "rejected"; reason: "size_mismatch" | "hash_mismatch" | "unsupported_format" }
  | { state: "not_uploaded" | "retry" | "deferred" | "unknown" };

/** Relit un corps en flux : SHA-256 (`crypto.DigestStream`) et format des
 *  octets de tête. Un format refusé arrête la lecture tout de suite. */
async function relire(corps: ReadableStream<Uint8Array>): Promise<{ sha256: string } | { format: null }> {
  const flux = new crypto.DigestStream("SHA-256");
  // Un abandon rejette l'empreinte : la promesse est tenue d'avance.
  flux.digest.catch(() => {});
  const ecrivain = flux.getWriter();
  const lecteur = corps.getReader();
  let tete = new Uint8Array(0);
  let decide = false;
  for (;;) {
    const { done, value } = await lecteur.read();
    if (done) break;
    if (!decide) {
      const t = new Uint8Array(Math.min(OCTETS_DE_TETE, tete.length + value.byteLength));
      t.set(tete.subarray(0, t.length));
      t.set(value.subarray(0, t.length - tete.length), tete.length);
      tete = t;
      if (tete.length >= OCTETS_DE_TETE) {
        decide = true;
        if (!formatDe(tete)) {
          await lecteur.cancel();
          await ecrivain.abort();
          return { format: null };
        }
      }
    }
    await ecrivain.write(value);
  }
  if (!decide && !formatDe(tete)) {
    await ecrivain.abort();
    return { format: null };
  }
  await ecrivain.close();
  return { sha256: hex(await flux.digest) };
}

/**
 * Un envoi du lot (Y30). Le `commit` le prend d'abord (bail court, `attente`
 * → `verification`, atomique : deux `commit` du même envoi ne vérifient
 * jamais ensemble), puis : taille exacte, format en liste blanche, SHA-256
 * recalculé en flux, copie vers la clé finale **à l'ETag relu** (un PUT
 * glissé pendant la vérification fait échouer la copie), compteurs basculés
 * sur la taille vérifiée, provisoire supprimé. Refus : provisoire supprimé
 * aussitôt, réservation rendue.
 */
async function verifierEnvoi(c: Ctx, accountId: string, uploadId: string): Promise<Issue> {
  const pris = await c.db
    .prepare(
      `UPDATE envois SET etat = 'verification', expire_le = MAX(expire_le, ?1)
       WHERE upload_id = ?2 AND account_id = ?3 AND etat = 'attente' AND expire_le > ?4
       RETURNING sha256, taille`,
    )
    .bind(plus(c.maintenant, PHOTOS.bailCommitS), uploadId, accountId, c.iso)
    .first<{ sha256: string; taille: number }>();
  if (!pris) return { state: "unknown" };
  // Une exception (flux R2 rompu, liaison en panne) ne laisse jamais l'envoi
  // tenu : il revient en `attente`, et `begin` peut le reprendre.
  try {
    return await verifierPris(c, accountId, uploadId, pris);
  } catch {
    await c.db
      .prepare("UPDATE envois SET etat = 'attente' WHERE upload_id = ? AND etat = 'verification'")
      .bind(uploadId)
      .run()
      .catch(() => {});
    c.deps.journal(JSON.stringify({ evt: "commit_exception" }));
    return { state: "retry" };
  }
}

async function verifierPris(c: Ctx, accountId: string, uploadId: string, pris: { sha256: string; taille: number }): Promise<Issue> {
  const provisoire = cleProvisoire(accountId, uploadId);
  const tient = "EXISTS (SELECT 1 FROM envois WHERE upload_id = ? AND etat = 'verification')";
  const lacher = () => c.db.prepare("UPDATE envois SET etat = 'attente' WHERE upload_id = ? AND etat = 'verification'").bind(uploadId).run();
  const refuser = async (reason: "size_mismatch" | "hash_mismatch" | "unsupported_format"): Promise<Issue> => {
    await c.stockage.supprimer([provisoire]);
    await c.db.batch([
      c.db.prepare(`UPDATE accounts SET octets_reserves = MAX(0, octets_reserves - ?) WHERE account_id = ? AND ${tient}`).bind(pris.taille, accountId, uploadId),
      c.db.prepare("DELETE FROM envois WHERE upload_id = ? AND etat = 'verification'").bind(uploadId),
    ]);
    c.deps.journal(JSON.stringify({ evt: "photo_refusee", raison: reason }));
    return { state: "rejected", reason };
  };

  const objet = await c.stockage.lire(provisoire);
  if (!objet) {
    await lacher();
    return { state: "not_uploaded" };
  }
  if (objet.size !== pris.taille) {
    await objet.body.cancel();
    return refuser("size_mismatch");
  }
  const lu = await relire(objet.body);
  if (!("sha256" in lu)) return refuser("unsupported_format");
  if (lu.sha256 !== pris.sha256) return refuser("hash_mismatch");

  const finale = cleFinale(accountId, pris.sha256);
  const copie = await c.stockage.copier(provisoire, finale, objet.etag);
  if (copie !== "ok") {
    await lacher();
    c.deps.journal(JSON.stringify({ evt: "copie_r2", issue: copie }));
    return { state: "retry" };
  }
  const r = await c.db.batch([
    c.db
      .prepare(
        `UPDATE accounts SET octets_reserves = MAX(0, octets_reserves - ?1),
           octets_utilises = octets_utilises + CASE WHEN EXISTS (SELECT 1 FROM photos WHERE account_id = ?2 AND sha256 = ?3) THEN 0 ELSE ?1 END
         WHERE account_id = ?2 AND EXISTS (SELECT 1 FROM envois WHERE upload_id = ?4 AND etat = 'verification')`,
      )
      .bind(pris.taille, accountId, pris.sha256, uploadId),
    c.db
      .prepare(
        `INSERT INTO photos (account_id, sha256, taille, cree_le) SELECT ?, ?, ?, ? WHERE ${tient}
         ON CONFLICT (account_id, sha256) DO NOTHING`,
      )
      .bind(accountId, pris.sha256, pris.taille, c.iso, uploadId),
    c.db.prepare("DELETE FROM envois WHERE upload_id = ? AND etat = 'verification'").bind(uploadId),
  ]);
  await c.stockage.supprimer([provisoire]);
  if (r[2]!.meta.changes === 1) return { state: "ready", sha256: pris.sha256 };
  // Le bail a expiré et le cron a repris l'envoi pendant la copie : la photo
  // n'est prête que si une autre ligne la tient déjà.
  const existe = await c.db.prepare("SELECT 1 AS x FROM photos WHERE account_id = ? AND sha256 = ?").bind(accountId, pris.sha256).first();
  if (existe) return { state: "ready", sha256: pris.sha256 };
  await c.stockage.supprimer([finale]);
  return { state: "unknown" };
}

/**
 * POST /v1/photos/commit `{ upload_ids: [...] }`, 1 à 100. Chaque envoi rend
 * son issue : `ready`, `rejected` (avec la raison), `not_uploaded` (rien
 * reçu, l'envoi reste ouvert), `retry`, `deferred` (au-delà de ce qu'une
 * requête relit, à renvoyer) ou `unknown` (inconnu, expiré, déjà rangé, ou
 * d'un autre compte : la même issue, Y19).
 */
export async function commit(c: Ctx, s: Session, req: Request): Promise<Response> {
  const lu = await lireCorps(req, CORPS_LOT);
  if (!lu.ok) return lu.reponse;
  if (!seulement(lu.corps, ["upload_ids"])) return requeteInvalide();
  const ids = lireListe(lu.corps.upload_ids, PHOTOS.lotCommit, FORME_ENVOI);
  if (!ids) return requeteInvalide();
  const lignes = await c.db
    .prepare("SELECT upload_id, taille FROM envois WHERE account_id = ? AND upload_id IN (SELECT value FROM json_each(?))")
    .bind(s.accountId, JSON.stringify(ids))
    .all<{ upload_id: string; taille: number }>();
  const tailles = new Map(lignes.results.map((l) => [l.upload_id, l.taille]));
  let budget = PHOTOS.octetsParCommit;
  const results = [];
  for (const id of ids) {
    const t = tailles.get(id);
    let issue: Issue;
    if (t === undefined) issue = { state: "unknown" };
    else if (t > budget) issue = { state: "deferred" };
    else {
      budget -= t;
      issue = await verifierEnvoi(c, s.accountId, id);
    }
    results.push({ upload_id: id, ...issue });
  }
  await synchronise(c, s.accountId).run();
  return json(200, { results, quota: await lireQuota(c, s.accountId) });
}

/**
 * POST /v1/photos/urls `{ sha256: [...] }`, 1 à 50 : un GET présigné de
 * 15 minutes par photo prête du compte. Une empreinte inconnue du compte,
 * qu'un autre compte l'ait ou non, est dans `missing` (Y26).
 */
export async function urls(c: Ctx, s: Session, req: Request): Promise<Response> {
  const lu = await lireCorps(req, CORPS_LOT);
  if (!lu.ok) return lu.reponse;
  if (!seulement(lu.corps, ["sha256"])) return requeteInvalide();
  const empreintes = lireListe(lu.corps.sha256, PHOTOS.lotUrls, FORME_SHA256);
  if (!empreintes) return requeteInvalide();
  const prise = await prendre(c.db, [await compteurDuCompte(c, "urls-get", s.accountId, PHOTOS.urlsHeure, empreintes.length)], c.maintenant);
  if (!prise.ok) return tropDeDemandes();
  const lignes = await c.db
    .prepare("SELECT sha256 FROM photos WHERE account_id = ? AND sha256 IN (SELECT value FROM json_each(?))")
    .bind(s.accountId, JSON.stringify(empreintes))
    .all<{ sha256: string }>();
  const pretes = new Set(lignes.results.map((l) => l.sha256));
  const trouvees = [];
  const missing = [];
  for (const e of empreintes) {
    if (pretes.has(e)) trouvees.push({ sha256: e, url: await c.stockage.urlGet(cleFinale(s.accountId, e)) });
    else missing.push(e);
  }
  await synchronise(c, s.accountId).run();
  return json(200, { urls: trouvees, missing, expires_at: plus(c.maintenant, PHOTOS.urlGetS) });
}

/** GET /v1/quota : la place sur 5 Go, et le nombre de photos prêtes. */
export async function quota(c: Ctx, s: Session): Promise<Response> {
  await synchronise(c, s.accountId).run();
  return json(200, await lireQuota(c, s.accountId));
}
