import {endpoint,parseJSON,SYSTEM} from './core.mjs';
import {scopeOK} from './evidence.mjs';

export function wav(buffer,start,end){
 const rate=buffer.sampleRate,from=Math.ceil(start*rate),n=Math.min(buffer.length,Math.floor(end*rate))-from;
 if(n<rate*.0125)throw Error('有效声音不足');
 const bytes=new Uint8Array(44+n*2),v=new DataView(bytes.buffer);
 const text=(at,s)=>bytes.set(new TextEncoder().encode(s),at);
 const u32=(at,num)=>v.setUint32(at,num,true),u16=(at,num)=>v.setUint16(at,num,true);
 text(0,'RIFF');u32(4,36+2*n);text(8,'WAVEfmt ');u32(16,16);u16(20,1);u16(22,1);u32(24,rate);u32(28,rate*2);u16(32,2);u16(34,16);text(36,'data');u32(40,2*n);
 const channels=Array.from({length:buffer.numberOfChannels},(_,i)=>buffer.getChannelData(i));
 for(let i=0;i<n;i++){
  const sample=channels.reduce((a,c)=>a+c[from+i],0)/channels.length;
  v.setInt16(44+i*2,Math.round(Math.max(-1,Math.min(1,sample))*32767),true);
 }
 let s='';for(let i=0;i<bytes.length;i+=8192)s+=String.fromCharCode(...bytes.subarray(i,i+8192));
 return 'data:audio/wav;base64,'+btoa(s);
}

export function videoReader(video,file,meta,seek,signal){
 const offset=meta.sourceStart,range={start:0,end:meta.duration};
 let audio;
 async function decode(){
  if(file.size>256*1024*1024)return null;
  try{return await new OfflineAudioContext(1,1,16000).decodeAudioData(await file.arrayBuffer())}catch{return null}
 }
 async function read(call){
  signal.throwIfAborted();
  const {video_id,call_id}=call;
  const metadata=call.type==='video_metadata_call';
  const result={type:metadata?'video_metadata_call_output':'video_read_call_output',call_id,execution:'client',status:'completed'};
  try{
   if(video_id!=='study')throw Error();
   if(metadata){
    const buffer=await (audio??=decode());
    result.output={duration_seconds:range.end,width:video.videoWidth,height:video.videoHeight,has_audio:!!buffer};
    if(meta.fps>0)result.output.source_fps=meta.fps;
    return result;
   }
   const {start_seconds:start,end_seconds:end,modalities,frames}=call;
   if(!scopeOK({start,end},range)||end-start>30||!Array.isArray(modalities))throw Error();
   const output={};
   if(modalities.includes('frames')){
    const fps=frames?.fps,count=Math.ceil((end-start)*fps);
    if(!Number.isFinite(fps)||fps<=0||fps>60||count>36)throw Error();
    const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
    const crop=frames.crop||{},left=crop.x??crop.left??0,top=crop.y??crop.top??0;
    const width=crop.width??video.videoWidth,height=crop.height??video.videoHeight;
    if(![width,height,left,top].every(Number.isFinite)||width<1||height<1||left<0||top<0||left+width>video.videoWidth||top+height>video.videoHeight)throw Error();
    const w=frames.size?.width??Math.min(width,768),h=frames.size?.height??Math.max(1,Math.round(height*w/width));
    if(![w,h].every(n=>Number.isInteger(n)&&n>=1&&n<=4096)||w*h>2304000)throw Error();
    canvas.width=w;canvas.height=h;output.frames=[];
    let bytes=0;
    for(let i=0;i<count;i++){
     const t=start+i/fps;if(t>=end)break;
     await seek(offset+t);signal.throwIfAborted();
     ctx.drawImage(video,left,top,width,height,0,0,w,h);
     const url=canvas.toDataURL('image/jpeg',.8);bytes+=url.length;if(bytes>9000000)throw Error();
     output.frames.push({timestamp_seconds:t,image_url:url});
    }
   }
   if(modalities.includes('audio')){
    const buffer=await (audio??=decode());
    if(buffer&&buffer.duration+.01>=offset+end)output.audio={start_seconds:start,audio_url:wav(buffer,offset+start,offset+end)};
   }
   if(!output.audio&&!output.frames?.length)throw Error();
   result.output=output;
  }catch{signal.throwIfAborted();result.output='本次读取不可用。请检查音轨，或缩小到研究段内 30 秒和 36 帧以内。'}
  return result;
 }
 return read;
}

export async function analyzeContent(content,config,{desktop,signal,range,transport=fetch}){
 const {base,key,model,protocol}=config,url=endpoint(base,protocol);
 const video=protocol==='video'&&range,chat=protocol==='chat';
 const parts=content.map(p=>p.type==='text'?{type:'input_text',text:p.text}:{type:'input_image',image_url:p.image_url.url});
 if(video)parts.unshift({type:'input_video_reference',execution:'client',video_id:'study'});
 const body=chat?{model,messages:[{role:'system',content:SYSTEM},{role:'user',content}],stream:false}:
  {model,instructions:SYSTEM,store:false,input:[{role:'user',content:parts}],...(video?{tools:[{type:'video_read',execution:'client'}],include:['reasoning.encrypted_content']}:{})};
 const evidence=[];
 for(let round=0;round<6;round++){
  signal.throwIfAborted();
  const payload=JSON.stringify(desktop?{endpoint:url,key,body}:body);
  if(new TextEncoder().encode(payload).length>23500000)throw Error('请求过大，缩短研究段后再试。已完成批次保留。');
  let response;
  try{
   response=await transport(desktop?'/api/model':url,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json',...(desktop?{}:{Authorization:'Bearer '+key})},body:payload,signal:AbortSignal.any([signal,AbortSignal.timeout(240000)])});
  }catch{signal.throwIfAborted();throw Error('模型连接失败或超时，请检查地址及网页跨域权限。已完成批次保留。')}
  if(!response.ok)throw Error('请求失败（'+response.status+'），请检查协议、权限和额度。已完成批次保留。');
  const r=await response.json(),output=r.output||[],calls=output.filter(x=>['video_metadata_call','video_read_call'].includes(x.type));
  if(video&&calls.length){
   if(calls.length>8||round===5)throw Error('本批读取次数达到上限，请缩短区间。');
   body.input.push(...output);
   for(const call of calls){
    const result=await config.reader(call);
    body.input.push(result);
    const o=result.output;
    if(o?.audio)evidence.push({kind:'audio',start:call.start_seconds,end:call.end_seconds});
    if(o?.frames?.length)evidence.push({kind:'motion',times:o.frames.map(f=>f.timestamp_seconds)});
   }
   continue;
  }
  const text=chat?r.choices?.[0]?.message?.content:r.output_text||output.flatMap(x=>x.content||[]).filter(x=>x.type==='output_text').map(x=>x.text).join('');
  if(typeof text!=='string'||!text.trim())throw Error('没有收到有效结果，请核对接口与模型。');
  if(video&&!evidence.length)throw Error('未取得动态画面或原声。请确认模型支持 video_read，或改用图片协议。');
  const parsed=parseJSON(text);
  if(Array.isArray(parsed.shots))for(const s of parsed.shots){
   if(!s.av)continue;
   if(!Array.isArray(s.av)||s.av.some(row=>!row||!evidence.some(e=>e.kind===row.kind&&(e.kind==='audio'?scopeOK(row,e):e.times.filter(t=>t>=row.start&&t<row.end).length>=2))))throw Error('模型返回了没有对应视听证据的记录。请重试本批。');
  }
  return parsed;
 }
}
