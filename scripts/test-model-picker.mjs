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
// A document stub so the modal's Esc listener can bind and be driven here;
// the keydown handlers are the only registration this stub records.
const keyHandlers=new Set();
const documentStub={addEventListener:(name,fn)=>{if(name==='keydown')keyHandlers.add(fn);},removeEventListener:(name,fn)=>{keyHandlers.delete(fn);},querySelectorAll:()=>[],querySelector:()=>null};
vm.runInNewContext(source.replace('return { inject, apply };','return { CabinetMemberSettings, zh, en, setup(form,remote,models) { memberWriter=form; memberRemote=remote; memberModelsRemote=models===undefined?null:models; } };'),{window:{__ModuleLoader__:{load:({factory})=>client=factory(()=>React)}},document:documentStub});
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
  // The picker is always mounted, even with no published efforts: a stored
  // effort must stay visible and clearable (audit: residual effort).
  const idleEffort=nodes(tree).find(n=>n.props['data-cabinet-effort-select']!==undefined);
  assert.ok(idleEffort,'the modal always exposes the effort picker, published efforts or not');
  assert.deepEqual(nodes(idleEffort).filter(n=>n.type==='option').map(n=>n.props.value),[''],'no published efforts means only the follow-model-default row');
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
const afterSwitch=nodes(tree).find(n=>n.props['data-cabinet-effort-select']==='lead');
assert.ok(afterSwitch,'switching to a model without a reasoning block keeps the effort picker mounted');
assert.deepEqual(nodes(afterSwitch).filter(n=>n.type==='option').map(n=>n.props.value),[''],'the previous model\'s efforts leave the picker, leaving only the default row');
await refresh({ok:true,value:{groups:[{id:'local',models:[{id:'model+variant'}]}]}});
assert.ok(nodes(tree).some(n=>n.props['data-cabinet-effort-select']==='lead'),'a model without a reasoning block still exposes the clearable effort picker');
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
// Source needle: deleting the open-modal guard turns this red (the behavioural
// assertions below cannot observe cancel() on an already-closed modal).
assert.match(source,/editingRef\.current !== ''/,'the Esc handler only acts while a member modal is open');
// Audit (LOW, c): Esc must act only while a modal is open — the listener is
// bound once and reads the live key through a ref.
reopen();
for(const fn of [...keyHandlers])fn({key:'Escape'});tree=await settle();
assert.ok(!nodes(tree).some(n=>n.props['data-cabinet-member-modal']!==undefined),'Esc with no modal open changes nothing');
assert.ok(keyHandlers.size>0,'the keydown listener survives a no-op Esc (still bound, still one)');
// Audit (d): the other three close entries, driven through the real component.
const storedModel=()=>value.members[0].model;
const openAndDirty=async()=>{reopen();pickers(tree)[0].props.onChange({target:{value:'evil/abandoned-'+(openAndDirty.n=(openAndDirty.n||0)+1)}});tree=await settle();};
await openAndDirty();
const backdrop=nodes(tree).find(n=>n.props['data-cabinet-member-modal']!==undefined);
assert.ok(backdrop,'the modal renders a backdrop');
backdrop.props.onClick({target:backdrop,currentTarget:backdrop});tree=await settle();
assert.ok(!nodes(tree).some(n=>n.props['data-cabinet-member-modal']!==undefined),'the backdrop click closes the modal');
reopen();assert.equal(pickers(tree)[0].props.value,storedModel(),'the backdrop close discards the draft');
await openAndDirty();
nodes(tree).find(n=>n.type==='button'&&n.props.key==='cancel').props.onClick();tree=await settle();
assert.ok(!nodes(tree).some(n=>n.props['data-cabinet-member-modal']!==undefined),'the cancel button closes the modal');
reopen();assert.equal(pickers(tree)[0].props.value,storedModel(),'the cancel button discards the draft');
await openAndDirty();
assert.ok(keyHandlers.size>0,'Esc is bound while the modal is open');
for(const fn of [...keyHandlers])fn({key:'Escape'});tree=await settle();
assert.ok(!nodes(tree).some(n=>n.props['data-cabinet-member-modal']!==undefined),'Esc closes the open modal');
reopen();assert.equal(pickers(tree)[0].props.value,storedModel(),'Esc discards the draft');
// Audit (b): a stored effort with a catalog that publishes none stays visible
// and clearable, and clearing it makes Save omit reasoningEffort entirely.
await form.mutate([{op:'set',path:['members'],value:[{key:'lead',model:'manual/model+id',reasoningEffort:'high'}]}],revision);
tree=await settle();
const residualSelect=nodes(tree).find(n=>n.props['data-cabinet-effort-select']==='lead');
assert.ok(residualSelect,'the effort picker is mounted while the catalog publishes no efforts');
assert.equal(residualSelect.props.value,'high','the residual effort is displayed, not silently dropped');
assert.ok(nodes(residualSelect).some(n=>n.type==='option'&&n.props.value==='high'),'the residual value is an option the user can leave or clear');
residualSelect.props.onChange({target:{value:''}});tree=await settle();
await nodes(tree).find(n=>n.type==='button'&&n.props.key==='save').props.onClick();tree=await settle();
assert.equal(value.members[0].reasoningEffort,undefined,'clearing the residual effort makes Save omit reasoningEffort');
assert.equal(value.members[0].model,'manual/model+id','the model survives the effort-only Save');
// Audit (1): the list page needs its own save/cancel — the association switch
// and row removal edit the draft outside the modal, whose Save button is
// unreachable from here.
const assocSwitch=nodes(tree).find(n=>n.props['data-cabinet-association-switch']==='1');
assert.ok(assocSwitch,'the association switch lives on the list page');
assert.ok(!nodes(tree).some(n=>n.props['data-cabinet-list-bar']!==undefined),'no save bar while the list draft is clean');
assocSwitch.props.onChange({target:{checked:true}});tree=await settle();
let listBar=nodes(tree).find(n=>n.props['data-cabinet-list-bar']!==undefined);
assert.ok(listBar,'a dirty list draft shows the save bar');
assert.ok(nodes(listBar).find(n=>n.props['data-cabinet-list-save']==='1'),'the bar carries a save entry');
assert.ok(nodes(listBar).find(n=>n.props['data-cabinet-list-cancel']==='1'),'the bar carries a cancel entry');
nodes(listBar).find(n=>n.props['data-cabinet-list-cancel']==='1').props.onClick();tree=await settle();
assert.ok(!nodes(tree).some(n=>n.props['data-cabinet-list-bar']!==undefined),'list cancel discards the draft and hides the bar');
assert.notEqual(value.associationMode,true,'list cancel never persists the switch');
assocSwitch.props.onChange({target:{checked:true}});tree=await settle();
nodes(tree).find(n=>n.props['data-cabinet-list-save']==='1').props.onClick();tree=await settle();
assert.equal(value.associationMode,true,'list save persists the association switch');
assert.ok(!nodes(tree).some(n=>n.props['data-cabinet-list-bar']!==undefined),'the bar disappears once the draft is clean');
// Audit (2): typing a new provider/id by hand clears the stale effort, the
// same rule the catalog select already applies.
await form.mutate([{op:'set',path:['members'],value:[{key:'lead',model:'manual/model+id',reasoningEffort:'high'}]}],revision);
tree=await settle();
const effortNow=()=>nodes(tree).find(n=>n.props['data-cabinet-effort-select']==='lead');
assert.equal(effortNow().props.value,'high','the stored effort is visible before the hand-typed change');
pickers(tree)[0].props.onChange({target:{value:'manual/renamed'}});tree=await settle();
assert.equal(effortNow().props.value,'','a hand-typed provider/id clears the stale effort');
// Audit (3): resetting a custom row from its own modal must close it — the row
// leaves the draft, and the modal would render a fallback stub for nothing.
nodes(tree).find(n=>n.props['data-cabinet-member-add']==='1').props.onClick();tree=await settle();
assert.ok(nodes(tree).some(n=>n.props['data-cabinet-member-modal']==='custom1'),'adding a custom row opens its modal');
nodes(tree).find(n=>n.props['data-cabinet-member-reset']==='1').props.onClick();tree=await settle();
assert.ok(!nodes(tree).some(n=>n.props['data-cabinet-member-modal']!==undefined),'resetting the custom row closes its modal');
assert.ok(!nodes(tree).some(n=>n.props['data-cabinet-member-row']==='custom1'),'no ghost custom row remains in the list');
// Resetting a built-in keeps its modal open (the row still exists).
nodes(tree).find(n=>n.props['data-cabinet-member-edit']==='lead').props.onClick();tree=await settle();
nodes(tree).find(n=>n.props['data-cabinet-member-reset']==='1').props.onClick();tree=await settle();
assert.ok(nodes(tree).some(n=>n.props['data-cabinet-member-modal']==='lead'),'resetting a built-in keeps its modal open');
for(const hook of hooks)hook?.cleanup?.();
console.log('PASS model picker render: loading hint, empty/failure fallback, refresh, retained choices, manual Save and Chinese/English error translation');
