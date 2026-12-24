import fs from 'node:fs';
import { RHYTHM_MODE_CONFIG, type AutoBeatReq, type AutoBeatResult, type RhythmMode } from '@manju/shared';
import { ApiError, found } from '../errors.js';
import { resolveSafeProjectPath } from '../security/pathGuard.js';
import { readFile } from './files.js';
import { getEpisode, scanProject, tableRows } from './projectScanner.js';
import { saveState } from './runtimeStore.js';

export const poolFile = '07_本季单元点子池与暗线排期.md';

function rangeStart(cell:string, number:number) {
  const range = cell.match(/^第\s*(\d+)(?:\s*[–—\-~～至]\s*(\d+))?\s*集$/);
  if (range && +range[1] <= number && number <= +(range[2] ?? range[1])) return +range[1];
}

export function readEpisodeOutline(root:string, seasonDir:string, number:number) {
  const opening = number === 1 ? '' : readFile(root,seasonDir+'/分集产出/第01集/第01集_节拍表.md').content;
  const row = tableRows(opening).find(([cell,...rest])=>
    rest.length >= 4 && Number(cell.match(/^第\s*(\d+)\s*集\s*(?:<br\s*\/?>\s*)?(?:《|$)/i)?.[1])===number);
  const title = row?.slice(0,-4).join('').match(/《([^》]+)》/)?.[1];
  const beats = row?.slice(-4);
  const rows = tableRows(readFile(root,seasonDir+'/'+poolFile).content);
  const arc = rows.find(r=>r.length >= 3 && rangeStart(r[0],number) !== undefined);
  for (const [id,range,name,debt,climax,cast] of rows) {
    if (cast === undefined) continue;
    const start = rangeStart(range,number);
    if (start !== undefined) return {title,beats,arc,unit:{id,range,name,debt,climax,cast,start}};
  }
  return {title,beats,arc};
}

