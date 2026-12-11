// Medieval Village MegaKit CC0 部件离线组合；运行时只加载优化后的建筑包。
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTTextureWebP } from '@gltf-transform/extensions';
import { dedup, mergeDocuments, prune, quantize, unpartition } from '@gltf-transform/functions';
import sharp from 'sharp';

const root = process.argv[2] ?? '/root/workspace/default/material';
const source = path.join(root, 'Medieval Village MegaKit[Source]');
const dir = path.join(source, 'glTF');
const out = process.argv[3] ?? new URL('../../packages/client/public/models/village', import.meta.url).pathname;
const license = fs.readFileSync(path.join(source, 'License_Source.txt'), 'utf8');
if (!license.includes('CC0 1.0')) throw new Error('村庄素材授权与预期不一致');
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = new Document();
const scene = doc.createScene('village');
doc.getRoot().setDefaultScene(scene);
const templates = new Map();
const sources = [];

async function template(name) {
  if (templates.has(name)) return templates.get(name);
  const file = path.join(dir, name + '.gltf');
  const bytes = fs.readFileSync(file);
  const json = JSON.parse(bytes);
  const resources = {};
  for (const entry of [...(json.buffers ?? []), ...(json.images ?? [])]) {
    if (entry.uri && !entry.uri.startsWith('data:'))
      resources[entry.uri] = new Uint8Array(fs.readFileSync(path.join(dir, decodeURIComponent(entry.uri))));
  }
  const imported = await io.readJSON({ json, resources });
  const original = imported.getRoot().getDefaultScene() ?? imported.getRoot().listScenes()[0];
  const copied = mergeDocuments(doc, imported).get(original);
  const children = [...copied.listChildren()];
  templates.set(name, children);
  sources.push({ name, sha256: createHash('sha256').update(bytes).digest('hex') });
  copied.dispose();
  return children;
}

function cloneTree(node) {
  const copy = doc.createNode(node.getName())
    .setTranslation(node.getTranslation())
    .setRotation(node.getRotation())
    .setScale(node.getScale());
  if (node.getMesh()) copy.setMesh(node.getMesh());
  for (const child of node.listChildren()) copy.addChild(cloneTree(child));
  return copy;
}

async function part(parent, name, x, y, z, yaw = 0, scale = [1, 1, 1]) {
  const wrapper = doc.createNode(name + '_placed')
    .setTranslation([x, y, z])
    .setRotation([0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)])
    .setScale(scale);
  for (const node of await template(name)) wrapper.addChild(cloneTree(node));
  parent.addChild(wrapper);
}

const designs = [
  { id: 'house_plaster', wall: 'Wall_Plaster', roof: 'Roof_FlatTiles_6x6' },
  { id: 'house_wood', wall: 'Wall_WoodBrick', roof: 'Roof_RoundTiles_6x6' },
  { id: 'house_stone', wall: 'Wall_UnevenBrick', roof: 'Roof_FlatTiles_6x6' },
];
for (const design of designs) {
  const house = doc.createNode(design.id);
  scene.addChild(house);
  for (const x of [-2, 0, 2]) {
    await part(house, `${design.wall}_${x === 0 ? 'Door_Flat' : 'Window_Wide_Flat'}`, x, 0, 2, 0);
    await part(house, `${design.wall}_Straight`, -x, 0, -2, Math.PI);
  }
  for (const z of [-1, 1]) {
    await part(house, `${design.wall}_Straight`, -3, 0, z, -Math.PI / 2);
    await part(house, `${design.wall}_Straight`, 3, 0, -z, Math.PI / 2);
  }
  await part(house, design.roof, 0, 2.9, 0, 0, [.72, .5, .54]);
}

for (const texture of doc.getRoot().listTextures()) {
  if (!texture.getImage()) continue;
  texture.setImage(await sharp(texture.getImage())
    .resize(256, 256, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 76 }).toBuffer()).setMimeType('image/webp');
}
doc.createExtension(EXTTextureWebP).setRequired(true);
await doc.transform(dedup(), prune(), unpartition(),
  quantize({ pattern: /^(POSITION|NORMAL|TEXCOORD_\d+|COLOR_\d+)$/ }));
const binary = await io.writeBinary(doc);
if (binary.length > 8 * 1024 * 1024) throw new Error('村庄建筑包超出 8 MiB');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'buildings.glb'), binary);
fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify({ license: 'CC0-1.0',
  source: 'Medieval Village MegaKit[Source]/glTF', models: designs.map(d => d.id), sources,
  bytes: binary.length }, null, 2) + '\n');
fs.writeFileSync(path.join(out, 'LICENSE.txt'), license.replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, ''));
console.log(`村庄建筑 ${binary.length} bytes`);
