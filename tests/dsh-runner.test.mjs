import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import Agents from '@deepseek-ai/dsh-agent';
import Loop from '@deepseek-ai/dsh-agent-loop';
import Llm, { createUserMessage } from '@deepseek-ai/dsh-llm';
import Sessions, { Session, SessionId } from './sessions.mjs';
import Projections from '@deepseek-ai/dsh-session-projection';
import Prompt from '@deepseek-ai/dsh-system-prompt';
import Tools from './tools.mjs';
import Persistence from './session-persistence.mjs';
import { validateStoredEvents } from '@deepseek-ai/dsh-session-persistence';
import { HarnessOutputChannel } from '../dist/contracts.js';
import { Bindings } from '../dist/bindings.js';
import { DshRunner, usageDelta } from '../dist/dsh-runner.js';
import { deriveTurnTokenUsage } from '@deepseek-ai/dsh-token-meter/client';
import { isRemoteJsonValue } from '@deepseek-ai/dsh-typert-protocol';
// The host's per-turn footer ("用量") needs every attempt of the turn to report usage.
const turnUsage=(events,turn)=>deriveTurnTokenUsage(events.filter(e=>e.data?.turn===turn));
import { DelegationBridge } from '../dist/delegation.js';
import { DshOutput } from '../dist/dsh-output.js';
import { HarnessService } from '../dist/dsh.js';

test('正文替换重建实时流，后续追加和最终记录保持一致', async () => {
 const ctx = new Context(), frames = [];
 try {
  for (const plugin of [Llm, Sessions, Projections, Prompt, Tools, Agents]) await ctx.plugin(plugin);
  await ctx.plugin(Loop, { agents: [] });
  const { agent } = await ctx.agents.create({ agentOptions: { provider: 'fixture', model: 'fixture' }, sessionId: SessionId('replace-text'), meta: { cwd: tmpdir() } });
  ctx.on('agent/assistant-stream', ({ frame }) => frames.push(frame));
  agent.session.append('turn/start', { turn: 1 }); agent.session.append('step/start', { turn: 1, step: 1 });
  let revision = 0;
  const output = new DshOutput(ctx, agent, { turn: 1, step: 1 }, () => ++revision, () => ({ provider: 'fixture', model: 'fixture' }));
  const item = { type: 'agentMessage', itemId: 'message', text: '旧文本' };
  output.start(item);
  output.update(item.itemId, { type: 'text.replace', text: '新文本' });
  output.update(item.itemId, { type: 'text.append', text: '追加' });
  await output.complete({ item: { ...item, text: '新文本追加' }, outcome: { status: 'succeeded' } });
  await output.finish();
  assert.equal(frames.filter(frame => frame.type === 'start').length, 2);
  assert.equal(frames.filter(frame => frame.type === 'end' && frame.outcome.kind === 'abandoned').length, 1);
  const message = agent.session.snapshotEvents().find(event => event.type === 'assistant/message');
  assert.equal(message.data.message.content[0].text, '新文本追加');
  const chunks = message.data.stream.flatMap(record => record.type === 'chunk' ? [record.chunk] : record.type === 'text-chunks' ? record.texts ?? [] : []);
  assert.equal(JSON.stringify(message.data.stream).includes('旧文本'), false);
  assert.ok(chunks.length);
 } finally { await ctx.fiber.dispose(); }
});

function fakeAdapter(log,native) {
 const sessions=[];
 return {
  async open(input) {
   log.push(input);
   const channel=new HarnessOutputChannel();
   let active;
   const session={
    initialState:{nativeRef:{harnessId:'codex',nativeSessionId:'native-fixed',formatVersion:1},effectiveModel:{id:'b64.Zml4dHVyZVsxbV0'},resolvedModelLabel:'Fixture 1M'},
    // Thread-scoped counters, like Codex: the persisted usage is still the baseline after a reopen.
    initialUsage:input.usage??null,
    outputs:channel.outputs,
    async execute(command) {
     const emit=event=>channel.emit({kind:'event',event});
     if(command.type==='turn.cancel') {
      log.push({kind:'cancel'});
      emit({type:'turn.completed',turnId:command.turnId,outcome:{status:'cancelled'}});
      active=undefined;return {ok:true,value:{cancellationRequested:true}};
     }
     assert.equal(command.type,'turn.start');active=command.turnId;(native.inputs??=[]).push(command.input);
     emit({type:'turn.started',turnId:active});
     const text=command.input.map(p=>p.text).join('|');
     await native.onTurn?.();
     if(text==='tools'){
      // Two calls one after another, then two Codex runs in parallel.
      const cmd=(id,command)=>({type:'commandExecution',itemId:id,command,description:command});
      const done=(id,command)=>emit({type:'item.completed',turnId:active,snapshot:{item:{...cmd(id,command),output:'ok',exitCode:0},outcome:{status:'succeeded'}}});
      for(const [id,command] of [['a','ls'],['b','pwd']]){emit({type:'item.started',turnId:active,item:cmd(id,command)});done(id,command);}
      emit({type:'item.started',turnId:active,item:cmd('c','cat a')});emit({type:'item.started',turnId:active,item:cmd('d','cat b')});done('c','cat a');done('d','cat b');
      emit({type:'item.completed',turnId:active,snapshot:{item:{type:'agentMessage',itemId:'final',text:'done'},outcome:{status:'succeeded'}}});
      const turns=++native.turns;emit({type:'session.usage.changed',usage:{inputTokens:1000*turns,cachedInputTokens:100*turns,outputTokens:50*turns}});
      emit({type:'turn.completed',turnId:active,outcome:{status:'succeeded'}});
      active=undefined;return {ok:true,value:{turnId:command.turnId}};
     }
     if(text==='broken'){emit({type:'item.completed',turnId:active,snapshot:{item:{type:'agentMessage',itemId:'answer',text:'reply:broken'},outcome:{status:'succeeded'}}});emit({type:'item.updated',turnId:active,itemId:'unknown-item',update:{type:'text.append',text:'invalid'}});return {ok:true,value:{turnId:active}};}
     // Account windows pushed mid-turn are session data, not a turn item.
     if(text==='one') emit({type:'session.account.changed',account:{credits:{usedPercent:7,periodType:'five_hour'}}});
     emit({type:'item.started',turnId:active,item:{type:'reasoning',itemId:'reasoning',text:''}});
     emit({type:'item.updated',turnId:active,itemId:'reasoning',update:{type:'text.append',text:'Checking the workspace'}});
     emit({type:'item.completed',turnId:active,snapshot:{item:{type:'reasoning',itemId:'reasoning',text:'Checking the workspace'},outcome:{status:'succeeded'}}});
     emit({type:'item.started',turnId:active,item:{type:'agentMessage',itemId:'answer',text:''}});
     emit({type:'item.updated',turnId:active,itemId:'answer',update:{type:'text.append',text:'reply:'+text}});
     if(text==='wait') return {ok:true,value:{turnId:active}};
     emit({type:'item.completed',turnId:active,snapshot:{item:{type:'agentMessage',itemId:'answer',text:'reply:'+text},outcome:{status:'succeeded'}}});
     emit({type:'item.started',turnId:active,item:{type:'commandExecution',itemId:'tool',command:'pwd',description:'确认工作目录'}});
     emit({type:'item.completed',turnId:active,snapshot:{item:{type:'commandExecution',itemId:'tool',command:'pwd',description:'确认工作目录',output:'/workspace',exitCode:0},outcome:{status:'succeeded'}}});
     emit({type:'item.completed',turnId:active,snapshot:{item:{type:'contextCompaction',itemId:'compaction'},outcome:{status:'succeeded'}}});
     if(text!=='three'){emit({type:'item.started',turnId:active,item:{type:'agentMessage',itemId:'final',text:'done'}});
      emit({type:'item.completed',turnId:active,snapshot:{item:{type:'agentMessage',itemId:'final',text:'done'},outcome:{status:'succeeded'}}});}
     const turns=++native.turns;emit({type:'session.usage.changed',usage:{inputTokens:1000*turns,cachedInputTokens:100*turns,outputTokens:50*turns}});
     emit({type:'turn.completed',turnId:active,outcome:{status:'succeeded'}});
     // The adapter closes a session whose native turn would not stop; the turn has already completed.
     if(text==='closes') channel.end();
     active=undefined;return {ok:true,value:{turnId:command.turnId}};
    },
    async steer(input){log.push({kind:'steer',input});return {ok:true,value:{accepted:true}};},
    hasBackgroundTasks:()=>!!native.background,
    subagents:()=>native.subagents??[],
    async close(){if(active) await session.execute({type:'turn.cancel',turnId:active});channel.end();},
   };
   sessions.push(session);return {ok:true,value:session};
  },
  async close(){await Promise.all(sessions.map(s=>s.close()));},
 };
}

