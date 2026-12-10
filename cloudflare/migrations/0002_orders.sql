ALTER TABLE products ADD COLUMN revision INTEGER NOT NULL DEFAULT 0 CHECK (typeof(revision) = 'integer' AND revision >= 0);

CREATE TRIGGER products_stock_shape_insert BEFORE INSERT ON products
WHEN json_valid(NEW.size_stock) = 0 OR json_type(NEW.size_stock) <> 'object'
  OR (SELECT count(*) FROM json_each(NEW.size_stock)) NOT BETWEEN 1 AND 30
  OR EXISTS (SELECT 1 FROM json_each(NEW.size_stock) WHERE length(key) NOT BETWEEN 1 AND 20 OR type <> 'integer' OR value NOT BETWEEN 0 AND 99999)
  OR typeof(NEW.price_cents) <> 'integer'
BEGIN
  SELECT RAISE(ABORT, 'invalid_product_stock');
END;

CREATE TRIGGER products_stock_shape_update BEFORE UPDATE OF size_stock,price_cents ON products
WHEN json_valid(NEW.size_stock) = 0 OR json_type(NEW.size_stock) <> 'object'
  OR (SELECT count(*) FROM json_each(NEW.size_stock)) NOT BETWEEN 1 AND 30
  OR EXISTS (SELECT 1 FROM json_each(NEW.size_stock) WHERE length(key) NOT BETWEEN 1 AND 20 OR type <> 'integer' OR value NOT BETWEEN 0 AND 99999)
  OR typeof(NEW.price_cents) <> 'integer'
BEGIN
  SELECT RAISE(ABORT, 'invalid_product_stock');
END;

CREATE TABLE orders (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
  items_key TEXT NOT NULL CHECK (length(items_key) <= 4000),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','cancelled')),
  shipping_cents INTEGER NOT NULL CHECK (typeof(shipping_cents) = 'integer' AND shipping_cents BETWEEN 0 AND 100000),
  subtotal_cents INTEGER NOT NULL CHECK (typeof(subtotal_cents) = 'integer' AND subtotal_cents >= 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX orders_pending_created ON orders(status,created_at DESC);

CREATE TABLE order_items (
  order_id TEXT NOT NULL REFERENCES orders(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  size TEXT NOT NULL CHECK (length(size) BETWEEN 1 AND 20),
  quantity INTEGER NOT NULL CHECK (typeof(quantity) = 'integer' AND quantity BETWEEN 1 AND 99),
  unit_cents INTEGER NOT NULL CHECK (typeof(unit_cents) = 'integer' AND unit_cents BETWEEN 0 AND 9999999999),
  name TEXT NOT NULL,
  image_url TEXT NOT NULL,
  is_demo INTEGER NOT NULL CHECK (is_demo IN (0,1)),
  PRIMARY KEY (order_id,product_id,size)
);

CREATE TRIGGER orders_validate_item BEFORE INSERT ON order_items
WHEN NOT EXISTS (
  SELECT 1 FROM products p JOIN orders o ON o.id = NEW.order_id
  WHERE p.id = NEW.product_id AND p.active = 1 AND o.status = 'pending'
    AND p.price_cents = NEW.unit_cents AND p.name = NEW.name
    AND p.image_url = NEW.image_url AND p.is_demo = NEW.is_demo
    AND json_type(p.size_stock, '$.' || json_quote(NEW.size)) = 'integer'
    AND json_extract(p.size_stock, '$.' || json_quote(NEW.size)) >= NEW.quantity
)
BEGIN
  SELECT RAISE(ABORT, 'stock_or_price_changed');
END;

CREATE TRIGGER orders_status_guard BEFORE UPDATE OF status ON orders
WHEN OLD.status <> NEW.status AND (OLD.status <> 'pending' OR NEW.status NOT IN ('confirmed','cancelled'))
BEGIN
  SELECT RAISE(ABORT, 'invalid_order_transition');
END;

CREATE TRIGGER orders_take_stock BEFORE UPDATE OF status ON orders
WHEN OLD.status = 'pending' AND NEW.status = 'confirmed'
BEGIN
  SELECT CASE WHEN OLD.expires_at <= NEW.updated_at OR NOT EXISTS (
    SELECT 1 FROM order_items WHERE order_id = OLD.id
  ) THEN RAISE(ABORT, 'order_expired_or_empty') END;
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM order_items i JOIN products p ON p.id = i.product_id
    WHERE i.order_id = OLD.id AND (
      p.active = 0 OR COALESCE(json_extract(p.size_stock, '$.' || json_quote(i.size)),0) < i.quantity
    )
  ) THEN RAISE(ABORT, 'stock_conflict') END;
  UPDATE products SET
    size_stock = (
      SELECT json_group_object(s.key, CAST(s.value AS INTEGER) - COALESCE((
        SELECT i.quantity FROM order_items i
        WHERE i.order_id = OLD.id AND i.product_id = products.id AND i.size = s.key
      ),0)) FROM json_each(products.size_stock) s
    ),
    revision = revision + 1, updated_at = NEW.updated_at
  WHERE id IN (SELECT product_id FROM order_items WHERE order_id = OLD.id);
END;
