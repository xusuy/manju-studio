import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { ALLOWED_PROMPT_PLACEHOLDERS, TRUSTED_RUNNER_TYPES, type AgentProfile, type AgentProbeResult,
  type TrustedRunnerType } from '@manju/shared';
import { DATA_ROOT } from '../config.js';
import { ApiError, requireInput } from '../errors.js';
import { list, readFile } from '../domain/files.js';
import type { Episode } from '../domain/pipelineState.js';
import { resolveSafeProjectPath } from '../security/pathGuard.js';

const windows = process.platform === 'win32';
const system = (name:string) => path.join(process.env.SYSTEMROOT!, 'System32', name);

function environment() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/KEY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|COOKIE|AUTH|PRIVATE|NODE_OPTIONS|PYTHONPATH/i.test(key) &&
    !/^(ANTIGRAVITY_AGENT|ANTIGRAVITY_CONVERSATION_ID|CLAUDECODE|CLAUDE_CODE_ENTRYPOINT|CODEX_THREAD_ID|CODEX_CI|CODEX_SANDBOX)$/i.test(key)));
  return {...env,PYTHONIOENCODING:'utf-8'};
}

function executable(type:TrustedRunnerType):string|undefined {
  if (!TRUSTED_RUNNER_TYPES.includes(type)) throw new ApiError(400,'UNSUPPORTED_RUNNER','不支持的执行器');
  try {
    return locateExecutable(type);
  } catch (err) {
    if (err instanceof Error && 'code' in err && (err.code==='EPERM' || err.code==='ENOENT' || err.code==='EACCES')) return undefined;
    throw err;
  }
}

function locateExecutable(type:TrustedRunnerType) {
  const result = spawnSync(windows ? system('where.exe') : 'which',[type],{shell:false,encoding:'utf8',env:environment(),windowsHide:true});
  if (result.error) throw result.error;
  const paths = result.stdout.split(/\r?\n/).filter(p=>path.isAbsolute(p) &&
    path.parse(p).name.toLowerCase() === type && (!windows || /\.(exe|cmd|bat|ps1)$/i.test(p)) &&
    fs.statSync(p,{throwIfNoEntry:false})?.isFile());
  const first = paths[0];
  if (first && /\.ps1$/i.test(first)) {
    const cmd = first.slice(0,-4)+'.cmd';
    if (fs.statSync(cmd,{throwIfNoEntry:false})?.isFile()) return cmd;
  }
  return first;
}

export function buildAutoProfiles():AgentProfile[] {
  const agyPath = executable('agy');
  const codexPath = executable('codex');
  return [
    {id:'ai-neon-high',name:'Gemini Neon (High)',runnerType:'agy',role:'primary',modelLabel:'Gemini Neon (High)',
      autoConfigured:true,resolvedPath:agyPath,enabled:Boolean(agyPath),promptMode:'arg',timeoutSec:900,
      argsTemplate:['-p','{{prompt}}','--model','gemini-4-neon-high','--mode','accept-edits','--disable-slash-commands','--print-timeout','15m']},
    {id:'ai-codex-image',name:'Codex 视觉生图',runnerType:'codex',role:'image_gen',modelLabel:'本机 Codex',
      autoConfigured:true,resolvedPath:codexPath,enabled:Boolean(codexPath),promptMode:'stdin',timeoutSec:900,
      argsTemplate:['exec','--skip-git-repo-check','--sandbox','workspace-write','-']},
    {id:'ai-codex-post-edit',name:'AI 后期剪辑',runnerType:'codex',role:'post_edit',modelLabel:'GPT-6.3 Astra',
      autoConfigured:true,resolvedPath:codexPath,enabled:Boolean(codexPath),promptMode:'stdin',timeoutSec:1800,
      argsTemplate:['exec','--model','gpt-6.3-astra','--skip-git-repo-check','--sandbox','workspace-write','-']}
  ];
}