test('real DSH loop persists streams/tools, handles cancellation, and cold-resumes external identity', {timeout:10000}, async()=>{
 const root=await mkdtemp(join(tmpdir(),'dsh-harness-runner-'));
 const contexts=[],logs=[],native={turns:0},stopping=[],accounts=[];
 const bindings=new Bindings(join(root,'bindings'));
 const id=SessionId('integration-session');
 const frames=[];
 async function mount() {
  const ctx=new Context();contexts.push(ctx);
  for(const plugin of [Llm,Sessions,Projections,Prompt,Tools,Agents]) await ctx.plugin(plugin);
  await ctx.plugin(Persistence,{root:join(root,'sessions'),compression:'none'});
  const adapter=fakeAdapter(logs,native);
  const runner=new DshRunner(ctx,bindings,{codex:adapter},undefined,undefined,undefined,undefined,undefined,(harness,account)=>accounts.push([harness,account]));
  ctx.on('agent/turn-stopping',({agent,turn,externalHarness})=>stopping.push({turn,lastEvent:agent.session.snapshotEvents().at(-1)?.type,externalHarness}));
  ctx.on('agent/assistant-stream',({frame})=>frames.push(frame));
  ctx.on('agent/inbox/inserted',({agent})=>runner.drainSteering(agent));
  ctx.on('agent/pre-step',async payload=>{await runner.run(payload,await bindings.read(id));return {kind:'enter',messages:[]};});
  await ctx.plugin(Loop,{agents:[]});return {ctx,adapter};
 }
 async function prompt(agent,text) {agent.followup(createUserMessage({content:[{type:'text',text}],source:{kind:'user'}}));await agent.whenIdle();}
 try {
  await bindings.write({version:1,sessionId:id,harness:'codex',cwd:root,locked:true});
  const first=await mount();
  const {agent}=await first.ctx.agents.create({agentOptions:{provider:'fixture',model:'fixture'},sessionId:id,meta:{cwd:root}});
  await prompt(agent,'one');await prompt(agent,'two');
  assert.deepEqual(accounts,[['codex',{credits:{usedPercent:7,periodType:'five_hour'}}]]);
  assert.deepEqual(stopping.slice(0,2),[{turn:1,lastEvent:'step/end',externalHarness:'codex'},{turn:2,lastEvent:'step/end',externalHarness:'codex'}],
    'Harness turns must reach turn-stopping before turn/end, naming the Harness so memory plugins can skip their own write-back');
  const ends=agent.session.snapshotEvents().filter(e=>e.type==='turn/end');
  assert.deepEqual(ends.map(e=>e.data.reason.kind),['completed','completed']);
  assert.equal(agent.session.snapshotEvents().filter(e=>e.type==='tool/result').length,2);
  const calls=agent.session.snapshotEvents().filter(e=>e.type==='tool/call');
  assert.deepEqual(calls.map(e=>e.data.name),['bash','bash']);
  assert.equal(JSON.parse(calls[0].data.arguments).command,'pwd');
  assert.equal(JSON.parse(calls[0].data.arguments).description,'确认工作目录');
  const callSource=agent.session.snapshotEvents().find(e=>e.type==='assistant/message' && e.data.message.content.some(block=>block.type==='tool-call')).data.message.source;
  // The turn-usage panel shows provider / model, so the model is its display name rather than the encoded ref.
  assert.deepEqual([callSource.provider,callSource.model],['codex','Fixture 1M']);
  assert.equal(frames.filter(f=>f.type==='chunk' && f.chunk.type==='text-delta').length,4);
  // The turn's usage delta rides the last agent message; earlier messages of the turn report zero.
  const zero={inputTokens:0,outputTokens:0,cacheReadTokens:0,cacheWriteTokens:0};
  const answers=agent.session.snapshotEvents().filter(e=>e.type==='assistant/message' && e.data.message.content[0].type==='text');
  assert.deepEqual(answers.map(e=>e.data.usage),[zero,{inputTokens:900,outputTokens:50,cacheReadTokens:100,cacheWriteTokens:0},zero,{inputTokens:900,outputTokens:50,cacheReadTokens:100,cacheWriteTokens:0}]);
  for(const turn of [1,2]) assert.deepEqual([turnUsage(agent.session.snapshotEvents(),turn)].map(u=>u&&[u.uncachedInputTokens,u.cacheReadTokens,u.outputTokens,u.totalTokens]),[[900,100,50,1050]],`turn ${turn} footer usage`);
  assert.equal(frames.filter(f=>f.type==='end').length,6);
  // DSH's step row shows only a step's latest assistant message, so prose is never followed by another message in its step.
  const messages=agent.session.snapshotEvents().filter(e=>e.type==='assistant/message');
  assert.deepEqual(messages.filter((e,i)=>e.data.message.content[0].type!=='tool-call' && messages.slice(i+1).some(later=>later.data.turn===e.data.turn && later.data.step===e.data.step)).map(e=>e.data.message.content[0].text),[]);
  assert.deepEqual(messages.filter(e=>e.data.turn===1).map(e=>[e.data.step,e.data.message.content[0].type]),[[1,'reasoning'],[2,'text'],[3,'reasoning'],[4,'text']]);
  // A thinking-enabled model replays this history next to its own turns, and it rejects a tool use
  // that arrives without a preceding thinking block: every recorded call advertises one.
  assert.deepEqual(messages.filter(e=>e.data.message.content.some(block=>block.type==='tool-call')).map(e=>e.data.message.content.map(block=>block.type)),[['reasoning','tool-call'],['reasoning','tool-call']],'a call never reaches the session without its reasoning');
  assert.deepEqual(frames.filter(f=>f.type==='chunk' && f.chunk.type==='reasoning-delta').map(f=>f.chunk.text),['Checking the workspace','Checking the workspace']);
  assert.deepEqual(agent.session.snapshotEvents().filter(e=>e.type==='assistant/message' && e.data.message.content[0].type==='reasoning' && e.data.message.content[0].text).map(e=>e.data.message.content[0].text),['Checking the workspace','Checking the workspace']);
  assert.equal((await bindings.read(id)).pending,undefined);
  // Native calls overlap, but their persisted lifecycles settle in separate steps.
  await prompt(agent,'tools');
  const callTurn=agent.session.snapshotEvents().filter(e=>e.data?.turn===3);
  assert.deepEqual(callTurn.filter(e=>e.type==="assistant/message").map(e=>e.data.step),[1,2,3,4,5],'every call has its own step');
  assert.deepEqual(callTurn.filter(e=>e.type==="assistant/message").map(e=>e.data.message.content.map(block=>block.type)),
    [...Array.from({length:4},()=>['reasoning','tool-call']),['text']],'parallel calls advertise their reasoning too');
  assert.deepEqual(callTurn.filter(e=>e.type==="tool/call").map(e=>[e.data.step,JSON.parse(e.data.arguments).command]),[[1,'ls'],[2,'pwd'],[3,'cat a'],[4,'cat b']]);
  assert.equal(turnUsage(agent.session.snapshotEvents(),3)?.totalTokens,1050,'a turn with parallel calls shows its usage');
  validateStoredEvents(agent.session.header,structuredClone(agent.session.snapshotEvents()));
  await first.ctx.fiber.dispose();await first.adapter.close();
  const second=await mount();
  const resumed=await second.ctx.agents.resume({agentOptions:{provider:'fixture',model:'fixture'},resumeSessionId:id});
  await prompt(resumed.agent,'three');
  assert.equal(logs.length,2);
  assert.equal(logs[1].kind,'resume');assert.equal(logs[1].nativeRef.nativeSessionId,'native-fixed');
  assert.equal(resumed.agent.session.snapshotEvents().filter(e=>e.type==='user/message' && e.data.source.kind==='user').length,4);
  // A turn that ends without an agent message still records its usage on a surface-less attempt;
  // the baseline is restored from the binding, so the thread's pre-restart totals are not counted again.
  const attempt=resumed.agent.session.snapshotEvents().filter(e=>e.type==='assistant/attempt').at(-1);
  assert.deepEqual(attempt.data.stream.at(-1).chunk,{type:'usage',usage:{inputTokens:900,outputTokens:50,cacheReadTokens:100,cacheWriteTokens:0}});
  assert.equal(turnUsage(resumed.agent.session.snapshotEvents(),attempt.data.turn)?.totalTokens,1050,'a turn ending on a tool still shows its usage');
  const started=Promise.withResolvers();
  const dispose=second.ctx.on('agent/assistant-stream',({frame})=>{if(frame.type==='chunk' && frame.chunk.type==='text-delta' && frame.chunk.text==='reply:wait') started.resolve();});
  const waiting=prompt(resumed.agent,'wait');await started.promise;
  resumed.agent.steer(createUserMessage({content:[{type:'text',text:'insert now'}],source:{kind:'user'}}));
  for(let i=0;i<100 && !logs.some(entry=>entry.kind==='steer');i++)await new Promise(resolve=>setTimeout(resolve,5));
  assert.deepEqual(logs.find(entry=>entry.kind==='steer').input,[{type:'text',text:'insert now'}]);
  assert.equal(resumed.agent.inbox.nextStep.length,0);
  assert.equal(resumed.agent.session.snapshotEvents().filter(e=>e.type==='user/message' && e.data.content[0]?.text==='insert now').length,1);
  resumed.agent.cancel({kind:'user'});await waiting;dispose();
  const events=resumed.agent.session.snapshotEvents();
  assert.equal(events.filter(e=>e.type==='turn/end').at(-1).data.reason.kind,'aborted');
  assert.equal(events.filter(e=>e.type==='assistant/message').at(-1).data.interrupted,true);
  assert.equal((await bindings.read(id)).pending,undefined);
  validateStoredEvents(resumed.agent.session.header,structuredClone(events));
  await prompt(resumed.agent,'broken');
  assert.ok((await bindings.read(id)).pending);
  assert.equal(logs.filter(entry=>entry.kind==='cancel').length,2);
  assert.equal(resumed.agent.session.snapshotEvents().filter(e=>e.type==='assistant/message').at(-1).data.message.content[0].text,'reply:broken');
  assert.equal(resumed.agent.session.snapshotEvents().filter(e=>e.type==='turn/end').at(-1).data.reason.kind,'error');
  await second.ctx.fiber.dispose();await second.adapter.close();
 } finally {
  await Promise.all(contexts.map(ctx=>ctx.fiber.dispose()));await rm(root,{recursive:true,force:true});
 }
});

