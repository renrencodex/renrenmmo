import { describe, expect, it } from 'vitest';
import { decodeSnapshot, encodeSnapshot, SNAPSHOT_VERSION } from '../src/index';
import type { SnapshotFrame } from '../src/index';

const frame: SnapshotFrame = { seq: 123456789, base: 8, time: 8589934691.25,
  entities: [[4200000000, 255.999, 3.125, 2, 0], [17, 1.23, 4.56, 1, 600]] };
describe('二进制快照', () => {
  it('保留长时间戳、32 位编号和大地图坐标，可解码合包中的切片', () => {
    const bytes = encodeSnapshot(frame);
    const batch = new Uint8Array(bytes.length + 6);
    batch.set(bytes, 3);
    expect(decodeSnapshot(batch.subarray(3, -3))).toEqual({ ...frame,
      entities: [[4200000000, 256, 3.12, 2, 0], [17, 1.24, 4.56, 1, 600]] });
    expect(decodeSnapshot(encodeSnapshot({ ...frame, entities: [[1, 1023.5, 1023.5, 1, 0]] }))?.entities[0])
      .toEqual([1, 1023.5, 1023.5, 1, 0]);
  });
  it('关键帧和增量帧都保留巨龙完整生命，跨过 65,536 不回绕', () => {
    const values = [110_000, 80_000, 78_000, 65_537, 65_536, 65_535, 1, 0];
    for (const base of [0, 8]) {
      const entities: SnapshotFrame['entities'] = values.map((hp, index) => [index + 1, 500, 810, hp ? 0 : 2, hp]);
      const bytes = encodeSnapshot({ ...frame, base, entities });
      expect(bytes.length).toBe(20 + 13 * entities.length);
      expect(decodeSnapshot(bytes)?.entities).toEqual(entities);
      bytes[1] = 2;
      expect(decodeSnapshot(bytes)).toBeNull();
    }
  });
  it('拒绝截断、错误版本、倒序基线和非法状态', () => {
    const bytes = encodeSnapshot(frame);
    expect(decodeSnapshot(bytes.subarray(1))).toBeNull();
    expect(decodeSnapshot(bytes.subarray(0, -1))).toBeNull();
    bytes[1] = SNAPSHOT_VERSION + 1;
    expect(decodeSnapshot(bytes)).toBeNull();
    bytes[1] = SNAPSHOT_VERSION; bytes[28] = 3;
    expect(decodeSnapshot(bytes)).toBeNull();
    expect(decodeSnapshot(encodeSnapshot({ ...frame, base: frame.seq }))).toBeNull();
  });
});
