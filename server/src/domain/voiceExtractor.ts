import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { resolveSafeProjectPath } from '../security/pathGuard.js';

export interface VoiceExtractResult {
  matched: boolean;
  extracted: boolean;
  characterName?: string;
  relPath?: string;
  error?: string;
}

export function parseVoiceSeedCharacter(labelOrFileName: string): string | null {
  const match = labelOrFileName.match(
    /(?:音色定音|首次开声定音)[·・_\-\s：:]+([^\s_./\\()（）[\]【】]+)/
  );
  const name = match?.[1]?.trim();
  if (!name || name.includes('..') || /[\\/:*?"<>|]/.test(name)) return null;
  return name;
}

export function syncVoiceMasterFromVideo(
  projectRoot: string,
  labelOrFileName: string,
  videoAbsPath: string
): VoiceExtractResult {
  const characterName = parseVoiceSeedCharacter(labelOrFileName);
  if (!characterName) return { matched: false, extracted: false };
  const relPath = `共享资产库/04_角色音色母带/音色_${characterName}.wav`;
  const destAbs = resolveSafeProjectPath(projectRoot, relPath, { forWrite: true });
  const tmpAbs = resolveSafeProjectPath(
    projectRoot,
    `共享资产库/04_角色音色母带/.音色_${characterName}.${process.pid}.${Date.now()}.tmp.wav`,
    { forWrite: true }
  );
  try {
    fs.mkdirSync(path.dirname(destAbs), { recursive: true });
    const run = spawnSync(
      'ffmpeg',
      [
        '-y',
        '-i',
        videoAbsPath,
        '-vn',
        '-acodec',
        'pcm_s16le',
        '-ar',
        '48000',
        '-ac',
        '1',
        tmpAbs,
      ],
      { windowsHide: true, timeout: 30000, stdio: 'pipe' }
    );
    if (run.error || run.status !== 0) {
      fs.rmSync(tmpAbs, { force: true });
      return {
        matched: true,
        extracted: false,
        characterName,
        relPath,
        error: run.error?.message || run.stderr?.toString('utf8').slice(-200) || 'ffmpeg 抽音失败',
      };
    }
    const stat = fs.statSync(tmpAbs, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size <= 44) {
      fs.rmSync(tmpAbs, { force: true });
      return {
        matched: true,
        extracted: false,
        characterName,
        relPath,
        error: '提取到的音频为空',
      };
    }
    fs.renameSync(tmpAbs, destAbs);
    return { matched: true, extracted: true, characterName, relPath };
  } catch (err) {
    fs.rmSync(tmpAbs, { force: true });
    return {
      matched: true,
      extracted: false,
      characterName,
      relPath,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
