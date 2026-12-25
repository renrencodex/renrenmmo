// 仅更新采矿、伐木和劈柴共用的动作。模型配方改变时必须用 build-mining.mjs 完整重建。
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { materialBatch, materialRoot } from './material-store.mjs';

const base = materialRoot();
const viewer = path.resolve(process.env.MATERIAL_VIEWER || path.dirname(base));
const batch = materialBatch(base,[viewer]);
const src = batch.output(new URL('../../packages/client/src/',import.meta.url));
const models = batch.output(new URL('../../packages/client/public/models/',import.meta.url));
const read = file => fs.readFileSync(file,'utf8').replaceAll('\r\n','\n');
const sha = text => createHash('sha256').update(text).digest('hex');
const manifest = JSON.parse(read(models.file('mining-manifest.json')));
if (sha(read(path.join(viewer,'scripts/mining.mjs'))) !== manifest.recipeSha256)
  throw Error('采矿配方已变更，请运行 build-mining.mjs');
const pose = read(path.join(viewer,'src/lib/miningPose.ts'));
const curves = read(path.join(viewer,'src/lib/workMotion.json'));
if (process.argv.includes('--check')) {
  if (sha(curves)!==manifest.workMotionSha256 || curves!==read(src.file('workMotion.json')))
    throw Error('采集动作采样与素材库不同步');
  if (sha(pose)!==manifest.poseSha256 || pose!==read(src.file('miningPose.ts')))
    throw Error('挥镐、挥斧动作与素材库不同步');
} else {
  manifest.poseSha256 = sha(pose);
  manifest.workMotionSha256 = sha(curves);
  src.write('workMotion.json',curves);
  src.write('miningPose.ts',pose);
  models.write('mining-manifest.json',JSON.stringify(manifest,null,2)+'\n');
  batch.commit();
}
