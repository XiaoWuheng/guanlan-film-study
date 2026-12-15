import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,copyFile,mkdir,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import {parseScript,linkCaptions,mergePartial,redact,scriptWindow} from '../dist/evidence.mjs';
import {analyzeContent,wav,videoReader} from '../dist/model.mjs';
import {endpoint} from '../dist/core.mjs';

const input={id:'demo',title:'Test',updated:'v1',meta:{sourceStart:0,duration:2},shots:[
 {id:'S1',start:0,end:1,human:{observation:'original'},why:'keep'},
 {id:'S2',start:1,end:2}],scriptText:'PRIVATE',lessons:{overview:'PRIVATE'}};
const range={start:.5,end:1.5};
const patch={projectId:'demo',shots:[{id:'S1',analysis:'new',av:[{kind:'audio',start:.5,end:.8,note:'test'}]}]};
test('SRT / WebVTT boundaries, crossing cuts and original time origin',()=>{
 const s=linkCaptions(parseScript('1\n00:00:04,750 --> 00:00:06,500\nTest\n\n2\n00:00:07,000 --> 00:00:09,000\nOut',5,2,'cc.srt'),input.shots);
 assert.equal(s.segments.length,1);
 assert.equal(s.segments[0].start,0);
 assert.deepEqual(s.alignments[0].shotIds,['S1','S2']);
 assert.equal(scriptWindow(s,[input.shots[1]])[0].text,'Test');
 assert.equal(parseScript('WEBVTT\n\n00:01.200 --> 00:02.700 align:start\nHi',0,2).segments[0].end,2);
 assert.throws(()=>parseScript('broken',0,3,'x.srt'));
 const r=redact({...input,screenplay:s,sourceLink:'secret'});
 assert.ok(!r.scriptText&&!r.sourceLink);
});
test('limited edits preserve human and full observations',()=>{
 const p=mergePartial(input,patch,range);
 assert.equal(p.shots[0].why,'keep');assert.deepEqual(p.shots[0].human,input.shots[0].human);
 assert.equal(p.shots[0].insights[0].start,.5);assert.equal(p.shots[0].av.length,1);
 assert.ok(!input.shots[0].av);
 assert.throws(()=>mergePartial(input,patch,{start:.6,end:1}));
 assert.throws(()=>mergePartial(input,{...patch,shots:[{...patch.shots[0],human:{}}]},range));
});
test('audio slice, request scope and endpoint',async()=>{
 const signal=new AbortController().signal;
 const read=videoReader({}, {size:3e8},input.meta,()=>assert.fail(),signal);
 const result=await read({type:'video_read_call',video_id:'study',start_seconds:-1,end_seconds:1,modalities:['audio']});
 assert.equal(typeof result.output,'string');
 const data=wav({sampleRate:16000,length:16000,numberOfChannels:1,getChannelData:()=>new Float32Array(16000)},.5,.75);
 assert.equal(Buffer.from(data.split(',')[1],'base64').length,8044);
 assert.equal(endpoint('https://example.org/v1/chat/completions','video'),'https://example.org/v1/responses');
 assert.throws(()=>endpoint('https://example.org/?secret=1'));
});
test('stateless video loop, unsupported evidence rejection and compatibility',async()=>{
 const config={base:'https://example.org/v1',key:'sample',model:'mock',protocol:'video',reader:async c=>({type:'video_read_call_output',call_id:c.call_id,output:{audio:{audio_url:'test'}}})};
 const env={desktop:false,signal:new AbortController().signal,range};
 const call={type:'video_read_call',call_id:'1',start_seconds:.5,end_seconds:.9};
 const content=[{type:'text',text:'example'}],answer={output_text:JSON.stringify(patch)};
 const invoke=async responses=>analyzeContent(content,config,{...env,transport:async(url,req)=>{
  const body=JSON.parse(req.body);
  if(config.protocol==='video'){
   assert.equal(body.store,false);assert.equal(body.tools[0].type,'video_read');
   assert.equal(body.input[0].content[0].type,'input_video_reference');
   if(body.input.length>1)assert.equal(body.input.at(-1).call_id,'1');
  }
  return Response.json(responses.shift());
 }});
 assert.deepEqual(await invoke([{output:[call]},answer]),patch);
 await assert.rejects(invoke([answer]),/未取得/);
 await assert.rejects(invoke([{output:[{...call,start_seconds:.7}]},answer]),/对应/);
 config.protocol='chat';
 assert.deepEqual(await invoke([{choices:[{message:{content:'{"ok":true}'}}]}]),{ok:true});
 config.protocol='responses';await assert.rejects(invoke([answer]),/对应/);
});
test('MCP isolation, selected scope, revoke, conflict and optional media',async()=>{
 const root=await mkdtemp(join(tmpdir(),'guanlan-qa-'));
 await mkdir(join(root,'dist'));
 for(const f of ['assistant-mcp.mjs','media-tools.mjs','project-store.mjs','link-import.mjs','dist/project-library.mjs','dist/project-backup.mjs','dist/evidence.mjs','dist/core.mjs','dist/study-tools.mjs']){
  await copyFile(join(import.meta.dirname,'..',f),join(root,f));
 }
 const store=await import(pathToFileURL(join(root,'project-store.mjs')));
 const project=structuredClone(input),projectId=project.id;
 if(process.env.GL_TEST_MEDIA){
  const id='12345678-1234-1234-1234-123456789012.mp4';
  await mkdir(join(root,'data/media'),{recursive:true});
  await copyFile(process.env.GL_TEST_MEDIA,join(root,'data/media',id));
  project.meta.sourceSize=(await stat(process.env.GL_TEST_MEDIA)).size;
  project.meta.localMedia={url:'/media/'+id};
 }
 await store.saveProject(project);
 const invoke=(name,args={})=>{
  const req=JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:{projectId,...args}}});
  const r=spawnSync(process.execPath,['assistant-mcp.mjs'],{cwd:root,encoding:'utf8',input:req+'\n',timeout:30000});
  assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout).result;
 };
 assert.ok(invoke('read_project').isError);
 await assert.rejects(store.authorize({projectId,...range}));
 await store.authorize({projectId,...range,partial:true});
 const result=invoke('read_project');assert.ok(!result.isError,result.content[0].text);
 assert.ok(!result.content[0].text.includes('PRIVATE'));
 const {revision,project:p}=JSON.parse(result.content[0].text);
 assert.equal(p.shots[0].start,.5);
 assert.ok(invoke('get_shot_frames',{shotIds:['S1']}).isError);
 if(process.env.GL_TEST_MEDIA){
  assert.ok(JSON.parse(invoke('get_media_info').content[0].text).available);
  assert.equal(invoke('get_video_window',{...range,fps:2}).content.filter(x=>x.type==='image').length,2);
  assert.equal(invoke('get_audio_window',range).content.at(-1).type,'audio');
  assert.ok(invoke('get_frame_at',{time:1.6}).isError);
 }
 await store.authorize({projectId,revoke:true});
 assert.ok(invoke('read_project').isError);
 await store.authorize({projectId,...range,partial:true});
 const saved=invoke('submit_partial_analysis',{revision,result:patch});
 assert.ok(!saved.isError,saved.content[0].text);
 assert.ok(invoke('submit_partial_analysis',{revision,result:patch}).isError);
 assert.equal((await store.loadProject('demo')).shots[0].human.observation,'original');
});
