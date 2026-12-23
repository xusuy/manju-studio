import { expect, it } from 'vitest';
import { validateScript } from '../src/validators/scriptValidator.js';
import { validateStoryboard } from '../src/validators/storyboardValidator.js';
import { validateHappywan } from '../src/validators/happywanValidator.js';
import { qaConclusion } from '../src/domain/pipelineState.js';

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

it('120 秒不使用四拍上限，仍应用全文硬限制',()=>{
  const body = (chars:number)=>'## 二、正文\n### 【第 1 拍】00:00—02:00\n**甲**（说）：“'+'字'.repeat(chars)+'”';
  expect(validateScript(body(320),120).passed).toBe(true);
  expect(validateScript(body(391),120).passed).toBe(false);
  expect(validateScript(body(41).replace('02:00','01:30')).beats[0].passed).toBe(false);
});

it('审核结论不从正文推断，拒绝多条相互冲突的结论',()=>{
  expect(qaConclusion('文中有 PASS')).toBeUndefined();
  expect(qaConclusion('* **审核结论**: FAIL\n其余项目 PASS')).toBe('FAIL');
  expect(qaConclusion('- **审核结论**：FAIL\n- **审核结论**：PASS')).toBeUndefined();
});

it('分镜缺动作、资产缺失与账本登记分别展示',()=>{
  const board = validateStoryboard('| 镜01 | 00:00—00:05 | 5s | 近景 | 角色01 | | 无 | 无 | S |',[],
    {已建视觉资产编号索引:{角色:['角色01·甲']}});
  expect(board.passed).toBe(false);
  expect(board.shots[0].resolvedAssets[0]).toMatchObject({registered:true,existsOnDisk:false});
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
