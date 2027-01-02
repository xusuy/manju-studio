import { expect, it } from 'vitest';
import { validateScript } from '../src/validators/scriptValidator.js';
import { validateStoryboard } from '../src/validators/storyboardValidator.js';
import { validateHappywan } from '../src/validators/happywanValidator.js';
import { qaConclusion } from '../src/domain/pipelineState.js';
import { RHYTHM_MODE_CONFIG } from '@manju/shared';

it('无正文、无台词均不可通过',()=>{
  for (const text of ['**甲**（低声）：“不是正文”','## 二、正文\n△ “不是台词”\n## 三、附录']) {
    const report = validateScript(text);
    expect(report.passed).toBe(false);
    expect(report.issues[0].rule).toBe('PARSE_EMPTY_BODY');
  }
});

it('首拍定位、小数时间轴、同行与后续多行，不计舞台说明',()=>{
  const text = '### 【第 1 拍】00:00—01:29.5\n**甲**（低声）：“一，二”\n「三」\n“四”\n△ “动作”\n**【花字】**（无）：“不计”\n## 三、附注\n逆袭';
  const report = validateScript(text);
  expect(report).toMatchObject({passed:true,totalChars:4,totalDurationSec:89.5});
  expect(report.extractedLines.map(l=>l.lineNo)).toEqual([2,3,4]);
  expect(validateScript(text.replace('动作','逆袭')).passed).toBe(false);
});

it('65-70 秒紧凑集校验时长窗口与字数硬上限且免单拍限制',()=>{
  const body = (end:string,chars:number)=>`## 二、正文\n### 【第 1 拍】00:00—${end}\n**甲**（说）：“${'字'.repeat(chars)}”`;
  expect(validateScript(body('01:08',190),70)).toMatchObject({passed:true,spec:70,totalDurationSec:68,durationRange:{min:65,max:70},issues:[]});
  expect(validateScript(body('01:04',190),70).issues).toContainEqual(expect.objectContaining({severity:'error',rule:'DURATION'}));
  expect(validateScript(body('01:12',190),70).issues).toContainEqual(expect.objectContaining({severity:'error',rule:'DURATION'}));
  expect(validateScript(body('01:08',231),70).passed).toBe(false);
});

it('120 秒不使用四拍上限，仍应用全文硬限制',()=>{
  const body = (chars:number)=>'## 二、正文\n### 【第 1 拍】00:00—02:00\n**甲**（说）：“'+'字'.repeat(chars)+'”';
  expect(validateScript(body(320),120).passed).toBe(true);
  expect(validateScript(body(391),120).passed).toBe(false);
  expect(validateScript(body(41).replace('02:00','01:30')).beats[0].passed).toBe(false);
});

const dialogue = (chars:number)=>'**甲**（说）：“'+'字'.repeat(chars)+'”';

it('修罗场按幕解析，310 字与动作穿插通过，超过 320 字判错',()=>{
  const body = ['### 【第 1 幕】','**`00:00—01:30`**',dialogue(100),dialogue(100),'△ 乙挑眉',dialogue(110)].join('\n');
  const report = validateScript(body,90,'ensemble');
  expect(report).toMatchObject({passed:true,rhythmMode:'ensemble',totalChars:310,charLimit:{max:300,hardMax:320},
    beats:[{beat:1,limit:null,chars:310,passed:true}],ruleNotes:[RHYTHM_MODE_CONFIG.ensemble.ruleNotice],
    actionDensity:{actionCount:1,maxConsecutiveDialogueLines:2,passed:true}});
  expect(report.issues.map(i=>i.rule)).toEqual(['CHAR_LIMIT']);
  const over = validateScript(body+'\n'+dialogue(11),90,'ensemble');
  expect(over.passed).toBe(false);
  expect(over.issues).toContainEqual(expect.objectContaining({severity:'error',rule:'CHAR_LIMIT'}));
});

