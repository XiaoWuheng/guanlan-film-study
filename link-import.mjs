import https from 'node:https';
import dns from 'node:dns/promises';
import {isIP} from 'node:net';
import {mkdir,open,stat,readFile,readdir,rm,rename,access,unlink} from 'node:fs/promises';
import {resolve,extname,basename,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {ROOT,DATA} from './project-store.mjs';
const LIMIT=512*1024*1024;
export function extractLink(value){const match=String(value||'').match(/https:\/\/[^\s<>"'，。]+/i);if(!match)throw Error('请粘贴公开 HTTPS 视频链接');return match[0].replace(/[）)\]】》；;,]+$/,'');}
export function publicAddress(address){if(isIP(address)===4){const [a,b]=address.split('.').map(Number);return !(a===0||a===10||a===127||a>=224||a===169&&b===254||a===172&&b>=16&&b<=31||a===192&&b===168||a===100&&b>=64&&b<=127||a===198&&b>=18&&b<=19);}if(isIP(address)===6)return /^[23][0-9a-f]/i.test(address)&&!/^2001:db8:/i.test(address);return false;}
async function checked(raw){const url=new URL(raw);if(url.protocol!=='https:'||url.username||url.password||url.port&&url.port!=='443')throw Error('仅支持公开 HTTPS 链接');const entries=isIP(url.hostname)?[{address:url.hostname,family:isIP(url.hostname)}]:await dns.lookup(url.hostname,{all:true});if(!entries.length||entries.some(x=>!publicAddress(x.address)))throw Error('链接须指向公网视频来源');return {url,address:entries[0]};}
function request(url,address,signal){return new Promise((resolve,reject)=>{const req=https.get(url,{signal,lookup:(_host,options,callback)=>options.all?callback(null,[address]):callback(null,address.address,address.family),headers:{'User-Agent':'Guanlan-Film-Study/0.3','Accept':'video/*,application/octet-stream,text/html;q=0.5'}},resolve);req.setTimeout(30000,()=>req.destroy(Error('视频来源连接超时')));req.on('error',reject);});}
async function direct(raw,folder,signal){let current=raw;for(let i=0;i<5;i++){const {url,address}=await checked(current),res=await request(url,address,signal);if([301,302,303,307,308].includes(res.statusCode)){res.resume();if(!res.headers.location)throw Error('来源跳转无效');current=new URL(res.headers.location,url).href;continue;}if(res.statusCode!==200){res.resume();if(res.statusCode>=400&&res.statusCode<500)return null;throw Error('视频来源返回 '+res.statusCode);}const type=String(res.headers['content-type']||''),ext=/video\/webm/.test(type)?'.webm':/video\/(mp4|m4v)/.test(type)?'.mp4':/video\/quicktime/.test(type)?'.mov':extname(url.pathname).toLowerCase();if(!['.mp4','.webm','.mov','.m4v'].includes(ext)||/text\/html|application\/json/.test(type)){res.resume();return null;}if(Number(res.headers['content-length'])>LIMIT){res.destroy();throw Error('视频超过512MB，请分段导入');}const file=join(folder,'clip'+ext),handle=await open(file,'w');let size=0;try{for await(const chunk of res){size+=chunk.length;if(size>LIMIT)throw Error('视频超过512MB，请分段导入');await handle.write(chunk);}if(size<1024)throw Error('来源没有返回有效视频');}finally{res.destroy();await handle.close();}return {file,title:decodeURIComponent(basename(url.pathname,ext))||url.hostname};}throw Error('跳转次数过多，请提供最终视频链接');}
export async function importVideoLink(value,{signal}={}){signal=AbortSignal.any([AbortSignal.timeout(300000),...(signal?[signal]:[])]);const raw=extractLink(value);await checked(raw);const folder=resolve(DATA,'media','.import-'+randomUUID());await mkdir(folder,{recursive:true});try{let result=await direct(raw,folder,signal);if(!result){const helper=resolve(ROOT,'runtime/links/yt-dlp.exe');await access(helper).catch(()=>{throw Error('分享页解析组件缺失；请下载完整电脑端，或使用公开视频直链');});const args=['--ignore-config','--no-playlist','--max-downloads','1','--max-filesize','512M','--socket-timeout','20','--retries','1','--no-progress','--no-warnings','--no-remote-components','--js-runtimes','node:'+resolve(ROOT,'runtime/node.exe'),'-f','b[ext=mp4]/b[ext=webm]/b','-o',join(folder,'clip.%(ext)s'),'--print','before_dl:%(title)s','--',raw];let output='';await new Promise((resolve,reject)=>{const child=spawn(helper,args,{cwd:folder,windowsHide:true,shell:false,signal});let settled=false;const finish=error=>{if(settled)return;settled=true;clearTimeout(timer);error?reject(error):resolve();};const timer=setTimeout(()=>{child.kill();finish(Error('解析超过5分钟，请重试或导入本机视频'));},300000);for(const stream of [child.stdout,child.stderr])stream.on('data',x=>output=(output+x.toString()).slice(-7000));child.on('error',error=>finish(error));child.on('close',code=>finish(code===0?null:Error('未能取得公开可播放的视频。登录网盘、分轨高清或受保护视频请通过平台保存后导入。'+(output.split('\n').find(x=>x.startsWith('ERROR:'))||'').replace(/https?:\/\/\S+/g,'[来源链接]').slice(0,180))));});const names=(await readdir(folder)).filter(n=>/^clip\.(mp4|webm|mov|m4v)$/i.test(n));if(names.length!==1)throw Error('来源未返回单个可播放视频');result={file:join(folder,names[0]),title:output.split(/\r?\n/).find(x=>x.trim()&&!x.startsWith('['))||new URL(raw).hostname};}
 const size=(await stat(result.file)).size;if(size>LIMIT)throw Error('视频超过512MB');const id=randomUUID(),ext=extname(result.file),name=result.title.replace(/[\x00-\x1f<>:"/\\|?*]/g,' ').trim().slice(0,100)+ext;await rename(result.file,resolve(DATA,'media',id+ext));await import('node:fs/promises').then(fs=>fs.writeFile(resolve(DATA,'media',id+'.json'),JSON.stringify({name,size,ext,source:new URL(raw).origin})));return {url:'/media/'+id+ext,name,size,mime:ext==='.webm'?'video/webm':ext==='.mov'?'video/quicktime':'video/mp4'};
 }finally{await rm(folder,{recursive:true,force:true});}}
export async function mediaFile(pathname){const match=/^\/media\/([a-f0-9-]{36})\.(mp4|webm|mov|m4v)$/.exec(pathname);if(!match)throw Error('无效视频地址');const file=resolve(DATA,'media',match[1]+'.'+match[2]);const info=await stat(file);return {file,size:info.size,mime:match[2]==='webm'?'video/webm':match[2]==='mov'?'video/quicktime':'video/mp4'};}

export async function cacheLocalMedia(stream,extension,length){
 if(!['mp4','webm','mov','m4v'].includes(extension)||!Number.isSafeInteger(length)||length<1)throw Error('原片格式或大小无效');
 const folder=resolve(DATA,'media'),id=randomUUID(),file=resolve(folder,id+'.'+extension),temporary=file+'.incoming';
 await mkdir(folder,{recursive:true});
 const handle=await open(temporary,'wx');
 try{
   let size=0;
   try{for await(const chunk of stream){size+=chunk.length;if(size>length)throw Error('原片缓存大小不符');await handle.writeFile(chunk);}}
   finally{await handle.close();}
   if(size!==length)throw Error('原片缓存未完成');
   await rename(temporary,file);
   return {url:'/media/'+id+'.'+extension,size};
 }finally{await unlink(temporary).catch(()=>{});}
}
