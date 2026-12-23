import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { ProjectSummary } from '@manju/shared';

const workspace = process.env.MANJU_WORKSPACE_ROOT ?? 'D:/ducument/ai/project/manju';
const name = '长生讨债人';
describe.skipIf(!fs.existsSync(path.join(workspace,name)))('长生讨债人只读验收',()=>{
  let api:ReturnType<typeof request>, project:ProjectSummary, episode:string;
  beforeAll(async()=>{
    fs.mkdirSync('.data',{recursive:true});
    process.env.MANJU_WORKSPACE_ROOT = workspace;
    process.env.MANJU_DATA_ROOT = fs.mkdtempSync(path.resolve('.data/read-'));
    const {createApp} = await import('../src/index.js');
    api = request(createApp());
    const list = await api.get('/api/projects').expect(200);
    project = list.body.data.find((p:ProjectSummary)=>p.name===name);
    const season = project.seasons[0];
    episode = '/api/projects/'+encodeURIComponent(project.projectId)+'/seasons/'+encodeURIComponent(season.seasonId)+
      '/episodes/'+encodeURIComponent(season.episodes[0].episodeId);
  });
  it('扫描真实资产、进度差异与历史闸门',async()=>{
    expect(project.stats).toMatchObject({ruleCount:8,videoClipCount:1,sceneCount:2,voiceCount:1});
    expect(decodeURIComponent(project.heroSceneUrl!)).toContain('场景01A');
    expect(project.featuredCharacters[0].sheetUrl).toBeTruthy();
    expect(project.progressDiscrepancies.join('')).toContain('镜03');
    const {body:{data}} = await api.get(episode).expect(200);
    expect(data.steps[0].gateStatus).toBe('legacy_inferred');
    expect(data.steps[2].validationStatus).toBe('pass');
    expect(data.steps[5].gateStatus).toBe('legacy_inferred');
    expect(data.videoClips[0].meta.output_file).toBe(data.videoClips[0].name);
    expect(data.projectSharedEvidences.length).toBeGreaterThan(0);
    expect(data.episodeArchiveDone).toBe(false);
  });
  it('正文实测 213 字与 90 秒',async()=>{
    const {body:{data}} = await api.post(episode+'/validate/script').send({}).expect(200);
    expect(data).toMatchObject({passed:true,totalChars:213,totalDurationSec:90});
    expect(data.beats.map((b:{chars:number})=>b.chars)).toEqual([27,58,55,73]);
  });
  it('20 镜的资产编号、账本与缩略图',async()=>{
    const {body:{data}} = await api.post(episode+'/validate/storyboard').send({}).expect(200);
    expect(data).toMatchObject({passed:true,shotCount:20,issues:[]});
    expect(data.shots[0].resolvedAssets[0]).toMatchObject({ref:'场景01A',registered:true,existsOnDisk:true,url:project.heroSceneUrl});
  });
  it('HappyWan 门禁、任务明细、音色和后期通铺',async()=>{
    const {body:{data}} = await api.post(episode+'/validate/happywan').send({}).expect(200);
    expect(data).toMatchObject({passed:true,taskCount:18,skipCount:1,totalDurationSec:90,resolutionSummary:{
      res1080Sec:33,res720Sec:55,skipSec:2,totalSec:90,declared1080Sec:39,declared720Sec:49,hasSummaryMismatch:true}});
    expect(data.gates.map((g:{status:string})=>g.status)).toEqual(['pass','warn','pass','pass','pass','pass','pass','pass']);
    expect(data.structureChecks).toHaveLength(18);
    expect(data.assetReadiness).toEqual({status:'partial',missingImages:[],missingVoices:[
      {fileName:'音色_陈长生.wav',affectedTasks:['06','08','11','17','18']},
      {fileName:'音色_顾剑心.wav',affectedTasks:['16','18']}]});
    expect(data.tasks[4].videoUrl).toBe(project.heroVideoUrl);
  });
  it('完整媒体、字节区间、尾段和越界',async()=>{
    const url = project.heroVideoUrl!;
    const head = await api.head(url).expect(200);
    const size = Number(head.headers['content-length']);
    await api.get(url).set('Range','bytes=0-31').expect(206).expect('Content-Length','32').expect('Content-Range','bytes 0-31/'+size);
    await api.get(url).set('Range','bytes=-10').expect(206).expect('Content-Length','10');
    await api.get(url).set('Range','bytes='+size+'-').expect(416).expect('Content-Range','bytes */'+size);
    await api.get(project.heroSceneUrl!).expect(200).expect('Content-Type',/image/);
  });
});