it('连续五句仅在修罗场提醒，空动作、花字和分幕不重置，正文外动作不计',()=>{
  const body = ['△ 序言','## 二、正文','00:00—01:30',dialogue(50),'“第二句”','△','【花字】','### 【第 2 幕】',
    dialogue(50),dialogue(60),dialogue(60),'## 三、附录','△ 退场'].join('\n');
  const report = validateScript(body,90,'ensemble');
  expect(report).toMatchObject({passed:true,actionDensity:{actionCount:0,maxConsecutiveDialogueLines:5,passed:false}});
  expect(report.issues).toMatchObject([{severity:'warn',rule:'ACTION_DENSITY'}]);
  expect(validateScript(body,90,'continuity').actionDensity.passed).toBe(true);
  expect(validateScript(body.replace('“第二句”',''),90,'ensemble').actionDensity).toMatchObject({maxConsecutiveDialogueLines:4,passed:true});
});

it('高潮接力允许无标题的 280 字正文，经典 90 秒仅警告缺拍',()=>{
  const body = '**`00:00—01:30`**\n'+dialogue(280);
  expect(validateScript(body,90,'continuity')).toMatchObject({passed:true,totalChars:280,beats:[],issues:[],
    ruleNotes:[RHYTHM_MODE_CONFIG.continuity.ruleNotice]});
  expect(validateScript(body)).toMatchObject({passed:true,issues:[{severity:'warn',rule:'BEAT_MISSING'}]});
});

it('时间轴拒绝仅尾段、零长、倒序、重叠和断档，分拍标注不能掩盖错误',()=>{
  expect(validateScript('01:29—01:30\n'+dialogue(280),90,'continuity').totalDurationSec).toBe(1);
  for (const timing of ['01:29—01:30','00:00—01:30\n01:30—01:30','00:00—01:30\n01:30—01:20',
    '00:00—00:45\n00:40—01:30','00:00—00:10\n01:29—01:30','### 【第 1 幕】00:00—01:30\n01:29—01:30']) {
    const report = validateScript(timing+'\n'+dialogue(280),90,'continuity');
    expect(report.passed).toBe(false);
    expect(report.issues).toContainEqual(expect.objectContaining({severity:'error',rule:'DURATION'}));
  }
});

it('120 秒三模式均免单拍限制，并按各自硬上限判错',()=>{
  for (const mode of ['four_beat','ensemble','continuity'] as const) {
    const max = mode === 'ensemble' ? 410 : 390;
    const body = '### 【第 1 拍】00:00—02:00\n'+dialogue(max);
    expect(validateScript(body,120,mode)).toMatchObject({passed:true,beats:[{limit:null}],charLimit:{hardMax:max}});
    expect(validateScript(body+'\n“一”',120,mode).passed).toBe(false);
  }
});

it('高频微表情复读、全息 UI 超 22 字及画面 AI 水印触发告警但不阻塞合规底线',()=>{
  const body = [
    '## 二、正文',
    '00:00—01:08',
    '△ 她冷眸一眯，随后再次冷眸一眯。',
    '△ 陈长生拧开保温杯吹热气，随后又端着保温杯轻呷热茶。',
    '**【花字/全息投影】**：`这是一张超过二十二个汉字非常冗长且手机端根本看不完的全息账单说明卡片`',
    '**【合规标识】**：`本内容由AI辅助生成`',
    '**甲**（说）：“' + '字'.repeat(180) + '”',
  ].join('\n');
  const report = validateScript(body, 70, 'ensemble');
  expect(report.passed).toBe(true);
  expect(report.issues.map(i => i.rule)).toEqual(expect.arrayContaining(['MICRO_REPEAT', 'UI_OVERLOAD', 'AI_WATERMARK']));
  expect(report.issues.some(i => i.rule === 'MICRO_REPEAT' && i.message.includes('保温杯/喝茶动作'))).toBe(true);
});

it('审核结论不从正文推断，拒绝多条相互冲突的结论',()=>{
  expect(qaConclusion('文中有 PASS')).toBeUndefined();
  expect(qaConclusion('* **审核结论**: FAIL\n其余项目 PASS')).toBe('FAIL');
  expect(qaConclusion('- **审核结论**：FAIL\n- **审核结论**：PASS')).toBeUndefined();
});