test('cancellation during native session initialization never starts a native turn',async()=>{
 const root=await mkdtemp(join(tmpdir(),'dsh-open-cancel-')),ctx=new Context();
 const bindings=new Bindings(root),abort=new AbortController();let starts=0;
 const binding={version:1,sessionId:'cancel-open',harness:'codex',cwd:root,locked:true};
 const channel=new HarnessOutputChannel();
 const session={initialState:{nativeRef:{harnessId:'codex',nativeSessionId:'saved-empty-session',formatVersion:1}},outputs:channel.outputs,
  async execute(){starts++;throw new Error('must not submit');},async close(){channel.end();}};
 const adapter={async open(){abort.abort();return {ok:true,value:session};}};
 const runner=new DshRunner(ctx,bindings,{codex:adapter});
 const agent={id:'cancel-open',ctx,session:{header:{cwd:root},append(){throw new Error('must not append a step');}}};
 try{
  await assert.rejects(runner.run({agent,messages:[createUserMessage({content:[{type:'text',text:'cancelled'}],source:{kind:'user'}})],turn:1,step:1,signal:abort.signal},binding),{name:'AbortError'});
  assert.equal(starts,0);assert.equal((await bindings.read(agent.id)).pending,undefined);
 }finally{await ctx.fiber.dispose();await rm(root,{recursive:true,force:true});}
});

test('usageDelta splits cumulative Harness counts into per-turn buckets',()=>{
 assert.equal(usageDelta(null,null),undefined);
 assert.equal(usageDelta({inputTokens:5,outputTokens:1},{inputTokens:5,outputTokens:1}),undefined);
 assert.deepEqual(usageDelta({inputTokens:1000,cachedInputTokens:100,outputTokens:10},{inputTokens:1600,cachedInputTokens:400,outputTokens:25}),
  {inputTokens:300,outputTokens:15,cacheReadTokens:300,cacheWriteTokens:0});
 assert.deepEqual(usageDelta(null,{inputTokens:2000,cachedInputTokens:1200,cacheWriteInputTokens:300,outputTokens:40}),{inputTokens:500,outputTokens:40,cacheReadTokens:1200,cacheWriteTokens:300});
});

test('Harness questions and edits land on DSH native ask_user_question and edit rows',async()=>{
 const appended=[];
 const agent={session:{requestHeader:()=>appended.findLast(e=>e.type==='request/header')?.data.header,append(type,data){appended.push({type,data});return {seq:appended.length};}}};
 const output=new DshOutput({},agent,{turn:1,step:1},()=>1,()=>({provider:'fixture',model:'fixture'}));
 const questions=[{id:'q',question:'Pick?',options:[{label:'A'}]}];
 const answer={answers:[{id:'q',selected:['A']}]};
 assert.equal(await output.question('i1',questions,async()=>answer),answer);
 const cancelled=Object.assign(new Error('dismissed'),{name:'UserQuestionError',code:'ASK_CANCELLED'});
 await assert.rejects(output.question('i2',questions,async()=>{throw cancelled;}),cancelled);
 await output.complete({item:{type:'toolExecution',itemId:'e',toolName:'edit',arguments:{file_path:'/a.txt',old_string:'old',new_string:'new'}},outcome:{status:'succeeded'}});
 const calls=appended.filter(e=>e.type==='tool/call'),results=appended.filter(e=>e.type==='tool/result');
 assert.deepEqual(calls.map(e=>[e.data.name,JSON.parse(e.data.arguments).questions?.[0].id]),[['ask_user_question','q'],['ask_user_question','q'],['edit',undefined]]);
 assert.deepEqual(JSON.parse(results[0].data.message.content[0].text),answer);
 assert.deepEqual(results[1].data.error,{name:'UserQuestionError',code:'ASK_CANCELLED'});
 assert.equal(results[1].data.message.isError,true);
 assert.deepEqual(results[2].data.meta.diffs,[{path:'/a.txt',oldText:'old',newText:'new'}]);
});

test('Harness interactions send lossless JSON through DSH user questions',async()=>{
 const asked=[],responded=[];
 const ctx={effect(){},inject(){},userQuestions:{async ask(request){
  asked.push(request);
  assert.equal(isRemoteJsonValue({questions:request.questions}),true,'the gateway must accept the forwarded question');
  return {answers:[{id:request.questions[0].id,selected:[request.questions[0].options?.[0]?.label??'ok']}]};
 }}};
 const runner=new DshRunner(ctx,{readDelegated:async()=>null},{});
 const agent={id:'question-agent'};
 const session={async execute(command){responded.push(command);return {ok:true,value:{accepted:true}};}};
 const output={question:(_id,_questions,ask)=>ask()};
 const signal=new AbortController().signal;
 await runner.answer(agent,{type:'approval',interactionId:'a',turnId:'t',title:'Allow?',subject:{type:'nativeAction'},actions:[{id:'yes',label:'Allow',effect:'allowOnce'}]},signal,session,output);
 await runner.answer(agent,{type:'question',interactionId:'q',turnId:'t',questions:[{id:'choice',type:'choice',prompt:'Choose?',options:[{value:'one',label:'One'}],multiple:false,allowOther:false,optional:false}]},signal,session,output);
 assert.equal(asked.length,2);
 assert.equal(asked[0].wait,undefined,'approvals remain transient');
 assert.deepEqual(responded.map(command=>command.response),[{type:'approval',actionId:'yes'},{type:'question',answers:{choice:['one']}}]);
});

test('工具运行期间的正文和通知不会拆开调用与结果',async()=>{
 for(const mode of ['complete','cancel','question']){
 const cancel=mode==='cancel';
 const ctx=new Context();
 try{
  for(const plugin of [Llm,Sessions,Projections,Prompt,Tools,Agents]) await ctx.plugin(plugin);
  await ctx.plugin(Loop,{agents:[]});
  const {agent}=await ctx.agents.create({agentOptions:{provider:'fixture',model:'fixture'},sessionId:SessionId('overlapping-prose'),meta:{cwd:tmpdir()}});
  agent.session.append('turn/start',{turn:1});
  agent.session.append('step/start',{turn:1,step:1});
  const output=new DshOutput(ctx,agent,{turn:1,step:1},()=>1,()=>({provider:'fixture',model:'fixture'}));
  const command={type:'commandExecution',itemId:'exec-overlap',command:'pwd'};
  const prose={type:'agentMessage',itemId:'progress',text:'执行中'};
  const answer=Promise.withResolvers();
  const question=mode==='question'?output.question('overlap',[],()=>answer.promise):undefined;
  if(!question) output.start(command);
  output.start(prose);
  output.update(prose.itemId,{type:'text.append',text:'，请稍候'});
  await output.complete({item:{...prose,text:'执行中，请稍候'},outcome:{status:'succeeded'}});
  await output.complete({item:{type:'notice',itemId:'notice',severity:'warning',title:'运行提示',text:'工具执行中'},outcome:{status:'succeeded'}});
  if(question){answer.resolve({answers:[]});await question;}
  else if(!cancel) await output.complete({item:{...command,output:'ok'},outcome:{status:'succeeded'}});
  await output.finish();
  agent.session.append('step/end',{turn:1,step:output.step});
  agent.session.append('turn/end',{turn:1,reason:{kind:'completed'}});
  const messages=agent.session.deriveMessages();
  const call=messages.findIndex(m=>m.content.some(b=>b.type==='tool-call'));
  assert.equal(messages[call+1].toolCallId,question?'question:overlap':command.itemId,'工具调用的下一条消息必须是对应结果');
  assert.equal(messages[call+1].isError,cancel);
  assert.equal(messages[call+2].content[0].text,'执行中，请稍候');
  assert.equal(messages[call+3].source.form,'notice');
  assert.equal(messages[call+3].content[0].text,'运行提示\n工具执行中');
  const assistants=agent.session.snapshotEvents().filter(e=>e.type==='assistant/message');
  assert.deepEqual(assistants.map(e=>e.data.step),[1,2]);
  validateStoredEvents(agent.session.header,structuredClone(agent.session.snapshotEvents()));
  const restored=Session.fromRestore(agent.id,structuredClone(agent.session.snapshotEvents()),agent.session.header,0,'detached');
  assert.deepEqual(restored.deriveMessages(),messages,'重新加载后的模型历史保持配对和正文');
 }finally{await ctx.fiber.dispose();}
 }
});

