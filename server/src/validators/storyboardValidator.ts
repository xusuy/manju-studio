import type { MediaAssetItem, StoryboardValidationReport, ValidationIssue } from '@manju/shared';

import { boardBudget, referenceIndex } from '../domain/referenceBudget.js';

const matchesAssetRef = (fileName: string, ref: string) =>
  fileName.startsWith(ref + '_') || new RegExp(`^S\\d+_${ref}_`, 'i').test(fileName);

const isMajorCharacterRef = (ref: string) => /^角色\d+[A-Z]?$/.test(ref);
const isTurnaroundSheet = (a: MediaAssetItem) =>
  a.category === 'character_sheet' || a.name.includes('三视图');

export function validateStoryboard(content: string, assets: MediaAssetItem[], ledger: Record<string, unknown>): StoryboardValidationReport {
  const sizes=referenceIndex(assets);
  const shots: StoryboardValidationReport['shots'] = [];
  const issues: ValidationIssue[] = [];
  const tierSummary = {S:0, A:0, B:0, other:0};
  const assetCode = /(?:场景|角色|客串|道具UI_|道具)\d+[A-Z]?/g;
  const index = new Set(JSON.stringify(ledger.已建视觉资产编号索引 ?? {}).match(assetCode));
  for (const [i, row] of content.split(/\r?\n/).entries()) {
    if (!/^\s*\|/.test(row)) continue;
    const cells = row.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(c => c.replace(/[*`]/g,'').trim());
    const [shotNo,timeRange='',duration='',framing='',refs='',actionPrompt='',uiOverlay='',audioCue='',tier=''] = cells;
    if (!/^(?:镜\s*)?\d+$/.test(shotNo)) continue;
    const durationSec = parseFloat(duration) || 0;
    if (cells.length !== 9 || cells.some(c => !c) || durationSec <= 0 || /^(?:无|[-—]+)$/.test(actionPrompt))
      issues.push({rule:'FIELDS', severity:'error',lineNo:i+1,message:shotNo+' 九列字段或动作提示不完整'});
    const positiveRefs = refs.replace(
      /(?:严禁|禁止|不得|勿|不要|不掏出|不出现|不挂载|不散挂|不携带|不碰|不触碰|不持|不带|停用|禁用|冷却)[^+＋,，;；（）()|]{0,12}(?:场景|角色|客串|道具UI_|道具)\d+[A-Z]?/g,
      ''
    ).replace(
      /(?:无|没有|空手无)\s*(?:场景|角色|客串|道具UI_|道具)\d+[A-Z]?/g,
      ''
    );
    const assetRefs = [...new Set(positiveRefs.match(assetCode))];
    const unnumberedMatches = [
      ...refs.matchAll(/(?:本季)?限定道具[·・_\-\s：:]+([^\s+＋,，;；（）()|]+)|(?<![A-Za-z0-9])道具_([^\s+＋,，;；（）()|]+)/g),
    ];
    for (const um of unnumberedMatches) {
      const label = (um[1] ?? um[2] ?? um[0]).trim();
      issues.push({
        severity: 'error',
        rule: 'UNNUMBERED_ASSET',
        lineNo: i + 1,
        message: `${shotNo} 存在未分配正式编号的道具「${label}」，必须分配规范编号（如 道具15）以便自动补图锁形，严禁无编号文字直出`,
      });
    }
    const resolvedAssets = assetRefs.map(ref => {
      const matches = assets.filter(a => matchesAssetRef(a.name, ref));
      const sheet = matches.find(isTurnaroundSheet);
      const front = matches.find(a => a.category === 'character_front' || a.name.includes('正面定妆'));
      const file = front ?? sheet ?? matches[0];
      const majorChar = isMajorCharacterRef(ref);
      const missingSheet = majorChar && Boolean(file) && !sheet;
      const existsOnDisk = majorChar ? Boolean(front && sheet) : Boolean(file);
      const registered = index.has(ref) || (ref.startsWith('客串') && !!file);
      if (!file) {
        issues.push({severity:'warn', rule:'ASSET',lineNo:i+1, message:shotNo+' '+ref+' 缺少文件'});
      } else if (missingSheet) {
        issues.push({severity:'warn', rule:'ASSET',lineNo:i+1, message:shotNo+' '+ref+' 缺少三视图与特写（主要角色必须成对建齐正面定妆+三视图）'});
      } else if (majorChar && sheet && !front) {
        issues.push({severity:'warn', rule:'ASSET',lineNo:i+1, message:shotNo+' '+ref+' 已有三视图但缺少正面定妆，请补齐正面定妆图'});
      } else if (!registered) {
        issues.push({severity:'warn', rule:'ASSET',lineNo:i+1, message:shotNo+' '+ref+' 未登记'});
      }
      return {ref, name:sheet?.name ?? file?.name, url:file?.url, registered, existsOnDisk};
    });
    const budget=boardBudget(resolvedAssets.map(a=>a.name??''),sizes);
    if (budget) issues.push({rule:'REFERENCE_BUDGET',severity:'warn',lineNo:i+1,message:shotNo+' '+budget});
    const level = tier[0];
    tierSummary[level === 'A' || level === 'B' || level === 'S' ? level : 'other']++;
    shots.push({shotNo,timeRange,durationSec,framing,assetRefs,resolvedAssets,actionPrompt,uiOverlay,audioCue,tier});
  }
  if (shots.length < 16 || shots.length > 22)
    issues.push({severity:shots.length ? 'warn':'error',rule:'SHOT_COUNT',message:'建议 16–22 镜'});
  return {passed:!issues.some(i => i.severity === 'error'),shotCount:shots.length,
    recommendedRange:{min:16,max:22},tierSummary,shots,issues};
}
