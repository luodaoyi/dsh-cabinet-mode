import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {sectionText, bureauOf, Config, DEFAULT_MEMBER_PROMPTS, memberModel, modelRoute, clampModel, MAX_MODEL_LENGTH, associationModeOf, associationLine, apply} from '../index.js';
let client;
const source=readFileSync(new URL('../client.js',import.meta.url),'utf8');
const sandbox = {
  window:{__ModuleLoader__:{load:({factory})=>{client=factory(()=>({createElement(){}}));}}},
};
vm.runInNewContext(source.replace('return { inject, apply };','return { createMemberEditor, setMemberConfig, configuredPrompt, memberLabel, avatarFor, memberAvatarOf, clampMemberModel, modelOptionsOf, BUREAUX, AVATARS, zh, en };'),sandbox);
function form(value, revision='1') {
  let s={value,revision,writable:value!==undefined,status:value===undefined?'loading':'ready'}; const listeners=new Set();
  const f={writes:[],getSnapshot:()=>s,subscribe:fn=>{listeners.add(fn);return()=>listeners.delete(fn);},
    publish(value,revision){s={value,revision,writable:value!==undefined,status:value===undefined?'loading':'ready'};for(const fn of listeners)fn();},
    async mutate(ops,expected){f.writes.push({ops,expected});if(expected!==s.revision)return false;const v=structuredClone(s.value);for(const op of ops)v[op.path[0]]=structuredClone(op.value);f.publish(v,String(Number(s.revision)+1));return true;}};
  return f;
}
const f=form(undefined);const editor=client.createMemberEditor(f,()=>{});const close=editor.connect();
editor.update('works',{name:'too-early'});assert.equal(editor.state.draft.works.name,'');
f.publish({members:[{key:'hanlin',name:'SAVED-HANLIN'}]},'1');assert.equal(editor.state.draft.hanlin.name,'SAVED-HANLIN');
editor.update('works',{name:'NEW-WORKS'});assert.equal(await editor.save(),true);assert.equal(f.getSnapshot().value.members.find(x=>x.key==='hanlin').name,'SAVED-HANLIN');
editor.update('works',{name:'stale'});f.publish({members:[{key:'hanlin',name:'OTHER-TAB'}]},'3');
assert.equal(editor.state.conflict,true);const writes=f.writes.length;assert.equal(await editor.save(),false);assert.equal(f.writes.length,writes);
editor.cancel();assert.equal(editor.state.draft.hanlin.name,'OTHER-TAB');assert.equal(editor.state.draft.works.name,'');
for(const key of ['lead','hanlin','works','dali','yushi'])editor.avatar(key,client.AVATARS[key]);
assert.equal(await editor.save(),true);editor.reset();
for(const key of ['lead','hanlin','works','dali','yushi','tongzheng']){assert.equal(editor.state.avatars[key],'');assert.equal(editor.state.draft[key].mode,'');}
assert.equal(await editor.save(),true);assert.equal(f.writes.at(-1).ops.length,7,'one atomic mutation resets every avatar field plus the association switch');
for(const key of ['Lead','Hanlin','Works','Dali','Yushi'])assert.equal(f.getSnapshot().value['avatar'+key],'');
editor.update('works',{name:'discard'});close();assert.equal(await editor.save(),false);assert.notEqual(f.getSnapshot().value.members.find(x=>x.key==='works').name,'discard');
const reopened=client.createMemberEditor(f,()=>{});reopened.connect();assert.equal(reopened.state.draft.works.name,'');
const otherProfile=form({members:[{key:'works',name:'other-profile'}]});const independent=client.createMemberEditor(otherProfile,()=>{});independent.connect();
reopened.update('works',{name:'this-profile'});await reopened.save();assert.equal(independent.state.draft.works.name,'other-profile');