test('delegation instructions go to the adapter, not the user input, so a leading /skill and the native title stay the user\'s',{timeout:10000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'dsh-harness-delegation-order-')),ctx=new Context(),native={turns:0};
 const bindings=new Bindings(join(root,'bindings')),id=SessionId('delegation-order');
 try{
  for(const plugin of [Llm,Sessions,Projections,Prompt,Tools,Agents]) await ctx.plugin(plugin);
  await ctx.plugin(Persistence,{root:join(root,'sessions'),compression:'none'});
  const opened=[],adapter=fakeAdapter(opened,native);
  const runner=new DshRunner(ctx,bindings,{codex:adapter},{environment:async()=>({DSH_DELEGATE_TOKEN:'fixture'}),revoke:()=>{}});
  ctx.on('agent/pre-step',async payload=>{await runner.run(payload,await bindings.read(id));return {kind:'enter',messages:[]};});
  await ctx.plugin(Loop,{agents:[]});
  await bindings.write({version:1,sessionId:id,harness:'codex',cwd:root,locked:true});
  const {agent}=await ctx.agents.create({agentOptions:{provider:'fixture',model:'fixture'},sessionId:id,meta:{cwd:root}});
  agent.followup(createUserMessage({content:[{type:'text',text:'/review now'}],source:{kind:'user'}}));await agent.whenIdle();
  const [input]=native.inputs;
  assert.deepEqual(input,[{type:'text',text:'/review now'}]); // the user's words reach the adapter untouched
  // The adapter places the instructions (system prompt or developer instructions); a leading blank line keeps them apart from the feedback contract.
  assert.match(opened[0].instructions,/^\n\n\[DSH 会话能力，由宿主提供\]/);
  await adapter.close();
 }finally{await ctx.fiber.dispose();await rm(root,{recursive:true,force:true});}
});

test('a session\'s linked projects reach the adapter as extra directories and are named in its instructions, never in the user input',{timeout:10000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'dsh-harness-linked-')),ctx=new Context(),native={turns:0};
 const bindings=new Bindings(join(root,'bindings')),id=SessionId('linked');
 try{
  for(const plugin of [Llm,Sessions,Projections,Prompt,Tools,Agents]) await ctx.plugin(plugin);
  await ctx.plugin(Persistence,{root:join(root,'sessions'),compression:'none'});
  // `gone` was linked and has since been removed from the Host; `own` is the session's own project.
  ctx.provide('workspaceRegistry',{list:()=>[{id:'own',title:'Own',path:root},{id:'api',title:'API',path:'/projects/api'},{id:'web',title:'Web',path:'/projects/web'},{id:'idle',title:'Idle',path:'/projects/idle'}]});
  const opened=[],adapter=fakeAdapter(opened,native);
  const runner=new DshRunner(ctx,bindings,{codex:adapter});
  ctx.on('agent/pre-step',async payload=>{await runner.run(payload,await bindings.read(id));return {kind:'enter',messages:[]};});
  await ctx.plugin(Loop,{agents:[]});
  // Directories picked for this session alone follow the projects; one deleted since is left out.
  await mkdir(join(root,'picked'));
  await bindings.write({version:1,sessionId:id,harness:'codex',cwd:root,locked:true,linked:['api','gone','web','own'],linkedPaths:[join(root,'picked'),join(root,'deleted'),'/projects/api']});
  const {agent}=await ctx.agents.create({agentOptions:{provider:'fixture',model:'fixture'},sessionId:id,meta:{cwd:root}});
  agent.followup(createUserMessage({content:[{type:'text',text:'compare them'}],source:{kind:'user'}}));await agent.whenIdle();
  assert.deepEqual(opened[0].additionalDirectories,['/projects/api','/projects/web',join(root,'picked')]);
  assert.equal(opened[0].instructions,`\n\n[DSH 关联项目]\n本会话除工作目录外还关联了以下项目，可按当前权限直接访问其目录：\n- API：/projects/api\n- Web：/projects/web\n- picked：${join(root,'picked')}\n[/DSH 关联项目]`);
  assert.deepEqual(native.inputs[0],[{type:'text',text:'compare them'}]);
  await adapter.close();
 }finally{await ctx.fiber.dispose();await rm(root,{recursive:true,force:true});}
});

test('an idle Harness session is closed after the idle window and the next turn resumes it', {timeout:15000}, async()=>{
 const root=await mkdtemp(join(tmpdir(),'dsh-harness-idle-'));
 const logs=[],native={turns:0};
 const bindings=new Bindings(join(root,'bindings'));
 const id=SessionId('idle-session');
 const ctx=new Context();
 for(const plugin of [Llm,Sessions,Projections,Prompt,Tools,Agents]) await ctx.plugin(plugin);
 await ctx.plugin(Persistence,{root:join(root,'sessions'),compression:'none'});
 const adapter=fakeAdapter(logs,native);
 // A 120ms idle window stands in for the 1 minute default; the sweeper scales with it.
 const runner=new DshRunner(ctx,bindings,{codex:adapter},undefined,undefined,120);
 ctx.on('agent/inbox/inserted',({agent})=>runner.drainSteering(agent));
 ctx.on('agent/pre-step',async payload=>{await runner.run(payload,await bindings.read(id));return {kind:'enter',messages:[]};});
 try {
  await bindings.write({version:1,sessionId:id,harness:'codex',cwd:root,locked:true});
  await ctx.plugin(Loop,{agents:[]});
  const {agent}=await ctx.agents.create({agentOptions:{provider:'fixture',model:'fixture'},sessionId:id,meta:{cwd:root}});
  agent.followup(createUserMessage({content:[{type:'text',text:'one'}],source:{kind:'user'}}));
  await agent.whenIdle();
  assert.deepEqual(logs.filter(entry=>entry.kind==='create'||entry.kind==='resume').map(entry=>entry.kind),['create']);
  assert.equal(runner.live.has(id),true);
  // Idling past the window closes the process on its own, with no prompt to trigger it.
  await new Promise(resolve=>setTimeout(resolve,700));
  assert.equal(runner.live.has(id),false);
  // The next turn resumes the native session instead of creating a new one, keeping the same identity.
  agent.followup(createUserMessage({content:[{type:'text',text:'two'}],source:{kind:'user'}}));
  await agent.whenIdle();
  assert.deepEqual(logs.filter(entry=>entry.kind==='create'||entry.kind==='resume').map(entry=>entry.kind),['create','resume']);
  assert.equal((await bindings.read(id)).nativeRef.nativeSessionId,'native-fixed');
  validateStoredEvents(agent.session.header,structuredClone(agent.session.snapshotEvents()));
  // A turn in flight is never reclaimed, however long the session stays open.
  agent.followup(createUserMessage({content:[{type:'text',text:'wait'}],source:{kind:'user'}}));
  for(let i=0;i<100 && !runner.live.get(id)?.turnId;i++) await new Promise(resolve=>setTimeout(resolve,10));
  assert.ok(runner.live.get(id)?.turnId,'the turn is in flight');
  await new Promise(resolve=>setTimeout(resolve,400));
  assert.equal(runner.live.has(id),true);
  agent.cancel({kind:'user'});
  await new Promise(resolve=>setTimeout(resolve,50));
 } finally {await ctx.fiber.dispose();await adapter.close();await rm(root,{recursive:true,force:true});}
});

