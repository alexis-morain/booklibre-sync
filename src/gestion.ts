// Le SQL des gestes d'Alexis sur un compte (Y47), pour scripts/compte.mjs :
// aucune route ne l'appelle. `wrangler d1 execute` ne prend pas de paramètres :
// les valeurs s'écrivent en littéraux SQL, échappés ici et nulle part ailleurs.

import { REARME } from "./rearme.ts";

export const MOTIF_MAX = 500;

function litteral(v: string): string {
  if (/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(v)) throw new Error("caractère invisible ou de contrôle");
  return `'${v.replaceAll("'", "''")}'`;
}

/** Un compte, par son identifiant ou son adresse (normalisée comme à l'entrée). */
function cible(compte: string): string {
  if (/^[0-9a-f]{32}$/.test(compte)) return `account_id = '${compte}'`;
  const email = compte.trim().normalize("NFC").toLowerCase();
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw new Error("compte : une adresse ou un account_id");
  return `email = ${litteral(email)}`;
}

/** Gèle un compte actif. Il ne sert plus, rien ne l'efface, et le cron du
 *  quart d'heure envoie le motif. Refusé pendant un effacement de copie. */
export function sqlGeler(compte: string, motif: string, iso: string): string {
  const m = motif.trim();
  if (m === "" || [...m].length > MOTIF_MAX) throw new Error(`motif : de 1 à ${MOTIF_MAX} caractères`);
  return `UPDATE accounts SET ${REARME}, gele_le = ${litteral(iso)}, gele_motif = ${litteral(m)}, gele_mail_le = NULL WHERE ${cible(compte)} AND state = 'actif' AND gele_le IS NULL AND purge_le IS NULL RETURNING account_id`;
}

/** Rend le compte à son usage. Les six mois repartent de ce jour : un gel
 *  long ne doit pas finir en effacement le lendemain. */
export function sqlDegeler(compte: string, iso: string): string {
  return `UPDATE accounts SET ${REARME}, last_sync_at = ${litteral(iso)}, gele_le = NULL, gele_motif = NULL, gele_mail_le = NULL WHERE ${cible(compte)} AND gele_le IS NOT NULL RETURNING account_id`;
}

/** Redonne des essais à un e-mail en échec ou incertain, une fois la cause
 *  comprise. Un e-mail incertain peut alors partir une seconde fois. */
export function sqlRelancer(compte: string): string {
  return `UPDATE accounts SET videe_mail_du = COALESCE(videe_mail_du, CASE WHEN envoi_pris_le IS NOT NULL THEN videe_le END), envoi_pris_le = NULL, envoi_essais = 0, envoi_echec_le = NULL WHERE ${cible(compte)} AND envoi_essais > 0 RETURNING account_id`;
}

/** L'état d'un compte, sans ses albums. */
export function sqlVoir(compte: string): string {
  return `SELECT account_id, langue, state, cree_le, last_sync_at, octets_utilises, j30_le, j7_le, echeance_le, videe_le, gele_le, gele_mail_le FROM accounts WHERE ${cible(compte)}`;
}

/** Les comptes dont un e-mail est bloqué : les alertes n'en nomment aucun. */
export const SQL_BLOQUES =
  "SELECT account_id, envoi_essais, envoi_echec_le, envoi_pris_le, j30_le, j7_le, videe_le, gele_le FROM accounts WHERE envoi_essais >= 4 ORDER BY account_id";
