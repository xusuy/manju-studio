import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {afterEach, expect, it} from 'vitest';
import type {Episode} from '../src/domain/pipelineState.js';
import type {MediaAssetItem} from '@manju/shared';

const tempRoots: string[] = [];
const hash = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

afterEach(() => {
  for (const root of tempRoots.splice(0)) fs.rmSync(root, {recursive: true, force: true});
});

function makeClip(root: string, rel: string, color: string, frequency: number, seconds: number) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), {recursive: true});
  execFileSync('ffmpeg', [
    '-y', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `color=c=${color}:s=160x90:r=24:d=${seconds}`,
    '-f', 'lavfi', '-i', `sine=frequency=${frequency}:duration=${seconds}`,
    '-shortest', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', abs,
  ], {windowsHide: true, timeout: 30000});
  return abs;
}

function promptTask(taskNo: number, shotNo: number, seconds: number, text: string) {
  return [
    `### 任务 ${String(taskNo).padStart(2, '0')}｜对应镜号：[镜${String(shotNo).padStart(2, '0')}]`,
    `时长 ${seconds} 秒 分辨率 720P 音轨 开启`,
    '- @图片1：场景01.png',
    '```text',
    '【概要】' + text,
    '【参考素材绑定】@图片1',
    '【整体设定】3D国漫CG，非真人摄影，保留环境声，零混响。',
    '【分镜设计】0–' + seconds + '秒，' + text,
    '```',
  ].join('\n');
}

it('整集联排按镜号排序、排除定音与 SKIP，真实 FFmpeg 输出可直传预览且不改源片', async () => {
  fs.mkdirSync('.data', {recursive: true});
  const temp = fs.mkdtempSync(path.resolve('.data/episode-preview-test-'));
  tempRoots.push(temp);
  const root = path.join(temp, '项目');
  fs.mkdirSync(root, {recursive: true});
  const episodeDir = '分季生产/第01季_测试/分集产出/第01集';
  const clipsDir = episodeDir + '/视频底片';
  const rel01 = clipsDir + '/任务01_镜01_720p.mp4';
  const rel02 = clipsDir + '/任务02_镜03_720p.mp4';
  const rel91 = clipsDir + '/任务91_音色定音·甲_480p.mp4';
  const abs01 = makeClip(root, rel01, 'red', 440, 1);
  const abs02 = makeClip(root, rel02, 'blue', 660, 2);
  const abs91 = makeClip(root, rel91, 'green', 880, 1);
  const before = new Map([abs01, abs02, abs91].map(file => [file, {
    sha: hash(file), size: fs.statSync(file).size, mtime: fs.statSync(file).mtimeMs,
  }]));
  const prompt = [
    promptTask(2, 3, 2, '蓝色正片。'),
    [
      '### 任务 91｜音色定音 [角色01]',
      '时长 6 秒 分辨率 480P 音轨 开启',
      '- @图片1：角色01_甲.png',
      '```text',
      '【概要】只做音色定音。',
      '【参考素材绑定】@图片1',
      '【整体设定】3D国漫CG，非真人摄影，无背景音，纯干声。',
      '【分镜设计】0–6秒，安静室内纯干声。',
      '```',
    ].join('\n'),
    '### SKIP｜时间轴（0 秒）',
    '```text',
    '【概要】跳过。',
    '【参考素材绑定】无',
    '【整体设定】无',
    '【分镜设计】纯黑屏过渡。',
    '```',
    promptTask(1, 1, 1, '红色正片。'),
  ].join('\n\n');
  const clip = (name: string, relPath: string, durationSec: number, category: MediaAssetItem['category'] = 'video_clip') =>
    ({name, relPath, category, meta: {duration_sec: durationSec}, versionCount: 1, activeVersionNo: 1}) as unknown as MediaAssetItem;
  const ep = {
    root, seasonDir: '分季生产/第01季_测试', episodeDir, ledger: {}, assets: [], state: {},
    files: [{content: ''}, {content: ''}, {content: ''}, {content: ''}, {content: prompt}],
    detail: {
      projectId: '预览测试剧目', seasonId: '第01季_测试', episodeId: '第01集', episodeKey: 'S01E01',
      episodeNumber: 1, videoClips: [
        clip('任务02_镜03_720p.mp4', rel02, 2),
        clip('任务91_音色定音·甲_480p.mp4', rel91, 1, 'voice'),
        clip('任务01_镜01_720p.mp4', rel01, 1),
      ],
    },
  } as unknown as Episode;

  const {planEpisodePreview, buildEpisodePreview} = await import('../src/domain/episodePreview.js');
  const plan = planEpisodePreview(ep);
  expect(plan.clips.map(c => c.taskNo)).toEqual(['01', '02']);
  expect(plan.clips.map(c => c.relPath)).toEqual([rel01, rel02]);

  const built = await buildEpisodePreview(ep, plan);
  expect(built).toMatchObject({clipCount: 2, sourceVersion: plan.sourceVersion});
  expect(built.relPath).toBe(episodeDir + '/整集预览/第01集_整集联排预览.mp4');
  expect(built.durationMs).toBeGreaterThan(2800);
  expect(built.durationMs).toBeLessThan(3300);
  expect(built.bytes).toBeLessThanOrEqual(30 * 1024 * 1024);
  const output = path.join(root, built.relPath);
  expect(fs.statSync(output).size).toBe(built.bytes);
  expect(fs.readFileSync(path.join(root, episodeDir + '/整集预览/第01集_整集联排预览.jpg')).subarray(0, 3).toString('hex')).toBe('ffd8ff');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, built.manifestRelPath), 'utf8'));
  expect(manifest.source.orderedClips.map((item: any) => item.taskNo)).toEqual(['01', '02']);
  expect(manifest.source.orderedClips.map((item: any) => item.order)).toEqual([1, 2]);
  expect(JSON.stringify(manifest)).not.toContain('任务91');

  const frame = (at: number) => {
    const bytes = execFileSync('ffmpeg', [
      '-v', 'error', '-i', output, '-ss', String(at), '-frames:v', '1',
      '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-',
    ], {windowsHide: true, timeout: 15000, maxBuffer: 1024});
    expect(bytes.length).toBeGreaterThanOrEqual(3);
    return [bytes[0], bytes[1], bytes[2]];
  };
  const first = frame(0.25);
  const second = frame(1.45);
  expect(first[0]).toBeGreaterThan(first[2] + 100);
  expect(second[2]).toBeGreaterThan(second[0] + 100);

  for (const [file, original] of before) {
    expect(hash(file)).toBe(original.sha);
    expect(fs.statSync(file).size).toBe(original.size);
    expect(fs.statSync(file).mtimeMs).toBe(original.mtime);
  }

  const stableMtime = fs.statSync(output).mtimeMs;
  const again = await buildEpisodePreview(ep);
  expect(again.version).toBe(built.version);
  expect(fs.statSync(output).mtimeMs).toBe(stableMtime);
  expect(fs.existsSync(path.join(root,built.manifestRelPath))).toBe(true);
});