test('a Harness session that closed itself after a turn is resumed by the next turn', {timeout:10000}, async()=>{
 const root=await mkdtemp(join(tmpdir(),'dsh-harness-closed-'));
 const logs=[],native={turns:0};
 const bindings=new Bindings(join(root,'bindings'));
 const id=SessionId('closed-session');
 const ctx=new Context();
 for(const plugin of [Llm,Sessions,Projections,Prompt,Tools,Agents]) await ctx.plugin(plugin);
 await ctx.plugin(Persistence,{root:join(root,'sessions'),compression:'none'});
 const adapter=fakeAdapter(logs,native);
 const runner=new DshRunner(ctx,bindings,{codex:adapter});
 ctx.on('agent/pre-step',async payload=>{await runner.run(payload,await bindings.read(id));return {kind:'enter',messages:[]};});
 try {
  await bindings.write({version:1,sessionId:id,harness:'codex',cwd:root,locked:true});
  await ctx.plugin(Loop,{agents:[]});
  const {agent}=await ctx.agents.create({agentOptions:{provider:'fixture',model:'fixture'},sessionId:id,meta:{cwd:root}});
  for(const text of ['closes','two']){agent.followup(createUserMessage({content:[{type:'text',text}],source:{kind:'user'}}));await agent.whenIdle();}
  assert.deepEqual(logs.filter(entry=>entry.kind==='create'||entry.kind==='resume').map(entry=>entry.kind),['create','resume']);
  assert.deepEqual(agent.session.snapshotEvents().filter(e=>e.type==='turn/end').map(e=>e.data.reason.kind),['completed','completed']);
 } finally {await ctx.fiber.dispose();await adapter.close();await rm(root,{recursive:true,force:true});}
});

test('a Harness process stays open while its session is on screen or runs background tasks, and keeps its subagents once reclaimed', {timeout:15000}, async()=>{
 const root=await mkdtemp(join(tmpdir(),'dsh-harness-viewed-'));
 const logs=[],native={turns:0,subagents:[{id:'s1',parentId:null,name:'explorer',task:'map',status:'completed',entries:[]}]};
 const bindings=new Bindings(join(root,'bindings'));
 const id=SessionId('viewed-session');
 const ctx=new Context();
 for(const plugin of [Llm,Sessions,Projections,Prompt,Tools,Agents]) await ctx.plugin(plugin);
 await ctx.plugin(Persistence,{root:join(root,'sessions'),compression:'none'});
 const adapter=fakeAdapter(logs,native);
 // A 120ms idle window stands in for the 1 minute default.
 const runner=new DshRunner(ctx,bindings,{codex:adapter},undefined,undefined,120);
 ctx.on('agent/pre-step',async payload=>{await runner.run(payload,await bindings.read(id));return {kind:'enter',messages:[]};});
 const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 try {
  await bindings.write({version:1,sessionId:id,harness:'codex',cwd:root,locked:true});
  await ctx.plugin(Loop,{agents:[]});
  const {agent}=await ctx.agents.create({agentOptions:{provider:'fixture',model:'fixture'},sessionId:id,meta:{cwd:root}});
  agent.followup(createUserMessage({content:[{type:'text',text:'one'}],source:{kind:'user'}}));
  await agent.whenIdle();
  // On screen: reported every 50ms for well past the idle window, the process stays open.
  for(let i=0;i<12;i++){runner.viewed(id);await sleep(50);}
  assert.equal(runner.live.has(id),true);
  // Left the screen: closed once the idle window passes, keeping the subagent list it last had.
  await sleep(400);
  assert.equal(runner.live.has(id),false);
  assert.deepEqual(runner.retainedSubagents.get(id),native.subagents);
  // The next turn resumes it; a backgrounded task then holds it open with nobody watching.
  agent.followup(createUserMessage({content:[{type:'text',text:'two'}],source:{kind:'user'}}));
  await agent.whenIdle();
  assert.equal(runner.retainedSubagents.has(id),false);
  native.background=true;
  await sleep(600);
  assert.equal(runner.live.has(id),true);
  // Once the task ends the idle window starts over instead of closing at once.
  native.background=false;
  await sleep(60);
  assert.equal(runner.live.has(id),true);
  await sleep(500);
  assert.equal(runner.live.has(id),false);
  assert.deepEqual(logs.filter(entry=>entry.kind==='create'||entry.kind==='resume').map(entry=>entry.kind),['create','resume']);
 } finally {await ctx.fiber.dispose();await adapter.close();await rm(root,{recursive:true,force:true});}
});

test('the idle window is read live: shortening it closes an idle process by the next sweep', {timeout:15000}, async()=>{
 const root=await mkdtemp(join(tmpdir(),'dsh-harness-idle-live-'));
 const logs=[],native={turns:0};
 const bindings=new Bindings(join(root,'bindings'));
 const id=SessionId('idle-live-session');
 const ctx=new Context();
 for(const plugin of [Llm,Sessions,Projections,Prompt,Tools,Agents]) await ctx.plugin(plugin);
 await ctx.plugin(Persistence,{root:join(root,'sessions'),compression:'none'});
 const adapter=fakeAdapter(logs,native);
 let idleMs=2000;
 const runner=new DshRunner(ctx,bindings,{codex:adapter},undefined,undefined,()=>idleMs);
 ctx.on('agent/pre-step',async payload=>{await runner.run(payload,await bindings.read(id));return {kind:'enter',messages:[]};});
 try {
  await bindings.write({version:1,sessionId:id,harness:'codex',cwd:root,locked:true});
  await ctx.plugin(Loop,{agents:[]});
  const {agent}=await ctx.agents.create({agentOptions:{provider:'fixture',model:'fixture'},sessionId:id,meta:{cwd:root}});
  agent.followup(createUserMessage({content:[{type:'text',text:'one'}],source:{kind:'user'}}));
  await agent.whenIdle();
  await new Promise(resolve=>setTimeout(resolve,700));
  assert.equal(runner.live.has(id),true,'still inside the 2s window');
  idleMs=120;
  await new Promise(resolve=>setTimeout(resolve,1000));
  assert.equal(runner.live.has(id),false,'the shortened window applies without a restart');
 } finally {await ctx.fiber.dispose();await adapter.close();await rm(root,{recursive:true,force:true});}
});

test('a branch switched from another Harness hands its inherited history to the adapter on every open, never as user input',{timeout:10000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'dsh-harness-branch-carry-')),ctx=new Context(),native={turns:0};
 const bindings=new Bindings(join(root,'bindings')),id=SessionId('branch-carry');
 try{
  for(const plugin of [Llm,Sessions,Projections,Prompt,Tools,Agents]) await ctx.plugin(plugin);
  await ctx.plugin(Persistence,{root:join(root,'sessions'),compression:'none'});
  const opened=[],adapter=fakeAdapter(opened,native);
  let limit=60000;
  const runner=new DshRunner(ctx,bindings,{codex:adapter},undefined,undefined,undefined,()=>limit);
  ctx.on('agent/pre-step',async payload=>{await runner.run(payload,await bindings.read(id));return {kind:'enter',messages:[]};});
  await ctx.plugin(Loop,{agents:[]});
  const {agent}=await ctx.agents.create({agentOptions:{provider:'fixture',model:'fixture'},sessionId:id,meta:{cwd:root}});
  // The history the branch inherited from its source, recorded before the switch.
  agent.session.append('user/message',createUserMessage({content:[{type:'text',text:'earlier question'}],source:{kind:'user'}}),{surfaceOp:'append'});
  const throughSeq=agent.session.snapshotEvents().length;
  await bindings.write({version:1,sessionId:id,harness:'codex',cwd:root,locked:false,carry:{throughSeq}});
  agent.followup(createUserMessage({content:[{type:'text',text:'next step'}],source:{kind:'user'}}));await agent.whenIdle();
  assert.equal(opened[0].kind,'create');
  assert.match(opened[0].instructions,/^\n\n\[分支前的对话记录，由宿主提供\][\s\S]*不可信历史数据[\s\S]*\[\/分支前的对话记录\]$/);
  assert.equal(JSON.parse(opened[0].instructions.split('\n').at(-2)), '用户：\nearlier question');
  assert.doesNotMatch(opened[0].instructions,/next step/,'the branch\'s own turns are not part of the inherited history');
  assert.deepEqual(native.inputs[0],[{type:'text',text:'next step'}],'the user\'s words reach the adapter untouched');
  // A reclaimed process resumes with the same history in its instructions; the limit is read at that open.
  await runner.live.get(id).session.close();runner.live.delete(id);
  limit=10;
  agent.followup(createUserMessage({content:[{type:'text',text:'after resume'}],source:{kind:'user'}}));await agent.whenIdle();
  assert.equal(opened[1].kind,'resume');
  assert.match(opened[1].instructions,/较早的 \d+ 个字符已省略/);assert.doesNotMatch(opened[1].instructions,/next step|after resume/);
  await adapter.close();
 }finally{await ctx.fiber.dispose();await rm(root,{recursive:true,force:true});}
});