it('分镜缺动作、资产缺失与账本登记分别展示，客串角色存在磁盘文件即放行',()=>{
  const board = validateStoryboard('| 镜01 | 00:00—00:05 | 5s | 近景 | 角色01 | | 无 | 无 | S |',[],
    {已建视觉资产编号索引:{角色:['角色01·甲']}});
  expect(board.passed).toBe(false);
  expect(board.shots[0].resolvedAssets[0]).toMatchObject({registered:true,existsOnDisk:false});
  const guest = {id:'g1',name:'客串01_小混混_正面定妆.png',relPath:'客串01_小混混_正面定妆.png',category:'guest' as const,url:'/g1',size:1,mtime:'',ext:'.png'};
  const guestBoard = validateStoryboard('| 镜01 | 00:00—00:05 | 5s | 近景 | 客串01 | 踹门叫嚣 | 无 | 无 | A |',[guest],{});
  expect(guestBoard.shots[0].resolvedAssets[0]).toMatchObject({ref:'客串01',registered:true,existsOnDisk:true});
  expect(guestBoard.issues.filter(i=>i.rule==='ASSET')).toEqual([]);
});

it('缺图独立判错，明确开启混响与零混响区别处理',()=>{
  const task = '### 任务 01｜对应镜号：[镜01]\n自定义时长 3 秒 分辨率 720P 音轨 开启\n- @图片1：场景01.png\n'+
    '```text\n【概要】\n【参考素材绑定】\n@图片1\n【整体设定】\n3D非真人，保留环境声。\n【分镜设计】\n零混响\n```';
  const result = (phrase:string)=>validateHappywan(task.replace('零混响',phrase),[],[],[],[]);
  expect(result('生成一段 3 秒短片').gates[0].status).toBe('fail');
  expect(result('生成一段3秒短片').gates[0].status).toBe('fail');
  expect(result('镜头缓慢推进').gates[0].status).toBe('pass');
  expect(result('零混响').assetReadiness.status).toBe('missing');
  for (const phrase of ['零混响','无混响','切断混响','关闭混响']) expect(result(phrase).gates[4].status).toBe('pass');
  expect(result('开启宏大殿堂混响').gates[4].status).toBe('fail');
});

it('人物首次开声无磁盘音色母带时免传参考音频通过，已有母带漏绑则拦截',()=>{
  const task = '### 任务 06｜对应镜号：[镜06]\n自定义时长 5 秒 分辨率 720P 音轨 开启\n- @图片1：场景01.png\n'+
    '```text\n【概要】\n【参考素材绑定】\n@图片1\n【整体设定】\n3D非真人，保留环境声。\n【分镜设计】\n青年男声零混响说出：「核实身份。」\n```';
  const lines = [{lineNo:1,beat:1,speaker:'陈长生',text:'核实身份。',chars:4}];
  const scene = {id:'1',name:'场景01.png',relPath:'场景01.png',category:'scene_shared' as const,url:'/1',size:1,mtime:'',ext:'.png'};
  const voice = {id:'2',name:'音色_陈长生.wav',relPath:'音色_陈长生.wav',category:'voice' as const,url:'/2',size:1,mtime:'',ext:'.wav'};
  expect(validateHappywan(task,[scene],lines,[],[]).gates[4].status).toBe('pass');
  expect(validateHappywan(task.replace('音轨 开启','音轨 关闭'),[scene],lines,[],[]).gates[4].status).toBe('fail');
  expect(validateHappywan(task,[scene,voice],lines,[],[]).gates[4].status).toBe('fail');
});

