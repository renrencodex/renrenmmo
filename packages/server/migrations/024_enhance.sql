-- 铁匠强化：已穿戴装备的等级，以及地上强化装备的等级。
ALTER TABLE characters ADD COLUMN IF NOT EXISTS equipment_enhance jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE pvp_drops ADD COLUMN IF NOT EXISTS enhance integer NOT NULL DEFAULT 0;
