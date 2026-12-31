import fs from 'node:fs';
import path from 'node:path';
import type { CreateProjectReq, CreateSeasonReq, ProjectDetail } from '@manju/shared';
import { WORKSPACE_ROOT, STUDIO_ROOT } from '../config.js';
import { ApiError, found, requireInput } from '../errors.js';
import { checkSegment, projectRoot, resolveSafeProjectPath } from '../security/pathGuard.js';
import { discoverProjects, getEpisode, ledgerPath, pad, scanProject, seasonDirs, sharedDirs } from './projectScanner.js';
import { saveState } from './runtimeStore.js';
import { autoPlanEpisodeBeat, poolFile, readEpisodeOutline } from './beatPlanner.js';

function makeEpisode(root:string, seasonId:string, number:number) {
  const episodeId = '第'+pad(number)+'集';
  const rel = '分季生产/'+seasonId+'/分集产出/'+episodeId;
  const dir = resolveSafeProjectPath(root,rel,{forWrite:true});
  if (fs.existsSync(dir)) throw new ApiError(409,'FILE_CONFLICT','分集已存在');
  for (const sub of ['视频底片','剪映成片']) fs.mkdirSync(path.join(dir,sub),{recursive:true});
  return episodeId;
}

export function createProject(input:CreateProjectReq) {
  const {name,seasonTitle,targetEpisodes,visualStyle,template} = input;
  const orientation = input.orientation === 'portrait' ? 'portrait' : 'landscape';
  requireInput(typeof name === 'string' &&
    typeof seasonTitle === 'string' && typeof visualStyle === 'string' && Number.isSafeInteger(targetEpisodes) &&
    targetEpisodes > 0 && (template==='standard' || template==='blank'));
  checkSegment(name);
  requireInput(!name.startsWith('.') && !/^studio$/i.test(name));
  checkSegment(seasonTitle);
  const root = path.join(WORKSPACE_ROOT,name);
  if (fs.lstatSync(root,{throwIfNoEntry:false})) throw new ApiError(409,'FILE_CONFLICT','项目目录已存在');
  fs.mkdirSync(root);
  const seasonId = '第01季_'+seasonTitle;
  const season = '分季生产/'+seasonId;
  for (const dir of ['规则库','状态库',...sharedDirs.map(n=>'共享资产库/'+n),
    ...['01_红果预检与确权记录','02_时间戳与版权证','03_创作底稿与PSD','04_商用授权凭证'].map(n=>'确权证物库/'+n),
    ...seasonDirs.map(n=>season+'/本季专属资产/'+n)]) fs.mkdirSync(path.join(root,dir),{recursive:true});
  function write(rel:string,text:string) {
    fs.writeFileSync(path.join(root,rel),text+'\n',{flag:'wx'});
  }
  write('AGENTS.md','# '+name+'\n\n规则库与本文件只读。节拍先拍板，再写剧本。独立终审通过后拆分镜，回写账本后推进下一集。');
  write('PROGRESS.md','# '+name+' 生产进度');
  const templates = path.join(STUDIO_ROOT,'server/templates');
  for (const file of fs.readdirSync(templates).filter(n=>n.endsWith('.md')))
    write('规则库/'+file,template==='standard' ? fs.readFileSync(path.join(templates,file),'utf8') : '# '+file.slice(3,-3));
  write(ledgerPath,JSON.stringify({项目名称:name,视觉路线:visualStyle,画幅方向:orientation==='portrait' ? '竖屏 9:16' : '横屏 16:9',当前季数:1,已完成集数:0,目标集数:targetEpisodes,
    角色状态账本:[],已建视觉资产编号索引:{}},null,2));
  for (const rel of ['状态库/05_主角团人设与视觉锚点.md','状态库/11_场景母图提示词库.md',
    season+'/'+poolFile,'确权证物库/归档指南.md']) write(rel,'# '+path.basename(rel,'.md'));
  makeEpisode(root,seasonId,1);
  discoverProjects();
  return scanProject(name).detail;
}

