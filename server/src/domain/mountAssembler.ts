import { PIPELINE_STAGES, RHYTHM_MODE_CONFIG, SCRIPT_SPECS, type AgentTaskKind, type MountPlan, type StepNumber } from '@manju/shared';
import { validateStoryboard } from '../validators/storyboardValidator.js';
import { assetBudgetLabel, referenceInstructions, storyboardHints } from './referenceBudget.js';
import { readFile } from './files.js';
import { episodeScriptConfig, expand, type Episode } from './pipelineState.js';
import { validateScript } from '../validators/scriptValidator.js';

export function assembleMount(ep:Episode, step:StepNumber, taskKind:AgentTaskKind='general'):MountPlan {
  const {stageCode,title,role,requiresIsolatedSession,mountTemplates} = PIPELINE_STAGES[step-1];
  const {spec,rhythmMode} = episodeScriptConfig(ep.state, ep.detail.episodeNumber);
  const prevEpNum = ep.detail.episodeNumber - 1;
  const prevEpId = `第${String(prevEpNum).padStart(2, '0')}集`;
  const prevScriptTemplate = prevEpNum >= 1
    ? [{pathTemplate:`{{seasonDir}}/分集产出/${prevEpId}/${prevEpId}_剧本.md`,label:`上一集定稿剧本（${prevEpId} · 防疲劳对照）`,readOnly:true,optional:true}]
    : [];
  const templates = taskKind==='image_gen' ? [
    {pathTemplate:'AGENTS.md',label:'项目归档铁律',readOnly:true},
    {pathTemplate:ep.files[3].relPath,label:'本集分镜表',readOnly:true},
    {pathTemplate:'状态库/05_主角团人设与视觉锚点.md',label:'主角团人设与视觉锚点',readOnly:true},
    {pathTemplate:'状态库/11_场景母图提示词库.md',label:'场景母图提示词库',readOnly:true},
    {pathTemplate:'规则库/09_分镜与3D视觉规范.md',label:'分镜与3D视觉规范',readOnly:true}
  ] : taskKind==='post_edit' ? [
    {pathTemplate:'AGENTS.md',label:'项目归档铁律',readOnly:true},
    {pathTemplate:'规则库/10_音色混响与剪辑规范.md',label:'音色混响与剪辑规范',readOnly:true},
    {pathTemplate:'工具/剪映草稿构建工具.py',label:'剪映草稿构建工具',readOnly:true,optional:true},
    {pathTemplate:ep.files[1].relPath,label:'本集定稿剧本',readOnly:true},
    {pathTemplate:ep.files[3].relPath,label:'本集分镜表',readOnly:true},
    {pathTemplate:ep.files[4].relPath,label:'HappyWan 视频提示词',readOnly:true},
    {pathTemplate:'状态库/05_主角团人设与视觉锚点.md',label:'主角团人设与视觉锚点',readOnly:true,optional:true}
  ] : step === 1 && ep.detail.episodeNumber > 1 ? [
    ...mountTemplates,
    {pathTemplate:'{{seasonDir}}/分集产出/第01集/第01集_节拍表.md',label:'第01集开篇总蓝图',readOnly:true,optional:true},
    ...prevScriptTemplate
  ] : step === 2 ? [
    ...mountTemplates,
    {pathTemplate:'{{episodeDir}}/{{episodeId}}_质检报告.md',label:'上轮独立质检报告',readOnly:true,optional:true},
    ...prevScriptTemplate
  ] : step === 3 ? [
    ...mountTemplates,
    ...prevScriptTemplate
  ] : mountTemplates;
  const files = templates.flatMap(m => {
    const file = readFile(ep.root,expand(m.pathTemplate,ep));
    if ('optional' in m && m.optional && !file.exists) return [];
    const sizeBytes = Buffer.byteLength(file.content);
    const label = step === 2 && rhythmMode !== 'four_beat' && file.relPath === ep.files[0].relPath ? '本集节拍表' : m.label;
    return [{relPath:file.relPath,label,readOnly:m.readOnly || file.readOnly,exists:file.exists,
      sizeBytes,estimatedTokens:Math.ceil(sizeBytes/3)}];
  });
  const context = {step,stageCode,requiresIsolatedSession,files,
    totalBytes:files.reduce((n,f)=>n+f.sizeBytes,0),totalEstimatedTokens:files.reduce((n,f)=>n+f.estimatedTokens,0)};
  if (taskKind==='image_gen') return {...context,title:'视觉资产生成',role:'视觉生图 Agent',extraNotes:[]};
  if (taskKind==='post_edit') {
    const sfxList = ep.assets.filter(a=>a.category==='sfx').map(a=>a.relPath);
    const clipList = ep.detail.videoClips.map(c=>c.relPath);
    return {
      ...context,
      title:'后期剪辑与剪映草稿预装',
      role:'AI 后期剪辑引擎',
      outputRelPath:`${ep.episodeDir}/剪映成片/${ep.detail.episodeId}_导剪操作单.json`,
      extraNotes:[
        `本集可用视频底片（${clipList.length} 条）：${clipList.join('、') || '暂无'}`,
        `共享复用音效与配乐库（${sfxList.length} 条）：${sfxList.join('、') || '暂无（请输出剪映内置搜索词路标）'}`,
      ]
    };
  }
  const extraNotes:string[] = [];
  if (step === 3) {
    const r = validateScript(ep.files[1].content,spec,rhythmMode);
    const breakdown = r.beats.length ? '，分拍 '+r.beats.map(b=>b.chars).join('/') : '';
    extraNotes.push('剧本实测 '+r.totalChars+' 字，'+r.totalDurationSec+' 秒'+breakdown+
      '，'+(r.passed ? '通过':'未通过')+' '+r.issues.map(i=>i.message).join('、'));
  }
  if (step <= 3) {
    const mode = RHYTHM_MODE_CONFIG[rhythmMode];
    const specDesc = spec === 70 ? '65–70 秒紧凑集' : spec === 120 ? '120±3 秒加长集' : '90±3 秒标准集';
    const specShort = spec === 70 ? '65-70s' : `${spec}s`;
    if (step === 1) {
      extraNotes.push(`请读取已挂载的世界观蓝图、喜剧语感与热梗路由、本季单元点子池、实时状态账本、开篇总蓝图与上一集定稿剧本（如有），按 ${specDesc} 规格自主决定本集最合适的叙事结构与节拍分布（无需人工指定固定节奏模板），并在头部显式声明本集主喜剧引擎（引擎 A–E，严禁与上一集主引擎及收尾音效连撞；系统广播/按章制裁笑点 ≤50%；严守黄金前 8 秒留存、0–3 秒直入冲突或冲突中段切入、具象化暗线物证与 3D 肢体反差笑点）；若本集属于多集单元（如 3 集单元），须严格按本集在该单元中的位置拆分剧情（开篇/中段/收口），严禁把整单元终局高潮一口气塞进单集，经主创人工拍板后解锁剧本创作。`);
    } else if (step === 2) {
      const structure = rhythmMode === 'ensemble' ? '2–3 自然幕连贯推演' :
        rhythmMode === 'continuity' ? '按事件节点无缝接戏' : '4 拍反转结构';
      extraNotes.push(`按 ${specDesc}与${mode.label}（${structure}）编写完整对白、音效、花字与 3D 肢体微表情剧本。新规硬要求：① 头部声明本集主喜剧引擎（对照已挂载上一集剧本不连撞引擎与收尾音效）；② 首集 9 秒内破功 / 连载集 0–3 秒直入冲突，任意 8 秒内重大物理变化 ≤3 个，核心核弹包袱预留 ≥5 秒发酵气口；③ 单张全息 UI 严格瘦身为 ≤3 个视觉锚点且正文汉字 ≤22 字；④ 四大高频微表情（冷眸一眯/眼角轻抽/眼神瞬间失焦/一寸寸缓转头）每集各最多出现 1 次，优先写 3D 肢体喜剧与活人吐槽役；⑤ 集末在最后一镜情绪/微表情高潮直接定格收尾，不安排纯黑屏镜与片尾完结大字卡，画面不叠加「本内容由AI辅助生成」水印。`);
    } else if (step === 3) {
      extraNotes.push('请严格按《08_独立终审质检规范.md》执行完整 7 维审计，特别核查维度 6（黄金前 8 秒留存、本集主喜剧引擎声明、系统制裁占比 ≤50%）与维度 7（对照已挂载的上一集定稿剧本核验主引擎/收尾音效未连撞、旧梗超 2 次是否变异、四大高频微表情是否复读、单张全息 UI 是否 ≤22 字及是否具备 ≥2 处新鲜 3D 肢体/博弈笑点）。');
    }
    const quota = spec === 90 && mode.enforceBeatLimitsOn90
      ? '四拍配额 '+SCRIPT_SPECS[90].beatLimits.join('/')+' 字' : '免单拍字数判错';
    const action = mode.maxConsecutiveDialogueWarn === null ? '' :
      '，注意每 2–'+mode.maxConsecutiveDialogueWarn+' 句穿插 △ 3D 动作/微表情防站桩';
    extraNotes.push(`当前剧作规格：${specShort} · ${mode.label}（快口硬上限 ${mode.specs[spec].hardMaxChars} 字，${quota}${action}）`);
  }
  if (step === 4) extraNotes.push(...referenceInstructions(step));
  if (step === 4) extraNotes.push(
    '硬要求：集末不需要安排纯黑屏镜（最后一镜落在实拍动作/特写定格直接结束，不拆纯黑屏 SKIP 镜）；片头与剪辑画面一律不叠加「本内容由AI辅助生成」水印标识；常驻角色分场合选图铁律（严格对照状态账本中的「常驻角色分场合换装路由铁律」，严禁写错编号或旧服装细节）：萧红妆在事务所前台办公用 `角色02C`、外出外勤/卧底/日常出行一律用 `角色02D`（黑红外出常服，严禁穿限高工牌服出门）；苏清影入职财务常态（含所内与外出）一律用 `角色04B`（冰雾蓝露肩无袖短比甲+轻纱分袖+高腰短裤+极细金丝无框眼镜）；顾剑心执勤/义工用 `角色03B`、非执勤用 `角色03`；陈长生统一用 `角色01`。若主要角色出现全新换装形态必须分配独立字母子编号，系统会在分镜后成对自动补齐「正面定妆图 + 16:9 三视图与特写」；跨任务一致性规则（形象与音色同源）：凡跨 ≥ 2 条视频任务（含同集跨任务或跨多集）出场的同一角色，单集客串须标为 `客串XX` 并在本季 `本季专属资产/客串角色/` 建 1 张纯白底单人定妆图（文件名直接以 `客串XX_角色名_正面定妆.png` 开头，严禁加 `S01_` 等季号前缀，免三视图），跨 ≥ 2 条任务开口说话则配套在 04A 建 480P 定音母带；仅在 1 条视频任务内露面/开口的一次性路人龙套免建图、免定音，直接文字描述直出。'
  );
  if (step === 5) extraNotes.push(
    '音色与合并规则：全集正片分辨率一律 720P（不切 1080P）；主要角色（`角色XX`，含全部子形态）在 720P 正片任务中必须严格对照分镜与「常驻角色分场合换装路由铁律」精准挂载对应场合的 `三视图与特写.png`（萧红妆所内用 `角色02C`、外出外勤用 `角色02D`；苏清影财务常态用 `角色04B`、初登场用 `角色04`；顾剑心执勤用 `角色03B`、非执勤用 `角色03`；陈长生用 `角色01`；严禁挂错旧形态或退化只挂单面正面定妆图；仅 480P 静态定音任务可挂正面定妆图）；系统/玉质 POS 机电子播报直出规则：磁盘已入库 `共享资产库/04_角色音色母带/音色_天道系统广播.wav`，凡正片任务含系统广播/天道广播/玉质 POS 机播报，且同条任务内真人说话角色 ≤ 2 人、播报不跨任务截断时，优先直接挂载 `@音频N: 音色_天道系统广播.wav` 随画面直出（正文写清「@音频N 用于天道系统广播的音色参考，按分镜中的新台词生成对白」，【分镜设计】显式声明由画外/玉质 POS 机播报、同框角色全程闭口不抢口型）；仅当同段已有 ≥ 3 位真人角色说话或播报跨任务衔接时，才留交剪映后期 `07_系统播报待朗读` 轨叠音；集末不需要纯黑屏镜（严禁新增集末纯黑屏 SKIP 任务），片头与剪辑画面一律不加「本内容由AI辅助生成」水印标识；默认将连续戏段合并为 10–30 秒多镜头连续任务（仅在大型场景/节拍转场或关音轨广告镜处切开，每集约 3–6 条，标题用 [镜XX+镜YY] 列明全部镜号，正文按时间段镜内切镜推进），杜绝 2–5 秒碎镜断层；跨任务须严格继承上一镜落幅姿态与武器指向，多人同框须写明身体与视线朝向；跨任务形象与音色统一铁律：凡跨 ≥ 2 条视频任务（无论同集跨任务还是跨多集）出场的同一人物，必须统一挂载其角色参考图（常驻用对应形态 `角色XX_..._三视图与特写.png`，单集客串用本季 `客串XX_角色名_正面定妆.png`）锁脸；凡跨 ≥ 2 条视频任务开口说话（无论同集跨任务还是跨多集）且磁盘「共享资产库/04_角色音色母带/」尚无对应母带的人物，必须单列前置 5–8 秒 480P 无背景音纯干声定音任务（标题如 `### 任务 91｜对应镜号：[音色定音·角色名]`，传该角色正面定妆图 `@图片1`、不传 @音频、不计入正片时长），抽音归档为 `音色_角色名.wav` 后在对应正片任务中挂载 @音频N 锁定声线；仅在单条视频任务内出现/开口的一次性路人龙套免建图、免建 480P 定音任务、不挂载 @音频，直接在正片【分镜设计】用文字描写直出。',
    ...referenceInstructions(5),
    ...storyboardHints(validateStoryboard(ep.files[3].content,ep.assets,ep.ledger).shots,ep.assets),
    '磁盘资产与音色清单（括号是预算说明，不属于文件名）',
    ...ep.assets.map(assetBudgetLabel)
  );
  return {...context,title:step === 1 && rhythmMode !== 'four_beat' ? '选单元与本集节拍' : title,
    role,outputRelPath:ep.files[step-1].relPath,extraNotes};
}
