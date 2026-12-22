import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DshRunner } from '../dist/dsh-runner.js';
import { claudeProfile } from '../dist/acp-profiles.js';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { discussionSandbox } from '../scripts/discussion-sandbox.mjs';
import { catalogsOf } from '../dist/acp-adapter.js';
import { Context } from '@deepseek-ai/cordis';
import Agents from '@deepseek-ai/dsh-agent';
import Loop from '@deepseek-ai/dsh-agent-loop';
import Llm, { createUserMessage } from '@deepseek-ai/dsh-llm';
import Sessions from './sessions.mjs';
import Projections from '@deepseek-ai/dsh-session-projection';
import Prompt from '@deepseek-ai/dsh-system-prompt';
import Tools from './tools.mjs';
import { Bindings } from '../dist/bindings.js';
import { HarnessOutputChannel } from '../dist/contracts.js';

test('discussion approvals never ask the user or grant persistent permissions', async () => {
 const commands=[];
 const ctx={effect(){},inject(){},userQuestions:{ask(){throw new Error('unexpected UI');}}};
 const runner=new DshRunner(ctx,{async readDelegated(){return {delegation:{discussion:true}};}},{});
 const session={async execute(command){commands.push(command);return {ok:true,value:{accepted:true}};}};
 const interaction={type:'approval',interactionId:'approval',turnId:'turn',title:'Write / network / exit plan',actions:[
  {id:'always',effect:'allowAlways'},{id:'reject-always',effect:'denyAlways'},{id:'reject',effect:'denyOnce'},
 ]};
 await runner.answer({id:'child'},interaction,new AbortController().signal,session,{});
 assert.equal(commands[0].response.actionId,'reject');
 await assert.rejects(runner.answer({id:'child'},{...interaction,actions:interaction.actions.slice(0,2)},new AbortController().signal,session,{}),/安全拒绝/);
 assert.equal(commands.length,1);
 await runner.answer({id:'child'},{type:'question',interactionId:'question',questions:[]},new AbortController().signal,session,{});
 assert.deepEqual(commands.at(-1).response,{type:'question',answers:{},cancelled:true});
});

test('Claude discussion restricts tools and disables inherited execution hooks on create and resume', () => {
 const profile=claudeProfile({command:process.execPath,environment:{}});
 for(const kind of ['create','resume']) {
  const options=profile.sessionMeta(kind,'host',true).claudeCode.options;
  assert.deepEqual(options.tools,['Read','Glob','Grep','WebSearch','WebFetch']);
  assert.equal(options.allowDangerouslySkipPermissions,false);
  assert.deepEqual(options.settingSources,[]);
  assert.equal(options.settings.disableAllHooks,true);
  assert.equal(options.extraArgs['strict-mcp-config'],'');
 }
 assert.equal(profile.sessionMeta('create').claudeCode,undefined);
});

