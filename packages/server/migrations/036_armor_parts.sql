-- 冻结九格上线前的分件关系。老物品、强化和符文留在原位，拆出的装备是无强化、无符文的新件。
-- 军装按军衔穿戴，不保证角色等级，拆出件取 1 级。拾荒者不限制职业，按当前职业拆出。
CREATE FUNCTION pg_temp.armor_parts(id text, job text) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE STRICT AS $$
DECLARE
  material text;
  tier int;
  has_shoulders boolean;
BEGIN
  IF id = 'wolf_guard_chest' THEN RETURN '{"shoulders":"wolf_guard_shoulders"}'; END IF;
  IF id = 'wolf_guard_legs' THEN RETURN '{"belt":"wolf_guard_belt"}'; END IF;
  -- 绝大多数背包格是其他部位或消耗品，无需为它们展开旧胸甲清单。
  IF strpos(id, '_chest') = 0 AND id NOT IN ('dragon_plate','dragon_mail','dragon_leather','dragon_cloth') THEN
    RETURN '{}';
  END IF;
  IF id = 'scavenger_chest' THEN
    material := CASE job WHEN 'knight' THEN 'plate' WHEN 'mage' THEN 'cloth'
                         WHEN 'archer' THEN 'leather' ELSE 'mail' END;
    tier := 4;
    has_shoulders := true;
  ELSIF id ~ '^mil_(knight|mage|archer|adventurer)_[1-7]_chest$' THEN
    material := CASE split_part(id,'_',2) WHEN 'knight' THEN 'plate' WHEN 'mage' THEN 'cloth'
                                          WHEN 'archer' THEN 'leather' ELSE 'mail' END;
    tier := 1;
    has_shoulders := material = 'plate' OR (material IN ('leather','mail') AND split_part(id,'_',3) <> '1');
  ELSE
    SELECT part, grade INTO material, tier FROM (VALUES
      ('plate',   1, ARRAY['plate_chest_1','squire_chest']),
      ('plate',   2, ARRAY['plate_chest_2','silverguard_chest','bulwark_chest']),
      ('plate',   4, ARRAY['plate_chest_4','templar_chest','dawn_chest','dragonvow_chest','dragon_plate']),
      ('leather', 1, ARRAY['leather_chest_1','woodland_chest']),
      ('leather', 2, ARRAY['leather_chest_2','scout_chest','gale_chest']),
      ('leather', 4, ARRAY['leather_chest_4','shadow_chest','falcon_chest','dragonfang_chest','dragon_leather']),
      ('mail',    1, ARRAY['mail_chest_1','pioneer_chest']),
      ('mail',    2, ARRAY['mail_chest_2','garrison_chest','windstalker_chest']),
      ('mail',    4, ARRAY['mail_chest_4','breaker_chest','oathkeeper_chest','dragonspawn_chest','dragon_mail']),
      ('cloth',   1, ARRAY['cloth_chest_1','firststar_chest']),
      ('cloth',   2, ARRAY['cloth_chest_2','frostwhisper_chest','firefly_chest']),
      ('cloth',   4, ARRAY['cloth_chest_4','riftweaver_chest','moonveil_chest','sundrake_chest','dragon_cloth'])
    ) AS before_split(part,grade,names) WHERE id = ANY(names);
    IF NOT FOUND THEN RETURN '{}'; END IF;
    has_shoulders := material = 'plate' OR (material IN ('leather','mail') AND tier >= 2);
  END IF;
  RETURN jsonb_strip_nulls(jsonb_build_object(
    'shoulders', CASE WHEN has_shoulders THEN material || '_shoulders_' || tier END,
    'belt', CASE WHEN material <> 'plate' OR id = 'scavenger_chest' THEN material || '_belt_' || tier END));
END
$$;

-- 只读一次原存档，不能把新放进待领区的物品再次拆分。已有槽优先，旧档空 equipment 仍保留武器兼容语义。
DO $$
DECLARE
  c record;
  gear jsonb;
  extra jsonb;
  bag jsonb;
BEGIN
  FOR c IN SELECT id,class_id,equipment,bag_slots,items,warehouse_slots,profession_parcel FROM characters
  LOOP
    gear := c.equipment;
    IF gear IS NOT NULL THEN
      IF gear->>'legs' = 'wolf_guard_legs' THEN
        gear := pg_temp.armor_parts('wolf_guard_legs', c.class_id) || gear;
      END IF;
      IF gear->>'chest' IS NOT NULL AND gear->>'chest' <> 'wolf_guard_legs' THEN
        gear := pg_temp.armor_parts(gear->>'chest', c.class_id) || gear;
      END IF;
    END IF;
    -- 有格子时 items 只是汇总。仅在格子化以前的存档中读取旧数量。
    bag := c.bag_slots;
    IF bag IS NULL THEN
      SELECT coalesce(jsonb_agg(jsonb_build_object('item',key,'count',1) ORDER BY key),'[]') INTO bag
      FROM jsonb_each(c.items)
      CROSS JOIN LATERAL generate_series(1, CASE WHEN jsonb_typeof(value)='number'
        AND value::text ~ '^[1-9][0-9]*$' THEN least(40,(value::text)::numeric)::int ELSE 0 END)
      WHERE pg_temp.armor_parts(key,c.class_id) <> '{}';
    END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object('item',part.value,'count',1) ORDER BY n,part.key),'[]')
    INTO extra
    FROM jsonb_array_elements(bag || c.warehouse_slots || c.profession_parcel)
      WITH ORDINALITY AS stacks(stack,n)
    CROSS JOIN LATERAL jsonb_each_text(pg_temp.armor_parts(stack->>'item',c.class_id)) part
    WHERE stack->'count' = '1'::jsonb;
    IF gear IS DISTINCT FROM c.equipment OR extra <> '[]' THEN
      UPDATE characters SET equipment=gear, profession_parcel=c.profession_parcel || extra, updated_at=now()
      WHERE id=c.id;
    END IF;
  END LOOP;
END
$$;

DROP FUNCTION pg_temp.armor_parts(text,text);
