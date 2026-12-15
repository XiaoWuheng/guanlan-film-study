import {spawnSync} from 'node:child_process';
import {existsSync,readFileSync,realpathSync} from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {homedir} from 'node:os';
import {mediaFile} from './link-import.mjs';
import {ROOT,DATA} from './project-store.mjs';
import {scopeOK} from './dist/evidence.mjs';

function binary(){
 if(process.env.LAPIAN_FFMPEG)return process.env.LAPIAN_FFMPEG;
 const bundled=join(ROOT,'runtime',process.platform==='win32'?'ffmpeg.exe':'ffmpeg');
 if(existsSync(bundled))return bundled;
 try{
  const settings=JSON.parse(readFileSync(join(homedir(),'.codex','skills','guanlan-film-study','config.local.json'),'utf8'));
  if(settings.ffmpeg&&existsSync(settings.ffmpeg))return settings.ffmpeg;
 }catch{}
 return 'ffmpeg';
}
const run=args=>spawnSync(binary(),['-nostdin','-hide_banner','-protocol_whitelist','file,pipe','-format_whitelist','mov,matroska,webm',...args],{windowsHide:true,timeout:20000,maxBuffer:8*1024*1024});
export const mediaNames=['get_media_info','get_frame_at','get_video_window','get_audio_window'];
export async function readMedia(p,name,args,range){
 const meta=p.meta,local=meta.localMedia;
 const info={start:range.start,end:range.end,offset:meta.sourceStart,available:false};
 const fail=message=>{if(name==='get_media_info')return [{type:'text',text:JSON.stringify({...info,message})}];throw Error(message)};
 if(!local?.url)return fail('该项目未关联本机缓存，请先接入对应原片。');
 const m=await mediaFile(local.url).catch(()=>null);
 if(!m||dirname(realpathSync(m.file))!==realpathSync(resolve(DATA,'media'))||m.size!==meta.sourceSize)return fail('缓存缺失或素材已变，需重新核对原片。');
 const result=run(['-i',m.file]);
 if(result.error)return fail('需要 FFmpeg，可放入 runtime 或设置 LAPIAN_FFMPEG。仍可读采样图。');
 const desc=result.stderr.toString(),size=desc.match(/Video:.*?\b(\d{2,5})x(\d{2,5})\b/);
 if(!size)return fail('无法读取视频轨，请检查格式或使用采样图。');
 const hasAudio=/Stream .*Audio:/.test(desc);
 if(name==='get_media_info')return [{type:'text',text:JSON.stringify({...info,available:true,width:+size[1],height:+size[2],hasAudio,fps:Number(desc.match(/([\d.]+) fps/)?.[1])||null})}];
 const one=name==='get_frame_at',audio=name==='get_audio_window';
 const start=one?args.time:args.start,end=one?Math.min(range.end,start+.001):args.end;
 if(!scopeOK({start,end},range)||end-start>(audio?30:10))throw Error('区间越界，画面最长 10 秒，原声最长 30 秒。');
 const fps=args.fps??3;
 if(!Number.isFinite(fps)||fps<.1||fps>24||!one&&!audio&&Math.ceil((end-start)*fps)>24)throw Error('请指定 0.1–24 fps，每次最多 24 张。');
 if(audio&&!hasAudio)throw Error('原片无音轨');
 function decode(time,opts){
  const r=run(['-loglevel','error','-ss',String(meta.sourceStart+time),'-i',m.file,...opts,'pipe:1']);
  if(r.error||r.status||!r.stdout?.length)throw Error('片段解码失败，请缩短区间或更换可解码的原片。');
  return r.stdout;
 }
 const text=o=>({type:'text',text:JSON.stringify(o)});
 if(audio){
  const bytes=decode(start,['-t',String(end-start),'-vn','-ac','1','-ar','16000','-c:a','pcm_s16le','-f','wav']);
  const i=bytes.indexOf('data',32);
  if(i<0||bytes.length<=i+8)throw Error('区间没有可用声音');
  bytes.writeUInt32LE(bytes.length-8,4);bytes.writeUInt32LE(bytes.length-i-8,i+4);
  return [text({start,end:Math.min(end,start+(bytes.length-i-8)/32000)}),{type:'audio',mimeType:'audio/wav',data:bytes.toString('base64')}];
 }
 const out=[];
 for(let i=0;i<(one?1:Math.ceil((end-start)*fps));i++){
  const time=start+i/fps;if(time>=end)break;
  const bytes=decode(time,['-an','-frames:v','1','-vf','scale=768:768:force_original_aspect_ratio=decrease','-q:v','4','-f','image2pipe','-vcodec','mjpeg']);
  out.push(text({relativeTime:time,sourceTime:meta.sourceStart+time,precision:'定位采样'}),{type:'image',mimeType:'image/jpeg',data:bytes.toString('base64')});
 }
 return out;
}