test('Codex upstream read-only is restored; discussion locks every mode and inherited capability', async () => {
 const source=await readFile('node_modules/@agentclientprotocol/codex-acp/dist/index.js','utf8');
 const patched=discussionSandbox(source);
 const mode=(code,discussion)=>{
  const start=code.indexOf('var AgentMode = class '),end=code.indexOf('  static ReadOnly',start);
  return JSON.parse(runInNewContext(`${code.slice(start,end)} }; JSON.stringify(new AgentMode('read-only','','','','on-request','user',{type:'workspaceWrite'},'workspace-write','custom-profile'));`,{process:{env:{DSH_DISCUSSION_READ_ONLY:discussion?'1':undefined}}}));
 };
 const startMode=source.indexOf('var AgentMode = class '),endMode=source.indexOf('// src/',startMode);
 const upstream=JSON.parse(runInNewContext(`${source.slice(startMode,endMode)}; JSON.stringify(AgentMode.ReadOnly);`));
 assert.equal(upstream.sandboxPolicy.type,'readOnly');
 assert.equal(upstream.sandboxMode,'read-only');
 for(const discussion of [false,true]){
  const modes=JSON.parse(runInNewContext(`
   ${patched.slice(patched.indexOf('// src/AirExtension.ts'),patched.indexOf('// src/ContentChunks.ts'))}
   ${patched.slice(patched.indexOf('// src/AgentMode.ts'),patched.indexOf('// src/CodexAcpClient.ts'))}
   const available=AgentMode.all({permissionProfiles:[{id:'example',allowed:true}]});
   JSON.stringify(AgentMode.ReadOnly.toSessionModeState(true,available));
  `,{process:{env:{DSH_DISCUSSION_READ_ONLY:discussion?'1':undefined}}}));
  const catalog=catalogsOf({modes}).permissionModes;
  assert.equal(catalog.defaultModeId,'read-only');
  assert.equal(catalog.modes.find(mode=>mode.id==='agent-full-access').dangerous,true);
  assert.match(catalog.modes.find(mode=>mode.label==='example').id,/^[A-Za-z0-9._~-]{1,128}$/);
 }
 assert.equal(mode(source,true).sandboxPolicy.type,'workspaceWrite','other upstream modes remain writable');
 assert.equal(mode(source,true).permissionProfileId,'custom-profile');
 assert.equal(mode(patched,true).sandboxPolicy.type,'readOnly');
 assert.equal(mode(patched,true).sandboxMode,'read-only');
 assert.equal(mode(patched,true).permissionProfileId,null);
 assert.equal(mode(patched,false).sandboxPolicy.type,'workspaceWrite');
 assert.equal(mode(patched,false).permissionProfileId,'custom-profile');
 assert.throws(()=>discussionSandbox(patched),/seam changed/);
 const start=patched.indexOf('    if (process.env.DSH_DISCUSSION_READ_ONLY === "1") {',patched.indexOf('  async createSessionConfig'));
 const end=patched.indexOf('    if (mcpServers.length === 0)',start);
 const result=await runInNewContext(`(async function(){${patched.slice(start,end)}}).call({getConfigMcpServerNames:(effective,local)=>new Set([...Object.keys(effective.config.mcp_servers),...Object.keys(local)])})`,{
  process:{env:{DSH_DISCUSSION_READ_ONLY:'1'}},
  effectiveConfig:{config:{mcp_servers:{inherited:{}}}},
  overrides:{mcp_servers:{project:{}}},
  config2:{default_permissions:'writable-profile',features:{apps:true,multi_agent:true}},
  metadata:{additionalDirectories:[],runtimeWorkspaceRoots:['/workspace'],defaultPermissionProfileId:'writable-profile'},
  isJsonObject4:value=>typeof value==='object'&&value!==null&&!Array.isArray(value),
 });
 const config=result.config;
 assert.equal(result.defaultPermissionProfileId,':read-only');
 assert.deepEqual([...result.skippedMcpServers],[]);
 assert.equal('default_permissions' in config,false);
 assert.equal(config.sandbox_mode,'read-only');assert.equal(config.approval_policy,'on-request');
 assert.equal(config.features.apps,false);assert.equal(config.features.multi_agent,false);
 for(const feature of ['hooks','plugins','computer_use','browser_use','browser_use_external','in_app_browser','in_app_local_automation','image_generation','code_mode_host','skill_mcp_dependency_install','workspace_dependencies'])assert.equal(config.features[feature],false,feature);
 assert.equal(config.mcp_servers.inherited.enabled,false);assert.equal(config.mcp_servers.project.enabled,false);
});

