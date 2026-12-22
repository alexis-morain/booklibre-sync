-- Les comptes de synchronisation (S-s2). Aucun e-mail en clair hors de
-- `accounts` et des défis en cours ; aucun code ni jeton en clair (T15).

CREATE TABLE accounts (
  -- 128 bits d'aléa, en hexadécimal minuscule (32 caractères). Jamais reçu du
  -- client : toujours pris de la session (Y19).
  account_id TEXT PRIMARY KEY CHECK (length(account_id) = 32),
  -- Normalisé (NFC, minuscules, ≤ 254), unique (Y13).
  email TEXT NOT NULL UNIQUE CHECK (length(email) <= 254),
  cree_le TEXT NOT NULL,
  -- Remis à jour par toute synchronisation (Q24, Y45) ; null tant que rien n'a voyagé.
  last_sync_at TEXT,
  state TEXT NOT NULL CHECK (state IN ('actif', 'suppression_demandee')),
  -- L'acceptation des conditions de la synchronisation (Y14).
  conditions_version TEXT NOT NULL,
  conditions_acceptees_le TEXT NOT NULL,
  suppression_demandee_le TEXT
);

CREATE TABLE challenges (
  -- 128 bits d'aléa en base64url, 22 caractères.
  challenge_id TEXT PRIMARY KEY CHECK (length(challenge_id) = 22),
  type TEXT NOT NULL CHECK (type IN ('connexion', 'suppression')),
  email TEXT NOT NULL,
  -- HMAC-SHA256(CODE_PEPPER, challenge_id ‖ email ‖ code), en hexadécimal (Y11).
  code_hmac TEXT NOT NULL CHECK (length(code_hmac) = 64),
  essais INTEGER NOT NULL DEFAULT 0,
  cree_le TEXT NOT NULL,
  expire_le TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0 CHECK (used IN (0, 1))
);
CREATE INDEX challenges_email ON challenges (email, cree_le);
CREATE INDEX challenges_expire ON challenges (expire_le);

CREATE TABLE sessions (
  -- SHA-256 du jeton `bls1_…`, en hexadécimal (Y15).
  jeton_sha256 TEXT PRIMARY KEY CHECK (length(jeton_sha256) = 64),
  account_id TEXT NOT NULL REFERENCES accounts (account_id) ON DELETE CASCADE,
  appareil TEXT NOT NULL CHECK (length(appareil) BETWEEN 1 AND 64),
  plateforme TEXT NOT NULL CHECK (plateforme IN ('macos', 'windows', 'ios')),
  cree_le TEXT NOT NULL,
  last_used TEXT NOT NULL
);
CREATE INDEX sessions_compte ON sessions (account_id, cree_le);

-- Les compteurs des plafonds (Y9). `cle` ne porte jamais une IP ni un e-mail
-- en clair : seulement leur HMAC salé du jour. Purgés à 48 h.
CREATE TABLE compteurs (
  cle TEXT NOT NULL,
  tranche TEXT NOT NULL,
  n INTEGER NOT NULL,
  cree_le TEXT NOT NULL,
  PRIMARY KEY (cle, tranche)
);
CREATE INDEX compteurs_cree ON compteurs (cree_le);

-- La trace d'un compte effacé : le HMAC de son identifiant et la date,
-- gardés 12 mois.
CREATE TABLE suppressions (
  account_hmac TEXT PRIMARY KEY CHECK (length(account_hmac) = 64),
  efface_le TEXT NOT NULL
);

-- Les alertes (Y9 : un plafond global à 80 %), une par genre et par jour.
CREATE TABLE alertes (
  jour TEXT NOT NULL,
  genre TEXT NOT NULL,
  quand TEXT NOT NULL,
  PRIMARY KEY (jour, genre)
);
