-- 旧 256×256 世界原样嵌入 1024×1024 世界的中央；只迁移持久化的世界坐标。
UPDATE characters SET x = x + 384, z = z + 384 WHERE x IS NOT NULL AND z IS NOT NULL;
UPDATE pvp_drops SET x = x + 384, z = z + 384;
UPDATE relic_cargo SET x = x + 384, z = z + 384;
