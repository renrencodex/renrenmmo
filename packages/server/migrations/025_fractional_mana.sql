-- 装备可按 0.25 点回蓝。保留原整数存档、默认值和非负约束，拒绝 Infinity 和 NaN。
ALTER TABLE characters
  ALTER COLUMN mana TYPE double precision USING mana::double precision,
  ADD CONSTRAINT characters_mana_finite CHECK (mana < 'Infinity'::double precision);
