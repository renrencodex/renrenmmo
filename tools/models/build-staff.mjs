// 从 Poly Pizza / Quaternius 的 CC0 木杖构建七档法杖，只调整原网格比例和材质色调，不生成替代网格。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { NodeIO } from '@gltf-transform/core';
import { KHRMeshQuantization } from '@gltf-transform/extensions';
import { dedup, prune, quantize } from '@gltf-transform/functions';
import sharp from 'sharp';
import { weaponIcon } from './weapon-icons.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = process.argv[2] ?? path.join(here, 'staff-source.glb');
const out = process.argv[3] ?? path.join(here, '../../packages/client/public/models');
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const tones = [
  [1.35, 1.10, .72], [1.00, 1.30, 1.42], [1.20, 1.50, .92], [1.50, .84, 1.40],
  [.92, 1.20, 1.70], [1.68, 1.15, .68], [1.48, .78, 1.82],
];
const assets = [];
for (let tier = 1; tier <= 7; tier++) {
  const doc = await new NodeIO().registerExtensions([KHRMeshQuantization]).read(source);
  // 源模型把 100 倍缩放挂在 Cylinder 节点上；先把节点变换烘平，否则顶点按米缩放后还会再乘一次 100。
  for (const node of doc.getRoot().listNodes())
    node.setTranslation([0, 0, 0]).setRotation([0, 0, 0, 1]).setScale([1, 1, 1]);
  let minY = Infinity, maxY = -Infinity;
  for (const mesh of doc.getRoot().listMeshes()) for (const primitive of mesh.listPrimitives()) {
    const position = primitive.getAttribute('POSITION');
    for (let i = 0; i < position.getCount(); i++) {
      const y = position.getElement(i, [0, 0, 0])[1];
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
  }
  const scale = 1.9 / (maxY - minY);
  for (const mesh of doc.getRoot().listMeshes()) for (const primitive of mesh.listPrimitives()) {
    const position = primitive.getAttribute('POSITION'), data = position.getArray();
    for (let i = 0; i < data.length; i += 3) {
      data[i] *= scale; data[i + 1] = (data[i + 1] - minY) * scale; data[i + 2] *= scale;
    }
    position.setArray(data);
    const material = doc.createMaterial(`StaffTier${tier}`)
      .setBaseColorFactor([...tones[tier - 1].map((value, i) => Math.min(1, [.125, .061, .026][i] * value * 2.4)), 1])
      .setRoughnessFactor(.72).setMetallicFactor(0);
    primitive.setMaterial(material);
  }
  // 图标沿侧面取景，只旋转副本，不改变发布模型。
  const iconDoc = await new NodeIO().registerExtensions([KHRMeshQuantization])
    .readJSON(await new NodeIO().registerExtensions([KHRMeshQuantization]).writeJSON(doc));
  for (const mesh of iconDoc.getRoot().listMeshes()) for (const primitive of mesh.listPrimitives()) {
    const p = primitive.getAttribute('POSITION');
    if (p.getExtras().iconRotated) continue;
    const data = p.getArray();
    for (let i = 0; i < data.length; i += 3) { const x = data[i]; data[i] = data[i + 2]; data[i + 2] = -x; }
    p.setArray(data).setExtras({ iconRotated: true });
  }
  const png = await weaponIcon(iconDoc, 'staff');
  await doc.transform(prune({ keepLeaves: true }), dedup(), quantize({ quantizePosition: 14, quantizeNormal: 10 }));
  const bytes = await new NodeIO().registerExtensions([KHRMeshQuantization]).writeBinary(doc);
  if (bytes.byteLength > 128 * 1024) throw new Error(`mage_staff_${tier} 超过 128 KiB 预算`);
  fs.mkdirSync(out, { recursive: true });
  fs.mkdirSync(path.join(out, '../ui'), { recursive: true });
  fs.writeFileSync(path.join(out, `item_mage_staff_${tier}.glb`), bytes);
  await sharp(png).webp({ quality: 95, alphaQuality: 100 }).toFile(path.join(out, `../ui/mage_staff_${tier}.webp`));
  assets.push({ id: `mage_staff_${tier}`, output: `item_mage_staff_${tier}.glb`, source: 'staff-source.glb',
    sourceSha256: hash(source), scale: Number(scale.toFixed(3)), height: 1.9, bytes: bytes.byteLength });
  console.log(`mage_staff_${tier}：${(bytes.byteLength / 1024).toFixed(1)} KiB`);
}
fs.writeFileSync(path.join(out, 'mage-staff-manifest.json'), JSON.stringify({
  generatedBy: 'tools/models/build-staff.mjs', builderSha256: hash(fileURLToPath(import.meta.url)),
  source: 'Staff by Quaternius', license: 'CC0-1.0', sourcePage: 'https://poly.pizza/m/PnGRvO4Lwd',
  assets,
}, null, 2) + '\n');
