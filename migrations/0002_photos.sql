-- Les photos d'un compte (S-s3). Les octets vivent dans R2 (liaison PHOTOS) :
-- clé finale `a/<account_id>/p/<sha256>`, provisoire `u/<account_id>/<upload_id>`.
-- Aucune clé n'est stockée : le Worker les construit (Y27).

-- Le quota (Y29) : ce que les photos prêtes occupent, et ce que les envois en
-- cours ont réservé. La réservation est un seul UPDATE qui vérifie le compte
-- et le plafond global (somme de toutes les lignes) dans la même instruction.
ALTER TABLE accounts ADD COLUMN octets_utilises INTEGER NOT NULL DEFAULT 0 CHECK (octets_utilises >= 0);
ALTER TABLE accounts ADD COLUMN octets_reserves INTEGER NOT NULL DEFAULT 0 CHECK (octets_reserves >= 0);

-- Une photo prête : vérifiée (taille, SHA-256, signature) et copiée sous sa clé
-- finale. Unique par compte et empreinte ; jamais partagée entre comptes (Y26).
CREATE TABLE photos (
  account_id TEXT NOT NULL REFERENCES accounts (account_id) ON DELETE CASCADE,
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  taille INTEGER NOT NULL CHECK (taille > 0),
  cree_le TEXT NOT NULL,
  PRIMARY KEY (account_id, sha256)
) WITHOUT ROWID;

-- Un envoi annoncé par `begin` : sa réservation de quota vit tant qu'il vit
-- (2 h, Y32). `verification` : un `commit` le tient (bail court), personne
-- d'autre ne le prend. Ni l'URL présignée ni la clé ne sont gardées (Y28).
CREATE TABLE envois (
  -- 128 bits d'aléa, en hexadécimal minuscule.
  upload_id TEXT PRIMARY KEY CHECK (length(upload_id) = 32),
  account_id TEXT NOT NULL REFERENCES accounts (account_id) ON DELETE CASCADE,
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  taille INTEGER NOT NULL CHECK (taille > 0),
  etat TEXT NOT NULL CHECK (etat IN ('attente', 'verification')),
  cree_le TEXT NOT NULL,
  expire_le TEXT NOT NULL
);
CREATE INDEX envois_expire ON envois (expire_le);
CREATE INDEX envois_compte ON envois (account_id, sha256);