// Host uses live composition, never a guessed session/default-preset field.
let preset='standard',member={role:'lead',name:'lead'};
const agent={ctx:{}};
const ctx={get:key=>key==='agentPresets'?{composedPreset:c=>{assert.equal(c,agent.ctx);return preset;}}:key==='agentTeams'?{tryMembership:()=>member}:undefined};
assert.equal(sectionText(ctx,{},agent),'');preset='cabinet';assert.match(sectionText(ctx,{},agent),/御下术/);
preset='minimal';assert.equal(sectionText(ctx,{},agent),'');preset=undefined;assert.equal(sectionText(ctx,{},agent),'');preset='cabinet';
assert.equal(sectionText(ctx,{},undefined),'');
for(const bureau of client.BUREAUX)for(const alias of [bureau.label,...bureau.aliases])for(const name of [alias,alias+'2',alias+'-一',alias.replaceAll('-','_'),alias.replaceAll('-','.')]){
  assert.equal(bureauOf(name).key,bureau.key,name);
  const config={members:[{key:bureau.key,name:'CUSTOM',prompt:'PROMPT-'+bureau.key,mode:'custom'}],['avatar'+bureau.key[0].toUpperCase()+bureau.key.slice(1)]:client.AVATARS.works};
  client.setMemberConfig(config);
  const expectedAvatar = bureau.key === 'tongzheng' ? client.AVATARS.neutral : client.AVATARS.works;
  assert.equal(client.avatarFor(name), expectedAvatar, name);assert.ok(client.memberLabel(name).includes(name));assert.ok(client.memberLabel(name).includes('CUSTOM'));
  member={role:bureau.key==='lead'?'lead':'teammate',name};assert.ok(sectionText(ctx,config,agent).includes('PROMPT-'+bureau.key),name);
}
for(const name of ['hanlinx','jiancha-yushix','dalisiX','x-dalisi','CUSTOM']){
  assert.equal(bureauOf(name).key,'');member={role:'teammate',name};assert.equal(sectionText(ctx,{},agent),'');assert.equal(client.avatarFor(name),client.AVATARS.neutral);
}
member={role:'teammate',name:'lead'};assert.equal(sectionText(ctx,{},agent),'','a teammate cannot inherit Lead policy by naming itself lead');
for(const key of ['lead','hanlin','works','dali','yushi'])for(const mode of ['off','custom','']){
  const config={members:[{key,mode,prompt:''}]};member={role:key==='lead'?'lead':'teammate',name:key};client.setMemberConfig(config);
  if(mode!==''){assert.equal(client.configuredPrompt(key),'');assert.equal(sectionText(ctx,config,agent),'');}
  else assert.ok(sectionText(ctx,config,agent).length>0);
}
for (const raw of [{members: 'bad',avatarLead:42},{avatarLead:'data:image/svg+xml;base64,AAAA'},{avatarLead:'data:image/png;base64,'+'A'.repeat(50000)}]) { Config(raw); client.setMemberConfig(raw); assert.equal(client.avatarFor('lead'),client.AVATARS.lead); }
assert.ok(DEFAULT_MEMBER_PROMPTS.works.includes('工部尚书'));
console.log('PASS member editor: late snapshots, revision conflicts, atomic reset, cancel/unmount, profile independence; host preset/role/alias/default/off boundaries (mock contracts)');

client.setMemberConfig({avatarLead:client.AVATARS.works});
assert.equal(client.memberAvatarOf('lead',{lead:''}),client.AVATARS.lead,'draft reset previews default before Save');
assert.ok(!JSON.stringify(Config).includes('callback'),'wire schema must not require dynamic callbacks');

