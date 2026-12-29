import { RHYTHM_MODE_CONFIG, SCRIPT_SPECS, type RhythmMode, type ScriptSpec, type ScriptValidationReport, type ValidationIssue } from '@manju/shared';

const bans: [string, RegExp][] = [
  ['五大套路', /霸总|霸道总裁|重生|逆袭|甜宠|穿越/],
  ['反网文腔', /尔敢|蝼蚁|恐怖如斯|此子断不可留|嘴角勾起冷笑|眼神骤冷|倒吸一口凉气/],
  ['3D表演', /额头冒青筋|冷汗瀑布|翻白眼抽搐|脸涨成猪肝色|石化龟裂|漫画鬼脸|夸张鬼脸|满脸泥巴|满脸烂泥|破草鞋|乞丐装|破洞|补丁|脏污/],
  ['片尾大字卡', /第\s*[\d一二三四五六七八九十]+\s*集\s*完|本集完|全剧终|片尾完结大字|完结大字卡/],
];
const microPatterns: [string, RegExp][] = [
  ['冷眸一眯', /冷眸一眯/g],
  ['眼角轻抽', /眼角(?:微不可察地|克制地|剧烈地|轻轻)?(?:轻抽|微抽)/g],
  ['眼神瞬间失焦', /眼神(?:瞬间)?失焦|瞳孔(?:明显|彻底)?失焦/g],
  ['一寸寸缓转头', /一寸寸(?:缓|慢|缓慢)转头/g],
  ['保温杯/喝茶动作', /(?:端着|捧着|拎着|拿着|拧开|旋紧|拧紧|放下|搁上)[^，。；\n]{0,10}(?:保温杯|茶杯)|(?:喝茶|轻呷|啜了一口|抿了一口|吹热气)[^，。；\n]{0,6}(?:茶|保温杯|水)?/g],
];
const writtenJargon = /签字在册|私戴查封押品|查封押品|属转移资产|依规扣缴|予以查封|依法予以|系非法所得|构成违约|责令限期|(?:^|[，。；！？、])(?:现结|属[\u4e00-\u9fff]{2,}|系[\u4e00-\u9fff]{2,})/;
const range = /(\d+):(\d+(?:\.\d+)?)\s*[-—–~至]\s*(\d+):(\d+(?:\.\d+)?)/;
export const countChars = (text: string) => text.match(/[\u4e00-\u9fff]/g)?.length ?? 0;