it('全 720P 多镜场段合并任务与 480P 无背景音音色定音任务独立校验通过',()=>{
  const seed = '### 任务 91｜对应镜号：[音色定音·陈长生]（480P 无背景音纯干声定音）\n自定义时长 6 秒 分辨率 480P 音轨 开启\n- @图片1：角色01.png\n'+
    '```text\n【概要】\n【参考素材绑定】\n@图片1\n【整体设定】\n3D非真人，绝对安静室内无背景音、无配乐、零混响纯干声。\n【分镜设计】\n青年男声平静说出：「这是一段用于提取纯净声线的试音句子。」\n```\n';
  const task = '### 任务 01｜对应镜号：[镜01—镜03]（连续戏段）\n自定义时长 24 秒 分辨率 720P 音轨 开启\n- @图片1：场景01.png\n'+
    '```text\n【概要】\n【参考素材绑定】\n@图片1\n【整体设定】\n3D非真人，保留风声。\n【分镜设计】\n0–8秒远景推进。\n8–24秒人物零混响说出：「核实身份。」\n```';
  const lines = [{lineNo:1,beat:1,speaker:'陈长生',text:'核实身份。',chars:4}];
  const assets = [
    {id:'1',name:'场景01.png',relPath:'场景01.png',category:'scene_shared' as const,url:'/1',size:1,mtime:'',ext:'.png'},
    {id:'2',name:'角色01.png',relPath:'角色01.png',category:'character_front' as const,url:'/2',size:1,mtime:'',ext:'.png'},
  ];
  const report = validateHappywan(seed + task, assets, lines, [], []);
  expect(report.passed).toBe(true);
  expect(report.taskCount).toBe(1);
  expect(report.tasks).toHaveLength(2);
  expect(report.tasks[0]).toMatchObject({taskNo:'91',resolution:'480P',durationSec:6,shotNos:[]});
  expect(report.tasks[1]).toMatchObject({taskNo:'01',resolution:'720P',durationSec:24,shotNos:['镜01','镜02','镜03']});
  expect(report.resolutionSummary).toMatchObject({res720Sec:24,res1080Sec:0,totalSec:24});
});

it('否定描述不追加纯黑屏不误判为黑屏镜，跨镜拆分画外音台词正常通过校验',()=>{
  const task = '### 任务 01｜对应镜号：[镜01+镜02]（跨镜对白延续）\n自定义时长 14 秒 分辨率 720P 音轨 开启\n- @图片1：场景01.png\n- @音频1：音色_陈长生.wav\n'+
    '```text\n【概要】\n跨镜连贯播报。\n【参考素材绑定】\n@图片1 场景\n@音频1 用于陈长生的音色参考，按分镜中的新台词生成对白。\n【整体设定】\n3D国漫CG风格，非真人摄影，非2D手绘，保留环境声。\n【分镜设计】\n0–8.0秒，陈长生沿用 @音频1 零混响说出：「打完过来签字，」\n8.0–14.0秒，反打切另一人，画外音延续 @音频1 接完：「实习前台配保安队长。」\n```';
  const lines = [{lineNo:1,beat:1,speaker:'陈长生',text:'打完过来签字，实习前台配保安队长。',chars:16}];
  const shots = [
    {shotNo:'镜01',timeRange:'00:00—00:08',durationSec:8,framing:'中景',assetRefs:['场景01'],actionPrompt:'陈长生开口',uiOverlay:'无',audioCue:'无',tier:'A',resolvedAssets:[]},
    {shotNo:'镜02',timeRange:'00:08—00:14',durationSec:6,framing:'近景',assetRefs:['场景01'],actionPrompt:'定格直接结束（不追加纯黑屏尾镜）',uiOverlay:'无',audioCue:'无',tier:'B',resolvedAssets:[]},
  ];
  const assets = [
    {id:'1',name:'场景01.png',relPath:'场景01.png',category:'scene_shared' as const,url:'/1',size:1,mtime:'',ext:'.png'},
    {id:'2',name:'音色_陈长生.wav',relPath:'音色_陈长生.wav',category:'voice' as const,url:'/2',size:1,mtime:'',ext:'.wav'},
  ];
  const report = validateHappywan(task, assets, lines, shots, []);
  expect(report.passed).toBe(true);
  expect(report.gates[1].status).toBe('pass');
  expect(report.gates[6].status).toBe('pass');
});

it('天道系统广播/全服广播按后期通铺自动剔除，不导致后续人物台词错位',()=>{
  const task = '### 任务 01｜对应镜号：[镜01]\n自定义时长 6 秒 分辨率 720P 音轨 开启\n- @图片1：场景01.png\n- @音频1：音色_陈长生.wav\n'+
    '```text\n【概要】\n核验通过。\n【参考素材绑定】\n@图片1 场景\n@音频1 用于陈长生的音色参考，按分镜中的新台词生成对白。\n【整体设定】\n3D国漫CG风格，非真人摄影，非2D手绘，保留环境声。\n【分镜设计】\n陈长生沿用 @音频1 零混响说出：「核实身份。」\n```';
  const lines = [
    {lineNo:1,beat:1,speaker:'天道系统广播',text:'滴！验伪完毕。',chars:6},
    {lineNo:2,beat:1,speaker:'陈长生',text:'核实身份。',chars:4},
  ];
  const assets = [
    {id:'1',name:'场景01.png',relPath:'场景01.png',category:'scene_shared' as const,url:'/1',size:1,mtime:'',ext:'.png'},
    {id:'2',name:'音色_陈长生.wav',relPath:'音色_陈长生.wav',category:'voice' as const,url:'/2',size:1,mtime:'',ext:'.wav'},
  ];
  const report = validateHappywan(task, assets, lines, [], []);
  expect(report.passed).toBe(true);
  expect(report.gates[4].status).toBe('pass');
  expect(report.gates[6].status).toBe('pass');
});

