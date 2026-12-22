-- Les albums d'un compte (S-s4, Y37 à Y44). Les octets de chaque version vivent
-- dans R2 (liaison PHOTOS), sous `a/<account_id>/alb/<album_id>/<version>-<alea>.json`,
-- clé construite par le Worker (Y27) ; ici, les métadonnées.

-- Un album : sa version courante, le dernier numéro attribué (une version
-- écartée prend un numéro sans devenir courante), et le jeton de la dernière
-- écriture gagnante (l'aléa de sa clé R2), par lequel les instructions d'un même
-- batch savent qu'elles suivent l'écriture qui a gagné.
-- `supprime_le` : supprimé par l'utilisateur ; ses versions restent 30 jours,
-- puis la ligne s'en va. Une création (`If-None-Match: *`) le fait renaître, à
-- la suite de ses numéros.
CREATE TABLE albums (
  account_id TEXT NOT NULL REFERENCES accounts (account_id) ON DELETE CASCADE,
  -- UUID v4 en minuscules (l'`album_id` du schéma 7).
  album_id TEXT NOT NULL CHECK (length(album_id) = 36),
  version INTEGER NOT NULL CHECK (version >= 1),
  derniere INTEGER NOT NULL CHECK (derniere >= version),
  jeton TEXT NOT NULL CHECK (length(jeton) = 32),
  cree_le TEXT NOT NULL,
  supprime_le TEXT,
  PRIMARY KEY (account_id, album_id)
) WITHOUT ROWID;

-- Une version, immuable (Y41). `courante` : une par album vivant ; `remplacee`
-- et `ecartee` : gardées 30 jours depuis `fin_le`, puis purgées, la courante
-- jamais. `refs` : le tableau JSON des empreintes, tenu pour le ramassage des
-- photos (Y44).
CREATE TABLE album_versions (
  account_id TEXT NOT NULL REFERENCES accounts (account_id) ON DELETE CASCADE,
  album_id TEXT NOT NULL CHECK (length(album_id) = 36),
  version INTEGER NOT NULL CHECK (version >= 1),
  alea TEXT NOT NULL CHECK (length(alea) = 32),
  taille INTEGER NOT NULL CHECK (taille > 0),
  titre TEXT NOT NULL,
  appareil TEXT NOT NULL,
  plateforme TEXT NOT NULL,
  cree_le TEXT NOT NULL,
  etat TEXT NOT NULL CHECK (etat IN ('courante', 'remplacee', 'ecartee')),
  fin_le TEXT,
  refs TEXT NOT NULL,
  PRIMARY KEY (account_id, album_id, version)
) WITHOUT ROWID;
CREATE INDEX album_versions_fin ON album_versions (etat, fin_le);

-- Le nombre de versions gardées qui citent une photo, et depuis quand plus
-- aucune ne la cite : une photo se ramasse 30 jours après (Y44), jamais tant
-- qu'une version gardée la cite. Tenu dans le même batch que l'écriture ou la
-- purge d'une version.
ALTER TABLE photos ADD COLUMN refs_n INTEGER NOT NULL DEFAULT 0 CHECK (refs_n >= 0);
ALTER TABLE photos ADD COLUMN liberee_le TEXT;
CREATE INDEX photos_libres ON photos (refs_n, liberee_le);