export function validateScript(content: string, spec: ScriptSpec = 90, rhythmMode: RhythmMode = 'four_beat'): ScriptValidationReport {
  const mode = RHYTHM_MODE_CONFIG[rhythmMode];
  const rules = mode.specs[spec];
  const {minSec,maxSec} = SCRIPT_SPECS[spec];
  const limits = spec === 90 && mode.enforceBeatLimitsOn90 ? SCRIPT_SPECS[90].beatLimits : null;
  const lines = content.split(/\r?\n/);
  const timePrefix = /^(?:\*\*)?`?\d+:\d+/;
  let start = lines.findIndex(line => /^##\s*二、/.test(line.trim()));
  if (start === -1) start = lines.findIndex(line => /^###\s*【第\s*1\s*[拍幕]/.test(line.trim()) || timePrefix.test(line.trim()));
  const beats: ScriptValidationReport['beats'] = [];
  const extractedLines: ScriptValidationReport['extractedLines'] = [];
  const issues: ValidationIssue[] = [];
  let speaker = '', silent = 0;
  let actionCount = 0, consecutive = 0, maxConsecutiveDialogueLines = 0;
  const microCounts = new Map<string, number>();
  const sections: [number,number][] = [], paragraphs: [number,number][] = [];
  let invalidRange = false;
  let window: { duration: number; spoken: boolean } | undefined;
  for (let i = start; i >= 0 && i < lines.length; i++) {
    const line = lines[i].trim();
    if (/^##\s*三、/.test(line)) break;
    if (!line) continue;
    for (const [rule, pattern] of bans) {
      const match = pattern.exec(line);
      if (match && !/(?:不加|禁止|严禁|无|不得|避免)(?:任何)?$/.test(line.slice(0, match.index))) {
        issues.push({severity:'error', rule, message:'命中禁词 ' + match[0], lineNo:i+1, snippet:line});
      }
    }
    const wm = /本内容由\s*AI\s*辅助生成/i.exec(line);
    if (wm && !/(?:不加|禁止|严禁|无|不得|避免|不叠加)(?:任何)?[「“]?$/.test(line.slice(0, wm.index))) {
      issues.push({severity:'warn', rule:'AI_WATERMARK', message:'画面严禁叠加「本内容由AI辅助生成」水印标识', lineNo:i+1, snippet:line});
    }
    for (const [label, pat] of microPatterns) {
      const hits = line.match(pat)?.length ?? 0;
      if (hits) microCounts.set(label, (microCounts.get(label) ?? 0) + hits);
    }
    if (/^(?:\*\*)?【花字/.test(line)) {
      const backticks = [...line.matchAll(/`([^`]+)`/g)].map(m => m[1]);
      for (const uiText of backticks) {
        const uiChars = countChars(uiText);
        if (uiChars > 22) {
          issues.push({severity:'warn', rule:'UI_OVERLOAD', message:`全息 UI 正文含 ${uiChars} 汉字（超 22 字大字报上限），建议瘦身为 ≤ 3 个视觉锚点`, lineNo:i+1, snippet:uiText});
        }
      }
    }
    if (/^△\s*\S/.test(line)) {
      actionCount++;
      consecutive = 0;
    }
    if (/^(?:△|\||(?:\*\*)?【(?:音效|花字|合规标识|混响指令))/.test(line)) {
      speaker = '';
      continue;
    }
    const heading = /^###\s*【第\s*(\d+)\s*[拍幕]([^】]*)】/.exec(line);
    const timing = range.exec(line);
    if (heading || (timing && timePrefix.test(line))) {
      speaker = '';
      const from = timing ? +timing[1]*60 + +timing[2] : 0;
      const to = timing ? +timing[3]*60 + +timing[4] : 0;
      if (timing) {
        if (to <= from) invalidRange = true;
        (heading ? sections : paragraphs).push([from,to]);
      }
      if (window && !window.spoken) silent += window.duration;
      window = heading ? undefined : {duration: to - from, spoken: false};
      if (heading) {
        const beat = Number(heading[1]);
        beats.push({beat, label:heading[2].replace(/^[\s·]+/, ''), timeRange:timing?.[0] ?? '',
          chars:0, limit:limits?.[beat-1] ?? null, durationSec:to-from, passed:true});
      }
      continue;
    }
    const role = /^\*\*([^*]+)\*\*（[^）]*）[：:]/.exec(line);
    if (role) speaker = role[1];
    const dialogue = line.slice(role?.[0].length ?? 0).trim();
    if (!speaker || !dialogue) continue;
    if (!/^[“「]/.test(dialogue)) { speaker = ''; continue; }
    for (const quote of dialogue.matchAll(/“([^”]+)”|「([^」]+)」/g)) {
      const text = quote[1] ?? quote[2];
      const chars = countChars(text);
      const beat = beats.at(-1);
      if (beat) beat.chars += chars;
      if (window) window.spoken = true;
      extractedLines.push({beat:beat?.beat ?? 0, lineNo:i+1, speaker, text, chars});
      maxConsecutiveDialogueLines = Math.max(maxConsecutiveDialogueLines, ++consecutive);
      const jargon = writtenJargon.exec(text);
      if (jargon) {
        issues.push({
          severity: 'warn',
          rule: 'SPOKEN_CLARITY',
          message: `台词含压缩书面/公文拗口词「${jargon[0].replace(/^[，。；！？、]/, '')}」，快读易听糊，建议改为一遍听懂的大白话`,
          lineNo: i + 1,
          snippet: text,
        });
      }
    }
  }
  if (window && !window.spoken) silent += window.duration;
  // 分拍标题与正文段落会重复标注时间，优先检查更细的段落时间轴。
  const timeline = paragraphs.length ? paragraphs : sections;
  const firstStartSec = timeline[0]?.[0];
  let maxEndSec = 0;
  for (const [i,[from,to]] of timeline.entries()) {
    if (i > 0 && from !== maxEndSec) invalidRange = true;
    maxEndSec = Math.max(maxEndSec,to);
  }
  const totalDurationSec = firstStartSec === undefined ? 0 : Math.max(0,maxEndSec-firstStartSec);
  const totalChars = extractedLines.reduce((sum, line) => sum + line.chars, 0);
  if (!totalChars) issues.push({severity:'error',rule:'PARSE_EMPTY_BODY',message:'未识别正文或配音台词'});
  if (invalidRange || firstStartSec === undefined || firstStartSec > 5 || totalDurationSec < minSec || totalDurationSec > maxSec)
    issues.push({severity:'error',rule:'DURATION',message:'请检查时间轴起点、区间连续性和总时长'});
  if (totalChars < rules.recMinChars || totalChars > rules.recMaxChars)
    issues.push({severity:totalChars > rules.hardMaxChars ? 'error':'warn',rule:'CHAR_LIMIT',message:'字数超出建议区间'});
  if (limits && !beats.length)
    issues.push({severity:'warn',rule:'BEAT_MISSING',message:'缺少四拍标题，请标注每拍以核对配额'});
  for (const beat of beats) {
    beat.passed = beat.limit === null || beat.chars <= beat.limit;
    if (!beat.passed) issues.push({severity:'error',rule:'BEAT_LIMIT',message:'第'+beat.beat+'拍超字数'});
  }
  const densityPassed = mode.maxConsecutiveDialogueWarn === null || maxConsecutiveDialogueLines <= mode.maxConsecutiveDialogueWarn;
  if (!densityPassed)
    issues.push({severity:'warn',rule:'ACTION_DENSITY',message:'请在连续台词间穿插 △ 3D 动作或微表情，避免站桩广播剧'});
  for (const [label, count] of microCounts) {
    if (count > 1) {
      issues.push({
        severity: 'warn',
        rule: 'MICRO_REPEAT',
        message:
          label === '保温杯/喝茶动作'
            ? `招牌动作「${label}」本集重复出现 ${count} 次（新规须间隔 2–3 集最多 1 次、单集最多 1 处），建议改用空手/揣袖/翻账本/轻敲桌面等轮换动作`
            : `高频微表情「${label}」本集重复出现 ${count} 次（新规每集最多 1 次），建议改用 3D 肢体反差动作`,
      });
    }
  }
  return {passed:!issues.some(i => i.severity === 'error'), spec, rhythmMode, totalChars, totalDurationSec,
    actionDensity:{actionCount,maxConsecutiveDialogueLines,passed:densityPassed},
    ruleNotes:mode.ruleNotice ? [mode.ruleNotice] : [],
    charLimit:{min:rules.recMinChars,max:rules.recMaxChars,hardMax:rules.hardMaxChars},
    durationRange:{min:minSec,max:maxSec}, silenceRatio:maxEndSec ? silent/maxEndSec : 0,
    beats, extractedLines, issues};
}