it('单集路人免母带直出与玉质POS机后期通铺广播均通过校验',()=>{
  const task = '### 任务 01｜对应镜号：[镜01+镜02]（连续戏段）\n自定义时长 10 秒 分辨率 720P 音轨 开启\n- @图片1：场景01.png\n'+
    '```text\n【概要】\n路人叫嚣后触发POS机后期警报。\n【参考素材绑定】\n@图片1 场景\n【整体设定】\n3D国漫CG风格，非真人摄影，非2D手绘，保留环境声。\n【分镜设计】\n0–5.0秒，小混混以粗犷市井男声零混响喊道：「保护费拿来！」\n5.0–10.0秒，硬切柜台反打。\n```';
  const lines = [
    {lineNo:1,beat:1,speaker:'炼气期小混混',text:'保护费拿来！',chars:5},
    {lineNo:2,beat:1,speaker:'玉质POS机',text:'警报！触发打假红标！',chars:8},
  ];
  const assets = [{id:'1',name:'场景01.png',relPath:'场景01.png',category:'scene_shared' as const,url:'/1',size:1,mtime:'',ext:'.png'}];
  const report = validateHappywan(task, assets, lines, [], []);
  expect(report.passed).toBe(true);
  expect(report.gates[4].status).toBe('pass');
  expect(report.gates[6].status).toBe('pass');
  expect(report.gates[6].details.join('')).toContain('玉质POS机');
});

it('主要角色仅有正面定妆图而缺少三视图时判为缺失资产，单集客串仅有正面定妆即放行',()=>{
  const sb = '| 镜号 | 时间轴 | 时长 | 景别 | 资产 | 动作 | UI | 音效 | 档位 |\n' +
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |\n' +
    '| 镜01 | 0-3s | 3s | 中景 | 角色04 + 客串02 | 同框对峙 | 无 | 环境声 | S |\n';
  const assetsOnlyFront = [
    {id:'1',name:'角色04_苏清影_初登场_正面定妆.png',relPath:'角色04_苏清影_初登场_正面定妆.png',category:'character_front' as const,url:'/1',size:1,ext:'.png'},
    {id:'2',name:'S01_客串02_无尘佛子_正面定妆.png',relPath:'S01_客串02_无尘佛子_正面定妆.png',category:'guest' as const,url:'/2',size:1,ext:'.png'},
  ];
  const r1 = validateStoryboard(sb, assetsOnlyFront, {});
  const c04Before = r1.shots[0].resolvedAssets.find(a=>a.ref==='角色04');
  const g02Before = r1.shots[0].resolvedAssets.find(a=>a.ref==='客串02');
  expect(c04Before?.existsOnDisk).toBe(false);
  expect(g02Before?.existsOnDisk).toBe(true);
  expect(r1.issues.some(i=>i.message.includes('角色04 缺少三视图与特写'))).toBe(true);

  const assetsWithSheet = [
    ...assetsOnlyFront,
    {id:'3',name:'角色04_苏清影_初登场_三视图与特写.png',relPath:'角色04_苏清影_初登场_三视图与特写.png',category:'character_sheet' as const,url:'/3',size:1,ext:'.png'},
  ];
  const r2 = validateStoryboard(sb, assetsWithSheet, {});
  const c04After = r2.shots[0].resolvedAssets.find(a=>a.ref==='角色04');
  expect(c04After?.existsOnDisk).toBe(true);
  expect(c04After?.name).toBe('角色04_苏清影_初登场_三视图与特写.png');
});

