// La configuration du Worker. Une variable absente ou mal formée ne se
// remplace jamais par un défaut : le Worker rend 503 (Y20).

export interface Env {
  DB: D1Database;
  MODE?: unknown;
}

export type Mode = "sandbox" | "reel";

export interface Config {
  mode: Mode;
}

export function lireConfig(env: Env): Config | null {
  const mode = env.MODE === "sandbox" || env.MODE === "reel" ? env.MODE : null;
  return mode ? { mode } : null;
}
