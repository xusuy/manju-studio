import {expect,it} from 'vitest';
import {beatBrief} from '../src/domain/beatReview.js';

it('节拍审批摘要只取主创概要，不把整份节拍表带进卡片',()=>{
  const content=[
    '# 第08集 节拍表：《新账旧账》','','## 主创审批摘要',
    '本集概要：主角想赖掉旧账，却被同事当众翻出新的担保合同。',
    '设计思路：先用高身份压场，再让一张账单完成破功和反杀。',
    '','## 完整节拍表','FULL_TABLE_SECRET 第一拍到第四拍全部细节，不应出现在审批卡中。',
    'https://example.invalid/private/path 还有本地路径 C:\\secret\\beat.md'
  ].join('\n');
  const brief=beatBrief(content,'第 08 集','rev-8');
  expect(brief).toMatchObject({revision:'rev-8',title:'第08集 节拍表：《新账旧账》',
    synopsis:'主角想赖掉旧账，却被同事当众翻出新的担保合同。',
    design:'先用高身份压场，再让一张账单完成破功和反杀。'});
  expect(Array.from(brief.synopsis).length).toBeLessThanOrEqual(280);
  expect(Array.from(brief.design).length).toBeLessThanOrEqual(180);
  expect(JSON.stringify(brief)).not.toContain('FULL_TABLE_SECRET');
  expect(JSON.stringify(brief)).not.toContain('example.invalid');
});

it('旧节拍表没有摘要时从四拍表和机制行提炼概要与设计',()=>{
  const content=[
    '# 第01集 节拍表：《最后十步》','','## 头部策略声明与红线自检',
    '| 声明项 | 本集定案 | 说明 |','| :--- | :--- | :--- |',
    '| **主喜剧引擎** | **引擎 D（极限物理反差）** | 辅以引擎 C，不应整段进入卡片 |','',
    '## 四拍结构总览',
    '| 拍次 | 时间轴 | 时长 | 戏剧功能 | 核心物理事件与情绪落差 | 字数配额 |',
    '| :--- | :--- | :--- | :--- | :--- | :--- |',
    '| **第一拍** | 00:00–00:15 | 15s | **蓄势** | 老陈踩着肥皂护住漆封木匣，硬撑宗师架子。 | 40 |',
    '| **第二拍** | 00:15–00:40 | 25s | **破功** | 阿七的防滑垫帮倒忙，老陈悬空夹箱。 | 80 |',
    '| **第三拍** | 00:40–01:05 | 25s | **翻车** | 硅油让转椅变成弹弓，两人倒射交接台。 | 80 |',
    '| **第四拍** | 01:05–01:30 | 25s | **反转** | 压哨送达却抱错空箱，测试配重滚出定格。 | 85 |',
    '','## 分拍详细设计','FULL_TABLE_SECRET 这里只供主创打开全文时查看，严禁整段发送。'
  ].join('\n');
  const brief=beatBrief(content,'第 01 集','rev');
  expect(brief.synopsis).toContain('第一拍·蓄势：老陈踩着肥皂');
  expect(brief.synopsis).toContain('第四拍·反转：压哨送达却抱错空箱');
  expect(brief.synopsis.split('\n')).toHaveLength(4);
  expect(brief.design).toBe('引擎 D（极限物理反差）');
  expect(JSON.stringify(brief)).not.toContain('FULL_TABLE_SECRET');
  expect(JSON.stringify(brief)).not.toContain('不应整段进入卡片');
});

it('自动排期生成的节拍表可按分拍小节生成简要剧情概要',()=>{
  const content=[
    '# 第03集《测试》节拍表（草案）','','## 开场衔接','上集信封落在桌上。','','## 核心喜剧机制',
    '- 单元：旧债','- 欠款由来：一张被遗忘的账单','','先用身份压场，再让一张账单完成破功。','',
    '### 第 1 拍 · 蓄势','主角接过账单，试图用身份压住场面。',
    '### 第 2 拍 · 破功','账单当众念出旧账，全场安静。',
    '### 第 3 拍 · 翻车','主角盖章撤单，却把自己盖成担保人。',
    '### 第 4 拍 · 拉人下水','下一张账单从背后展开，签名是看客。'
  ].join('\n');
  const brief=beatBrief(content,'第 03 集','rev');
  expect(brief.title).toBe('第03集《测试》节拍表');
  expect(brief.synopsis).toContain('第一拍：主角接过账单');
  expect(brief.synopsis).toContain('第四拍：下一张账单从背后展开');
  expect(brief.synopsis.split('\n')).toHaveLength(4);
  expect(brief.design.length).toBeGreaterThan(0);
  expect(brief.design).not.toContain('###');
});