it('正片任务直接挂载 音色_天道系统广播.wav 随画面直出系统播报时，门禁 5 与门禁 7 全部通过',()=>{
  const task = '### 任务 01｜对应镜号：[镜01+镜02]（连续戏段）\n自定义时长 10 秒 分辨率 720P 音轨 开启\n' +
    '- @图片1：场景01.png\n' +
    '- @音频1：音色_陈长生.wav\n' +
    '- @音频2：音色_天道系统广播.wav\n' +
    '```text\n【概要】\n陈长生扫码触发天道系统电子女声播报。\n【参考素材绑定】\n@图片1 场景\n' +
    '@音频1 用于陈长生的音色参考，按分镜中的新台词生成对白。\n' +
    '@音频2 用于天道系统广播的音色参考，按分镜中的新台词生成对白。\n' +
    '【整体设定】\n3D国漫CG风格，非真人摄影，非2D手绘，保留环境声。\n' +
    '【分镜设计】\n0–4.0秒，陈长生沿用 @音频1 零混响说出：「核实身份。」\n' +
    '4.0–9.0秒，画面中人物闭口沉默，玉质POS机传出 @音频2 冰冷电子女声零混响播报：「滴！验伪完毕。」\n```';
  const lines = [
    {lineNo:1,beat:1,speaker:'陈长生',text:'核实身份。',chars:4},
    {lineNo:2,beat:1,speaker:'天道系统广播',text:'滴！验伪完毕。',chars:5},
  ];
  const assets = [
    {id:'1',name:'场景01.png',relPath:'场景01.png',category:'scene_shared' as const,url:'/1',size:1,ext:'.png'},
    {id:'2',name:'音色_陈长生.wav',relPath:'音色_陈长生.wav',category:'voice' as const,url:'/2',size:1,ext:'.wav'},
    {id:'3',name:'音色_天道系统广播.wav',relPath:'音色_天道系统广播.wav',category:'voice' as const,url:'/3',size:1,ext:'.wav'},
  ];
  const report = validateHappywan(task, assets, lines, [], []);
  expect(report.passed).toBe(true);
  expect(report.gates[4].status).toBe('pass');
  expect(report.gates[6].status).toBe('pass');
});

it('G8 排除成对校验：否定备注「无「限高」字贴」不误报，真实存在「限高」未写保留仍拦截',()=>{
  const assets = [{id:'1',name:'场景01.png',relPath:'场景01.png',category:'scene_shared' as const,url:'/1',size:1,ext:'.png'}];
  const lines = [{lineNo:1,beat:1,speaker:'陈长生',text:'核实身份。',chars:4}];
  const cleanTask = '### 任务 01｜对应镜号：[镜01]\n自定义时长 6 秒 分辨率 720P 音轨 开启\n- @图片1：场景01.png（外出常服彻底无「限高」字贴与工牌）\n' +
    '```text\n【概要】\n外出核查。\n【参考素材绑定】\n@图片1 场景\n【整体设定】\n3D国漫次世代CG风格，人物服饰严格锁死，非真人摄影，非2D手绘。无对白字幕与水印。\n【分镜设计】\n陈长生零混响说出：「核实身份。」\n```';
  const rOk = validateHappywan(cleanTask, assets, lines, [], []);
  expect(rOk.gates[7].status).toBe('pass');

  const missingProtectTask = '### 任务 01｜对应镜号：[镜01]\n自定义时长 6 秒 分辨率 720P 音轨 开启\n- @图片1：场景01.png（贴有「限高」字贴）\n' +
    '```text\n【概要】\n所内核查。\n【参考素材绑定】\n@图片1 场景\n【整体设定】\n3D国漫次世代CG风格，保持画面干净，非真人摄影，非2D手绘。无对白字幕与水印。\n【分镜设计】\n陈长生零混响说出：「核实身份。」\n```';
  const rFail = validateHappywan(missingProtectTask, assets, lines, [], []);
  expect(rFail.gates[7].status).toBe('fail');
});