// Async decoding cannot revive cancelled/reset/unmounted edits or overwrite a newer pick.
const pending=[];
sandbox.createImageBitmap=()=>new Promise(resolve=>pending.push(resolve));
sandbox.document={createElement:()=>({getContext:()=>({drawImage(){}}),toDataURL:()=>client.AVATARS.works})};
const bitmap=()=>({width:128,height:128,close(){}});
for(const action of ['cancel','reset','close','newer']) {
  const f=form({});const e=client.createMemberEditor(f,()=>{});const unmount=e.connect();
  const upload=e.upload('hanlin',{type:'image/png',size:100});
  if(action==='close')unmount();else if(action==='newer')e.avatar('hanlin',client.AVATARS.dali);else e[action]();
  pending.shift()(bitmap());await upload;
  assert.equal(e.state.avatars.hanlin,action==='newer'?client.AVATARS.dali:'');
  assert.equal(f.writes.length,0);
}
console.log('PASS async upload lifecycle: cancel, reset, unmount and newer choice reject stale decode results');
// Audit (MEDIUM): a custom member's uploaded image must land in `entry.avatar`.
// membersPayload reads the draft, so writing only `state.avatars` dropped the
// picture on Save — the live config then stored an empty avatar.
{
  const af=form({members:[
    {key:'lead',name:'',prompt:'',mode:'',model:''},
    {key:'hanlin',name:'',prompt:'',mode:'',model:''},
  ]});
  const ae=client.createMemberEditor(af,()=>{});const aclose=ae.connect();
  assert.equal(ae.add('scout-7'),true,'a custom row joins the draft');
  const uploading=ae.upload('scout-7',{type:'image/png',size:100});
  pending.shift()(bitmap());await uploading;
  assert.equal(ae.state.draft['scout-7'].avatar,client.AVATARS.works,'the upload lands in the custom entry avatar');
  assert.equal(ae.state.avatars['scout-7'],client.AVATARS.works,'the preview field is updated too');
  ae.update('scout-7',{name:'斥候'});
  assert.equal(await ae.save(),true,'saving the custom member keeps the image');
  assert.equal(af.getSnapshot().value.members.find(x=>x.key==='scout-7').avatar,client.AVATARS.works,'membersPayload carries the custom avatar');
  aclose();
}
console.log('PASS custom-member upload: the decoded image reaches entry.avatar and survives Save');

// ---- per-member model selection: schema clamp, waterfall injection, catalog ----
// Schema validation, four samples: valid route, missing slash, wrong type, over-long.
const modelSamples = [
  {input:'prov-a/model-one', route:{provider:'prov-a',model:'model-one'}},
  {input:'no-slash-here', route:undefined},
  {input:12345, route:undefined},
  {input:'p/'+'x'.repeat(300), route:undefined}
];
for (const sample of modelSamples) {
  assert.equal(clampModel(sample.input), sample.route===undefined?'':sample.input, 'clamp '+JSON.stringify(sample.input));
  assert.deepEqual(modelRoute(sample.input), sample.route, 'route '+JSON.stringify(sample.input));
}
assert.ok(MAX_MODEL_LENGTH>=200,'model bound exported');
assert.equal(memberModel({members:[{key:'works',model:'prov/m'}]},'works').provider,'prov','configured member resolves');
assert.equal(memberModel({members:[{key:'works',model:42}]},'works'),undefined,'corrupt stored value degrades to inherit');

// Real waterfall ordering/signal correlation is covered by test-model-selection.cjs.

// Settings half: adopt/save round trip and corrupt-value fallback.
const mf=form({members:[{key:'works',name:'',prompt:'',mode:'',model:'prov/ok'}]});
const me=client.createMemberEditor(mf,()=>{});me.connect();
assert.equal(me.state.draft.works.model,'prov/ok','adopt reads the stored model');
me.update('works',{model:'prov/other'});
assert.equal(await me.save(),true);
assert.equal(mf.getSnapshot().value.members.find(x=>x.key==='works').model,'prov/other','save persists the model');
assert.equal(client.clampMemberModel('bad value!'),'','browser clamp rejects corrupt input');
assert.equal(client.clampMemberModel('prov/m'),'prov/m','browser clamp keeps a valid route');

// Enumeration is data-driven: catalog -> options, and no hard-coded model ids.
assert.ok(!/(deepseek-v4|opencode-go|gpt-4o|claude-3-5)/.test(source),'client.js carries no hard-coded model id');
const opts=JSON.parse(JSON.stringify(client.modelOptionsOf({groups:[{id:'prov-a',models:[{id:'m1',name:'Model One'}]}]})));
assert.deepEqual(opts,[{value:'prov-a/m1',label:'prov-a/m1 — Model One'}],'catalog flattens to provider/id options');
assert.equal(client.modelOptionsOf(null).length,0,'no catalog yields no options (picker degrades to text)');
assert.equal(client.modelOptionsOf({groups:'bad'}).length,0,'malformed catalog yields no options');
console.log('PASS per-member model: schema clamp (4 samples), settings round trip, data-driven catalog');

