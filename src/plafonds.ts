// Les compteurs des plafonds (Y9, Y10, Y17), en D1. Chaque prise est un seul
// UPSERT atomique, dont on lit la ligne rendue : rien de rendu, plafond
// atteint. Un refus rend les places déjà prises par la même demande (piège du
// relais, 13/10). Les clés sont des HMAC salés du jour (`cleDuJour`).

import { SEUIL_ALERTE } from "./config";

export interface Compteur {
  /** La clé, déjà hachée (ou un nom global, sans donnée personnelle). */
  cle: string;
  /** La tranche : `2026-12-22T14` (heure) ou `2026-12-22` (jour). */
  tranche: string;
  limite: number;
  /** Plafond global : 503 au lieu de 429, et alerte à 80 % (Y9). */
  global?: string;
  /** Les places prises d'un coup (un lot de photos) ; une par défaut. */
  pas?: number;
}

export function trancheHeure(maintenant: Date): string {
  return maintenant.toISOString().slice(0, 13);
}
export function trancheJour(maintenant: Date): string {
  return maintenant.toISOString().slice(0, 10);
}

/** Prend une place ; rend le nouveau compte, ou null au plafond. */
async function prendreUn(db: D1Database, c: Compteur, iso: string): Promise<number | null> {
  const pas = c.pas ?? 1;
  const r = await db
    .prepare(
      `INSERT INTO compteurs (cle, tranche, n, cree_le) SELECT ?1, ?2, ?3, ?4 WHERE ?3 <= ?5
       ON CONFLICT (cle, tranche) DO UPDATE SET n = n + excluded.n WHERE n + excluded.n <= ?5
       RETURNING n`,
    )
    .bind(c.cle, c.tranche, pas, iso, c.limite)
    .first<number>("n");
  return r ?? null;
}

export async function rendre(db: D1Database, prises: readonly Compteur[]): Promise<void> {
  if (prises.length === 0) return;
  await db.batch(prises.map((c) => db.prepare("UPDATE compteurs SET n = MAX(0, n - ?) WHERE cle = ? AND tranche = ?").bind(c.pas ?? 1, c.cle, c.tranche)));
}

export type Prise =
  | { ok: true; prises: Compteur[]; alertes: string[] }
  | { ok: false; global: boolean };

/** Prend une place dans chaque compteur, dans l'ordre. Au premier refus, rend
 *  les places prises et dit si le refus vient d'un plafond global. Les
 *  plafonds globaux qui viennent de franchir 80 % sont nommés dans `alertes`. */
export async function prendre(db: D1Database, compteurs: readonly Compteur[], maintenant: Date): Promise<Prise> {
  const iso = maintenant.toISOString();
  const prises: Compteur[] = [];
  const alertes: string[] = [];
  for (const c of compteurs) {
    const n = await prendreUn(db, c, iso);
    if (n === null) {
      await rendre(db, prises);
      return { ok: false, global: c.global !== undefined };
    }
    prises.push(c);
    if (c.global && n >= Math.ceil(c.limite * SEUIL_ALERTE)) alertes.push(c.global);
  }
  return { ok: true, prises, alertes };
}

/** Le compte courant d'un compteur, sans rien prendre. */
export async function lire(db: D1Database, cle: string, tranche: string): Promise<number> {
  return (await db.prepare("SELECT n FROM compteurs WHERE cle = ? AND tranche = ?").bind(cle, tranche).first<number>("n")) ?? 0;
}

/** Ajoute un au compteur, sans plafond (les échecs de vérification). */
export async function ajouter(db: D1Database, cle: string, tranche: string, maintenant: Date): Promise<void> {
  await db
    .prepare(`INSERT INTO compteurs (cle, tranche, n, cree_le) VALUES (?, ?, 1, ?) ON CONFLICT (cle, tranche) DO UPDATE SET n = n + 1`)
    .bind(cle, tranche, maintenant.toISOString())
    .run();
}

/**
 * Le plafond d'une demande par minute et par e-mail : la tranche `dernier`
 * garde la seconde de la dernière demande acceptée, et l'UPSERT ne passe que
 * si elle est assez ancienne. Atomique comme les autres. Prise en dernier :
 * elle ne se rend pas.
 */
export async function prendreIntervalle(db: D1Database, cle: string, maintenant: Date, secondes: number): Promise<boolean> {
  const t = Math.floor(maintenant.getTime() / 1000);
  const r = await db
    .prepare(
      `INSERT INTO compteurs (cle, tranche, n, cree_le) VALUES (?, 'dernier', ?, ?)
       ON CONFLICT (cle, tranche) DO UPDATE SET n = excluded.n, cree_le = excluded.cree_le WHERE n <= ?
       RETURNING n`,
    )
    .bind(cle, t, maintenant.toISOString(), t - secondes)
    .first<number>("n");
  return r !== null;
}