it('G8 多人群像缺少防克隆脸约束时提示 warn，写明面容各异与严禁复制同脸后通过 pass',()=>{
  const assets = [{id:'1',name:'场景01.png',relPath:'场景01.png',category:'scene_shared' as const,url:'/1',size:1,ext:'.png'}];
  const crowdNoRule = '### 任务 01｜对应镜号：[镜01]\n自定义时长 6 秒 分辨率 720P 音轨 关闭\n- @图片1：场景01.png\n' +
    '```text\n【概要】\n魔修群像仰望夜空。\n【参考素材绑定】\n@图片1 场景\n【整体设定】\n3D国漫次世代CG风格，保持冷峻夜色，非真人摄影，非2D手绘。无对白字幕与水印。\n【分镜设计】\n俯拍广场，玄黑长袍的十万魔修齐刷刷仰望夜空。\n```';
  const rWarn = validateHappywan(crowdNoRule, assets, [], [], []);
  expect(rWarn.passed).toBe(true);
  expect(rWarn.gates[7].status).toBe('warn');
  expect(rWarn.gates[7].details.join('')).toContain('严禁复制同一张脸');

  const crowdWithRule = crowdNoRule.replace(
    '保持冷峻夜色',
    '保持冷峻夜色，同框群演五官脸型、年龄体型与发型各不相同，严禁复制粘贴同一张脸或与主角撞脸'
  );
  const rPass = validateHappywan(crowdWithRule, assets, [], [], []);
  expect(rPass.passed).toBe(true);
  expect(rPass.gates[7].status).toBe('pass');
});

it('台词含压缩书面公文拗口词时发出 SPOKEN_CLARITY 提醒，改大白话后不报警',()=>{
  const jargonScript = [
    '## 二、正文',
    '### 【第1幕】00:00—01:08',
    '**`00:00 — 01:08`（68 秒）**',
    '△ 陈长生抬手示意。',
    '**陈长生**（平静）：',
    '“担保签字在册，私戴查封押品，属转移资产。现结，还是连功德箱一块贴封条？”',
  ].join('\n');
  const rWarn = validateScript(jargonScript, 70, 'four_beat');
  expect(rWarn.issues.some((i) => i.rule === 'SPOKEN_CLARITY')).toBe(true);

  const plainScript = jargonScript.replace(
    '担保签字在册，私戴查封押品，属转移资产。现结，还是连功德箱一块贴封条？',
    '你签了担保，他偷戴查封的假发。现在还钱，还是连功德箱一块封？'
  );
  const rClean = validateScript(plainScript, 70, 'four_beat');
  expect(rClean.issues.some((i) => i.rule === 'SPOKEN_CLARITY')).toBe(false);
});

it('G2 时长汇总解析支持「合计提交 X 秒」且不跨过 480P 定音段误报不一致',()=>{
  const doc = [
    '- **全局成片规格**：4 个全 `720P` 正片连续戏段合计提交 `12` 秒 + 2 个前置 `480P` 定音任务合计 `6` 秒不计入正片时长',
    '### 任务 91｜对应镜号：[音色定音·甲]',
    '自定义时长 6 秒 分辨率 480P 音轨 开启',
    '- @图片1：场景01.png',
    '```text',
    '【概要】试音',
    '【参考素材绑定】@图片1',
    '【整体设定】3D国漫CG，非真人摄影，非2D手绘，绝对安静无背景音零混响纯干声。',
    '【分镜设计】平静说出：「试音。」',
    '```',
    '### 任务 01｜对应镜号：[镜01]',
    '自定义时长 12 秒 分辨率 720P 音轨 开启',
    '- @图片1：场景01.png',
    '```text',
    '【概要】正片',
    '【参考素材绑定】@图片1',
    '【整体设定】3D国漫CG，非真人摄影，非2D手绘，保留环境声。',
    '【分镜设计】平静说出：「核实身份。」',
    '```',
  ].join('\n');
  const assets = [{id:'1',name:'场景01.png',relPath:'场景01.png',category:'scene_shared' as const,url:'/1',size:1,ext:'.png'}];
  const lines = [{lineNo:1,beat:1,speaker:'陈长生',text:'核实身份。',chars:4}];
  const report = validateHappywan(doc, assets, lines, [], []);
  expect(report.passed).toBe(true);
  expect(report.resolutionSummary.declared720Sec).toBe(12);
  expect(report.resolutionSummary.hasSummaryMismatch).toBe(false);
  expect(report.gates[1].status).toBe('pass');
});

