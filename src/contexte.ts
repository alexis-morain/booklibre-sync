// Ce que chaque geste reçoit : la configuration vérifiée, la base, l'horloge
// figée au début de la requête, le journal et `ctx.waitUntil`.

import type { Config } from "./config";
import type { Envoi } from "./courriels";
import { creerStockage, type Stockage } from "./stockage";

export interface Dependances {
  maintenant: () => Date;
  /** Une ligne JSON, jamais un e-mail, une IP, un jeton ni un code (Y50). */
  journal: (ligne: string) => void;
  /** `ctx.waitUntil` du Worker : le travail après la réponse (Y7). */
  attendre: (p: Promise<unknown>) => void;
  /** Le transport des appels S3 signés (la copie) : `fetch`, remplacé en
   *  test, miniflare n'ayant pas d'API S3. */
  transportR2?: typeof fetch;
}

export interface Ctx {
  cfg: Config;
  db: D1Database;
  deps: Dependances;
  maintenant: Date;
  iso: string;
  envoi: Envoi;
  stockage: Stockage;
}

export function creerCtx(cfg: Config, db: D1Database, deps: Dependances): Ctx {
  const maintenant = deps.maintenant();
  return {
    cfg,
    db,
    deps,
    maintenant,
    iso: maintenant.toISOString(),
    envoi: { binding: cfg.email, de: cfg.expediteur, mode: cfg.mode, journal: deps.journal },
    stockage: creerStockage(cfg.photos, cfg.r2, deps.transportR2),
  };
}

export function plus(d: Date, secondes: number): string {
  return new Date(d.getTime() + secondes * 1000).toISOString();
}

export const JOUR_S = 86_400;
