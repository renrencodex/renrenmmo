// 只从图鉴维护的确认稿和分件规则重建。五个槽共用 PBR 贴图，分别包含掉落所需的绑定骨架。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTTextureWebP } from '@gltf-transform/extensions';
import { MeshoptSimplifier } from 'meshoptimizer';
import { joinPrimitives, weld, simplify, prune, dedup, quantize, sparse, unpartition } from '@gltf-transform/functions';
import sharp from 'sharp';
import { materialBatch } from './material-store.mjs';
import { digest } from './game-baseline.mjs';
import { outfitIcon } from './outfit-icons.mjs';

const viewer = path.resolve(process.env.MATERIAL_VIEWER || path.join(import.meta.dirname,'../../../renrenmmo-3dview'));
const recipe = path.join(viewer,'scripts/wolf-guard.mjs');
const { sourceDir, partitionWolfGuard, readWolfGuard } = await import(pathToFileURL(recipe));
const check = process.argv.includes('--check');
const index = process.argv.indexOf('--output');
if (index >= 0 && (!process.argv[index+1] || process.argv[index+1].startsWith('--'))) throw Error('--output 需要独立客户端输出目录');
const batch = materialBatch(sourceDir,[viewer]);
const out = batch.output(index < 0 ? new URL('../../packages/client/public/',import.meta.url) : path.join(process.argv[index+1],'public'));
const client = batch.output(index < 0 ? new URL('../../packages/client/src/',import.meta.url) : path.join(process.argv[index+1],'src'));
const motion = fs.readFileSync(path.join(viewer,'src/lib/wolfMantle.ts'),'utf8').replaceAll('\r\n','\n');
if (check) {
  if (fs.readFileSync(client.file('wolfMantle.ts'),'utf8').replaceAll('\r\n','\n')!==motion) throw Error('银狼卫披风动作与图鉴不一致');
} else client.write('wolfMantle.ts',Buffer.from(motion));
const source = readWolfGuard();
const manifest = { source:digest(source), motion:digest(motion), recipe:digest(fs.readFileSync(recipe,'utf8').replaceAll('\r\n','\n')), files:{} };
function publish(name,bytes) {
  if (check) {
    if (!fs.readFileSync(out.file(name)).equals(bytes)) throw Error('银狼卫产物不匹配 '+name);
  } else out.write(name,bytes);
}
function emit(name,bytes) {
  manifest.files[name] = digest(bytes);
  publish(name,bytes);
}

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.readBinary(source);
const groups = partitionWolfGuard(doc);
const root = doc.getRoot();
doc.createExtension(EXTTextureWebP).setRequired(true);
for (const tex of root.listTextures()) {
  if (tex.getMimeType() === 'image/webp') continue;
  const bytes = await sharp(tex.getImage()).resize(1024,1024,{fit:'inside',withoutEnlargement:true})
    .webp({quality:/BaseColor/.test(tex.getName()) ? 90 : 94, effort:6}).toBuffer();
  tex.setImage(bytes).setMimeType('image/webp');
}
// 独立掉落只会复制 Outfit_* 子树，必须让这件衣服的骨骼也在子树内。
// 穿到角色身上后仍然按骨名重绑，共用人物的动画。
const scene = root.getDefaultScene() || root.listScenes()[0];
const rig = scene.listChildren().filter(node => !Object.values(groups).includes(node));
const baseSkin = root.listSkins()[0];
function slotSkin(group) {
  const copies = new Map();
  function copy(node) {
    const next = doc.createNode(node.getName()).setTranslation(node.getTranslation())
      .setRotation(node.getRotation()).setScale(node.getScale());
    copies.set(node,next);
    for (const child of node.listChildren()) next.addChild(copy(child));
    return next;
  }
  for (const node of rig) group.addChild(copy(node));
  const skin = doc.createSkin().setInverseBindMatrices(baseSkin.getInverseBindMatrices());
  for (const bone of baseSkin.listJoints()) skin.addJoint(copies.get(bone));
  if (baseSkin.getSkeleton()) skin.setSkeleton(copies.get(baseSkin.getSkeleton()));
  return skin;
}
// 源文件在绑定空间建模。仅合并同一槽、相同材质和相同属性的面，禁止跨槽合并。
for (const [slot, group] of Object.entries(groups)) {
  const parts = new Map();
  let mantle;
  for (const node of group.listChildren()) {
    if (node.getMatrix().some((x,i) => x !== (i%5 ? 0 : 1))) throw Error('银狼卫含未应用的物体变换');
    // 单独保留胸甲上的披风形态键，肩甲和腰带各用自己的子树。
    if (node.getMesh().getWeights().length) {
      if (mantle || slot!=='chest' || !node.getName().startsWith('W09 ')) throw Error('银狼卫出现未知形态键');
      mantle = node;
      continue;
    }
    for (const prim of node.getMesh().listPrimitives()) {
      const key = JSON.stringify([prim.getMaterial().getName(),prim.listSemantics().sort()]);
      if (!parts.has(key)) parts.set(key,[]);
      parts.get(key).push(prim);
    }
  }
  for (const n of group.listChildren()) group.removeChild(n);
  const skin = slotSkin(group);
  let count = 0;
  for (const prims of parts.values()) {
    const name = 'WolfGuard_'+slot+'_'+count++;
    const mesh = doc.createMesh(name).addPrimitive(prims.length === 1 ? prims[0] : joinPrimitives(prims));
    group.addChild(doc.createNode(name).setSkin(skin).setMesh(mesh));
  }
  if (slot==='chest') {
    if (!mantle) throw Error('银狼卫缺少披风');
    mantle.getMesh().setName('WolfGuard_Mantle');
    group.addChild(mantle.setName('WolfGuard_Mantle').setSkin(skin));
  }
}
for (const node of rig) scene.removeChild(node);
await MeshoptSimplifier.ready;
await doc.transform(prune(),dedup(),weld(),simplify({simplifier:MeshoptSimplifier,ratio:.40,error:.002}),unpartition(),quantize({quantizePosition:14,quantizeNormal:8,quantizeWeight:8,quantizeTexcoord:14}),prune(),sparse());
// 稀疏形态键的偏移已经按模型边界量化。写成浮点增量，避免把归一化的小数当成整数。
for (const accessor of root.listAccessors()) {
  if (!accessor.getSparse() || !accessor.getNormalized()) continue;
  const width = accessor.getElementSize(), values = new Float32Array(accessor.getCount()*width);
  const v = [];
  for (let i=0; i<accessor.getCount(); i++) values.set(accessor.getElement(i,v), i*width);
  accessor.setArray(values).setNormalized(false);
}
const bytes = await io.writeBinary(doc);
if (bytes.length > 3*1024*1024) throw Error('银狼卫超过 3 MiB 上限 '+bytes.length);
emit('models/outfits-v2/wolf_guard.glb',bytes);
// T 字站姿下双臂相距过远。只给图标取一侧护手，斜置以填满物品格，不改已封装的双臂。
for (const node of groups.hands.listChildren()) {
  for (const p of node.getMesh()?.listPrimitives() ?? []) {
    const position = p.getAttribute('POSITION'), indices = p.getIndices(), keep = [];
    for (let i=0; i<indices.getCount(); i+=3) {
      if (position.getElement(indices.getScalar(i), [0,0,0])[0] < 0) {
        keep.push(indices.getScalar(i), indices.getScalar(i+1), indices.getScalar(i+2));
      }
    }
    p.setIndices(indices.clone().setArray(new Uint32Array(keep)));
  }
}
groups.hands.setRotation([0,0,Math.sin(.4),Math.cos(.4)]);
const icons = { armor:{ mail:{ style:'wolf_guard',headStyle:'wolf_guard',shoulderStyle:'wolf_guard',shoulderParts:['shoulders'],tints:[[1,1,1]] } } };
for (const slot of Object.keys(groups)) {
  const image = await outfitIcon({material:'mail',slot,tier:1},new Map([['male_wolf_guard',doc]]),icons);
  emit('ui/wolf_guard_'+slot+'.webp',await sharp(image).webp({quality:95}).toBuffer());
}
publish('models/wolf-guard-manifest.json',Buffer.from(JSON.stringify(manifest,null,2)+'\n'));
if (!check) batch.commit();
console.log(check?'已比对':'已生成',Object.keys(groups).length,'件银狼卫锁甲，',bytes.length,'字节');
