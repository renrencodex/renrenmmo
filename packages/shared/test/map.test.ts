import { describe, expect, it } from 'vitest';
import {
  expeditionSites, FACTIONS, generateMap, guideLampPosition, inStarterRegion, isWalkable, LEGACY_MAP_SIZE,
  MAP_SIZE, merchantPosition, Pathfinder, riverBank, SHOP_RANGE, SPAWN_CLEAR_RADIUS, Terrain, villageAt, villagePositions,
} from '../src/index';
import type { GameMap } from '../src/index';

function reachable({ size, blocked }: GameMap, start: number, canVisit = (i: number) => blocked[i] === 0): Set<number> {
  const visited = new Set<number>([start]);
  const queue = [start];
  const visit = (i: number) => {
    if (!canVisit(i) || visited.has(i)) return;
    visited.add(i);
    queue.push(i);
  };
  for (const i of queue) {
    const x = i % size;
    if (x > 0) visit(i - 1);
    if (x < size - 1) visit(i + 1);
    if (i >= size) visit(i - size);
    if (i < size * (size - 1)) visit(i + size);
  }
  return visited;
}

describe('探索地图', () => {
  it.each([1, 99, 12345, 20261127])('种子 %i 的空地都能从村庄到达', (seed) => {
    const map = generateMap(seed);
    const c = map.size / 2;
    const land = map.blocked.reduce((total, value) => total + (value === 0 ? 1 : 0), 0);
    expect(reachable(map, c * map.size + c).size).toBe(land);
  });

  it('五座五格宽的桥分别连通河岸，桥外的水面不可走', () => {
    const map = generateMap(20261127);
    const c = map.size / 2;
    const pathfinder = new Pathfinder(map);
    expect(map.bridges).toHaveLength(5);
    expect(map.bridges.map((b) => b.z)).toEqual([433, 510, 586, 238, 910]);
    for (const { x, z, w, d } of map.bridges) {
      expect(d).toBe(5);
      for (let row = z; row < z + d; row++) {
        expect(pathfinder.lineOfSight(x + 0.5, row + 0.5, x + w - 0.5, row + 0.5)).toBe(true);
        for (let col = x; col < x + w; col++) expect(map.terrain[row * map.size + col]).toBe(Terrain.Bridge);
      }
    }
    const badWater = map.terrain.findIndex((surface, i) => surface === Terrain.Water && map.blocked[i] === 0);
    expect(badWater).toBe(-1);
    const westBank = reachable(map, c * map.size + c, (i) => map.blocked[i] === 0 && map.terrain[i] !== Terrain.Bridge);
    expect(westBank.has(c * map.size + map.size - 1)).toBe(false);
  });

  it('主路连接村庄、林地、遗迹和草甸，也通往每座桥', () => {
    const map = generateMap(20261127);
    const c = map.size / 2;
    expect(map.size).toBe(MAP_SIZE);
    expect(map.landmarks.map((site) => site.kind)).toEqual([
      'village', 'forest', 'ruins', 'meadow', 'village', 'outpost', 'outpost', 'outpost',
    ]);
    const roads = reachable(map, c * map.size + c, (i) =>
      map.blocked[i] === 0 && (map.terrain[i] === Terrain.Road || map.terrain[i] === Terrain.Bridge));
    for (const site of map.landmarks.slice(0, 6)) expect(roads.has(site.z * map.size + site.x), site.name).toBe(true);
    for (const bridge of map.bridges.slice(0, 3)) expect(roads.has(bridge.z * map.size + bridge.x)).toBe(true);
    for (const site of map.landmarks.slice(6))
      expect(new Pathfinder(map).findPath(c, c, site.x, site.z, 65536), site.name).not.toBeNull();
    for (const kind of ['tree', 'rock', 'house', 'stall', 'fence', 'wall']) {
      expect(map.obstacles.some((o) => o.kind === kind), kind).toBe(true);
    }
  });

  it.each([1, 99, 12345, 20261127])('种子 %i 保留旧图全部格子与阻挡，整块作为按河分岸的新手区域', seed => {
    const old = generateMap(seed, LEGACY_MAP_SIZE);
    const map = generateMap(seed);
    const core = map.expansion!.core;
    expect(core).toEqual({ x: 384, z: 384, w: 256, d: 256 });
    for (let z = 0; z < LEGACY_MAP_SIZE; z++) {
      const begin = (z + core.z) * MAP_SIZE + core.x;
      expect(map.terrain.subarray(begin, begin + LEGACY_MAP_SIZE)).toEqual(old.terrain.subarray(z * LEGACY_MAP_SIZE, (z + 1) * LEGACY_MAP_SIZE));
      expect(map.blocked.subarray(begin, begin + LEGACY_MAP_SIZE)).toEqual(old.blocked.subarray(z * LEGACY_MAP_SIZE, (z + 1) * LEGACY_MAP_SIZE));
    }
    expect(inStarterRegion(map, 512, 512)).toBe(true);
    expect(inStarterRegion(map, 800, 800)).toBe(false);
    expect(riverBank(map, 512, 512)).toBe('west');
    expect(riverBank(map, 623, 512)).toBe('east');
  });

  it('出生区域和商人的交易范围留空', () => {
    const map = generateMap(20261127);
    for (const { x: cx, z: cz, faction } of villagePositions(map.size)) {
      const merchant = merchantPosition(map.size, faction);
      for (let z = cz - SPAWN_CLEAR_RADIUS; z <= cz + SPAWN_CLEAR_RADIUS; z++) {
        for (let x = cx - SPAWN_CLEAR_RADIUS; x <= cx + SPAWN_CLEAR_RADIUS; x++) {
          if (Math.hypot(x + 0.5 - cx, z + 0.5 - cz) <= SPAWN_CLEAR_RADIUS ||
            Math.hypot(x + 0.5 - merchant.x, z + 0.5 - merchant.z) <= SHOP_RANGE) {
            expect(isWalkable(map, x + 0.5, z + 0.5)).toBe(true);
          }
        }
      }
    }
  });

  it.each([1, 99, 12345, 20261127])('种子 %i 的寻火点在两村之外，且都能步行到达', (seed) => {
    const map = generateMap(seed);
    const villages = villagePositions(map.size);
    for (const faction of FACTIONS) {
      const home = guideLampPosition(map.size, faction);
      expect(villageAt(villages, home.x, home.z)?.faction).toBe(faction);
      const land = reachable(map, Math.floor(home.z) * map.size + Math.floor(home.x));
      const spots = expeditionSites(map, faction);
      expect(spots).toHaveLength(4);
      for (const { x, z, name } of spots) {
        expect(villageAt(villages, x, z), name).toBeUndefined();
        expect(land.has(Math.floor(z) * map.size + Math.floor(x)), name).toBe(true);
      }
    }
  });
});