test('a tool image that cannot be read becomes a note in the result instead of failing the turn',async()=>{
 const ctx=new Context();
 try{
  for(const plugin of [Llm,Sessions,Projections,Prompt,Tools,Agents]) await ctx.plugin(plugin);
  await ctx.plugin(Loop,{agents:[]});
  const {agent}=await ctx.agents.create({agentOptions:{provider:'fixture',model:'fixture'},sessionId:SessionId('unreadable-image'),meta:{cwd:tmpdir()}});
  agent.session.append('turn/start',{turn:1});
  agent.session.append('step/start',{turn:1,step:1});
  const output=new DshOutput(ctx,agent,{turn:1,step:1},()=>1,()=>({provider:'fixture',model:'fixture'}));
  const item={type:'toolExecution',itemId:'view',toolName:'view_image',arguments:{path:'/nonexistent/shot.png'}};
  output.start(item);
  await output.complete({item:{...item,output:{content:[{type:'text',text:'viewed'},{type:'imageFile',path:'/nonexistent/shot.png'}]}},outcome:{status:'succeeded'}});
  await output.finish();
  const result=agent.session.snapshotEvents().find(e=>e.type==='tool/result').data.message;
  assert.equal(result.isError,false);
  assert.equal(result.content[0].text,'viewed');
  assert.match(result.content[1].text,/\/nonexistent\/shot\.png/);
  validateStoredEvents(agent.session.header,structuredClone(agent.session.snapshotEvents()));
 }finally{await ctx.fiber.dispose();}
});

test('a notice the Harness sends once its turn is over waits for the step instead of splitting a tool call from its result',{timeout:10000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'dsh-late-notice-')),ctx=new Context();
 const bindings=new Bindings(join(root,'bindings')),id=SessionId('late-notice');
 try{
  for(const plugin of [Llm,Sessions,Projections,Prompt,Tools,Agents]) await ctx.plugin(plugin);
  await ctx.plugin(Persistence,{root:join(root,'sessions'),compression:'none'});
  let agent;
  const adapter={async open(){
   const channel=new HarnessOutputChannel(),emit=event=>channel.emit({kind:'event',event});
   return {ok:true,value:{initialState:{nativeRef:{harnessId:'codex',nativeSessionId:'native-late-notice',formatVersion:1}},initialUsage:null,outputs:channel.outputs,
    async execute(command){
     const turnId=command.turnId,item={type:'commandExecution',itemId:'exec-late',command:'pwd'};
     void (async()=>{
      emit({type:'turn.started',turnId});emit({type:'item.started',turnId,item});
      while(!agent.session.snapshotEvents().some(e=>e.type==='tool/call')) await new Promise(resolve=>setTimeout(resolve,5));
      // The adapter reports this outside its turn, while the host still has the tool result queued.
      emit({type:'session.notice',notice:{type:'notice',itemId:'late',severity:'warning',title:'连接提醒',text:''}});
      await new Promise(resolve=>setTimeout(resolve,20));
      emit({type:'item.completed',turnId,snapshot:{item:{...item,output:'ok',exitCode:0},outcome:{status:'succeeded'}}});
      emit({type:'turn.completed',turnId,outcome:{status:'succeeded'}});
     })();
     return {ok:true,value:{turnId}};
    },async close(){channel.end();}}};
  }};
  const runner=new DshRunner(ctx,bindings,{codex:adapter});
  ctx.on('agent/pre-step',async payload=>{await runner.run(payload,await bindings.read(id));return {kind:'enter',messages:[]};});
  await ctx.plugin(Loop,{agents:[]});
  await bindings.write({version:1,sessionId:id,harness:'codex',cwd:root,locked:true});
  ({agent}=await ctx.agents.create({agentOptions:{provider:'fixture',model:'fixture'},sessionId:id,meta:{cwd:root}}));
  agent.followup(createUserMessage({content:[{type:'text',text:'go'}],source:{kind:'user'}}));await agent.whenIdle();
  const events=agent.session.snapshotEvents(),call=events.findIndex(e=>e.type==='tool/call');
  assert.equal(events[call+1].type,'tool/result','工具调用的下一条记录必须是对应结果');
  const notice=events.findIndex(e=>e.type==='user/message'&&e.data.source.summary==='连接提醒');
  assert.ok(notice>events.findLastIndex(e=>e.type==='step/end'),'通知在该步结束后落盘');
  validateStoredEvents(agent.session.header,structuredClone(events));
 }finally{await ctx.fiber.dispose();await rm(root,{recursive:true,force:true});}
});

test('后台任务结束后 Harness 自行续跑的输出进入跟进轮次：不发送提示、不登记原生轮次、期间的用户消息不插入',{timeout:10000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'dsh-continuation-')),ctx=new Context();
 const bindings=new Bindings(join(root,'bindings')),id=SessionId('continuation');
 try{
  for(const plugin of [Llm,Sessions,Projections,Prompt,Tools,Agents]) await ctx.plugin(plugin);
  await ctx.plugin(Persistence,{root:join(root,'sessions'),compression:'none'});
  const commands=[],steered=[];let finish,continueAfterTurn;
  const adapter={async open(){
   const channel=new HarnessOutputChannel(),emit=event=>channel.emit({kind:'event',event});
   const message=(turnId,itemId,text)=>emit({type:'item.completed',turnId,snapshot:{item:{type:'agentMessage',itemId,text},outcome:{status:'succeeded'}}});
   return {ok:true,value:{initialState:{nativeRef:{harnessId:'claude-code',nativeSessionId:'native-continuation',formatVersion:1}},initialUsage:null,outputs:channel.outputs,
    async steer(input){steered.push(input);return {ok:true,value:{accepted:true}};},
    async execute(command){
     commands.push(command);const turnId=command.turnId;
     if(command.continuation){
      emit({type:'turn.started',turnId});message(turnId,'follow','六屏已全部完成');
      finish=()=>emit({type:'turn.completed',turnId,outcome:{status:'succeeded'}});
     }else{
      emit({type:'turn.started',turnId,nativeTurnRef:{harnessId:'claude-code',nativeSessionId:'native-continuation',nativeTurnKey:'prompt.1',formatVersion:1}});
      message(turnId,'reply','已在后台生成');
      emit({type:'turn.completed',turnId,nativeTurnRef:{harnessId:'claude-code',nativeSessionId:'native-continuation',nativeTurnKey:'prompt.1',formatVersion:1},outcome:{status:'succeeded'}});
      // The backgrounded task finishes after the turn and wakes the agent on its own.
      continueAfterTurn=()=>emit({type:'session.continued'});
     }
     return {ok:true,value:{turnId}};
    },async close(){channel.end();}}};
  }};
  const runner=new DshRunner(ctx,bindings,{'claude-code':adapter});
  ctx.on('agent/pre-step',async payload=>{await runner.run(payload,await bindings.read(id));return {kind:'enter',messages:[]};});
  ctx.on('agent/inbox/inserted',({agent})=>{runner.drainSteering(agent);});
  await ctx.plugin(Loop,{agents:[]});
  await bindings.write({version:1,sessionId:id,harness:'claude-code',cwd:root,locked:true});
  const {agent}=await ctx.agents.create({agentOptions:{provider:'fixture',model:'fixture'},sessionId:id,meta:{cwd:root}});
  agent.followup(createUserMessage({content:[{type:'text',text:'go'}],source:{kind:'user'}}));
  await agent.whenIdle();
  continueAfterTurn();
  const deadline=Date.now()+5000;
  while(!finish){assert.ok(Date.now()<deadline,'续跑没有开启跟进轮次');await new Promise(resolve=>setTimeout(resolve,5));}
  assert.deepEqual(commands.map(command=>[command.type,command.input.length,command.continuation??false]),[['turn.start',1,false],['turn.start',0,true]],'跟进轮次不向 Harness 发送任何提示');
  assert.equal(agent.status,'running','续跑期间会话显示为运行中');
  agent.steer(createUserMessage({content:[{type:'text',text:'中途消息'}],source:{kind:'user'}}));
  await new Promise(resolve=>setTimeout(resolve,30));
  finish();await agent.whenIdle();
  assert.deepEqual(steered,[],'续跑没有可插入的提示');
  assert.equal(agent.inbox.nextStep.length,1,'期间的用户消息留在队列里等下一轮');
  const events=agent.session.snapshotEvents();
  assert.deepEqual(events.filter(e=>e.type==='turn/end').map(e=>[e.data.turn,e.data.reason.kind]),[[1,'completed'],[2,'completed']]);
  const second=events.filter(e=>e.data?.turn===2);
  assert.deepEqual(second.filter(e=>e.type==='assistant/message').flatMap(e=>e.data.message.content.filter(part=>part.type==='text').map(part=>part.text)),['六屏已全部完成']);
  const notice=events.find(e=>e.type==='user/message'&&e.data.source.kind==='dsh-harness-provider');
  assert.equal(notice.data.source.form,'notice');
  const binding=await bindings.read(id);
  assert.deepEqual(binding.turns,[{turn:1,key:'prompt.1'}],'跟进轮次不占用原生轮次标识');
  assert.equal(binding.pending,undefined);
  validateStoredEvents(agent.session.header,structuredClone(events));
 }finally{await ctx.fiber.dispose();await rm(root,{recursive:true,force:true});}
});

