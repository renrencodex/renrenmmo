// 从图鉴已拆除网格的五个分包生成客户端资源，原始 GLB 不进客户端。
// node tools/models/import-human-actions.mjs [--check]
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { NodeIO } from '@gltf-transform/core';
import { materialBatch, materialRoot } from './material-store.mjs';

const root = materialRoot();
const viewer = path.resolve(process.env.MATERIAL_VIEWER || path.dirname(root));
const dir = path.join(viewer,'generated/animations/Human');
const source = JSON.parse(fs.readFileSync(path.join(dir,'manifest.json'),'utf8'));
const check = process.argv.includes('--check');
const batch = materialBatch(root,[viewer]);
const out = batch.output(new URL('../../packages/client/src/',import.meta.url));
const read = file => fs.readFileSync(file,'utf8').replaceAll('\r\n','\n');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
function emit(file, data) {
  if (!check) out.write(file,data);
  else if (sha(typeof data === 'string' ? read(out.file(file)) : fs.readFileSync(out.file(file))) !== sha(data))
    throw Error('游戏动作与图鉴不同步 '+file);
}

const io = new NodeIO();
const records = [], names = new Set();
const packs = ['player','movement','weapons','combat','daily'];
if (source.clips.length !== 250 || Object.keys(source.packs).length !== packs.length)
  throw Error('人物动作清单应有 250 个片段、5 个分包');
for (const pack of packs) {
  const bytes = fs.readFileSync(path.join(dir,pack+'.glb'));
  if (sha(bytes) !== source.packs[pack]) throw Error('人物动作包校验失败 '+pack);
  const doc = await io.readBinary(bytes);
  const model = doc.getRoot();
  const clips = source.clips.filter(c => c.pack === pack);
  if (model.listMeshes().length || model.listTextures().length || model.listSkins().length ||
      model.listNodes().length !== 65 || model.listNodes().some(n => n.getExtras().femaleRotation?.length !== 4) ||
      model.listAnimations().length !== clips.length) throw Error('人物骨架或动作数量异常 '+pack);
  const rotations = new Set();
  for (const [i,clip] of model.listAnimations().entries()) {
    const { name, label, duration, loop } = clips[i];
    if (names.has(name) || !/^Human_[\w-]+$/.test(name) || clip.getName() !== name || !label ||
        !Number.isFinite(duration) || duration <= 0 || typeof loop !== 'boolean') throw Error('动作无效 '+name);
    names.add(name);
    // 中文名在图鉴维护，游戏按动作 ID 调用，避免将整套图鉴文案打进字库。
    records.push({ name, pack, duration, loop });
    for (const channel of clip.listChannels()) {
      const bone = channel.getTargetNode().getName();
      if (channel.getTargetPath() === 'rotation') rotations.add(channel.getSampler().getOutput());
      else if (channel.getTargetPath() !== 'translation' || !['root','pelvis'].includes(bone))
        throw Error('不支持的动作轨道 '+name+'/'+bone);
    }
  }
  // 多个片段间有共用的常量轨道，只量化一次。时间和位移保留浮点精度。
  for (const accessor of rotations) {
    const values = accessor.getArray();
    if (!(values instanceof Float32Array) || values.some(x => !Number.isFinite(x) || Math.abs(x)>1))
      throw Error('旋转采样异常 '+pack);
    accessor.setArray(Int16Array.from(values,x => Math.round(x*32767))).setNormalized(true);
  }
  const data = await io.writeBinary(doc);
  emit('assets/human-actions/'+pack+'.glb',data);
  console.log(pack,clips.length+' 段',Math.ceil(data.byteLength/1024)+' KiB');
}
if (names.size !== 250) throw Error('动作缺失');
emit('assets/human-actions/catalog.json',JSON.stringify(records,null,2)+'\n');
emit('humanRetarget.ts',read(path.join(viewer,'src/lib/retarget.ts')));
if (!check) batch.commit();
console.log(check ? '已核对 250 个人物动作' : '已导入 250 个人物动作');
