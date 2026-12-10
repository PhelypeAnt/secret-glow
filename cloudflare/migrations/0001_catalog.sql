CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL CHECK (category IN ('conjuntos','soutias','calcinhas','pijamas','cama','camisas','cuecas','meias')),
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  image_url TEXT NOT NULL,
  price_cents INTEGER NOT NULL CHECK (price_cents BETWEEN 0 AND 9999999999),
  size_stock TEXT NOT NULL CHECK (json_valid(size_stock) AND json_type(size_stock) = 'object'),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0,1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS products_active_created ON products(active,created_at,id);
CREATE TABLE IF NOT EXISTS photos (
  id TEXT PRIMARY KEY,
  content_type TEXT NOT NULL,
  byte_length INTEGER NOT NULL CHECK (byte_length BETWEEN 1 AND 1000000)
);
CREATE TABLE IF NOT EXISTS photo_chunks (
  photo_id TEXT NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  bytes BLOB NOT NULL,
  PRIMARY KEY(photo_id, position)
);