function command(file:string,args:string[]) {
  if (windows && /\.(cmd|bat)$/i.test(file)) {
    const parts = [file,...args];
    requireInput(parts.every(a=>!/[&|<>^%!"\r\n]/.test(a)),'批处理参数含危险字符');
    return {file:system('cmd.exe'),args:['/d','/s','/c','"'+parts.map(a=>'"'+a+'"').join(' ')+'"'],verbatim:true};
  }
  if (windows && /\.ps1$/i.test(file))
    return {file:system('WindowsPowerShell/v1.0/powershell.exe'),args:['-NoProfile','-NonInteractive','-File',file,...args],verbatim:false};
  return {file,args,verbatim:false};
}

export function probe(runnerType:TrustedRunnerType):AgentProbeResult {
  const resolvedPath = executable(runnerType);
  const profileId = runnerType;
  if (!resolvedPath) return {profileId,runnerType,available:false,error:'未找到执行器'};
  const cmd = command(resolvedPath,['--version']);
  const result = spawnSync(cmd.file,cmd.args,{shell:false,env:environment(),windowsHide:true,windowsVerbatimArguments:cmd.verbatim,
    encoding:'utf8',timeout:5000});
  return {profileId,runnerType,resolvedPath,available:result.status===0,version:result.stdout?.trim().split('\n')[0],
    error:result.error?.message ?? (result.status ? result.stderr?.trim() : undefined)};
}

export function requireIsolatedSession(profile:AgentProfile) {
  requireInput(!profile.argsTemplate.some(arg=>/^(?:--resume|--continue|-c|-r|resume)(?:=|\s|$)/i.test(arg.trim())),
    '独立质检必须使用新会话，不能恢复或继续已有会话');
}

export function checkProfile(p:AgentProfile):AgentProfile {
  requireInput(p && typeof p.id==='string' && p.id.trim() && typeof p.name==='string' && typeof p.enabled==='boolean' &&
    (p.role===undefined || ['primary','image_gen','post_edit','custom'].includes(p.role)) &&
    (p.modelLabel===undefined || typeof p.modelLabel==='string') &&
    (p.autoConfigured===undefined || typeof p.autoConfigured==='boolean') &&
    ['stdin','file','arg'].includes(p.promptMode) && Number.isSafeInteger(p.timeoutSec) && p.timeoutSec>0 &&
    Array.isArray(p.argsTemplate) && p.argsTemplate.every(a=>typeof a==='string' &&
      !/[{}&|<>^%!\0\r\n]/.test(ALLOWED_PROMPT_PLACEHOLDERS.reduce((s,k)=>s.replaceAll(k,''),a))) &&
    (p.promptMode==='file') === p.argsTemplate.some(a=>a.includes('{{promptFile}}')) &&
    (p.promptMode==='arg') === p.argsTemplate.some(a=>a.includes('{{prompt}}')),'执行器参数或占位符不合法');
  const resolvedPath = executable(p.runnerType);
  if (p.enabled && !resolvedPath) throw new ApiError(400,'UNSUPPORTED_RUNNER','本机未找到执行器');
  return {id:p.id,name:p.name,runnerType:p.runnerType,argsTemplate:p.argsTemplate,promptMode:p.promptMode,
    timeoutSec:p.timeoutSec,enabled:p.enabled,resolvedPath,role:p.role,modelLabel:p.modelLabel,autoConfigured:p.autoConfigured};
}

function snapshot(root:string) {
  const hashes = new Map<string,string>();
  function visit(rel:string) {
    const file = resolveSafeProjectPath(root,rel);
    if (fs.statSync(file,{throwIfNoEntry:false})?.isDirectory()) {
      for (const f of list(root,rel)) visit(rel+'/'+f.name);
    } else hashes.set(rel,readFile(root,rel).sha256);
  }
  visit('AGENTS.md');
  visit('规则库');
  return hashes;
}

export interface CliResult {
  exitCode?:number;
  readonlyAuditViolation:string[];
  error?:string;
}
export function runCli(ep:Episode,step:number,runId:string,profile:AgentProfile,prompt:string,
  output:(channel:'stdout'|'stderr',chunk:string)=>void,onValidating:()=>void) {
  const checked = checkProfile(profile);
  requireInput(checked.enabled && checked.resolvedPath);
  const promptFile = path.join(DATA_ROOT,runId+'.txt');
  const values = {
    '{{promptFile}}':promptFile,'{{prompt}}':prompt,'{{step}}':String(step),'{{projectDir}}':ep.root,
    '{{episodeDir}}':resolveSafeProjectPath(ep.root,ep.episodeDir),
    '{{outputFile}}':resolveSafeProjectPath(ep.root,ep.files[step-1].relPath,{forWrite:true})
  };
  const args = checked.argsTemplate.map(a=>a.replace(/\{\{\w+\}\}/g,key=>values[key as keyof typeof values]));
  if (checked.runnerType==='agy' && !args.includes('--disable-slash-commands')) {
    args.push('--disable-slash-commands');
  }
  if (checked.runnerType==='agy' && checked.promptMode==='file' && !args.includes('--add-dir')) {
    args.push('--add-dir',DATA_ROOT);
  }
  const cmd = command(checked.resolvedPath,args);
  const before = snapshot(ep.root);
  if (checked.promptMode==='file') fs.writeFileSync(promptFile,prompt,{flag:'wx',mode:0o600});
  const child = spawn(cmd.file,cmd.args,{cwd:ep.root,env:environment(),shell:false,windowsHide:true,
    windowsVerbatimArguments:cmd.verbatim,detached:!windows});
  let error:string|undefined;
  const stop = () => {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    if (windows) {
      const kill = spawnSync(system('taskkill.exe'),['/pid',String(child.pid),'/T','/F'],{windowsHide:true,shell:false,stdio:'ignore'});
      if (kill.error || kill.status !== 0) throw kill.error ?? new Error('终止进程树失败，退出码 '+kill.status);
    } else process.kill(-child.pid,'SIGKILL');
  };
  const done = new Promise<CliResult>((resolve,reject)=>{
    const timer = setTimeout(()=>{
      error = '执行超时';
      try { stop(); } catch (err) {
        error += '，'+String(err);
        output('stderr',error);
      }
    },checked.timeoutSec*1000);
    child.on('error',err=>{error=err.message;});
    child.stdin.on('error',err=>{error=err.message;});
    for (const channel of ['stdout','stderr'] as const) {
      child[channel].setEncoding('utf8').on('data',chunk=>output(channel,chunk)).on('error',err=>{error=err.message;});
    }
    child.once('close',code=>{
      clearTimeout(timer);
      try {
        onValidating();
        if (checked.promptMode==='file') fs.unlinkSync(promptFile);
        const after = snapshot(ep.root);
        const readonlyAuditViolation = [...new Set([...before.keys(),...after.keys()])].filter(k=>before.get(k)!==after.get(k));
        resolve({exitCode:code ?? undefined,readonlyAuditViolation,error});
      } catch (err) { reject(err); }
    });
    child.stdin.end(checked.promptMode==='stdin' ? prompt : undefined);
  });
  return {stop,done};
}

export async function runOneShotCli(cwd:string, profile:AgentProfile, prompt:string, timeoutMs = 180_000) {
  const checked = checkProfile(profile);
  requireInput(checked.enabled && checked.resolvedPath);
  const promptFile = path.join(DATA_ROOT, `oneshot_${Date.now()}_${Math.random().toString(16).slice(2, 8)}.txt`);
  const values = {
    '{{promptFile}}': promptFile,
    '{{prompt}}': prompt,
    '{{step}}': '0',
    '{{projectDir}}': cwd,
    '{{episodeDir}}': cwd,
    '{{outputFile}}': cwd,
  };
  const args = checked.argsTemplate.map(a => a.replace(/\{\{\w+\}\}/g, key => values[key as keyof typeof values] ?? a));
  if (checked.runnerType === 'agy' && !args.includes('--disable-slash-commands')) {
    args.push('--disable-slash-commands');
  }
  if (checked.runnerType === 'agy' && checked.promptMode === 'file' && !args.includes('--add-dir')) {
    args.push('--add-dir', DATA_ROOT);
  }
  const cmd = command(checked.resolvedPath, args);
  if (checked.promptMode === 'file') fs.writeFileSync(promptFile, prompt, { flag: 'wx', mode: 0o600 });
  const child = spawn(cmd.file, cmd.args, {
    cwd,
    env: environment(),
    shell: false,
    windowsHide: true,
    windowsVerbatimArguments: cmd.verbatim,
    detached: !windows,
  });
  return new Promise<{ exitCode: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      if (child.pid && child.exitCode === null) {
        if (windows) spawnSync(system('taskkill.exe'), ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        else try { process.kill(-child.pid, 'SIGKILL'); } catch { /* ignore */ }
      }
      stderr += '\n执行超时';
    }, timeoutMs);
    child.stdout?.setEncoding('utf8').on('data', d => { stdout = (stdout + d).slice(-4000); });
    child.stderr?.setEncoding('utf8').on('data', d => { stderr = (stderr + d).slice(-2000); });
    child.once('error', err => {
      clearTimeout(timer);
      if (checked.promptMode === 'file') fs.rmSync(promptFile, { force: true });
      reject(err);
    });
    child.once('close', code => {
      clearTimeout(timer);
      if (checked.promptMode === 'file') fs.rmSync(promptFile, { force: true });
      resolve({ exitCode: code, stdout, stderr });
    });
    child.stdin?.end(checked.promptMode === 'stdin' ? prompt : undefined);
  });
}