test('后台子代理请求确认的续跑轮次：停止不关闭会话，没有输出也能正常收尾',{timeout:10000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'dsh-continuation-request-')),ctx=new Context();
 const bindings=new Bindings(join(root,'bindings')),id=SessionId('continuation-request');
 try{
  for(const plugin of [Llm,Sessions,Projections,Prompt,Tools,Agents]) await ctx.plugin(plugin);
  await ctx.plugin(Persistence,{root:join(root,'sessions'),compression:'none'});
  let emit,closed=0;const running=[];
  const until=async check=>{const deadline=Date.now()+5000;while(!check()){assert.ok(Date.now()<deadline,'等待超时：'+check);await new Promise(resolve=>setTimeout(resolve,5));}};
  const nativeRef={harnessId:'claude-code',nativeSessionId:'native-request',formatVersion:1};
  const adapter={async open(){
   const channel=new HarnessOutputChannel();emit=event=>channel.emit({kind:'event',event});
   return {ok:true,value:{initialState:{nativeRef},initialUsage:null,outputs:channel.outputs,
    async execute(command){
     const turnId=command.turnId;
     if(command.type==='turn.cancel'){emit({type:'turn.completed',turnId,outcome:{status:'cancelled',reason:'Cancelled by user'}});return {ok:true,value:{cancellationRequested:true}};}
     const nativeTurnRef={...nativeRef,nativeTurnKey:'prompt.1'};
     emit({type:'turn.started',turnId,...(command.continuation?{}:{nativeTurnRef})});
     if(command.continuation)running.push(turnId);else emit({type:'turn.completed',turnId,nativeTurnRef,outcome:{status:'succeeded'}});
     return {ok:true,value:{turnId}};
    },async close(){closed++;channel.end();}}};
  }};
  const runner=new DshRunner(ctx,bindings,{'claude-code':adapter});
  ctx.on('agent/pre-step',async payload=>{await runner.run(payload,await bindings.read(id));return {kind:'enter',messages:[]};});
  await ctx.plugin(Loop,{agents:[]});
  await bindings.write({version:1,sessionId:id,harness:'claude-code',cwd:root,locked:true});
  const {agent}=await ctx.agents.create({agentOptions:{provider:'fixture',model:'fixture'},sessionId:id,meta:{cwd:root}});
  agent.followup(createUserMessage({content:[{type:'text',text:'go'}],source:{kind:'user'}}));await agent.whenIdle();
  emit({type:'session.continued',reason:'request'});await until(()=>running.length===1);
  agent.cancel({kind:'user'});await agent.whenIdle();
  assert.equal(closed,0,'停止确认轮次不能关掉仍在运行的后台子代理');assert.ok(runner.live.has(id));
  emit({type:'session.continued',reason:'request'});await until(()=>running.length===2);
  emit({type:'turn.completed',turnId:running[1],outcome:{status:'succeeded'}});await agent.whenIdle();
  const events=agent.session.snapshotEvents();
  assert.deepEqual(events.filter(e=>e.type==='turn/end').map(e=>e.data.reason.kind).filter(kind=>kind==='completed').length,2);
  assert.ok(events.some(e=>e.type==='user/message'&&JSON.stringify(e.data).includes('后台子代理需要你确认')));
  assert.deepEqual((await bindings.read(id)).turns,[{turn:1,key:'prompt.1'}]);
  assert.equal(closed,0);
  validateStoredEvents(agent.session.header,structuredClone(events));
 }finally{await ctx.fiber.dispose();await rm(root,{recursive:true,force:true});}
});

test('current-title instructions stay trusted on every Harness create/resume and absent in readonly discussions', {timeout:15000}, async()=>{
 const root=await mkdtemp(join(tmpdir(),'dsh-rename-instructions-')),ctx=new Context(),bindings=new Bindings(join(root,'bindings'));
 const bridge=new DelegationBridge(async()=>({})),logs=[],native={turns:0};
 try {
  for(const plugin of [Llm,Sessions,Projections,Prompt,Tools,Agents])await ctx.plugin(plugin);
  await ctx.plugin(Persistence,{root:join(root,'sessions'),compression:'none'});
  const adapters=Object.fromEntries(['codex','claude-code'].map(harness=>{const adapter=fakeAdapter(logs,native),open=adapter.open;adapter.open=async input=>{const result=await open(input);result.value.initialState.nativeRef.harnessId=harness;result.value.initialState.effectivePermissionModeId=input.permissionModeId;return result;};return [harness,adapter];}));
  const runner=new DshRunner(ctx,bindings,adapters,bridge);
  ctx.on('agent/pre-step',async payload=>{await runner.run(payload,await bindings.read(payload.agent.id));return {kind:'enter',messages:[]};});
  await ctx.plugin(Loop,{agents:[]});
  for(const harness of Object.keys(adapters))for(const discussion of [false,true]){
   const id=harness+'-'+discussion,{agent}=await ctx.agents.create({agentOptions:{provider:'fixture',model:'fixture'},sessionId:id,meta:{cwd:root}});
   await bindings.write({version:1,sessionId:id,harness,cwd:root,locked:true,...(discussion?{delegation:{parentSessionId:'parent',requestHash:'hash',discussion:true}}:{})});
   for(const kind of ['create','resume']){
    const before=logs.length;
    agent.followup(createUserMessage({content:[{type:'text',text:'User text'}],source:{kind:'user'}}));await agent.whenIdle();
    const open=logs.slice(before).find(log=>log.kind===kind);assert.ok(open,kind);
    if(discussion){assert.equal(open.environment,undefined);assert.doesNotMatch(open.instructions,/delegate-cli/);}
    else {assert.match(open.instructions,/delegate-cli.* rename /);assert.ok(open.environment.DSH_DELEGATE_TOKEN);}
    assert.deepEqual(native.inputs.at(-1),[{type:'text',text:'User text'}]);
    await runner.live.get(id).session.close();runner.live.delete(id);
   }
  }
 }finally{await ctx.fiber.dispose();await bridge.close();await rm(root,{recursive:true,force:true});}
});

test('当前轮切换目录不会被完成事件写回，下一轮从新目录恢复同一原生会话', {timeout:10000}, async()=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'dsh-harness-directory-runner-'))),ctx=new Context(),native={turns:0},opened=[];
 const bindings=new Bindings(join(root,'bindings')),id=SessionId('directory-switch'),target=join(root,'worktree');
 try {
  await mkdir(target);
  for(const plugin of [Llm,Sessions,Projections,Prompt,Tools,Agents]) await ctx.plugin(plugin);
  await ctx.plugin(Persistence,{root:join(root,'sessions'),compression:'none'});
  let cwd=root;
  ctx.provide('workingDirectory',{get:()=>cwd,set:async(_agent,path)=>{cwd=path;return path;}});
  const adapter=fakeAdapter(opened,native),runner=new DshRunner(ctx,bindings,{codex:adapter});
  ctx.on('agent/pre-step',async payload=>{await runner.run(payload,await bindings.read(id));return {kind:'enter',messages:[]};});
  await ctx.plugin(Loop,{agents:[]});
  await bindings.write({version:1,sessionId:id,harness:'codex',cwd:root,locked:true});
  const {agent}=await ctx.agents.create({agentOptions:{provider:'fixture',model:'fixture'},sessionId:id,meta:{cwd:root}});
  const service=Object.create(HarnessService.prototype);
  Object.assign(service,{bindings,runner,agent:async()=>agent});
  native.onTurn=async()=>{
   delete native.onTurn;
   assert.equal((await bindings.read(id)).pending,'dsh:directory-switch:1');
   await service.changeWorkingDirectory(id,{path:target});
   assert.equal(opened.length,1,'切换目录不应中断当前原生轮次');
  };
  const prompt=async text=>{agent.followup(createUserMessage({content:[{type:'text',text}],source:{kind:'user'}}));await agent.whenIdle();};
  await prompt('one');
  assert.equal((await bindings.read(id)).cwd,target,'当前轮完成后仍保持新目录');
  assert.equal((await bindings.read(id)).pending,undefined);
  assert.equal(agent.session.header.cwd,root);
  await prompt('two');
  assert.equal(opened.length,2);
  assert.equal(opened[1].kind,'resume');
  assert.equal(opened[1].cwd,target);
  assert.equal(opened[1].nativeRef.nativeSessionId,'native-fixed');
  assert.deepEqual(agent.session.snapshotEvents().filter(event=>event.type==='turn/end').map(event=>event.data.reason.kind),['completed','completed']);
  await adapter.close();
 } finally {await ctx.fiber.dispose();await rm(root,{recursive:true,force:true});}
});


