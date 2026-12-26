import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { ProjectDetail, ProjectSummary, ScriptExtractedLine } from '@manju/shared';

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
  it('按进度表首列识别集名并解析四季阶梯蓝图',async()=>{
    const {body:{data:detail}}:{body:{data:ProjectDetail}} = await api.get('/api/projects/'+encodeURIComponent(project.projectId)).expect(200);
    const [first,second] = detail.seasons[0].episodes;
    expect(first.title).toBe('半个红薯引发的血案');
    if (second?.episodeNumber===2) expect(second.title).toBe('拍碎茶杯再添五千万');
    expect(detail.seasonBlueprints.length).toBeGreaterThanOrEqual(4);
    expect(detail.seasonBlueprints).toContainEqual(expect.objectContaining({seasonNumber:2,
      positioning:expect.stringContaining('破产重组'),suggestedTitle:'破产重组_宗门查封篇',alreadyCreated:false}));
    expect(detail.canCreateNextSeason).toBe(false);
    expect(detail.nextSeasonBlockReason).toMatch(/\d+\s*\/\s*60/);
  });
  it('扫描真实资产、进度差异与历史闸门',async()=>{
    expect(project.stats.ruleCount).toBe(8);
    expect(project.stats.sceneCount).toBeGreaterThanOrEqual(2);
    expect(project.stats.voiceCount).toBeGreaterThanOrEqual(2);
    expect(project.stats.videoClipCount).toBeGreaterThanOrEqual(2);
    expect(project.targetEpisodes).toBe(60);
    expect(decodeURIComponent(project.heroSceneUrl!)).toContain('场景01A');
    expect(project.coverGallery.map(decodeURIComponent).join('')).toContain('场景01A');
    expect(new Set(project.coverGallery).size).toBe(project.coverGallery.length);
    expect(project.coverGallery.length).toBeLessThanOrEqual(4);
    expect(project.seasons[0].episodes[0].rhythmMode).toBe('four_beat');
    expect(project.featuredCharacters[0].sheetUrl).toBeTruthy();
    expect(project.progressDiscrepancies).toEqual([]);
    const {body:{data}} = await api.get(episode).expect(200);
    expect(data).toMatchObject({rhythmMode:'four_beat',scriptSpec:90});
    expect(data.steps[0].gateStatus).toBe('legacy_inferred');
    expect(data.steps[2].validationStatus).toBe('pass');
    expect(data.steps[5].gateStatus).toBe('legacy_inferred');
    expect(data.videoClips[0].meta.output_file).toBe(data.videoClips[0].name);
    expect(data.projectSharedEvidences.length).toBeGreaterThan(0);
    expect(data.episodeArchiveDone).toBe(false);
  });
  it('正文实测 213 字与 90 秒',async()=>{
    const {body:{data}} = await api.post(episode+'/validate/script').send({}).expect(200);
    expect(data).toMatchObject({passed:true,totalChars:213,totalDurationSec:90,spec:90,rhythmMode:'four_beat',issues:[]});
    expect(data.beats.map((b:{chars:number})=>b.chars)).toEqual([27,58,55,73]);
    const season = project.seasons[0];
    const source = fs.readFileSync(path.join(workspace,project.projectId,'分季生产',season.seasonId,
      '分集产出',season.episodes[0].episodeId,'第01集_剧本.md'),'utf8').split(/\r?\n/);
    const lines:ScriptExtractedLine[] = data.extractedLines;
    expect(lines.map(l=>l.lineNo)).toEqual([33,50,55,61,74,79,87,95,105,111,117,123,128,130]);
    for (const {lineNo,speaker,text} of lines) {
      expect(source[lineNo-2].split('**')[1]).toBe(speaker);
      expect(source[lineNo-1]).toBe('“'+text+'”');
    }
    expect(data.silenceRatio).toBeCloseTo(17/90);
  });
  it('20 镜的资产编号、账本与缩略图',async()=>{
    const {body:{data}} = await api.post(episode+'/validate/storyboard').send({}).expect(200);
    expect(data).toMatchObject({passed:true,shotCount:20,issues:[]});
    expect(data.shots[0].resolvedAssets[0]).toMatchObject({ref:'场景01A',registered:true,existsOnDisk:true,url:project.heroSceneUrl});
  });
  it('HappyWan 门禁、任务明细、音色和后期通铺',async()=>{
    const {body:{data}} = await api.post(episode+'/validate/happywan').send({}).expect(200);
    expect(data).toMatchObject({passed:true,taskCount:4,skipCount:1,totalDurationSec:90,resolutionSummary:{
      res1080Sec:0,res720Sec:88,skipSec:2,totalSec:90,declared1080Sec:0,declared720Sec:88,hasSummaryMismatch:false}});
    expect(data.gates.map((g:{status:string})=>g.status)).toEqual(['pass','pass','pass','pass','pass','pass','pass','pass']);
    expect(data.structureChecks).toHaveLength(6);
    expect(data.assetReadiness.missingImages).toEqual([]);
    expect(data.assetReadiness.missingVoices.some((v:{fileName:string})=>v.fileName==='音色_陈长生.wav')).toBe(false);
    expect(data.assetReadiness.missingVoices.some((v:{fileName:string})=>v.fileName==='音色_萧红妆.wav')).toBe(false);
    expect(data.tasks.find((t:{taskNo:string})=>t.taskNo==='91')).toMatchObject({resolution:'480P',durationSec:6});
    expect(data.tasks.find((t:{taskNo:string})=>t.taskNo==='92')).toMatchObject({resolution:'480P',durationSec:6});
    expect(data.tasks.find((t:{taskNo:string})=>t.taskNo==='01')?.shotNos).toEqual(['镜01','镜02','镜03','镜04','镜05','镜06','镜07']);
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