export function autoPlanEpisodeBeat(projectId:string, seasonId:string, episodeId:string, options?:AutoBeatReq):AutoBeatResult {
  const project = scanProject(projectId);
  const ep = found(project.episodes.find(e=>e.detail.seasonId===seasonId && e.detail.episodeId===episodeId));
  const file = ep.files[0];
  if (file.content.trim() && options?.overwrite !== true)
    throw new ApiError(409,'FILE_CONFLICT','节拍表已存在，如需按大纲重新生成请确认覆盖');

  const {episodeNumber,seasonNumber,seasonTitle,scriptSpec,episodeKey} = ep.detail;
  const {title:plannedTitle,beats,arc,unit} = readEpisodeOutline(ep.root,ep.seasonDir,episodeNumber);
  const blueprint = unit ? undefined : project.detail.seasonBlueprints.find(b=>b.seasonNumber===seasonNumber);
  const title = plannedTitle ?? unit?.name.replace(/^《|》$/g,'') ?? blueprint?.positioning ??
    (ep.detail.title===episodeId ? seasonTitle : ep.detail.title);
  // 阶段里程碑和账本中的关键词不代表本集剧情。
  const description = [title,...(beats ?? []),unit?.name,unit?.debt,unit?.climax,unit?.cast,
    !beats && blueprint?.coreConflict].join(' ');
  const mode:RhythmMode = /修罗场|雌竞|内斗|拌嘴|绩效|团建|护短/.test(description) ? 'ensemble'
    : /承接上集|无缝衔接/.test(description) || (unit && unit.start < episodeNumber) ? 'continuity'
    : 'four_beat';
  const {nextEpisodeHook:hook} = project.detail;
  const callbacks = ep.ledger.已激活待复用回旋镖;
  const cast = ep.ledger.角色状态账本;
  const sourceSummary = [beats && '第01集开篇总蓝图',unit && '本季单元点子池',arc && '阶段弧线与暗线排期',
    blueprint && '四季蓝图',ep.files[5].exists && '实时状态账本'].filter(Boolean).join('、');
  const lines = [
    `# ${episodeId}《${title}》节拍表（草案）`,'',
    `${seasonTitle} · ${scriptSpec === 70 ? '65–70 秒' : `${scriptSpec} 秒`} · ${RHYTHM_MODE_CONFIG[mode].label}`,
    '大纲来源：'+sourceSummary,'','## 开场衔接',
    [hook?.location,hook?.time,hook?.situation].filter(Boolean).join(' · ') || beats?.[0] || unit?.debt || blueprint?.coreConflict || title,
  ];
  if (Array.isArray(callbacks) && callbacks.length) lines.push('- 已激活待复用回旋镖：'+callbacks.join('、'));
  if (Array.isArray(cast) && cast.length) lines.push('- 角色状态账本：'+cast.map(c=>
    [c.姓名,c.身份,c.当前位置,c.当前衣着,c.欠款灵石 != null ? `欠款 ${c.欠款灵石} 灵石` : ''].filter(Boolean).join(' · ')).join('；'));
  lines.push('','## 核心喜剧机制');
  if (unit) lines.push(`- ${unit.range} ${unit.id}：${unit.name}`,'- 欠款由来：'+unit.debt,'- 社死高潮：'+unit.climax,'- 连带人物或产出：'+unit.cast);
  if (arc) lines.push(`- ${arc[0]} 阶段弧线：${arc[1]}`,'- 必掉主线暗线：'+arc[2]);
  if (blueprint) lines.push('- 玩法定位：'+blueprint.positioning,'- 核心舞台与冲突：'+blueprint.coreConflict,
    '- 30% 暗线进展：'+blueprint.subPlot,'- 季末断崖大钩子（本集只埋伏笔）：'+blueprint.cliffhanger);

  const [setup,turn,collapse,cliff] = beats ?? [
    unit?.debt || blueprint?.coreConflict || arc?.[1] || hook?.situation || seasonTitle,
    mode === 'ensemble' ? '两人同时抢过账单替对方签字，笔尖撞在一起，互相指责对方抢功。'
      : '当事人刚要摆出威风，账单当众念出最丢脸的一笔，镜头停在对方还没收回的手势上。',
    unit?.climax || '当事人抢着盖章撤单，印章落下却把自己盖成了担保人。',
    unit?.cast || (blueprint ? '账单翻到背面，露出一行被涂掉的旧字，暗示'+blueprint.subPlot
      : '刚松一口气，下一张账单从背后展开，签名处赫然是刚才看热闹的人。'),
  ];
  if (mode === 'ensemble') {
    lines.push('让争功的双方互相拆台，每次抢话都改变手上的动作，最后由同一条规则同时反制。','',
      '### 第一幕 · 无缝起势',setup,'### 第二幕 · 多女动作拌嘴连贯拱火',turn,collapse,
      '### 第三幕 · 规则掀桌与断集钩子',cliff);
  } else if (mode === 'continuity') {
    lines.push('接住上集未完成的动作，让角色的补救立刻触发更贵的代价。','',
      '### 无缝接戏',setup,'### 补救反转',turn,'### 高潮接力',collapse,'### 断集钩子',cliff);
  } else {
    lines.push('先亮身份和排场，再用小额旧账戳破体面，让围观者也被卷进来。','',
      '### 第 1 拍 · 蓄势',setup,'### 第 2 拍 · 破功',turn,'### 第 3 拍 · 翻车',collapse,'### 第 4 拍 · 拉人下水',cliff);
  }
  lines.push('','## 合规提醒','用表情和道具表现反差，避免血腥、低俗与危险模仿。核对素材授权，按规则库审片，节拍经人工拍板后再写剧本。','');
  fs.writeFileSync(resolveSafeProjectPath(ep.root,file.relPath,{forWrite:true}),lines.join('\n'),{flag:file.exists ? 'w' : 'wx'});
  saveState(projectId,episodeKey,{...ep.state,rhythmMode:mode});
  const updated = getEpisode(projectId,seasonId,episodeId);
  return {relPath:file.relPath,sha256:updated.files[0].sha256,title,suggestedRhythmMode:mode,sourceSummary,episode:updated.detail};
}
