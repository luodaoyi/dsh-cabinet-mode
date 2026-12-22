import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
let client, cursor=0, effects=[];
const hooks=[];
const React={
 createElement:(type,props,...children)=>({type,props:props||{},children}),
 useState(initial){const i=cursor++;hooks[i]??={value:initial};return[hooks[i].value,v=>{hooks[i].value=typeof v==='function'?v(hooks[i].value):v;}];},
 useRef(initial){const i=cursor++;return(hooks[i]??={current:initial});},
 useEffect(fn,deps){const i=cursor++,old=hooks[i];if(!old||deps.some((v,k)=>v!==old.deps[k])){const entry=hooks[i]={deps};effects.push(()=>{old?.cleanup?.();entry.cleanup=fn();});}}
};
let value={members:[{key:'lead',model:'old/kept'}]},revision='1';const listeners=new Set();
const form={getSnapshot:()=>({status:'ready',writable:true,value,revision}),subscribe:fn=>{listeners.add(fn);return()=>listeners.delete(fn);},async mutate(ops,expected){assert.equal(expected,revision);for(const op of ops)value[op.path[0]]=op.value;revision=String(+revision+1);for(const fn of listeners)fn();return true;}};
let response={ok:true,value:{groups:[]}},calls=0;
const remote={session:{modelCatalog:async()=>{calls++;return response;}}};
const source=readFileSync(new URL('../client.js',import.meta.url),'utf8');
vm.runInNewContext(source.replace('return { inject, apply };','return { CabinetMemberSettings, zh, en, setup(form,remote,models) { memberWriter=form; memberRemote=remote; memberModelsRemote=models===undefined?null:models; } };'),{window:{__ModuleLoader__:{load:({factory})=>client=factory(()=>React)}}});
// rc.2 shape: the catalog lives on remote.models.catalog(); the legacy
// session.modelCatalog path stays exercised by the fallback case below.
const modelsRemote={catalog:async()=>{calls++;return response;}};
client.setup(form,remote,modelsRemote);
let locale='en';
const render=()=>{cursor=0;return client.CabinetMemberSettings({t:key=>client[locale][key]??key});};
const settle=async()=>{let tree;for(let i=0;i<4;i++){tree=render();const jobs=effects;effects=[];for(const job of jobs)job();await new Promise(r=>setImmediate(r));}return tree;};
const nodes=tree=>{const all=[];function walk(n){if(!n||typeof n!=='object')return;if(Array.isArray(n)){n.forEach(walk);return;}all.push(n);n.children?.forEach(walk);}walk(tree);return all;};
const pickers=tree=>nodes(tree).filter(n=>n.props.key==='mi');
let tree=render();
// Setup only: the per-member fields now live behind the modal, so this click
// opens the lead member's modal — the state every assertion below assumes.
nodes(tree).find(n=>n.props['data-cabinet-member-edit']==='lead').props.onClick();
tree=render();
assert.ok(nodes(tree).some(n=>n.props['data-cabinet-member-modal']==='lead'),'the edit entry opens the member modal');
assert.ok(pickers(tree).every(n=>n.type==='input'&&n.props.disabled));
assert.equal(nodes(tree).filter(n=>n.props.key==='mh').length,0,'loading is not unavailable');
tree=await settle();assert.equal(pickers(tree).length,1);assert.ok(pickers(tree).every(n=>n.type==='input'&&!n.props.disabled));assert.equal(pickers(tree)[0].props.value,'old/kept');
// The list behind the modal still shows one row per member, built-ins included.
const listRows=nodes(tree).filter(n=>n.props['data-cabinet-member-row']!==undefined);
assert.equal(listRows.length,6,'one list row per member');
assert.equal(listRows[5].props['data-cabinet-member-row'],'tongzheng','the sixth member row is tongzheng');
assert.equal(nodes(tree).filter(n=>n.props.key==='mh').length,1,'completed empty catalog shows fallback hint');
const reopen=()=>{if(!nodes(tree).some(n=>n.props['data-cabinet-member-modal']==='lead')){nodes(tree).find(n=>n.props['data-cabinet-member-edit']==='lead').props.onClick();tree=render();}};
// Modal extras the list does not carry: the effort picker, the read-only
// context window and the custom-member delete entry.
{
  // With a model whose reasoning block publishes efforts the picker appears;
  // with the empty catalog it degrades to the explicit hint row instead.
  assert.ok(nodes(tree).some(n=>n.props['data-cabinet-effort-hint']!==undefined),'the modal degrades the effort picker to a hint when no model is selected');
  const contextRow=nodes(tree).find(n=>n.props['data-cabinet-context-window']!==undefined);
  assert.ok(contextRow,'the modal exposes a context window row');
  assert.ok(!nodes(tree).some(n=>n.props['data-cabinet-member-del']!==undefined),'a built-in member row offers no delete entry');
}
async function refresh(next){response=next;nodes(tree).find(n=>n.props.key==='catalog').props.onClick();tree=await settle();reopen();}
await refresh({ok:true,value:{groups:[],failures:[{id:'offline'}]}});assert.ok(pickers(tree).every(n=>n.type==='input'));assert.equal(pickers(tree)[0].props.value,'old/kept');
await refresh({ok:true,value:{groups:[{id:'local',models:[{id:'model+variant'}]}]}});assert.ok(pickers(tree).every(n=>n.type==='select'));assert.equal(pickers(tree)[0].props.value,'old/kept');assert.ok(nodes(pickers(tree)[0]).some(n=>n.type==='option'&&n.props.value==='old/kept'));
// The effort list is read off the *selected* model: only a model whose
// reasoning block publishes efforts turns the hint row into a real picker, and
// selecting it clears an effort that belonged to the previous model.
await refresh({ok:true,value:{groups:[{id:'old',models:[{id:'kept',reasoning:{efforts:[{id:'high',name:'High'}]}}]}]}});
assert.equal(pickers(tree)[0].props.value,'old/kept','the retained choice still resolves against the fresh catalog');
assert.ok(nodes(tree).some(n=>n.props['data-cabinet-effort-select']==='lead'),'a selected model with a reasoning block exposes the effort picker');
const effortSelect=nodes(tree).find(n=>n.props['data-cabinet-effort-select']==='lead');
assert.ok(nodes(effortSelect).some(n=>n.type==='option'&&n.props.value==='high'),'the picker lists the published efforts');
assert.ok(nodes(effortSelect).some(n=>n.type==='option'&&n.props.value===''),'the picker keeps a follow-model-default row');
pickers(tree)[0].props.onChange({target:{value:'local/model+variant'}});tree=await settle();
const afterSwitch=nodes(tree).find(n=>n.props['data-cabinet-effort-hint']!==undefined);
assert.ok(afterSwitch,'switching to a model without a reasoning block returns the hint row');
await refresh({ok:true,value:{groups:[{id:'local',models:[{id:'model+variant'}]}]}});
assert.ok(nodes(tree).some(n=>n.props['data-cabinet-effort-hint']!==undefined),'a model without a reasoning block keeps the effort hint');
await refresh({ok:false,error:{message:'offline'}});assert.ok(pickers(tree).every(n=>n.type==='input'));// The offline refresh is expected: the picker keeps the last *stored* value,
// which the effort block above moved off `old/kept` onto `local/model+variant`.
assert.equal(pickers(tree)[0].props.value,'local/model+variant');
reopen();pickers(tree)[0].props.onChange({target:{value:'manual/model+id'}});tree=await settle();reopen();await nodes(tree).find(n=>n.props.key==='save').props.onClick();tree=await settle();assert.equal(value.members[0].model,'manual/model+id');
// Two refreshes were added by the effort block above (5 → 7), so the count
// moves with them; the value assertion still pins the stored choice.
await refresh({ok:true,value:{groups:[]}});assert.equal(pickers(tree)[0].props.value,'manual/model+id');assert.equal(calls,7);
reopen();pickers(tree)[0].props.onChange({target:{value:'invalid-route'}});tree=await settle();reopen();await nodes(tree).find(n=>n.props.key==='save').props.onClick();
for(locale of ['en','zh']) {
 tree=await settle();const error=nodes(tree).find(n=>n.props.key==='e');
 assert.equal(error.children[0],client[locale]['member.error.model']);
 assert.notEqual(error.children[0],'member.error.model','display translated copy, not the key');
}
assert.equal(value.members[0].model,'manual/model+id','invalid Save does not overwrite persisted selection');
// UI-level close guard: clicking the modal close entry must discard the draft
// through editor.cancel(), not merely hide the modal. A draft left behind
// would resurface as the picker value when the same member is reopened.
reopen();
pickers(tree)[0].props.onChange({target:{value:'evil/abandoned'}});tree=await settle();
assert.equal(value.members[0].model,'manual/model+id','a picker change stays draft-only before Save');
const modalClose=nodes(tree).find(n=>n.props['data-cabinet-member-modal-close']==='1');
assert.ok(modalClose,'the modal exposes its close entry');
modalClose.props.onClick();tree=await settle();
assert.ok(!nodes(tree).some(n=>n.props['data-cabinet-member-modal']!==undefined),'the close entry hides the modal');
assert.equal(value.members[0].model,'manual/model+id','closing the modal never saves the abandoned edit');
reopen();
assert.equal(pickers(tree)[0].props.value,'manual/model+id','reopening after close shows the stored route, not the abandoned draft');
for(const hook of hooks)hook?.cleanup?.();
console.log('PASS model picker render: loading hint, empty/failure fallback, refresh, retained choices, manual Save and Chinese/English error translation');
