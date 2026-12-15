// All evidence coordinates use seconds from the start of the study, not the file.
export function parseScript(raw,offset=0,duration=Infinity,filename=''){
 const lines=raw.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n').trim().split('\n');
 const timed=/\.(srt|vtt)$/i.test(filename)||/^WEBVTT/.test(lines[0])||lines.some(l=>/^\s*[\d:.,]+\s*-->/.test(l));
 const segments=[],id=()=> 'P'+String(segments.length+1).padStart(4,'0');
 if(!timed){
  lines.forEach((text,i)=>{if(text.trim())segments.push({id:id(),locator:'原文第'+(i+1)+'行',text})});
 }else{
  const seconds=s=>{
   if(!/^(?:\d+:)?[0-5]\d:[0-5]\d[.,]\d{3}$/.test(s))throw Error('字幕时间码无效，请核对 '+s);
   return s.replace(',','.').split(':').reduce((n,v)=>60*n+Number(v),0);
  };
  for(const block of lines.join('\n').split(/\n[ \t]*\n+/)){
   if(/^(WEBVTT|NOTE|STYLE|REGION)(\s|$)/.test(block))continue;
   const rows=block.split('\n'),i=rows.findIndex(l=>l.includes('-->'));
   if(i<0||i>1)throw Error('字幕段缺少有效时间码，请核对原文件');
   const [a,arrow,b]=rows[i].trim().split(/\s+/);
   if(arrow!=='-->')throw Error('无法解析字幕时间');
   const from=seconds(a),to=seconds(b),text=rows.slice(i+1).join('\n').trim();
   if(to<=from||!text||text.includes('-->'))throw Error('请核对字幕段 '+rows[i]);
   const start=Math.max(0,from-offset),end=Math.min(duration,to-offset);
   if(end>start)segments.push({id:id(),text,start,end,locator:rows[i],recognitionStatus:'导入时间码'});
  }
 }
 if(!segments.length)throw Error('研究段内没有可用文字，请核对字幕时间轴和裁段起点');
 return {title:timed?'导入字幕':'用户提供的剧本',version:'用户稿',sourceType:timed?'timed-subtitles':'provided-text',relation:timed?'外部字幕，按原片时间关联':'独立剧本与成片对照，未核版本',scope:'用户选定研究段',origin:'用户粘贴/导入',recognitionStatus:'用户原文',segments,alignments:[]};
}
export function linkCaptions(script,shots){
 if(!script||script.sourceType==='provided-text')return script;
 const covered=new Set(script.alignments.flatMap(a=>a.segmentIds));
 for(const p of script.segments){
  if(covered.has(p.id))continue;
  const ids=shots.filter(s=>s.start<p.end&&s.end>p.start).map(s=>s.id);
  if(ids.length)script.alignments.push({id:'time-'+p.id,title:'字幕时间对应',status:'待核',segmentIds:[p.id],shotIds:ids,verification:'仅按时间关联，语义待核'});
 }
 return script;
}
export function redact(p){
 const clean=structuredClone(p);
 for(const key of ['sourceLink','extractionCode','apiKey','accessToken','_expectedUpdated','grant'])delete clean[key];
 if(clean.screenplay?.sourceType==='timed-subtitles')delete clean.scriptText;
 if(clean.meta)for(const key of ['source','sourceLink','sourceUrl'])delete clean.meta[key];
 return clean;
}
export function scopeOK({start,end},range){
 return Number.isFinite(start)&&Number.isFinite(end)&&end>start&&start>=range.start-.000001&&end<=range.end+.000001;
}
export const avHint='可选 av 数组，每条为 {"start":0,"end":1,"kind":"audio 或 motion","note":"本段实际听到或连续观察到的变化及作用"}。用相对研究起点的秒数，限本镜内，未取得对应证据时省略。不要写人工复核状态。';
export function addEvidence(s,rows,range=s,origin='助手'){
 if(rows==null)return;
 if(!Array.isArray(rows)||rows.length>64)throw Error(s.id+' 视听记录格式或数量无效');
 const list=[...(s.av||[])];
 for(const r of rows){
  if(!r||!['audio','motion'].includes(r.kind)||!scopeOK(r,s)||!scopeOK(r,range)||typeof r.note!=='string'||!r.note.trim()||r.note.length>3000)throw Error(s.id+' 视听证据类型、区间或内容无效');
  const item={kind:r.kind,start:r.start,end:r.end,note:r.note.trim(),origin};
  if(!list.some(a=>a.kind===item.kind&&a.start===item.start&&a.end===item.end&&a.note===item.note))list.push(item);
 }
 if(list.length)s.av=list;
}
export function mergePartial(p,result,range){
 if(!range||!scopeOK(range,{start:0,end:p.meta.duration})||result?.projectId!==p.id||!Array.isArray(result.shots)||!result.shots.length)throw Error('请先在报告中选择有效分析区间');
 const out=structuredClone(p),seen=new Set();
 for(const patch of result.shots){
  const s=out.shots.find(x=>x.id===patch.id);
  if(!s||seen.has(s.id)||s.end<=range.start||s.start>=range.end)throw Error('镜号重复或超出选段');
  seen.add(s.id);
  if(Object.keys(patch).some(k=>!['id','av','analysis'].includes(k)))throw Error('局部提交只允许 id、av 和 analysis');
  addEvidence(s,patch.av,range);
  const note=patch.analysis;
  if(note!=null&&(typeof note!=='string'||note.length>5000))throw Error('选段解析格式错误');
  if(note?.trim())(s.insights??=[]).push({start:Math.max(range.start,s.start),end:Math.min(range.end,s.end),note:note.trim()});
  else if(!patch.av?.length)throw Error('请提供选段解析或视听证据');
 }
 out.updated=new Date().toISOString();out.meta.coverage='选段已补充 · 整集结论待复核';
 out.lessons={...out.lessons,needsReview:true};
 return out;
}
export function scriptWindow(script,shots){
 if(!script)return [];
 const rows=script.segments,from=shots[0].start,to=shots.at(-1).end;
 if(rows.some(r=>Number.isFinite(r.start)))return rows.filter(r=>r.start<to&&r.end>from);
 const ids=new Set(script.alignments.filter(a=>a.shotIds.some(id=>shots.some(s=>s.id===id))).flatMap(a=>a.segmentIds));
 return ids.size?rows.filter(r=>ids.has(r.id)):rows;
}