it('分镜表出现未编号限定道具（如 本季限定道具·防蓝光千里眼）时直接报 UNNUMBERED_ASSET 错误拦截',()=>{
  const badBoard = '| 镜01 | 00:00—00:05 | 5s | 中景 | 场景01 + 角色03B + 本季限定道具·防蓝光千里眼 | 举镜对准高台 | 无 | 咔嗒 | S |';
  const rBad = validateStoryboard(badBoard, [], {});
  expect(rBad.passed).toBe(false);
  expect(rBad.issues.some((i) => i.rule === 'UNNUMBERED_ASSET' && i.severity === 'error')).toBe(true);

  const goodBoard = badBoard.replace('本季限定道具·防蓝光千里眼', '道具15');
  const rGood = validateStoryboard(goodBoard, [], {});
  expect(rGood.issues.some((i) => i.rule === 'UNNUMBERED_ASSET')).toBe(false);
  expect(rGood.shots[0].assetRefs).toContain('道具15');
});

it('分镜表备注中的否定提及（严禁散挂 道具10、不掏出 道具15）不误判为本镜必需道具',()=>{
  const sb = '| 镜03 | 00:09—00:13 | 4s | 中景 | 场景02 + 角色03B(严禁散挂 道具10，腰佩收鞘 道具07 严禁触碰，不掏出 道具15) + 道具07 | 缩手背身后 | 无 | 干咳 | S |';
  const r = validateStoryboard(sb, [], {});
  expect(r.shots[0].assetRefs).toContain('场景02');
  expect(r.shots[0].assetRefs).toContain('角色03B');
  expect(r.shots[0].assetRefs).toContain('道具07');
  expect(r.shots[0].assetRefs).not.toContain('道具10');
  expect(r.shots[0].assetRefs).not.toContain('道具15');
  const negated = '| 镜02 | 00:02—00:05 | 3s | 近景 | 场景02C + 角色01(空手无 道具01 无 道具04) + 角色04B(不碰 道具11) + 道具19 + 道具23 | 夹住牌角 | 无 | 轻响 | S |';
  const n = validateStoryboard(negated, [], {});
  expect(n.shots[0].assetRefs).toEqual(['场景02C','角色01','角色04B','道具19','道具23']);
  expect(n.shots[0].assetRefs).not.toContain('道具01');
  expect(n.shots[0].assetRefs).not.toContain('道具04');
  expect(n.shots[0].assetRefs).not.toContain('道具11');
});

it('G7 单句发声窗口取紧邻台词的最后一个时间区间，不误用行首镜号区间导致误报',()=>{
  const doc = [
    '### 任务 03｜对应镜号：[镜09+镜10]',
    '自定义时长 14 秒 分辨率 720P 音轨 开启',
    '- @图片1：场景01.png',
    '- @音频1：音色_沧海龙王.wav',
    '```text',
    '【概要】画外龙王咆哮。',
    '【参考素材绑定】',
    '@图片1 场景',
    '@音频1 用于沧海龙王的音色参考，按分镜中的新台词生成对白。',
    '【整体设定】3D国漫CG，非真人摄影，非2D手绘，保留环境声。',
    '【分镜设计】',
    '0–1.8秒，急切特写锁定传音螺；0.3–5.4秒画外传出 @音频1 沧海龙王咆哮喊道：「谁敢欺负我闺女？！报上名来，本王这就掀翻沧海淹了他！」',
    '```',
  ].join('\n');
  const assets = [
    {id:'1',name:'场景01.png',relPath:'场景01.png',category:'scene_shared' as const,url:'/1',size:1,ext:'.png'},
    {id:'2',name:'音色_沧海龙王.wav',relPath:'音色_沧海龙王.wav',category:'voice' as const,url:'/2',size:1,ext:'.wav'},
  ];
  const lines = [{lineNo:1,beat:1,speaker:'沧海龙王',text:'谁敢欺负我闺女？！报上名来，本王这就掀翻沧海淹了他！',chars:21}];
  const report = validateHappywan(doc, assets, lines, [], []);
  expect(report.passed).toBe(true);
  expect(report.gates[6].status).toBe('pass');
});
