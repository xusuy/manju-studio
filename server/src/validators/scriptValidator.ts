import { SCRIPT_SPECS, type ScriptValidationReport, type ValidationIssue } from '@manju/shared';

const bans: [string, RegExp][] = [
  ['五大套路', /霸总|霸道总裁|重生|逆袭|甜宠|穿越/],
  ['反网文腔', /尔敢|蝼蚁|恐怖如斯|此子断不可留|嘴角勾起冷笑|眼神骤冷|倒吸一口凉气/],
  ['3D表演', /额头冒青筋|冷汗瀑布|翻白眼抽搐|脸涨成猪肝色|石化龟裂|漫画鬼脸|夸张鬼脸|满脸泥巴|满脸烂泥|破草鞋|乞丐装|破洞|补丁|脏污/],
  ['片尾大字卡', /第\s*[\d一二三四五六七八九十]+\s*集\s*完|本集完|全剧终|片尾完结大字|完结大字卡/],
];
const range = /(\d+):(\d+(?:\.\d+)?)\s*[-—–~至]\s*(\d+):(\d+(?:\.\d+)?)/;
export const countChars = (text: string) => text.match(/[\u4e00-\u9fff]/g)?.length ?? 0;

export function validateScript(content: string, spec: 90 | 120 = 90): ScriptValidationReport {
  const rules = SCRIPT_SPECS[spec];
  const lines = content.split(/\r?\n/);
  let start = lines.findIndex(line => /^##\s*二、/.test(line));
  if (start === -1) start = lines.findIndex(line => /^###\s*【第\s*1\s*拍/.test(line));
  const beats: ScriptValidationReport['beats'] = [];
  const extractedLines: ScriptValidationReport['extractedLines'] = [];
  const issues: ValidationIssue[] = [];
  let speaker = '', totalDurationSec = 0, silent = 0;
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
    if (/^(?:△|\||(?:\*\*)?【(?:音效|花字|合规标识|混响指令))/.test(line)) {
      speaker = '';
      continue;
    }
    const heading = /^###\s*【第\s*(\d+)\s*拍([^】]*)】/.exec(line);
    const timing = range.exec(line);
    if (heading || (timing && /^(?:\*\*)?`?\d+:/.test(line))) {
      speaker = '';
      const from = timing ? +timing[1]*60 + +timing[2] : 0;
      const to = timing ? +timing[3]*60 + +timing[4] : 0;
      totalDurationSec = Math.max(totalDurationSec, to);
      if (window && !window.spoken) silent += window.duration;
      window = heading ? undefined : {duration: to - from, spoken: false};
      if (heading) {
        const beat = Number(heading[1]);
        beats.push({beat, label:heading[2].replace(/^[\s·]+/, ''), timeRange:timing?.[0] ?? '',
          chars:0, limit:rules.beatLimits?.[beat-1] ?? null, durationSec:to-from, passed:true});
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
    }
  }
  if (window && !window.spoken) silent += window.duration;
  const totalChars = extractedLines.reduce((sum, line) => sum + line.chars, 0);
  if (!totalChars) issues.push({severity:'error',rule:'PARSE_EMPTY_BODY',message:'未识别正文或配音台词'});
  if (totalDurationSec < rules.minSec || totalDurationSec > rules.maxSec)
    issues.push({severity:'error',rule:'DURATION',message:'总时长超出规格'});
  if (totalChars < rules.recMinChars || totalChars > rules.recMaxChars)
    issues.push({severity:totalChars > rules.hardMaxChars ? 'error':'warn',rule:'CHAR_LIMIT',message:'字数超出建议区间'});
  for (const beat of beats) {
    beat.passed = beat.limit === null || beat.chars <= beat.limit;
    if (!beat.passed) issues.push({severity:'error',rule:'BEAT_LIMIT',message:'第'+beat.beat+'拍超字数'});
  }
  return {passed:!issues.some(i => i.severity === 'error'), spec, totalChars, totalDurationSec,
    charLimit:{min:rules.recMinChars,max:rules.recMaxChars,hardMax:rules.hardMaxChars},
    durationRange:{min:rules.minSec,max:rules.maxSec}, silenceRatio:totalDurationSec ? silent/totalDurationSec : 0,
    beats, extractedLines, issues};
}
