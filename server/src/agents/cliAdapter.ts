import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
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

const EXEC_CACHE_TTL_MS = 60_000;
const execCache = new Map<TrustedRunnerType, { resolved: string | undefined; ts: number }>();

export function clearExecutableCache() {
  execCache.clear();
}

function executable(type:TrustedRunnerType, bypassCache = false):string|undefined {
  if (!TRUSTED_RUNNER_TYPES.includes(type)) throw new ApiError(400,'UNSUPPORTED_RUNNER','不支持的执行器');
  const now = Date.now();
  if (!bypassCache) {
    const cached = execCache.get(type);
    if (cached && now - cached.ts < EXEC_CACHE_TTL_MS) return cached.resolved;
  }
  try {
    const resolved = locateExecutable(type);
    execCache.set(type, { resolved, ts: now });
    return resolved;
  } catch (err) {
    if (err instanceof Error && 'code' in err && (err.code==='EPERM' || err.code==='ENOENT' || err.code==='EACCES')) {
      execCache.set(type, { resolved: undefined, ts: now });
      return undefined;
    }
    throw err;
  }
}

function dshAcpDir(cmdPath:string):string|undefined {
  try {
    const real = fs.realpathSync(cmdPath);
    const dir = path.dirname(real);
    const acpApp = path.join(dir,'node_modules','@deepseek-ai','dsh','node_modules','@deepseek-ai','dsh-acp-app');
    if (fs.statSync(acpApp,{throwIfNoEntry:false})?.isDirectory()) return dir;
  } catch { /* ignore */ }
  return undefined;
}

function locateDshWithAcp(wherePaths:string[]):string|undefined {
  const candidates:string[] = [];
  // 1. 优先复用本机 agent-cast 已验证通过的 dsh 路径
  try {
    const castCfg = path.join(os.homedir(),'.config','agent-cast','config.json');
    if (fs.statSync(castCfg,{throwIfNoEntry:false})?.isFile()) {
      const parsed = JSON.parse(fs.readFileSync(castCfg,'utf8')) as {members?:{dsh?:{cmd?:string[]}}};
      const cmd0 = parsed?.members?.dsh?.cmd?.[0];
      if (typeof cmd0 === 'string' && path.isAbsolute(cmd0)) candidates.push(cmd0);
    }
  } catch { /* ignore */ }
  // 2. PATH 命中的候选
  candidates.push(...wherePaths);
  // 3. Windows nvm 多版本目录扫描（高版本优先）
  if (windows) {
    const nvmRoot = process.env.NVM_HOME || path.join(os.homedir(),'AppData','Roaming','nvm');
    if (fs.statSync(nvmRoot,{throwIfNoEntry:false})?.isDirectory()) {
      const dirs = fs.readdirSync(nvmRoot,{withFileTypes:true})
        .filter(e=>e.isDirectory() && /^v\d+/i.test(e.name))
        .map(e=>e.name)
        .sort((a,b)=>b.localeCompare(a,undefined,{numeric:true}));
      for (const ver of dirs) {
        const p = path.join(nvmRoot,ver,'dsh.cmd');
        if (fs.statSync(p,{throwIfNoEntry:false})?.isFile()) candidates.push(p);
      }
    }
  }
  const seen = new Set<string>();
  for (const cand of candidates) {
    const key = cand.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const normalized = /\.ps1$/i.test(cand) && fs.statSync(cand.slice(0,-4)+'.cmd',{throwIfNoEntry:false})?.isFile()
      ? cand.slice(0,-4)+'.cmd' : cand;
    if (fs.statSync(normalized,{throwIfNoEntry:false})?.isFile() && dshAcpDir(normalized)) return normalized;
  }
  return undefined;
}