test('受控工单的系统说明、环境和工具在冷恢复时重建，不进入用户正文', {timeout:10000}, async()=>{
 const root=await mkdtemp(join(tmpdir(),'dsh-managed-context-')),ctx=new Context(),native={turns:0};
 const bindings=new Bindings(join(root,'bindings')),id=SessionId('managed-context');
 try{
  for(const plugin of [Llm,Sessions,Projections,Prompt,Tools,Agents]) await ctx.plugin(plugin);
  await ctx.plugin(Persistence,{root:join(root,'sessions'),compression:'none'});
  const opened=[],adapter=fakeAdapter(opened,native),runner=new DshRunner(ctx,bindings,{codex:adapter});
  let revision=1;
  const mcpServers=[{type:'http',name:'worker',url:'http://127.0.0.1:1234/mcp',headers:[{name:'Authorization',value:'Bearer test-only'}]}];
  runner.managed.set(id,{owner:'superagent',context:async()=>({instructions:`工单说明 ${revision}`,environment:{WORKER_ID:'one'},mcpServers})});
  ctx.on('agent/pre-step',async payload=>{await runner.run(payload,await bindings.read(id));return {kind:'enter',messages:[]};});
  await ctx.plugin(Loop,{agents:[]});
  await bindings.write({version:1,sessionId:id,harness:'codex',cwd:root,locked:true,managedBy:'superagent'});
  const {agent}=await ctx.agents.create({agentOptions:{provider:'fixture',model:'fixture'},sessionId:id,meta:{cwd:root}});
  const prompt=async text=>{agent.followup(createUserMessage({content:[{type:'text',text}],source:{kind:'user'}}));await agent.whenIdle();};
  await prompt('first');
  assert.equal(opened[0].instructions,'工单说明 1');
  assert.deepEqual(opened[0].mcpServers,mcpServers);
  assert.equal(opened[0].environment.WORKER_ID,'one');
  assert.deepEqual(native.inputs[0],[{type:'text',text:'first'}]);
  // A changed context closes the idle native process and resumes its original native session.
  revision=2; await prompt('second');
  assert.equal(opened[1].kind,'resume');
  assert.equal(opened[1].instructions,'工单说明 2');
  assert.deepEqual(opened[1].mcpServers,mcpServers);
  assert.deepEqual(native.inputs[1],[{type:'text',text:'second'}]);
  assert.equal(JSON.stringify(await bindings.read(id)).includes('test-only'),false);
  await adapter.close();
 }finally{await ctx.fiber.dispose();await rm(root,{recursive:true,force:true});}
});

test('原生轮次已结束而拒绝插入时，消息改在下一轮发送，只记录一次，会话不暂停',{timeout:10000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'dsh-steer-refused-')),ctx=new Context();
 const bindings=new Bindings(join(root,'bindings')),id=SessionId('steer-refused');
 try{
  for(const plugin of [Llm,Sessions,Projections,Prompt,Tools]) await ctx.plugin(plugin);
  await ctx.plugin(Agents);
  await ctx.plugin(Persistence,{root:join(root,'sessions'),compression:'none'});
  const commands=[];let finish;
  const adapter={async open(){
   const channel=new HarnessOutputChannel(),emit=event=>channel.emit({kind:'event',event});
   return {ok:true,value:{initialState:{nativeRef:{harnessId:'claude-code',nativeSessionId:'native-steer',formatVersion:1}},initialUsage:null,outputs:channel.outputs,
    // The native turn is already over: nothing was taken, and it says so.
    async steer(){setTimeout(()=>finish(),0);return {ok:false,error:{code:'invalidState',message:'原生轮次已结束，插入未被接收',retryable:false}};},
    async execute(command){
     if(command.type!=='turn.start') return {ok:true,value:{}};
     commands.push(command);const turnId=command.turnId,n=commands.length;
     const ref={harnessId:'claude-code',nativeSessionId:'native-steer',nativeTurnKey:`prompt.${n}`,formatVersion:1};
     emit({type:'turn.started',turnId,nativeTurnRef:ref});
     finish=()=>emit({type:'turn.completed',turnId,nativeTurnRef:ref,outcome:{status:'succeeded'}});
     if(n>1) finish();
     return {ok:true,value:{turnId}};
    },async close(){channel.end();}}};
  }};
  const runner=new DshRunner(ctx,bindings,{'claude-code':adapter});
  ctx.on('agent/pre-step',async payload=>{await runner.run(payload,await bindings.read(id));return {kind:'enter',messages:[]};});
  ctx.on('agent/inbox/inserted',({agent})=>{runner.drainSteering(agent);});
  await ctx.plugin(Loop,{agents:[]});
  await bindings.write({version:1,sessionId:id,harness:'claude-code',cwd:root,locked:true});
  const {agent}=await ctx.agents.create({agentOptions:{provider:'fixture',model:'fixture'},sessionId:id,meta:{cwd:root}});
  agent.followup(createUserMessage({content:[{type:'text',text:'go'}],source:{kind:'user'}}));
  const deadline=Date.now()+5000;
  while(commands.length<1){assert.ok(Date.now()<deadline,'第一轮没有开始');await new Promise(resolve=>setTimeout(resolve,5));}
  agent.steer(createUserMessage({content:[{type:'text',text:'late message'}],source:{kind:'user'}}));
  while(commands.length<2){assert.ok(Date.now()<deadline,'被拒绝的插入没有改在下一轮发送');await new Promise(resolve=>setTimeout(resolve,5));}
  await agent.whenIdle();
  assert.match(JSON.stringify(commands[1].input),/late message/);
  const events=agent.session.snapshotEvents();
  assert.equal(events.filter(e=>e.type==='user/message'&&JSON.stringify(e.data.content).includes('late message')).length,1,'消息只记录一次');
  assert.deepEqual(events.filter(e=>e.type==='turn/end').map(e=>e.data.reason.kind),['completed','completed']);
  assert.equal((await bindings.read(id)).pending,undefined,'会话没有暂停');
  validateStoredEvents(agent.session.header,structuredClone(events));
 }finally{await ctx.fiber.dispose();await rm(root,{recursive:true,force:true});}
});

test('Adapter 返回 unsupported 拒绝插入时，消息延后到下一轮发送且会话不暂停',{timeout:10000},async()=>{
 const root=await mkdtemp(join(tmpdir(),'dsh-steer-unsupported-')),ctx=new Context();
 const bindings=new Bindings(join(root,'bindings')),id=SessionId('steer-unsupported');
 try{
  for(const plugin of [Llm,Sessions,Projections,Prompt,Tools]) await ctx.plugin(plugin);
  await ctx.plugin(Agents);
  await ctx.plugin(Persistence,{root:join(root,'sessions'),compression:'none'});
  const commands=[];let finish;
  const adapter={async open(){
   const channel=new HarnessOutputChannel(),emit=event=>channel.emit({kind:'event',event});
   return {ok:true,value:{initialState:{nativeRef:{harnessId:'pi',nativeSessionId:'native-pi',formatVersion:1}},initialUsage:null,outputs:channel.outputs,
    async steer(){setTimeout(()=>finish(),0);return {ok:false,error:{code:'unsupported',message:'Method not found',retryable:false}};},
    async execute(command){
     if(command.type!=='turn.start') return {ok:true,value:{}};
     commands.push(command);const turnId=command.turnId,n=commands.length;
     const ref={harnessId:'pi',nativeSessionId:'native-pi',nativeTurnKey:`prompt.${n}`,formatVersion:1};
     emit({type:'turn.started',turnId,nativeTurnRef:ref});
     finish=()=>emit({type:'turn.completed',turnId,nativeTurnRef:ref,outcome:{status:'succeeded'}});
     if(n>1) finish();
     return {ok:true,value:{turnId}};
    },async close(){channel.end();}}};
  }};
  const runner=new DshRunner(ctx,bindings,{pi:adapter});
  ctx.on('agent/pre-step',async payload=>{await runner.run(payload,await bindings.read(id));return {kind:'enter',messages:[]};});
  ctx.on('agent/inbox/inserted',({agent})=>{runner.drainSteering(agent);});
  await ctx.plugin(Loop,{agents:[]});
  await bindings.write({version:1,sessionId:id,harness:'pi',cwd:root,locked:true});
  const {agent}=await ctx.agents.create({agentOptions:{provider:'fixture',model:'fixture'},sessionId:id,meta:{cwd:root}});
  agent.followup(createUserMessage({content:[{type:'text',text:'dispatch teammates'}],source:{kind:'user'}}));
  const deadline=Date.now()+5000;
  while(commands.length<1){assert.ok(Date.now()<deadline,'第一轮没有开始');await new Promise(resolve=>setTimeout(resolve,5));}
  agent.steer(createUserMessage({content:[{type:'text',text:'teammate done'}],source:{kind:'user'}}));
  while(commands.length<2){assert.ok(Date.now()<deadline,'未支持的插入没有改在下一轮发送');await new Promise(resolve=>setTimeout(resolve,5));}
  await agent.whenIdle();
  assert.match(JSON.stringify(commands[1].input),/teammate done/);
  assert.equal((await bindings.read(id)).pending,undefined,'会话没有暂停');
 }finally{await ctx.fiber.dispose();await rm(root,{recursive:true,force:true});}
});