test('real discussion turns reject approvals, cancel questions, retain restrictions on resume and stop on unsafe modes', {timeout:10000}, async () => {
 const root=await mkdtemp(join(tmpdir(),'discussion-permissions-'));
 const ctx=new Context(),bindings=new Bindings(join(root,'bindings')),opens=[],commands=[];
 let modeMismatch=false,closed=0;
 const adapter={async open(input){
  opens.push(input);
  const channel=new HarnessOutputChannel();let active;
  const complete=outcome=>channel.emit({kind:'event',event:{type:'turn.completed',turnId:active,outcome}});
  return {ok:true,value:{initialState:{effectivePermissionModeId:modeMismatch?'agent':input.permissionModeId,nativeRef:{harnessId:'codex',nativeSessionId:'native',formatVersion:1}},outputs:channel.outputs,
   async close(){closed++;channel.end();},
   async execute(command){
    commands.push(command);
    if(command.type==='turn.cancel')complete({status:'cancelled'});
    if(command.type==='interaction.respond')complete({status:'succeeded'});
    if(command.type==='turn.start'){
     active=command.turnId;const text=command.input[0].text;
     if(text==='read')complete({status:'succeeded'});
     else if(text==='mode-change')channel.emit({kind:'event',event:{type:'session.state.changed',state:{effectivePermissionModeId:'agent'}}});
     else channel.emit({kind:'interaction',interaction:text==='question'?{type:'question',interactionId:'q',turnId:active,questions:[]}:
      {type:'approval',interactionId:'a',turnId:active,title:'Write or network',actions:[{id:'allow',effect:'allowAlways'},...(text==='unsafe'?[]:[{id:'deny',effect:'denyOnce'}])]}});
    }
    return {ok:true,value:{accepted:true}};
   },
  }};
 }};
 try {
  for(const plugin of [Llm,Sessions,Projections,Prompt,Tools,Agents])await ctx.plugin(plugin);
  ctx.provide('userQuestions',{ask(){throw new Error('unexpected UI');}});
  const runner=new DshRunner(ctx,bindings,{codex:adapter});
  ctx.on('agent/pre-step',async payload=>{await runner.run(payload,await bindings.read(payload.agent.id));return {kind:'enter',messages:[]};});
  await ctx.plugin(Loop,{agents:[]});
  const {agent}=await ctx.agents.create({agentOptions:{provider:'fixture',model:'fixture'},sessionId:'discussion',meta:{cwd:root}});
  await bindings.write({version:1,sessionId:agent.id,harness:'codex',cwd:root,locked:true,permission:'agent',configs:{mode:'agent'},delegation:{parentSessionId:'parent',requestHash:'hash',discussion:true}});
  const prompt=async text=>{agent.followup(createUserMessage({content:[{type:'text',text}],source:{kind:'user'}}));await agent.whenIdle();return agent.session.snapshotEvents().filter(e=>e.type==='turn/end').at(-1).data.reason;};
  for(const text of ['read','approval','question'])assert.equal((await prompt(text)).kind,'completed');
  assert.equal(opens[0].permissionModeId,'read-only');assert.equal(opens[0].discussion,true);assert.equal(opens[0].configValues,undefined);
  assert.equal(commands.find(c=>c.type==='interaction.respond').response.actionId,'deny');
  await runner.live.get(agent.id).session.close();runner.live.delete(agent.id);
  assert.equal((await prompt('read')).kind,'completed');assert.equal(opens.at(-1).kind,'resume');assert.equal(opens.at(-1).permissionModeId,'read-only');
  const unsafe=await prompt('unsafe');assert.notEqual(unsafe.kind,'completed');assert.match(JSON.stringify(unsafe),/安全拒绝/);assert.equal(runner.live.size,0);
  assert.notEqual((await prompt('mode-change')).kind,'completed');assert.equal(runner.live.size,0);
  const binding=await bindings.read(agent.id);delete binding.pending;await bindings.write(binding);
  modeMismatch=true;const before=commands.length;
  assert.notEqual((await prompt('read')).kind,'completed');assert.equal(commands.length,before,'mode mismatch must fail before submitting input');assert.ok(closed>=3);
 } finally {await ctx.fiber.dispose();await rm(root,{recursive:true,force:true});}
});
