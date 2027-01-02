import type { HappyWanValidationReport, HappyWanGateItem, MediaAssetItem, ScriptExtractedLine, StoryboardShotItem } from '@manju/shared';
import { referenceIndex, reviewReferences, type ReferenceCheck } from '../domain/referenceBudget.js';
import { countChars } from './scriptValidator.js';

export const normalizeShot = (shot:string) => '镜'+shot.replace(/^镜\s*/,'').replace(/^0+(?=\d)/,'').padStart(2,'0');
export const taskHeadings = (content:string) => [...content.matchAll(/^###[ \t]*(?:任务[ \t]*(\d+)|SKIP)(.*)$/gm)];
const hasBlackScreenCue = (text:string) => /纯黑屏/.test(text.replace(/(?:不|无|禁|非|无需|不需要|免|取消|严禁)[^，。；\n（）()]{0,6}纯黑屏/g,''));

function parseShotNos(shotText:string) {
  const result:string[] = [];
  const expanded = shotText.replace(/(?:镜\s*)?(\d+)\s*[—–\-~～至到]\s*(?:镜\s*)?(\d+)/g, (_, a, b) => {
    const start = Number(a), end = Number(b);
    if (!Number.isInteger(start) || !Number.isInteger(end) || end < start || end - start > 30) return _;
    return Array.from({length: end - start + 1}, (_, idx) => '镜' + (start + idx)).join('+');
  });
  for (const m of expanded.matchAll(/(?:镜\s*)?(\d+)/g)) {
    const n = normalizeShot(m[1]);
    if (!result.includes(n)) result.push(n);
  }
  return result;
}

const names = ['规格零泄漏','时长与剔除','路线 A 防火墙','编号严丝合缝','音色参考句式','空间与隐含资产','台词与节拍','排除成对闭环'];
const sections = ['概要','参考素材绑定','整体设定','分镜设计'];

export function validateHappywan(content: string, assets: MediaAssetItem[], lines: ScriptExtractedLine[],
  shots: StoryboardShotItem[], clips: MediaAssetItem[]): HappyWanValidationReport & {referenceChecks:ReferenceCheck[]} {
  const sizes=referenceIndex(assets);
  const referenceChecks:ReferenceCheck[]=[];
  const gates: HappyWanGateItem[] = names.map((name, i) => ({id:i+1,name:name+'校验',status:'pass',summary:'通过',details:[]}));
  const tasks: HappyWanValidationReport['tasks'] = [];
  const structureChecks: HappyWanValidationReport['structureChecks'] = [];
  const assetReadiness: HappyWanValidationReport['assetReadiness'] = {status:'ready',missingImages:[],missingVoices:[]};
  const blocks = taskHeadings(content);
  const header = content.slice(0, blocks[0]?.index).replace(/[`*]/g,'');
  const isPostBroadcast = (speaker:string) =>
    /(?:系统广播|天道广播|全服广播|广场广播|广告语音|玉质\s*POS\s*机|POS\s*机|系统提示|电子广播|考勤机)/i.test(speaker.trim());
  const expected = lines.filter(l => !isPostBroadcast(l.speaker));
  const post = lines.filter(l => isPostBroadcast(l.speaker));
  if (post.length) gates[6].details.push('剪映后期通铺：' + post.map(l => l.speaker).join('、'));
  let dialogueIndex = 0;
  let dialogueOffset = 0;
  function fail(id:number, message:string) {
    const gate = gates[id-1];
    gate.status = 'fail';
    gate.summary = '未通过';
    gate.details.push(message);
  }
  const voiceSeedTaskNos = new Set<string>();
  for (const [i, match] of blocks.entries()) {
    const taskNo = match[1] ?? 'SKIP';
    const isSkip = !match[1];
    const isVoiceSeed = !isSkip && /音色定音|首次开声定音/.test(match[2]);
    if (isVoiceSeed) voiceSeedTaskNos.add(taskNo);
    const block = content.slice(match.index, blocks[i+1]?.index).split(/^## /m)[0];
    const setup = block.split('```')[0].replace(/[`*]/g,'');
    const prompt = block.match(/```[^\n]*\n([\s\S]*?)```/)?.[1] ?? '';
    const design = prompt.split('【分镜设计】')[1] ?? '';
    const durationSec = Number((isSkip ? /时间轴.*?[（(]\s*([\d.]+)\s*秒/ : /时长\s*([\d.]+)\s*秒/).exec(setup)?.[1] ?? 0);
    const resolution = isSkip ? 'SKIP' : setup.match(/分辨率\s*(1080P|720P|480P)/i)?.[1].toUpperCase() ?? '';
    const audioOn = /音轨\s*开启/.test(setup);
    const shotText = match[2].match(/\[(.*?)\]/)?.[1] ?? match[2];
    const shotNos = isVoiceSeed ? [] : parseShotNos(shotText);
    const referenced = shots.filter(s => shotNos.includes(normalizeShot(s.shotNo)));
    const matching = clips.filter(c=>c.name.startsWith('任务'+taskNo+'_'));
    const video = matching.find(c=>c.meta) ?? matching[0];
    const uploads = [...setup.matchAll(/^\s*[-*]\s*(@(?:图片|音频)\d+)\s*[：:]\s*([^\r\n（(]+?\.\w+)/gmi)].map(m => {
      const [,slot,fileName] = m;
      const kind = slot.startsWith('@音频') ? 'audio' as const : 'image' as const;
      const file = assets.find(a => a.name === fileName && (a.category === 'voice') === (kind === 'audio'));
      if (!file) {
        const list = kind === 'image' ? assetReadiness.missingImages : assetReadiness.missingVoices;
        let item = list.find(a => a.fileName === fileName);
        if (!item) list.push(item = {fileName,affectedTasks:[]});
        if (!item.affectedTasks.includes(taskNo)) item.affectedTasks.push(taskNo);
      }
      return {slot, fileName, kind, existsOnDisk:!!file, url:file?.url};
    });
    const actualDuration = Number(video?.meta?.duration_sec ?? video?.meta?.duration ?? video?.meta?.durationSec);
    tasks.push({taskNo,isSkip,shots:shotText,shotNos,promptText:prompt.trim(),durationSec,resolution,audioOn,assets:uploads,
      videoUrl:video?.url,videoMeta:video?.meta,videoRelPath:video?.relPath,videoPosterUrl:video?.posterUrl,
      videoVersionCount:video?.versionCount ?? (video ? 1 : 0),activeVersionNo:video?.activeVersionNo,
      videoDurationSec:Number.isFinite(actualDuration) && actualDuration>0 ? actualDuration : undefined});
    if (isSkip) {
      if (!durationSec) fail(2, 'SKIP 缺少时长');
      continue;
    }
    if (!isVoiceSeed) {
      const check=reviewReferences(tasks[tasks.length-1],setup,sizes);
      referenceChecks.push(check);
      const spatial=gates[5];
      if(check.show) spatial.details.push(check.summary);
      if(check.attention && spatial.status==='pass'){
        spatial.status='warn';
        spatial.summary='核对参考图必要性与上传体积';
      }
    }
    const missingSections = sections.filter(s => !prompt.includes('【'+s+'】'));
    structureChecks.push({taskNo,passed:!missingSections.length,missingSections});
    const prefix = '任务 '+taskNo+' ';
    if (/16\s*[:：]\s*9|横屏|(?:480|720|1080)p|高清|生成一段\s*\d+\s*秒|(?:总时长|全片长|成片时长)\s*\d+|(?:90|120)\s*秒/i.test(prompt))
      fail(1,prefix+'正文含入口参数');
    if (isVoiceSeed) {
      if (!Number.isInteger(durationSec) || durationSec < 5 || durationSec > 8 || resolution !== '480P')
        fail(2,prefix+'音色定音任务应为 5–8 秒 480P');
      const slots = new Set(prompt.match(/@(?:图片|音频)\d+/g));
      if (!uploads.length || slots.size !== uploads.length || uploads.some((a,n) => a.kind !== 'image' || a.slot !== '@图片'+(n+1) || !slots.has(a.slot)))
        fail(4,prefix+'音色定音任务仅上传角色参考图且编号须连续');
      if (!audioOn || !/无背景音|无环境|无配乐|零混响|纯干声|安静室内/.test(prompt))
        fail(5,prefix+'音色定音任务须开启音轨并声明无背景音纯干声');
      if (/负面提示词|negative prompt/i.test(prompt) || !/3D|国漫|CG/.test(prompt) || !/非真人|非2D/.test(prompt))
        fail(8,prefix+'检查正向画风与排除描述');
      continue;
    }
    if (!Number.isInteger(durationSec) || durationSec < 2 || durationSec > 45 || !resolution ||
        /纯黑屏定格|静态结尾/.test(design) || referenced.some(s => hasBlackScreenCue(s.actionPrompt)))
      fail(2,prefix+'时长或分辨率不合法，或应标为 SKIP');
    const routeA = /路线\s*A/.test(match[2]) || referenced.some(s => s.assetRefs.some(r => r.startsWith('道具UI_')));
    if (uploads.some(a => /道具UI_|绿幕|花字|合规标识|水印/.test(a.fileName)) ||
        (routeA && (!/留白|洁净|严禁生成|无对白字幕/.test(prompt) || (!/延续.*弹窗/.test(setup) && !/反光|映照|光晕|映亮/.test(prompt)))))
      fail(3,prefix+'检查后期叠轨素材、留白和反光');
    const slots = new Set(prompt.match(/@(?:图片|音频)\d+/g));
    if (!uploads.length || slots.size !== uploads.length || ['图片','音频'].some(kind =>
      uploads.filter(a => a.slot.startsWith('@'+kind)).some((a,n) => a.slot !== '@'+kind+(n+1) || !slots.has(a.slot))))
      fail(4,prefix+'上传编号与正文不一致');
    const voices = uploads.filter(a => a.kind === 'audio');
    const positiveReverb = prompt.split(/[，。；\n]/).some(part =>
      /(?:开启|自带|保留|加入|启用|添加|带有).{0,8}混响/.test(part.replace(/(?:零|无|切断|关闭|禁用).{0,4}混响|(?:不|禁止|不得)(?:开启|加入|保留)混响/g,'')));
    if (positiveReverb || /播放原声/.test(prompt) || voices.some(a => {
      const speaker = a.fileName.replace(/^音色_|[.]\w+$/g,'');
      const compact = prompt.replace(/\s/g,'');
      const hasBind =
        compact.includes(a.slot+'用于'+speaker+'的音色参考，按分镜中的新台词生成对白') ||
        compact.includes(a.slot+'用于'+speaker+'的音色参考，按分镜中的新台词生成播报');
      return !audioOn || !hasBind || !design.includes(a.slot);
    })) fail(5,prefix+'检查干声、音色绑定和沉默角色');
    const props = referenced.flatMap(s => s.assetRefs).filter(r => /^道具\d/.test(r) &&
      !assets.some(a => a.name.startsWith(r+'_') && a.name.includes('绿幕')));
    const people = new Set(uploads.filter(a => /^(?:角色|客串)/.test(a.fileName)).map(a=>a.fileName.split('_')[1])).size;
    const uploadedRefs = new Set(uploads.filter(a=>a.kind==='image')
      .map(a=>a.fileName.replace(/^S\d+_/,'').split('_')[0]));
    const missingProps = [...new Set(props.filter(r=>!uploadedRefs.has(r)))];
    // Only lock real, resolved cast on the storyboard. Never invent an image
    // requirement for offscreen narration, sound effects or anonymous extras.
    const cast = new Set(referenced.flatMap(s=>s.resolvedAssets??[])
      .filter(a=>a.existsOnDisk && /^(?:角色|客串)\d+[A-Z]?$/.test(a.ref)).map(a=>a.ref));
    const missingCast = [...cast].filter(ref=>!uploadedRefs.has(ref));
    if (missingCast.length) {
      const msg=prefix+'分镜出镜角色未绑定：'+missingCast.join('、')+'。请恢复角色图或先调整分镜取景';
      const check=referenceChecks.at(-1);
      // An old, already-reviewed episode must not lose its approval because
      // a new advisory was introduced. Check all freshly compiled output in Runner.
      if(check)check.castIssue=msg;
      if(check?.reviewed) fail(6,msg);
      else {
        gates[5].details.push(msg);
        if(gates[5].status==='pass'){
          gates[5].status='warn';
          gates[5].summary='核对出镜角色参考';
        }
      }
    }
    if (missingProps.length) fail(6,prefix+'被引用道具未上传：'+missingProps.join('、'));
    if (people > 1 && (!/左/.test(design) || !/右/.test(design)))
      fail(6,prefix+'多人任务需明确左右站位');
    if (people > 1 && voices.length < people && !/闭口|沉默/.test(design))
      fail(6,prefix+'未上传音色的角色需明确闭口或沉默');
    if (/账单|半屏/.test(prompt) && routeA && !/左[\s\S]*右[\s\S]*留白/.test(design))
      fail(6,prefix+'路线 A 账单／半屏需按左→右→留白顺序描述');
    let chars = 0;
    const isSystemBroadcastVoice = (fileName:string) => /天道系统广播|系统广播|玉质POS机|广播/.test(fileName);
    for (const quote of design.matchAll(/[：:]\s*[「“]([^」”]+)[」”]/g)) {
      const q = quote[1];
      chars += countChars(q);
      let line: ScriptExtractedLine | undefined = expected[dialogueIndex];
      let matchedBroadcast: ScriptExtractedLine | undefined;
      if (line && line.text.startsWith(q, dialogueOffset)) {
        dialogueOffset += q.length;
        if (dialogueOffset >= line.text.length) {
          dialogueIndex++;
          dialogueOffset = 0;
        }
      } else {
        const nextLine = dialogueOffset > 0 ? expected[dialogueIndex + 1] : undefined;
        if (nextLine && nextLine.text.startsWith(q, 0)) {
          dialogueIndex++;
          line = nextLine;
          dialogueOffset = q.length;
          if (dialogueOffset >= line.text.length) {
            dialogueIndex++;
            dialogueOffset = 0;
          }
        } else {
          matchedBroadcast = post.find(p => p.text.includes(q));
          if (matchedBroadcast) {
            line = undefined;
          } else {
            if (dialogueOffset > 0) {
              dialogueIndex++;
              dialogueOffset = 0;
            }
            fail(7,prefix+'与定稿台词不一致：'+q);
            dialogueIndex++;
            dialogueOffset = 0;
          }
        }
      }
      if (matchedBroadcast) {
        const isAd = /广告/.test(matchedBroadcast.speaker);
        const mountedBroadcastVoice = voices.some(a => isAd ? /广告/.test(a.fileName) : isSystemBroadcastVoice(a.fileName));
        if (!mountedBroadcastVoice) {
          const diskBroadcastVoice = assets.some(a => a.category === 'voice' && (isAd ? /广告/.test(a.name) : isSystemBroadcastVoice(a.name)));
          if (diskBroadcastVoice) fail(5,prefix+'已有系统广播音色母带但未挂载：'+(isAd ? '音色_普法广告大叔.wav' : '音色_天道系统广播.wav'));
          else if (!audioOn) fail(5,prefix+'直出系统播报时必须开启音轨：'+matchedBroadcast.speaker);
        }
      } else if (line && !voices.some(a => a.fileName.includes(line.speaker))) {
        const voiceOnDisk = assets.some(a => a.category === 'voice' && a.name.includes(line.speaker));
        if (voiceOnDisk) fail(5,prefix+'已有音色母带但缺少说话人音色绑定：'+line.speaker);
        else if (!audioOn) fail(5,prefix+'首次开声直出音色时必须开启音轨：'+line.speaker);
      }
      const before = design.slice(0,quote.index).split('\n').at(-1)!;
      const span = [...before.matchAll(/([\d.]+)\s*[–—-]\s*([\d.]+)秒/g)].at(-1);
      if (span && countChars(q) > 10*(+span[2]- +span[1])) fail(7,prefix+'单句超出发声窗口');
    }
    if (chars > durationSec*10 || (voices.length && !chars) ||
        (shotNos.length <= 1 && /\d+(?:\.\d+)?秒/.test(design) && !/硬切|快切|切镜|合并|多镜|场段|卡点|唱片急停|对轨|路线\s*A/.test(block)))
      fail(7,prefix+'核对台词窗口及精确标秒条件');
    const blockForLegalText = block.replace(
      /(?:无|不含|没有|去除|严禁|不带|摘掉|摘下)[^。；，\n（）()]{0,8}(?:「欠」字|「限高」|「天道查封」)/g,
      ''
    );
    if (/负面提示词|negative prompt/i.test(prompt) || !/3D|国漫|CG/.test(prompt) ||
        !/非真人|非2D/.test(prompt) || !/保留|保持|维持|锁定|锁死|延续/.test(prompt) ||
        (/合法实体文字|「欠」字|「限高」|「天道查封」/.test(blockForLegalText) && !/保留[^。；\n]*(?:欠|限高|天道查封)/.test(prompt)))
      fail(8,prefix+'检查正向画风、排除与实体文字保护');
    const hasCrowd = /(?:十万|群像|人群|围观|群众|群演|路人们|众魔修|魔修们|弟子们|街坊|众人|食客|百姓|大批|一众|满街|修士们|(?:玄黑|黑衣).{0,4}魔修)/.test(design);
    const hasAntiClone = /(?:面容各异|长相各异|五官.{0,6}各异|各不相同|严禁复制|同脸|撞脸|防克隆|不同年龄|形态各异)/.test(prompt);
    if (hasCrowd && !hasAntiClone) {
      if (gates[7].status === 'pass') {
        gates[7].status = 'warn';
        gates[7].summary = '含多人群像建议补齐防克隆脸约束';
      }
      gates[7].details.push(prefix+'含多人群像，建议在【整体设定】补充「群演面容/年龄/体型/发型各不相同，严禁复制同一张脸或与主角撞脸」并细化前排差异');
    }
  }
  const mainTasks = tasks.filter(t => !t.isSkip && !voiceSeedTaskNos.has(t.taskNo));
  const taskCount = mainTasks.length;
  if (!taskCount) fail(2,'未解析到生成任务');
  if (shots.some(s => hasBlackScreenCue(s.actionPrompt) && !tasks.some(t => t.isSkip && t.shotNos.includes(normalizeShot(s.shotNo)))))
    fail(2,'黑屏镜头未标记 SKIP');
  if (dialogueIndex < expected.length || dialogueOffset > 0) fail(7,'缺少定稿对白 '+(expected.length-dialogueIndex)+' 句');
  const sum = (res?:string) => tasks.reduce((n,t) => n + (!voiceSeedTaskNos.has(t.taskNo) && (!res || t.resolution === res) ? t.durationSec : 0),0);
  const res1080Sec = sum('1080P'), res720Sec = sum('720P'), skipSec = sum('SKIP'), totalSec = sum();
  function declared(res:string) {
    const pattern = new RegExp(res + '(?:(?!(?:480|720|1080)P)[^；+\\n])*?合计(?:提交)?\\s*([\\d.]+)\\s*秒', 'i');
    const value = header.match(pattern)?.[1];
    return value === undefined ? undefined : Number(value);
  }
  const declared1080Sec = declared('1080P'), declared720Sec = declared('720P');
  const hasSummaryMismatch = (declared1080Sec !== undefined && declared1080Sec !== res1080Sec) ||
    (declared720Sec !== undefined && declared720Sec !== res720Sec);
  if (hasSummaryMismatch) {
    if (gates[1].status === 'pass') { gates[1].status = 'warn'; gates[1].summary = '汇总表与任务明细不一致'; }
    gates[1].details.push('按明细实算 1080P '+res1080Sec+' 秒，720P '+res720Sec+' 秒');
  }
  assetReadiness.status = assetReadiness.missingImages.length ? 'missing' : assetReadiness.missingVoices.length ? 'partial' : 'ready';
  return {passed:gates.every(g => g.status !== 'fail') && structureChecks.every(s => s.passed) && assetReadiness.status !== 'missing',
    referenceChecks,taskCount,skipCount:tasks.filter(t => t.isSkip).length,totalDurationSec:totalSec,tasks,gates,structureChecks,assetReadiness,
    resolutionSummary:{res1080Sec,res720Sec,skipSec,totalSec,declared1080Sec,declared720Sec,hasSummaryMismatch}};
}
