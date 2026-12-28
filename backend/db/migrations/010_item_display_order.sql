-- Keep draft order across publication, joins and subsequent additions.
-- Older rows have no creation timestamp. Preserve their former UUID ordering.
ALTER TABLE items ADD COLUMN display_order bigint;
CREATE SEQUENCE item_display_sequence OWNED BY items.display_order;
ALTER TABLE items ALTER COLUMN display_order SET DEFAULT nextval('item_display_sequence');