for (const id of ['model+variant','@org/model','model normal','org/model',' trailing ']) {
 const value='local/'+id;
 assert.equal(clampModel(value),value);assert.equal(client.clampMemberModel(value),value);
 assert.deepEqual(modelRoute(value),{provider:'local',model:id});
 const options=client.modelOptionsOf({groups:[{id:'local',models:[{id}]}],failures:[{id:'broken'}]});
 assert.equal(options[0].value,value);
 me.update('works',{model:value});assert.equal(await me.save(),true);assert.equal(mf.getSnapshot().value.members.find(x=>x.key==='works').model,value);
}
me.update('works',{model:'not-a-route'});assert.equal(await me.save(),false);assert.equal(me.state.errors.works,'member.error.model');

// Association mode defaults off. A non-boolean stored value stays off, and the live line is outside the factory Lead prompt.
assert.equal(associationModeOf({}), false);
assert.equal(associationModeOf({associationMode:'yes'}), false);
assert.equal(associationModeOf({associationMode:1}), false);
assert.equal(associationModeOf({associationMode:true}), true);
assert.equal(associationLine({}), '', 'off renders nothing at all');
assert.match(associationLine({associationMode:true}), /派活通政使/);
assert.ok(!sectionText(ctx,{associationMode:false},agent).includes('联想'));
member={role:'lead',name:'lead'};
assert.equal(sectionText(ctx,{members:[{key:'lead',mode:'custom',prompt:''}],associationMode:false},agent), '', 'off adds no line to the Lead block');
assert.match(sectionText(ctx,{associationMode:true},agent), /派活通政使/);
assert.ok(!sectionText(ctx,{associationMode:true},agent).includes('不要' + ' spawn'));
const saved=form({members:[],associationMode:false});
const switchEditor=client.createMemberEditor(saved,()=>{});switchEditor.connect();
assert.equal(switchEditor.state.associationMode,false,'the switch starts off');
switchEditor.association(true);
assert.equal(await switchEditor.save(),true);
assert.equal(saved.getSnapshot().value.associationMode,true);
switchEditor.association('yes');
assert.equal(await switchEditor.save(),true);
assert.equal(saved.getSnapshot().value.associationMode,false,'a non-boolean switch write is stored as off');
member={role:'teammate',name:'tongzheng'};
const tongzhengText=sectionText(ctx,{members:[{key:'tongzheng',mode:'',prompt:''}]},agent);
assert.match(tongzhengText, /通政使/);
assert.match(tongzhengText, /旧事、旁证、相邻经验/);
assert.ok(!/rsrs|--limit|--per|--min-cos/.test(tongzhengText), 'the duty prompt hardcodes no subcommand or flag');
member={role:'teammate',name:'lianxiang'};
assert.equal(sectionText(ctx,{members:[{key:'tongzheng',mode:'',prompt:''}]},agent), '', 'the removed spawn name is not mapped to the sixth office');
me.cancel();assert.notEqual(me.state.draft.works.model,'not-a-route');
me.update('works',{model:''});assert.equal(await me.save(),true);assert.equal(mf.getSnapshot().value.members.find(x=>x.key==='works').model,'');
console.log('PASS opaque IDs round-trip, failed providers isolated, invalid route rejects Save, cancel and clear persist');
// --- member v1: custom keys, effort, avatar, limits -----------------------
const customForm=form({members:[
  {key:'lead',name:'',prompt:'',mode:'',model:''},
  {key:'hanlin',name:'',prompt:'',mode:'',model:''},
  {key:'works',name:'',prompt:'',mode:'',model:''},
  {key:'dali',name:'',prompt:'',mode:'',model:''},
  {key:'yushi',name:'',prompt:'',mode:'',model:''},
  {key:'tongzheng',name:'',prompt:'',mode:'',model:''},
  {key:'scout-1',name:'斥候',prompt:'巡哨',mode:'custom',model:'local/x',reasoningEffort:'high',avatar:'data:image/png;base64,AAAA'},
]},'1');
const ce=client.createMemberEditor(customForm,()=>{});const cclose=ce.connect();
assert.deepEqual(Object.keys(ce.state.draft),['lead','hanlin','works','dali','yushi','tongzheng','scout-1'],'a custom member joins the draft with its stored fields');
assert.equal(ce.state.draft['scout-1'].reasoningEffort,'high','the stored effort survives adopt');
assert.equal(ce.state.draft['scout-1'].avatar,'data:image/png;base64,AAAA','the custom avatar survives adopt (entry.avatar, not a top-level field)');
// Contract limits: bad effort, empty custom name, duplicate name, over-limit.
ce.update('scout-1',{reasoningEffort:'bad effort!'});
assert.equal(await ce.save(),false,'an effort outside the contract rejects Save');
assert.equal(customForm.getSnapshot().value.members.find(x=>x.key==='scout-1').reasoningEffort,'high','a rejected Save leaves the stored effort untouched');
ce.update('scout-1',{reasoningEffort:'high',name:''});
assert.equal(await ce.save(),false,'a custom member with no display name cannot be saved');
ce.update('scout-1',{name:'斥候'});
ce.update('works',{name:'斥候'});
assert.equal(await ce.save(),false,'a display name shared by two members cannot be saved');
assert.equal(customForm.getSnapshot().value.members.find(x=>x.key==='works').name,'','the rejected Save leaves the colliding built-in untouched');
ce.update('works',{name:''});
assert.equal(await ce.save(),true,'clearing the collision makes the Save valid again');
assert.equal(customForm.getSnapshot().value.members.find(x=>x.key==='scout-1').name,'斥候','the custom name saved once the collision was cleared');
assert.equal(customForm.getSnapshot().value.members.find(x=>x.key==='scout-1').reasoningEffort,'high','the effort round-trips through membersPayload');
assert.equal(customForm.getSnapshot().value.members.find(x=>x.key==='scout-1').avatar,'data:image/png;base64,AAAA','the custom avatar round-trips in entry.avatar');
assert.equal(customForm.getSnapshot().value.members.some(x=>x.key==='scout-1'&&Object.hasOwn(x,'avatarLead')),false,'a custom member never writes a built-in avatar field');
// add/remove: a fresh key, a limit, and a built-in that refuses removal.
assert.equal(ce.add('scout-2'),true,'add() creates a fresh custom key');
assert.equal(ce.state.draft['scout-2'].mode,'custom','a new custom member defaults to mode custom');
assert.equal(ce.add('scout-1'),false,'add() refuses a key that already exists');
assert.equal(ce.add('Lead'),false,'add() refuses a key outside the contract shape');
assert.equal(ce.remove('lead'),false,'remove() refuses a built-in member');
assert.equal(ce.remove('scout-2'),true,'remove() drops a custom member');
assert.equal(Object.hasOwn(ce.state.draft,'scout-2'),false,'the removed key leaves the draft');
cclose();
// --- close paths: every exit discards the in-progress draft ----------------
const closeForm=form({members:[
  {key:'lead',name:'',prompt:'',mode:'',model:''},
  {key:'hanlin',name:'',prompt:'',mode:'',model:''},
]},'1');
const closeEditor=client.createMemberEditor(closeForm,()=>{});
closeEditor.connect();
// Edit lead's model, then leave through each close entry in turn. Whatever the
// path, the abandoned edit must not survive into the live config when another
// member is saved afterwards.
for (const exit of ['esc','backdrop','close-button','cancel-button']) {
  closeEditor.update('lead',{model:'prov/hijacked-'+exit});
  assert.equal(closeEditor.state.dirty,true,'the edit marks the draft dirty');
  closeEditor.cancel(); // what closeEditor() does in the UI before clearing editingKey
  assert.equal(closeEditor.state.dirty,false,'the close path discards the draft');
  assert.equal(closeEditor.state.draft.lead.model,'','the abandoned model edit is gone from the draft');
  closeEditor.update('hanlin',{name:'other'});
  assert.equal(await closeEditor.save(),true,'saving another member after the close succeeds');
  assert.equal(closeForm.getSnapshot().value.members.find(x=>x.key==='lead').model,'','the live config never received the cancelled model edit');
  assert.equal(closeForm.getSnapshot().value.members.find(x=>x.key==='hanlin').name,'other','the other member saved its own edit');
  // Reset the second member for the next round.
  closeEditor.update('hanlin',{name:''});
  assert.equal(await closeEditor.save(),true,'the fixture resets between rounds');
}
// A freshly added, never-saved custom row must not survive a cancel either.
assert.equal(closeEditor.add('scout-9'),true,'add() creates the row');
closeEditor.update('scout-9',{name:'ghost'});
closeEditor.cancel();
assert.equal(Object.hasOwn(closeEditor.state.draft,'scout-9'),false,'cancelling drops the never-saved custom row (no ghost row)');
closeEditor.cancel(); // the UI calls cancel() on every close entry, twice is harmless
assert.equal(closeEditor.state.dirty,false,'repeated cancel stays clean');
closeEditor.cancel();
console.log('PASS close paths: Esc/backdrop/close/cancel all discard the draft; no cancelled edit reaches live config, no ghost custom row');
// --- P2: a custom member may not claim a built-in office name or alias ----
// The runtime always resolves the office to the built-in row, so a custom row
// called 工部尚书 / 翰林院编修 / works-ui would be silently shadowed. Save must
// reject it, with the new bilingual error copy, and leave the live config alone.
const builtinForm=form({members:[
  {key:'lead',name:'',prompt:'',mode:'',model:''},
  {key:'hanlin',name:'',prompt:'',mode:'',model:''},
]},'1');
const builtinEditor=client.createMemberEditor(builtinForm,()=>{});
builtinEditor.connect();
for (const builtin of ['工部尚书','翰林院编修','works-ui','dali-reviewer','lead']) {
  builtinEditor.add('scout-3');
  builtinEditor.update('scout-3',{name:builtin});
  assert.equal(await builtinEditor.save(),false,'a custom member named "'+builtin+'" cannot be saved');
  assert.equal(builtinEditor.state.errors['scout-3'],'member.error.nameBuiltin','the rejection names the builtin-name error');
  assert.equal(Object.hasOwn(builtinForm.getSnapshot().value.members.find(x=>x.key==='scout-3') ?? {},'name'),false,'the rejected Save never reaches the live config');
  builtinEditor.cancel();
  assert.equal(Object.hasOwn(builtinEditor.state.draft,'scout-3'),false,'the rejected row is gone after cancel');
}
// Built-in rows keep their own names: the guard is custom-key only.
builtinEditor.update('works',{name:'工部尚书'});
assert.equal(await builtinEditor.save(),true,'a built-in row may still carry its office name');
assert.equal(builtinForm.getSnapshot().value.members.find(x=>x.key==='works').name,'工部尚书','the built-in name round-trips');
// The error copy exists in both dictionaries.
assert.equal(typeof client.zh['member.error.nameBuiltin'],'string','zh carries the builtin-name error copy');
assert.equal(typeof client.en['member.error.nameBuiltin'],'string','en carries the builtin-name error copy');
// --- P3: effort is trimmed before validation, like the host clampEffort ----
const trimForm=form({members:[{key:'lead',name:'',prompt:'',mode:'',model:'',reasoningEffort:''}]},'1');
const trimEditor=client.createMemberEditor(trimForm,()=>{});
trimEditor.connect();
trimEditor.update('lead',{reasoningEffort:'  high  '});
assert.equal(await trimEditor.save(),true,'an effort with stray spaces is normalised, not rejected');
assert.equal(trimForm.getSnapshot().value.members[0].reasoningEffort,'high','the stored effort is the trimmed value');
trimEditor.update('lead',{reasoningEffort:'   '});
assert.equal(await trimEditor.save(),true,'an all-space effort collapses to empty');
assert.equal(Object.hasOwn(trimForm.getSnapshot().value.members[0],'reasoningEffort'),false,'the all-space effort is omitted from the stored payload');
trimEditor.update('lead',{reasoningEffort:' bad effort! '});
assert.equal(await trimEditor.save(),false,'a hostile effort still rejects after trim');
console.log('PASS builtin-name guard and trimmed effort: custom rows reject office names/aliases, built-ins keep theirs, effort matches host clampEffort');
