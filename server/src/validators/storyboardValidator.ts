import type { MediaAssetItem, StoryboardValidationReport, ValidationIssue } from '@manju/shared';

const matchesAssetRef = (fileName: string, ref: string) =>
  fileName.startsWith(ref + '_') || new RegExp(`^S\\d+_${ref}_`, 'i').test(fileName);

export function validateStoryboard(content: string, assets: MediaAssetItem[], ledger: Record<string, unknown>): StoryboardValidationReport {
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
    const assetRefs = [...new Set(refs.match(assetCode))];
    const resolvedAssets = assetRefs.map(ref => {
      const matches = assets.filter(a => matchesAssetRef(a.name, ref));
      const file = matches.find(a => a.category === 'character_front') ?? matches[0];
      const registered = index.has(ref) || (ref.startsWith('客串') && !!file);
      if (!file || !registered) issues.push({severity:'warn', rule:'ASSET',lineNo:i+1,
        message:shotNo+' '+ref+(!file ? ' 缺少文件':' 未登记')});
      return {ref, name:file?.name, url:file?.url, registered, existsOnDisk:!!file};
    });
    const level = tier[0];
    tierSummary[level === 'A' || level === 'B' || level === 'S' ? level : 'other']++;
    shots.push({shotNo,timeRange,durationSec,framing,assetRefs,resolvedAssets,actionPrompt,uiOverlay,audioCue,tier});
  }
  if (shots.length < 16 || shots.length > 22)
    issues.push({severity:shots.length ? 'warn':'error',rule:'SHOT_COUNT',message:'建议 16–22 镜'});
  return {passed:!issues.some(i => i.severity === 'error'),shotCount:shots.length,
    recommendedRange:{min:16,max:22},tierSummary,shots,issues};
}
