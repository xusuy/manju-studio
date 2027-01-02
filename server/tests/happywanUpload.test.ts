import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { crc32, deflateSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { happywanCommand } from '../src/agents/happywanCommand.js';

fs.mkdirSync('.data',{recursive:true});
const root = fs.mkdtempSync(path.resolve('.data/happywan-upload-'));
const script = path.join(root,'client.py');

// A local stub, with neither network nor generation code. Keep the real command
// builder, wrapper, subprocess and cache. Scale down the limit for fast tests.
fs.writeFileSync(script,String.raw`
import json, sys
def build_happywan_payload():
    return json.load(sys.stdin), []
def main():
    body,_ = build_happywan_payload()
    print("STUB " + json.dumps(body, ensure_ascii=False))
`);

function chunk(name:string, data:Buffer) {
  const result = Buffer.alloc(data.length+12);
  result.writeUInt32BE(data.length);
  result.write(name,4);
  data.copy(result,8);
  result.writeUInt32BE(crc32(result.subarray(4,-4)), result.length-4);
  return result;
}

function png(size:number, extra?:string, offset=0) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size);
  header.writeUInt32BE(size,4);
  header[8]=8;
  header[9]=6;
  const pixels = Buffer.alloc((1+4*size)*size);
  for(let y=0;y<size;y++) for(let x=0;x<4*size;x++) {
    pixels[y*(1+4*size)+1+x]=(x+y+offset)%256;
  }
  const data = deflateSync(pixels,{level:0});
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),chunk('gAMA',Buffer.from('0000b18f','hex')),
    ...(extra?[chunk(extra,Buffer.alloc(8))]:[]),chunk('IDAT',data.subarray(0,10)),chunk('IDAT',data.subarray(10)),
    chunk('IEND',Buffer.alloc(0)),
  ]);
}
const image = (bytes:Buffer)=>({type:'image_url',image_url:{url:'data:image/png;base64,'+bytes.toString('base64')}});
const original = png(80);
const body = { content:[image(png(16)),image(original),{type:'audio_url',audio_url:{url:'data:audio/wav;base64,AQID'}}],
  text:'第十二集 🎥',model_parameters:{seed:2147483647} };

function run(input:object,limit:number,cache:string,dry=true) {
  const {args,env}=happywanCommand(script,'run',['test.md','--seed','2147483647',...(dry?['--dry-run']:[])]);
  const bootstrap = 'import sys,runpy;sys.argv=sys.argv[1:];m=runpy.run_path(sys.argv[0]);'+
    'm["optimize"].__globals__["LIMIT"]='+limit+';m["main"]()';
  return spawnSync('python',['-B','-c',bootstrap,...args],{
    cwd:root,encoding:'utf-8',input:JSON.stringify(input),timeout:15000,
    env:{...env,STUDIO_HW_CACHE:cache,METASO_API_KEY:''},
  });
}

it('超限只处理最大 PNG，演练与提交复用同一无损副本，拒绝被替换的缓存',()=>{
  const cache = path.join(root,'cache');
  const first=run(body,6000,cache);
  expect(first.status,first.stderr).toBe(0);
  expect(first.stdout).toContain('changed=1 hits=0');
  const result=JSON.parse(first.stdout.split('STUB ')[1]);
  const file=path.join(cache,createHash('sha256').update(original).digest('hex')+'.png');
  const bytes=fs.readFileSync(file);
  expect(bytes.length).toBeLessThan(original.length);
  expect(bytes.subarray(0,49)).toEqual(original.subarray(0,49));
  expect(result).toEqual({...body,content:[body.content[0],image(bytes),body.content[2]]});
  const hit=run(body,6000,cache,false);
  expect(hit.stdout).toBe(first.stdout.replace('hits=0','hits=1'));
  const alternate=run({content:[image(png(80,undefined,5))]},6000,path.join(root,'other'));
  const url=JSON.parse(alternate.stdout.split('STUB ')[1]).content[0].image_url.url;
  fs.writeFileSync(file,Buffer.from(url.split(',')[1],'base64'));
  expect(run(body,6000,cache).stdout).toBe(first.stdout);
},30000);

it('精确按 UTF-8 JSON 字节放行等于上限的请求，超出一个字节时禁止提交',()=>{
  const cache=path.join(root,'none');
  const exact=Buffer.byteLength('{"text": "剧🎥"}');
  const input={text:'剧🎥'};
  expect(run(input,exact,cache).stdout).toMatch(/^STUB /);
  const over=run(input,exact-1,cache,false);
  expect(over.status).toBe(1);
  expect(over.stdout).not.toContain('STUB');
  expect(over.stderr).toContain('请求体超过 64 MiB');
  expect(fs.existsSync(cache)).toBe(false);
},15000);

it('缓存目录不可写仍能使用校验过的内存副本，未超限不创建缓存',()=>{
  const cache=path.join(root,'readonly');
  expect(run(body,100000,cache).stdout).toMatch(/^STUB /);
  expect(fs.existsSync(cache)).toBe(false);
  fs.writeFileSync(cache,'occupied');
  const result=run(body,6000,cache);
  expect(result.status).toBe(0);
  expect(result.stdout).toContain('changed=1 hits=0');
  expect(fs.readFileSync(cache,'utf8')).toBe('occupied');
},15000);

it('损坏、动态和带签名 PNG 保持原样，仍超限时明确阻塞',()=>{
  const bad=png(80);
  bad[65]^=1;
  const cache=path.join(root,'unsupported');
  const result=run({content:[bad,png(80,'acTL'),png(80,'caBX')].map(image)},50000,cache);
  expect(result.status).toBe(1);
  expect(result.stdout).toContain('changed=0 hits=0');
  expect(result.stdout).not.toContain('STUB');
  expect(fs.existsSync(cache)).toBe(false);
},15000);