function locateExecutable(type:TrustedRunnerType) {
  const result = spawnSync(windows ? system('where.exe') : 'which',[type],{shell:false,encoding:'utf8',env:environment(),windowsHide:true});
  if (result.error) throw result.error;
  const paths = result.stdout.split(/\r?\n/).filter(p=>path.isAbsolute(p) &&
    path.parse(p).name.toLowerCase() === type && (!windows || /\.(exe|cmd|bat|ps1)$/i.test(p)) &&
    fs.statSync(p,{throwIfNoEntry:false})?.isFile());
  if (type === 'dsh') {
    const acpReady = locateDshWithAcp(paths);
    if (acpReady) return acpReady;
  }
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
  const dshPath = executable('dsh');
  return [
    {id:'ai-dsh-workbuddy',name:'DSH · WorkBuddy 池子',runnerType:'dsh',role:'primary',modelLabel:'DSH · WorkBuddy 池子',
      autoConfigured:true,resolvedPath:dshPath,enabled:Boolean(dshPath),promptMode:'stdin',timeoutSec:1800,
      argsTemplate:['--profile','acp']},
    {id:'ai-neon-high',name:'Gemini Neon (High) · 节拍与质检',runnerType:'agy',role:'qa',modelLabel:'Gemini Neon (High)',
      autoConfigured:true,resolvedPath:agyPath,enabled:Boolean(agyPath),promptMode:'arg',timeoutSec:900,
      argsTemplate:['-p','{{prompt}}','--model','gemini-4-neon-high','--mode','accept-edits','--disable-slash-commands','--print-timeout','15m']},
    {id:'ai-codex-image',name:'Codex 视觉生图',runnerType:'codex',role:'image_gen',modelLabel:'本机 Codex',
      autoConfigured:true,resolvedPath:codexPath,enabled:Boolean(codexPath),promptMode:'stdin',timeoutSec:900,
      argsTemplate:['exec','--skip-git-repo-check','--sandbox','workspace-write','-']},
    {id:'ai-codex-post-edit',name:'AI 后期剪辑（Codex 备用）',runnerType:'codex',role:'post_edit',modelLabel:'GPT-6.3 Astra',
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
  const resolvedPath = executable(runnerType, true);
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
    (p.role===undefined || ['primary','qa','image_gen','post_edit','custom'].includes(p.role)) &&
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
export type DshReasoningEffort = 'low' | 'high' | 'max';
export function diagnosisCommand(){
  const file=executable('dsh');
  requireInput(file,'未找到 DSH ACP');
  return {...dshDirectCommand(file,['--profile','acp']),env:environment()};
}
function dshDirectCommand(resolvedPath:string,args:string[]) {
  if (windows && /\.(cmd|bat)$/i.test(resolvedPath)) {
    const dir = dshAcpDir(resolvedPath) ?? path.dirname(resolvedPath);
    const binJs = path.join(dir,'node_modules','@deepseek-ai','dsh','lib','bin.js');
    if (fs.statSync(binJs,{throwIfNoEntry:false})?.isFile()) {
      const siblingNode = path.join(dir,'node.exe');
      const nodeExe = fs.statSync(siblingNode,{throwIfNoEntry:false})?.isFile() ? siblingNode : process.execPath;
      return {file:nodeExe,args:[binJs,...args],verbatim:false};
    }
  }
  return command(resolvedPath,args);
}

function runDshAcpCli(ep:Episode,checked:AgentProfile,args:string[],prompt:string,
  output:(channel:'stdout'|'stderr',chunk:string)=>void,onValidating:()=>void,reasoningEffort?:DshReasoningEffort) {
  const cmd = dshDirectCommand(checked.resolvedPath!,args);
  const before = snapshot(ep.root);
  const child = spawn(cmd.file,cmd.args,{cwd:ep.root,env:environment(),shell:false,windowsHide:true,
    windowsVerbatimArguments:cmd.verbatim,detached:!windows});
  let stopped = false;
  const cleanupProcess = () => {
    try { child.stdin.end(); } catch { /* ignore */ }
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    if (windows) {
      spawnSync(system('taskkill.exe'),['/pid',String(child.pid),'/T','/F'],{windowsHide:true,shell:false,stdio:'ignore'});
    } else {
      try { process.kill(-child.pid,'SIGKILL'); } catch { /* ignore */ }
    }
  };
  const terminate = () => {
    stopped = true;
    cleanupProcess();
  };
  let rpcId = 0;
  const pending = new Map<number,{resolve:(v:Record<string,unknown>)=>void;reject:(e:Error)=>void}>();
  const rejectAll = (err:Error) => {
    for (const p of pending.values()) p.reject(err);
    pending.clear();
  };
  const send = (payload:Record<string,unknown>) => {
    if (!child.stdin.writable) throw new Error('DSH ACP 通道已关闭');
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',...payload})+'\n');
  };
  const request = (method:string,params:Record<string,unknown>) => new Promise<Record<string,unknown>>((resolve,reject)=>{
    const id = ++rpcId;
    pending.set(id,{resolve,reject});
    try { send({id,method,params}); }
    catch (err) { pending.delete(id); reject(err instanceof Error ? err : new Error(String(err))); }
  });
  let lastThoughtBeat = 0;
  const rl = createInterface({input:child.stdout});
  rl.on('line',line=>{
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg:Record<string,unknown>;
    try { msg = JSON.parse(trimmed); } catch { output('stdout',trimmed+'\n'); return; }
    if (!msg || typeof msg !== 'object') return;
    if (typeof msg.id === 'number' && !('method' in msg)) {
      const waiter = pending.get(msg.id);
      if (!waiter) return;
      pending.delete(msg.id);
      if ('error' in msg && msg.error) {
        const e = msg.error as Record<string,unknown>;
        const text = typeof e === 'object' ? String(e.message ?? JSON.stringify(e)) : String(e);
        waiter.reject(new Error(`DSH ACP 调用失败：${text.slice(0,260)}`));
      } else {
        waiter.resolve((msg.result && typeof msg.result === 'object' ? msg.result : {}) as Record<string,unknown>);
      }
      return;
    }
    const method = typeof msg.method === 'string' ? msg.method : '';
    const params = (msg.params && typeof msg.params === 'object' ? msg.params : {}) as Record<string,unknown>;
    if (method === 'session/update') {
      const upd = (params.update && typeof params.update === 'object' ? params.update : {}) as Record<string,unknown>;
      if (upd.sessionUpdate === 'agent_message_chunk') {
        const content = (upd.content && typeof upd.content === 'object' ? upd.content : {}) as Record<string,unknown>;
        if (content.type === 'text' && typeof content.text === 'string') output('stdout',content.text);
      } else if (upd.sessionUpdate === 'agent_thought_chunk') {
        const nowMs = Date.now();
        if (nowMs - lastThoughtBeat >= 12000) {
          lastThoughtBeat = nowMs;
          output('stdout','[DSH WorkBuddy] 正在深度推理与组织稿件…\n');
        }
      } else if (upd.sessionUpdate === 'tool_call') {
        output('stdout',`\n[DSH 工具] ${String(upd.kind ?? '')} ${String(upd.title ?? '')}\n`);
      }
    } else if (method === 'session/request_permission' && typeof msg.id === 'number') {
      const opts = Array.isArray(params.options) ? params.options as Array<Record<string,unknown>> : [];
      const chosen = opts.find(o=>o.kind==='allow_once') ?? opts.find(o=>o.kind==='allow_always') ?? opts[0];
      const outcome = chosen?.optionId ? {outcome:'selected',optionId:chosen.optionId} : {outcome:'cancelled'};
      try { send({id:msg.id,result:{outcome}}); } catch { /* ignore */ }
    } else if (method && typeof msg.id === 'number') {
      try { send({id:msg.id,error:{code:-32601,message:'not offered by manju-studio'}}); } catch { /* ignore */ }
    }
  });
  child.stderr.setEncoding('utf8').on('data',chunk=>output('stderr',chunk)).on('error',()=>{ /* ignore */ });
  child.on('error',err=>rejectAll(err));
  child.once('close',code=>rejectAll(new Error(stopped ? '任务已终止' : `DSH 进程提前退出（退出码 ${code ?? '未知'}）`)));

  const done = (async ():Promise<CliResult>=>{
    let error:string|undefined;
    let exitCode:number|undefined = 0;
    const timer = setTimeout(()=>{
      error = 'DSH 执行超时';
      rejectAll(new Error(error));
      terminate();
    },checked.timeoutSec*1000);
    try {
      await request('initialize',{
        protocolVersion:1,
        clientCapabilities:{fs:{readTextFile:false,writeTextFile:false},terminal:false},
        clientInfo:{name:'manju-studio',version:'1.0.0'},
      });
      const opened = await request('session/new',{cwd:ep.root,mcpServers:[]});
      const sessionId = String(opened.sessionId ?? '');
      if (!sessionId) throw new Error('DSH 未返回 sessionId');

      // Prefer WorkBuddy pool model (["workbuddy","deepseek-v4.1-flash"] or any workbuddy option)
      const configOpts = Array.isArray(opened.configOptions) ? opened.configOptions as Array<Record<string,unknown>> : [];
      const modelOpt = configOpts.find(o=>o.category==='model' || o.id==='model');
      const flatten = (opt?:Record<string,unknown>) => {
        const raw = Array.isArray(opt?.options) ? opt.options as Array<Record<string,unknown>> : [];
        return raw.flatMap(item=>Array.isArray(item.options) ? item.options as Array<Record<string,unknown>> : [item]);
      };
      const candidates = modelOpt
        ? flatten(modelOpt).map(c=>String(c.value ?? ''))
        : ((opened.models as Record<string,unknown>|undefined)?.availableModels as Array<Record<string,unknown>>|undefined ?? [])
            .map(m=>String(m.modelId ?? ''));
      const preferred =
        candidates.find(v=>v==='["workbuddy","deepseek-v4.1-flash"]') ??
        candidates.find(v=>/workbuddy/i.test(v) && /deepseek/i.test(v)) ??
        candidates.find(v=>/workbuddy/i.test(v));
      let activeConfigOpts = configOpts;
      if (preferred) {
        output('stdout',`[DSH 模型] 已切换至 WorkBuddy 池子：${preferred}\n`);
        if (modelOpt) {
          const switched = await request('session/set_config_option',{sessionId,configId:modelOpt.id,value:preferred});
          if (Array.isArray(switched.configOptions)) activeConfigOpts = switched.configOptions as Array<Record<string,unknown>>;
        } else {
          await request('session/set_model',{sessionId,modelId:preferred});
        }
      }
      if (reasoningEffort) {
        const effortOpt = activeConfigOpts.find(o=>o.id==='reasoning_effort' || o.category==='thought_level');
        const effortValues = flatten(effortOpt).map(c=>String(c.value ?? ''));
        if (effortOpt && (!effortValues.length || effortValues.includes(reasoningEffort))) {
          await request('session/set_config_option',{sessionId,configId:effortOpt.id,value:reasoningEffort});
          output('stdout',`[DSH 推理强度] 已切换为 ${reasoningEffort}\n`);
        }
      }
      const res = await request('session/prompt',{sessionId,prompt:[{type:'text',text:prompt}]});
      if (res.stopReason && res.stopReason !== 'end_turn') {
        error = `DSH 未正常完成（${String(res.stopReason)}）`;
        exitCode = 1;
      }
    } catch (err) {
      error = error ?? (err instanceof Error ? err.message : String(err));
      exitCode = 1;
    } finally {
      clearTimeout(timer);
      rl.close();
      cleanupProcess();
    }
    onValidating();
    const after = snapshot(ep.root);
    const readonlyAuditViolation = [...new Set([...before.keys(),...after.keys()])].filter(k=>before.get(k)!==after.get(k));
    return {exitCode:stopped && !error ? 1 : exitCode,readonlyAuditViolation,error};
  })();
  return {stop:terminate,done};
}

export function runCli(ep:Episode,step:number,runId:string,profile:AgentProfile,prompt:string,
  output:(channel:'stdout'|'stderr',chunk:string)=>void,onValidating:()=>void,options?:{reasoningEffort?:DshReasoningEffort}) {
  const checked = checkProfile(profile);
  requireInput(checked.enabled && checked.resolvedPath);
  const promptFile = path.join(DATA_ROOT,runId+'.txt');
  const values = {
    '{{promptFile}}':promptFile,'{{prompt}}':prompt,'{{step}}':String(step),'{{projectDir}}':ep.root,
    '{{episodeDir}}':resolveSafeProjectPath(ep.root,ep.episodeDir),
    '{{outputFile}}':resolveSafeProjectPath(ep.root,ep.files[step-1].relPath,{forWrite:true})
  };
  const args = checked.argsTemplate.map(a=>a.replace(/\{\{\w+\}\}/g,key=>values[key as keyof typeof values]));
  if (checked.runnerType==='dsh') {
    return runDshAcpCli(ep,checked,args,prompt,output,onValidating,options?.reasoningEffort);
  }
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

async function runOneShotDshAcp(cwd:string, checked:AgentProfile, args:string[], prompt:string, timeoutMs:number) {
  const cmd = dshDirectCommand(checked.resolvedPath!, args);
  const child = spawn(cmd.file, cmd.args, {
    cwd,
    env: environment(),
    shell: false,
    windowsHide: true,
    windowsVerbatimArguments: cmd.verbatim,
    detached: !windows,
  });
  let stdout = '';
  let stderr = '';
  const cleanup = () => {
    try { child.stdin.end(); } catch { /* ignore */ }
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    if (windows) spawnSync(system('taskkill.exe'), ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, shell: false, stdio: 'ignore' });
    else try { process.kill(-child.pid, 'SIGKILL'); } catch { /* ignore */ }
  };
  let rpcId = 0;
  const pending = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>();
  const rejectAll = (err: Error) => {
    for (const p of pending.values()) p.reject(err);
    pending.clear();
  };
  const send = (payload: Record<string, unknown>) => {
    if (!child.stdin.writable) throw new Error('DSH ACP 通道已关闭');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...payload }) + '\n');
  };
  const request = (method: string, params: Record<string, unknown>) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const id = ++rpcId;
      pending.set(id, { resolve, reject });
      try { send({ id, method, params }); }
      catch (err) { pending.delete(id); reject(err instanceof Error ? err : new Error(String(err))); }
    });
  const rl = createInterface({ input: child.stdout });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg: Record<string, unknown>;
    try { msg = JSON.parse(trimmed); } catch { stdout = (stdout + trimmed + '\n').slice(-4000); return; }
    if (!msg || typeof msg !== 'object') return;
    if (typeof msg.id === 'number' && !('method' in msg)) {
      const waiter = pending.get(msg.id);
      if (!waiter) return;
      pending.delete(msg.id);
      if ('error' in msg && msg.error) {
        const e = msg.error as Record<string, unknown>;
        waiter.reject(new Error(`DSH ACP 调用失败：${typeof e === 'object' ? String(e.message ?? JSON.stringify(e)) : String(e)}`));
      } else {
        waiter.resolve((msg.result && typeof msg.result === 'object' ? msg.result : {}) as Record<string, unknown>);
      }
      return;
    }
    const method = typeof msg.method === 'string' ? msg.method : '';
    const params = (msg.params && typeof msg.params === 'object' ? msg.params : {}) as Record<string, unknown>;
    if (method === 'session/update') {
      const upd = (params.update && typeof params.update === 'object' ? params.update : {}) as Record<string, unknown>;
      if (upd.sessionUpdate === 'agent_message_chunk') {
        const content = (upd.content && typeof upd.content === 'object' ? upd.content : {}) as Record<string, unknown>;
        if (content.type === 'text' && typeof content.text === 'string') stdout = (stdout + content.text).slice(-4000);
      }
    } else if (method === 'session/request_permission' && typeof msg.id === 'number') {
      const opts = Array.isArray(params.options) ? params.options as Array<Record<string, unknown>> : [];
      const chosen = opts.find(o => o.kind === 'allow_once') ?? opts.find(o => o.kind === 'allow_always') ?? opts[0];
      const outcome = chosen?.optionId ? { outcome: 'selected', optionId: chosen.optionId } : { outcome: 'cancelled' };
      try { send({ id: msg.id, result: { outcome } }); } catch { /* ignore */ }
    } else if (method && typeof msg.id === 'number') {
      try { send({ id: msg.id, error: { code: -32601, message: 'not offered by manju-studio' } }); } catch { /* ignore */ }
    }
  });
  child.stderr?.setEncoding('utf8').on('data', d => { stderr = (stderr + d).slice(-2000); });
  child.on('error', err => rejectAll(err));
  child.once('close', code => rejectAll(new Error(`DSH 进程提前退出（退出码 ${code ?? '未知'}）`)));

  let exitCode: number | null = 0;
  const timer = setTimeout(() => {
    stderr = (stderr + '\n执行超时').slice(-2000);
    exitCode = 1;
    rejectAll(new Error('执行超时'));
    cleanup();
  }, timeoutMs);
  try {
    await request('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'manju-studio', version: '1.0.0' },
    });
    const opened = await request('session/new', { cwd, mcpServers: [] });
    const sessionId = String(opened.sessionId ?? '');
    if (!sessionId) throw new Error('DSH 未返回 sessionId');
    const configOpts = Array.isArray(opened.configOptions) ? opened.configOptions as Array<Record<string, unknown>> : [];
    const modelOpt = configOpts.find(o => o.category === 'model' || o.id === 'model');
    const flatten = (opt?: Record<string, unknown>) => {
      const raw = Array.isArray(opt?.options) ? opt.options as Array<Record<string, unknown>> : [];
      return raw.flatMap(item => Array.isArray(item.options) ? item.options as Array<Record<string, unknown>> : [item]);
    };
    const candidates = modelOpt
      ? flatten(modelOpt).map(c => String(c.value ?? ''))
      : ((opened.models as Record<string, unknown> | undefined)?.availableModels as Array<Record<string, unknown>> | undefined ?? [])
          .map(m => String(m.modelId ?? ''));
    const preferred =
      candidates.find(v => v === '["workbuddy","deepseek-v4.1-flash"]') ??
      candidates.find(v => /workbuddy/i.test(v) && /deepseek/i.test(v)) ??
      candidates.find(v => /workbuddy/i.test(v));
    if (preferred) {
      if (modelOpt) await request('session/set_config_option', { sessionId, configId: modelOpt.id, value: preferred });
      else await request('session/set_model', { sessionId, modelId: preferred });
    }
    const res = await request('session/prompt', { sessionId, prompt: [{ type: 'text', text: prompt }] });
    if (res.stopReason && res.stopReason !== 'end_turn') {
      stderr = (stderr + `\nDSH 未正常完成（${String(res.stopReason)}）`).slice(-2000);
      exitCode = 1;
    }
  } catch (err) {
    stderr = (stderr + '\n' + (err instanceof Error ? err.message : String(err))).slice(-2000);
    exitCode = 1;
  } finally {
    clearTimeout(timer);
    rl.close();
    cleanup();
  }
  return { exitCode, stdout, stderr };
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
  if (checked.runnerType === 'dsh') {
    return runOneShotDshAcp(cwd, checked, args, prompt, timeoutMs);
  }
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
