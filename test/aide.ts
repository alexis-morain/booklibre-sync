// Les outils des tests : un faux binding `send_email` qui relève ses envois,
// une horloge réglable, un journal relu, et l'appel d'une route.

import { env } from "cloudflare:test";
import type { Env } from "../src/config";
import { passageDuJour } from "../src/crons";
import { traiter } from "../src/routes";

export interface Envoye {
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** Une fausse liaison `send_email` : elle garde ce qu'on lui envoie. */
export function fauxEmail(echoue = false): SendEmail & { envoyes: Envoye[] } {
  const envoyes: Envoye[] = [];
  return {
    envoyes,
    send: async (m: unknown) => {
      if (echoue) throw Object.assign(new Error("refus simulé"), { code: "E_DAILY_LIMIT_EXCEEDED" });
      envoyes.push(m as Envoye);
      return { messageId: `faux-${envoyes.length}` };
    },
  } as unknown as SendEmail & { envoyes: Envoye[] };
}

export const TABLES = ["sessions", "challenges", "accounts", "compteurs", "suppressions", "alertes"];

export async function viderBase(): Promise<void> {
  await env.DB.batch(TABLES.map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
}

export interface Banc {
  env: Env;
  email: SendEmail & { envoyes: Envoye[] };
  journal: string[];
  /** L'heure de la prochaine requête ; avance à la main. */
  horloge: { maintenant: Date };
  appel: (methode: string, chemin: string, corps?: unknown, entetes?: Record<string, string>) => Promise<Response>;
  /** Attend le travail laissé à `ctx.waitUntil`. */
  regler: () => Promise<void>;
  cron: () => Promise<void>;
  /** Le dernier code envoyé à cette adresse, lu dans l'e-mail. */
  dernierCode: (a: string) => string;
}

export function banc(surcharge: Partial<Record<keyof Env, unknown>> = {}, emailBinding = fauxEmail()): Banc {
  const journal: string[] = [];
  const attentes: Promise<unknown>[] = [];
  const horloge = { maintenant: new Date("2026-12-22T10:00:00.000Z") };
  const e = { ...env, EMAIL: emailBinding, ...surcharge } as Env;
  const deps = {
    maintenant: () => new Date(horloge.maintenant),
    journal: (l: string) => void journal.push(l),
    attendre: (p: Promise<unknown>) => void attentes.push(p),
  };
  const b: Banc = {
    env: e,
    email: emailBinding,
    journal,
    horloge,
    appel: async (methode, chemin, corps, entetes = {}) => {
      const init: RequestInit = { method: methode, headers: { "cf-connecting-ip": "203.0.113.7", ...entetes } };
      if (corps !== undefined) {
        init.body = typeof corps === "string" ? corps : JSON.stringify(corps);
        (init.headers as Record<string, string>)["content-type"] ??= "application/json";
      }
      const r = await traiter(new Request(`https://sync.test${chemin}`, init), e, deps);
      await b.regler();
      return r;
    },
    regler: async () => {
      while (attentes.length) await attentes.shift();
    },
    cron: async () => {
      await passageDuJour(e, deps);
      await b.regler();
    },
    dernierCode: (a) => {
      const m = [...emailBinding.envoyes].reverse().find((x) => x.to === a);
      const code = m?.text.match(/\b(\d{6})\b/)?.[1];
      if (!code) throw new Error("aucun code envoyé à cette adresse");
      return code;
    },
  };
  return b;
}

export const APPAREIL = { device_name: "Mac d'essai", platform: "macos", accept_terms: "2026-12-22", lang: "fr" };

/** Une connexion complète : start, code lu dans l'e-mail, verify. Rend le jeton. */
export async function connecter(b: Banc, a: string, appareil: Record<string, string> = APPAREIL, ip = "203.0.113.7"): Promise<string> {
  const s = await b.appel("POST", "/v1/auth/start", { email: a }, { "cf-connecting-ip": ip });
  if (s.status !== 202) throw new Error(`start : ${s.status}`);
  const { challenge_id } = (await s.json()) as { challenge_id: string };
  const v = await b.appel("POST", "/v1/auth/verify", { challenge_id, code: b.dernierCode(a), ...appareil }, { "cf-connecting-ip": ip });
  if (v.status !== 200) throw new Error(`verify : ${v.status}`);
  return ((await v.json()) as { token: string }).token;
}

export function porteur(jeton: string): Record<string, string> {
  return { authorization: `Bearer ${jeton}` };
}

/** Avance l'horloge de tant de secondes. */
export function avancer(b: Banc, secondes: number): void {
  b.horloge.maintenant = new Date(b.horloge.maintenant.getTime() + secondes * 1000);
}
