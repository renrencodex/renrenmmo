import { readdir } from 'node:fs/promises';
import { Pool } from 'pg';
import { expect, it } from 'vitest';
import { BAG_SIZE, ITEMS, ITEM_IDS, readEquipment, type BagStack } from '@mmo/shared';
import { migrate } from '../src/db';
import { claimParcel, planReshape } from '../src/reshape';
import type { SavedCharacter } from '../src/characters';

const pending = '036_armor_parts.sql';
const stack = (item: BagStack['item']): BagStack => ({ item, count: 1 });

it.runIf(process.env.MMO_TEST_DATABASE_URL)('036 按原分件拆装，保留格位、待领顺序和强化符文，失败回滚、重启不重复发件', async () => {
  const pool = new Pool({ connectionString: process.env.MMO_TEST_DATABASE_URL, max: 1 });
  try {
    const done = (await readdir(new URL('../migrations/', import.meta.url))).filter(f => f.endsWith('.sql') && f !== pending);
    await pool.query(`
      CREATE TEMP TABLE schema_migrations(name text PRIMARY KEY);
      SET search_path TO pg_temp;
      CREATE TEMP TABLE characters(id int PRIMARY KEY, class_id text DEFAULT 'adventurer',
        equipment jsonb, equipment_affixes jsonb, equipment_enhance jsonb, bag_slots jsonb,
        items jsonb DEFAULT '{}', warehouse_slots jsonb DEFAULT '[]', profession_parcel jsonb DEFAULT '[]',
        updated_at timestamptz, runes jsonb DEFAULT '{}', CONSTRAINT stop_split CHECK (NOT equipment ? 'belt'));
      INSERT INTO characters (id, equipment, equipment_affixes, equipment_enhance)
        VALUES (1, '{"chest":"wolf_guard_chest","legs":"wolf_guard_legs"}',
                   '{"chest":[{"kind":"critRate","tier":1}]}', '{"chest":8,"legs":3}'),
               (2, '{"chest":"plate_chest_2","shoulders":"plate_shoulders_1"}',NULL,NULL);
      INSERT INTO characters (id,items) VALUES (3,'{"mail_chest_1":2,"gold":5}');
      INSERT INTO characters (id,class_id,equipment) VALUES (4,'mage','{"chest":"scavenger_chest"}');
    `);
    await pool.query('INSERT INTO schema_migrations SELECT unnest($1::text[])', [done]);
    const bag = Array.from({length:BAG_SIZE}, () => stack('blade_1'));
    bag[6] = { ...stack('mail_chest_2'), enhance:6 };
    const bank = [null, stack('wolf_guard_legs')], original = [stack('wolf_guard_chest')];
    await pool.query(`UPDATE characters SET items='{"mail_chest_2":1,"blade_1":39}', bag_slots=$1,
      warehouse_slots=$2, profession_parcel=$3 WHERE id=1`, [bag,bank,original].map(s=>JSON.stringify(s)));
    const row = async (id:number) => (await pool.query('SELECT *, xmin::text AS version FROM characters WHERE id=$1',[id])).rows[0];
    const before = await row(1);
    await expect(migrate(pool)).rejects.toThrow('stop_split');
    expect(await row(1)).toEqual(before);
    await pool.query('ALTER TABLE characters DROP CONSTRAINT stop_split');
    const chests = ITEM_IDS.filter(id=>ITEMS[id].slot==='chest');
    for (const [i,item] of chests.entries()) {
      await pool.query("INSERT INTO characters(id,class_id,equipment) VALUES ($1,$2,jsonb_build_object('chest',$3::text))",
        [100+i,ITEMS[item].classOnly ?? 'archer',item]);
    }
    expect(await migrate(pool)).toEqual([pending]);
    for (const [i,item] of chests.entries()) {
      const record = await row(100+i);
      const gear = readEquipment(record.equipment), def = ITEMS[item];
      expect(gear).toEqual(record.equipment);
      expect(gear.chest).toBe(item);
      expect(!!gear.shoulders,item).toBe(def.material==='plate' || (def.material!=='cloth' && def.tier>=2));
      expect(!!gear.belt,item).toBe(item!=='wolf_guard_chest' && def.material!=='plate');
      for (const piece of [gear.belt,gear.shoulders]) if (piece) {
        expect(ITEMS[piece].classOnly).toBe(record.class_id);
        expect(ITEMS[piece].requiredLevel).toBeLessThanOrEqual(def.requiredLevel ?? 1);
      }
    }
    expect((await row(2)).equipment).toEqual({chest:'plate_chest_2',shoulders:'plate_shoulders_1'});
    expect(await row(3)).toMatchObject({equipment:null, bag_slots:null, profession_parcel:[stack('mail_belt_1'),stack('mail_belt_1')]});
    expect((await row(4)).equipment).toEqual({chest:'scavenger_chest',shoulders:'cloth_shoulders_4',belt:'cloth_belt_4'});
    const after = await row(1);
    expect(after).toMatchObject({equipment:{...before.equipment, shoulders:'wolf_guard_shoulders',belt:'wolf_guard_belt'},
      equipment_affixes:before.equipment_affixes, equipment_enhance:before.equipment_enhance,
      items:before.items, bag_slots:bag, warehouse_slots:bank,
      profession_parcel:[...original,stack('mail_belt_2'),stack('mail_shoulders_2'),stack('wolf_guard_belt'),stack('wolf_guard_shoulders')]});
    expect(await migrate(pool)).toEqual([]);
    expect(await row(1)).toEqual(after);
    const saved: SavedCharacter = { x:0,z:0,hp:null,items:after.items,weapon:null,slots:after.bag_slots,
      parcel:{items:after.profession_parcel,version:after.version} };
    await claimParcel(pool,1,saved);
    expect(await row(1)).toEqual(after);
    saved.slots![0]=null;
    await claimParcel(pool,1,saved);
    expect(saved.slots![0]).toEqual(original[0]);
    expect((await row(1)).profession_parcel).toEqual(after.profession_parcel.slice(1));
  } finally {
    await pool.end();
  }
});

it('转职保留护肩和腰带的部位、强化和等级，待领拆件与所选职业一致', () => {
  const saved: SavedCharacter = { x:0,z:0,hp:null,items:{},weapon:null,
    equipment:{shoulders:'wolf_guard_shoulders',belt:'mail_belt_2'},equipmentEnhance:{shoulders:4,belt:7},
    parcel:{version:'1',items:[stack('mail_belt_1'),stack('wolf_guard_shoulders'),{rune:'critRate_1'}]} };
  const next = planReshape(saved,'mage');
  expect(next.equipment).toEqual({ shoulders:'cloth_shoulders_4',belt:'cloth_belt_2' });
  expect(next.enhance).toEqual(saved.equipmentEnhance);
  expect(next.parcel).toEqual([stack('cloth_belt_1'),stack('cloth_shoulders_4'),{rune:'critRate_1'}]);
  expect(saved.parcel!.items[0]).toEqual(stack('mail_belt_1'));
});