export function createSeason(projectId:string, input:CreateSeasonReq):ProjectDetail {
  requireInput(typeof input?.title==='string' && input.title.trim() && !input.title.includes('..'));
  const {title} = input;
  checkSegment(title);
  const detail = scanProject(projectId).detail;
  const {seasons,seasonBlueprints} = detail;
  const number = input.seasonNumber === undefined ? (seasons.at(-1)?.seasonNumber ?? 0)+1 : input.seasonNumber;
  requireInput(Number.isSafeInteger(number) && number > 0);
  if (seasons.some(s=>s.seasonNumber===number)) throw new ApiError(409,'FILE_CONFLICT','季号已存在');
  if (!detail.canCreateNextSeason)
    throw new ApiError(409,'STEP_GATE_BLOCKED',detail.nextSeasonBlockReason ?? '上一季尚未完结，无法开启新一季');
  const root = projectRoot(projectId);
  const seasonId = '第'+pad(number)+'季_'+title;
  const dir = resolveSafeProjectPath(root,'分季生产/'+seasonId,{forWrite:true});
  for (const sub of seasonDirs) fs.mkdirSync(path.join(dir,'本季专属资产',sub),{recursive:true});
  const blueprint = seasonBlueprints.find(b=>b.seasonNumber===number);
  const lines = ['# '+seasonId+' 本季单元点子池与暗线排期',''];
  if (blueprint) lines.push('- 玩法定位：'+blueprint.positioning,'- 核心舞台与冲突：'+blueprint.coreConflict,
    '- 30% 暗线进展：'+blueprint.subPlot,'- 季末断崖大钩子：'+blueprint.cliffhanger,'');
  lines.push('## 阶段弧线与主线暗线','','| 集数区间 | 阶段主题 | 必掉主线暗线 | 状态 |','| --- | --- | --- | --- |','',
    '## 单元点子池','','| 编号 | 建议集数 | 单元名称 | 欠款由来 | 社死高潮 | 连带人物或产出 | 状态 |',
    '| --- | --- | --- | --- | --- | --- | --- |','');
  fs.writeFileSync(path.join(dir,poolFile),lines.join('\n'),{flag:'wx'});
  const episodeId = makeEpisode(root,seasonId,1);
  autoPlanEpisodeBeat(projectId,seasonId,episodeId);
  return scanProject(projectId).detail;
}

export function createEpisode(id:string,seasonId:string,force?:boolean,reason?:string,skipAutoBeat=false) {
  const project = scanProject(id);
  const season = found(project.detail.seasons.find(s=>s.seasonId===seasonId));
  const last = season.episodes.at(-1);
  const blocked = last && last.stepStatuses[5] !== 'completed';
  if (blocked && !(force === true && typeof reason === 'string' && reason.trim()))
    throw new ApiError(409,'STEP_GATE_BLOCKED','上一集尚未确认回写，人工覆盖需要理由');
  const number = (last?.episodeNumber ?? 0)+1;
  const targetEpisodes = project.detail.targetEpisodes;
  if (season.seasonNumber === project.detail.currentSeason && targetEpisodes > 0 && number > targetEpisodes)
    throw new ApiError(409,'TARGET_EPISODES_REACHED',
      `本季目标集数为 ${targetEpisodes} 集，不能继续新建第 ${number} 集`);
  const root = projectRoot(id);
  const {title:plannedTitle,beats,unit,arc} = readEpisodeOutline(root,'分季生产/'+season.seasonId,number);
  const episode = makeEpisode(root,season.seasonId,number);
  const detail = getEpisode(id,seasonId,episode).detail;
  const blueprint = unit ? undefined : project.detail.seasonBlueprints.find(b=>b.seasonNumber===season.seasonNumber);
  const desc = [plannedTitle,...(beats ?? []),unit?.name,unit?.debt,unit?.climax,unit?.cast,!beats && blueprint?.coreConflict].join(' ');
  const suggestedMode = /修罗场|雌竞|内斗|拌嘴|绩效|团建|护短|联手/.test(desc) ? 'ensemble' as const
    : /承接上集|无缝衔接/.test(desc) || (unit && unit.start < number) ? 'continuity' as const
    : 'four_beat' as const;
  if (blocked || skipAutoBeat) {
    saveState(id,detail.episodeKey,{
      ...(skipAutoBeat ? {rhythmMode:suggestedMode} : {}),
      ...(blocked ? {history:[{action:'force-create',at:new Date().toISOString(),note:reason}]} : {}),
    });
  }
  if (skipAutoBeat) return getEpisode(id,seasonId,episode).detail;
  if (beats || unit || arc || project.detail.seasonBlueprints.some(b=>b.seasonNumber===season.seasonNumber))
    return autoPlanEpisodeBeat(id,seasonId,episode,{overwrite:false}).episode;
  return detail;
}
