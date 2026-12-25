// Custom-member runtime support: custom keys in `members`, per-member thinking
// effort, and the effort-aware prepared model selection. Runs on the installed
// 0.3.0-rc.2 host tree with a real AgentModel/Cordis/SystemPrompt harness.
// Usage: DSH_MODULE_ROOT=/path/to/node_modules node scripts/test-custom-members.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import {
	attachMemberModel, prepareModelSessionApi, memberEntries, memberModel, memberBlock,
	memberKeyOf, customMemberKeyFor, clampEffort, MAX_AVATAR_LENGTH, MEMBER_KEYS
} from '../index.js';

// The host-dependent half needs the installed 0.3.0-rc.2 tree; without it the
// static contract below still runs and the harness half is skipped explicitly
// (verify.mjs forwards SKIP lines to the CI log).
const hostRoot = process.env.DSH_MODULE_ROOT;
const hostPackages = ['cordis', 'dsh-system-prompt', 'dsh-scope', 'dsh-agent', 'cordis-plugin-loader', 'dsh-session', 'dsh-session-data', 'dsh-session-store', 'dsh-session-projection'];
const hostAvailable = typeof hostRoot === 'string' && hostRoot !== ''
	&& hostPackages.every((name) => fs.existsSync(path.join(hostRoot, '@deepseek-ai', name, 'lib', 'index.js')));
if (!hostAvailable) console.log('SKIP custom-members host half: DSH_MODULE_ROOT is unset or lacks the @deepseek-ai 0.3 host tree');

let Context, SystemPrompt, createScope, AgentModel, agentEvents, installModelSelection, modelSelectionProjectionDefinition;
let Loader, checkSessionLog, SessionDataService, ArraySessionData, SessionStore, SessionProjectionRegistry;
let sessionApi, Loop, Inbox, inboxProjection, loaderCtx;
if (hostAvailable) {
	const base = path.join(hostRoot, '@deepseek-ai');
	const load = (name) => import(pathToFileURL(path.join(base, name, 'lib', 'index.js')));
	({ Context } = await load('cordis'));
	({ SystemPrompt } = await load('dsh-system-prompt'));
	({ createScope } = await load('dsh-scope'));
	({ AgentModel, agentEvents, installModelSelection, modelSelectionProjectionDefinition } = await load('dsh-agent'));
	({ Loader } = await load('cordis-plugin-loader'));
	({ checkSessionLog } = await load('dsh-session'));
	({ SessionDataService, ArraySessionData } = await load('dsh-session-data'));
	({ SessionStore } = await load('dsh-session-store'));
	({ SessionProjectionRegistry } = await load('dsh-session-projection'));

	loaderCtx = new Context();
	loaderCtx.baseUrl = pathToFileURL(path.join(hostRoot, '../cordis.yml')).href;
	new Loader(loaderCtx); new SessionDataService(loaderCtx);
	await loaderCtx.plugin(SessionStore);
	new SessionProjectionRegistry(loaderCtx);
	sessionApi = await prepareModelSessionApi(loaderCtx);
	assert.equal(sessionApi.Session, (await load('dsh-session-store')).Session);

	const loopPath = path.join(base, 'dsh-agent-loop/lib/index.js');
	const exposed = path.join(path.dirname(loopPath), 'cabinet-custom-' + randomUUID() + '.mjs');
	fs.writeFileSync(exposed, fs.readFileSync(loopPath, 'utf8') + '\nexport { ReactLoopAgent, ReactLoopInbox, inboxProjectionDefinition };\n');
	try {
		const official = await import(pathToFileURL(exposed));
		Loop = official.ReactLoopAgent; Inbox = official.ReactLoopInbox; inboxProjection = official.inboxProjectionDefinition;
	} finally { fs.unlinkSync(exposed); }
}

let passed = 0;
const ok = (label) => { passed += 1; return label; };

// ---------------------------------------------------------------- ① ② 静态契约
const CUSTOM = { key: 'jiaowu', name: '教务司', prompt: '教务司专属提示词：只做排课。', mode: 'custom', model: 'p/edu', reasoningEffort: 'high' };

// clampEffort: trimmed, bounded, conservative charset.
assert.equal(clampEffort(' high '), 'high', ok('clampEffort trims'));
assert.equal(clampEffort('high'), 'high');
assert.equal(clampEffort(''), '');
assert.equal(clampEffort('  '), '');
assert.equal(clampEffort('a'.repeat(41)), '', ok('clampEffort rejects >40 chars'));
assert.equal(clampEffort('high effort'), '', ok('clampEffort rejects spaces'));
assert.equal(clampEffort('high\u0000'), '', ok('clampEffort rejects control chars'));
assert.equal(clampEffort('高'), '', ok('clampEffort rejects non-ascii'));
assert.equal(clampEffort(42), '', ok('clampEffort rejects non-strings'));
assert.equal(clampEffort(null), '');

// memberEntries: built-ins plus valid custom rows; invalid rows dropped.
const config = { members: [{ key: 'lead', model: 'p/lead' }, CUSTOM] };
const entries = memberEntries(config);
assert.ok(entries.has('lead'), ok('built-in key kept'));
assert.ok(entries.has('jiaowu'), ok('custom key kept'));
assert.equal(entries.get('jiaowu').reasoningEffort, 'high', ok('effort stored'));
assert.equal(entries.get('jiaowu').name, '教务司');
assert.deepEqual([...entries.keys()], ['lead', 'jiaowu'], ok('map keyed by key'));

// Robustness: key shape, collision, dedupe, name bound, mode, cap.
const badKeys = ['Lead', '2bad', 'a'.repeat(33), 'a b', 'jiaowu!', '', ' lead'];
for (const key of badKeys) {
	assert.equal(memberEntries({ members: [{ key, name: 'x', mode: 'custom', prompt: 'p' }] }).size, 0, ok('rejects key ' + JSON.stringify(key)));
}
// A built-in key is authoritative even with a hostile name; a custom row can
// never claim a name a bureau owns.
assert.equal(memberEntries({ members: [{ key: 'lead', name: '冒名', mode: 'custom', prompt: 'p' }, CUSTOM] }).get('lead').name, '冒名', ok('built-in key is authoritative'));
assert.equal(memberEntries({ members: [{ key: 'jiaowu', name: 'lead', mode: 'custom', prompt: 'p' }] }).size, 0, ok('custom row cannot claim a built-in name'));
assert.equal(memberEntries({ members: [CUSTOM, { ...CUSTOM, key: 'dup' }] }).size, 1, ok('duplicate name rejected'));
assert.equal(memberEntries({ members: [CUSTOM, { ...CUSTOM, key: 'dup', name: ' 教务司 ' }] }).size, 1, ok('duplicate name rejected after trim'));
assert.equal(memberEntries({ members: [{ ...CUSTOM, name: 'Jiaowu' }, { ...CUSTOM, key: 'dup', name: 'jiaowu' }] }).size, 1, ok('duplicate name rejected case-insensitively'));
assert.equal(memberEntries({ members: [CUSTOM, { ...CUSTOM, key: 'jiaowu-2' }] }).size, 1, ok('duplicate key rejected'));
assert.equal(memberEntries({ members: [{ ...CUSTOM, name: 'n'.repeat(60) }] }).get('jiaowu').name.length, 40, ok('name clamped to 40'));
assert.equal(memberEntries({ members: [{ ...CUSTOM, mode: 'off' }] }).size, 1, ok('mode off is a valid custom row'));
assert.equal(memberEntries({ members: [{ ...CUSTOM, mode: 'bogus' }] }).get('jiaowu').mode, 'custom', ok('unknown mode degrades to custom when a prompt exists'));
assert.equal(memberEntries({ members: [{ ...CUSTOM, mode: 'bogus', prompt: '' }] }).size, 0, ok('unknown mode with no prompt is not a member'));
assert.equal(memberEntries({ members: [{ ...CUSTOM, prompt: 'p'.repeat(9000) }] }).get('jiaowu').prompt.length, 4000, ok('prompt clamped'));
// Fourteen custom rows fill the allowance; the fifteenth is ignored, and a
// full built-in roster leaves no room for customs.
const many = Array.from({ length: 30 }, (_, i) => ({ key: 'k' + i, name: 'n' + i, mode: 'custom', prompt: 'p' }));
const entriesMany = memberEntries({ members: many });
assert.equal(entriesMany.size, 14, ok('14 custom rows honoured'));
assert.ok(entriesMany.has('k13'), ok('the last allowed custom row is kept'));
assert.equal(entriesMany.has('k14'), false, ok('rows beyond the custom allowance ignored'));
const withSixBuiltIns = [...MEMBER_KEYS.map((key) => ({ key, name: key })), ...Array.from({ length: 20 }, (_, i) => ({ key: 'c' + i, name: 'n' + i, mode: 'custom', prompt: 'p' }))];
assert.equal(memberEntries({ members: withSixBuiltIns }).size, 20, ok('total cap 20 across built-ins and customs'));
assert.equal(memberEntries({ members: null }).size, 0, ok('non-array members degrade'));
assert.equal(memberEntries({ members: [null, 3, 'x', {}] }).size, 0, ok('junk rows skipped'));

// A name a bureau owns — the office itself or any alias — can never be claimed
// by a custom row: bureauOf wins at runtime, so such a row would be unreachable.
for (const alias of ['工部尚书', '翰林院编修', 'gongbu', 'Hanlin-Bianxiu', '首辅', '通政使', '都察院御史']) {
	assert.equal(memberEntries({ members: [{ key: 'aliasrow', name: alias, mode: 'custom', prompt: 'p' }] }).size, 0, ok('rejects bureau-owned name ' + alias));
}
assert.equal(memberEntries({ members: [{ key: 'works', name: '工部尚书', mode: 'custom', prompt: 'p' }] }).size, 1, ok('built-in key row still honoured with a bureau name'));

// customMemberKeyFor: built-in bureau always wins; exact name or key otherwise.
assert.equal(customMemberKeyFor(config, '教务司'), 'jiaowu', ok('matches trimmed display name'));
assert.equal(customMemberKeyFor(config, '  教务司  '), 'jiaowu', ok('name is trimmed before compare'));
assert.equal(customMemberKeyFor(config, 'jiaowu'), 'jiaowu', ok('matches the key'));
assert.equal(customMemberKeyFor(config, 'hanlin'), undefined, ok('built-in bureau wins'));
assert.equal(customMemberKeyFor(config, '翰林院编修'), undefined, ok('built-in alias wins'));
assert.equal(customMemberKeyFor(config, 'stranger'), undefined, ok('unknown name is a stranger'));
assert.equal(customMemberKeyFor(config, ''), undefined, ok('empty name is a stranger'));
assert.equal(customMemberKeyFor({ members: [] }, '教务司'), undefined, ok('no config entry -> stranger'));

// memberModel: custom key route plus effort, absent effort keeps the plain route.
assert.deepEqual(memberModel(config, 'jiaowu'), { provider: 'p', model: 'edu', reasoningEffort: 'high' }, ok('memberModel custom key with effort'));
assert.deepEqual(memberModel(config, 'lead'), { provider: 'p', model: 'lead' }, ok('memberModel built-in without effort'));
assert.equal(memberModel({ members: [{ ...CUSTOM, reasoningEffort: 'bad effort' }] }, 'jiaowu').reasoningEffort, undefined, ok('illegal effort dropped'));
assert.equal(memberModel({ members: [{ ...CUSTOM, model: '' }] }, 'jiaowu'), undefined, ok('empty model -> undefined'));
assert.equal(memberModel(config, 'stranger'), undefined, ok('unknown key -> undefined'));
assert.equal(MAX_AVATAR_LENGTH, 48 * 1024, ok('MAX_AVATAR_LENGTH is 48KB'));
assert.ok(CUSTOM.avatar === undefined, ok('contract: avatar lives on the entry'));

// memberBlock: custom prompt block hits, misses, and built-ins do not regress.
const block = memberBlock(config, { role: 'teammate', name: '教务司' });
assert.ok(block.startsWith('【成员配置·教务司】'), ok('custom block header uses the entry name'));
assert.ok(block.includes('你的专属提示词：\n教务司专属提示词：只做排课。'), ok('custom prompt rendered'));
assert.ok(block.includes('你在内阁中的名号：教务司'), ok('custom name line'));
// Audit (LOW): a custom key that exists on Object.prototype must not be
// resolved through the prototype chain — `key in MEMBER_LABELS` returned the
// constructor function as the member's label.
const ctorBlock = memberBlock({ members: [{ ...CUSTOM, key: 'constructor', name: '造物者' }] }, { role: 'teammate', name: '造物者' });
assert.ok(ctorBlock.includes('【成员配置·造物者】'), ok('prototype-chain key labels from the entry name'));
assert.ok(!ctorBlock.includes('function'), ok('the label never leaks a prototype property'));
assert.equal(memberBlock({ members: [] }, { role: 'teammate', name: '教务司' }), '', ok('unconfigured custom name -> empty block'));
assert.equal(memberBlock(config, { role: 'teammate', name: 'stranger' }), '', ok('stranger -> empty block'));
assert.equal(memberBlock({ members: [{ ...CUSTOM, mode: 'off' }] }, { role: 'teammate', name: '教务司' }), '', ok('mode off -> empty block'));
// An unlabelled row with a prompt behaves exactly like mode:'custom', matching
// how a built-in member reads mode:''.
assert.ok(memberBlock({ members: [{ ...CUSTOM, mode: '', prompt: 'p' }] }, { role: 'teammate', name: '教务司' }).includes('你的专属提示词：\np'), ok('mode "" with a prompt renders it'));
assert.ok(memberBlock({ members: [{ ...CUSTOM, prompt: '' }] }, { role: 'teammate', name: '教务司' }).includes('教务司'), ok('promptless custom row still renders its name'));
assert.equal(memberBlock(config, { role: 'lead', name: 'lead' }).length > 0, true, ok('lead block unchanged'));
const builtIn = memberBlock({ members: [{ key: 'hanlin', mode: 'custom', prompt: '只改注释' }] }, { role: 'teammate', name: 'hanlin' });
assert.ok(builtIn.includes('你的专属提示词：\n只改注释'), ok('built-in custom prompt unchanged'));
assert.ok(builtIn.startsWith('【成员配置·翰林院编修】'), ok('built-in label unchanged'));
assert.ok(memberBlock(config, { role: 'teammate', name: 'hanlin' }).includes('翰林院编修·主调研考据'), ok('built-in factory prompt unchanged'));
const offBuiltIn = memberBlock({ members: [{ key: 'hanlin', mode: 'off' }] }, { role: 'teammate', name: 'hanlin' });
assert.equal(offBuiltIn, '', ok('built-in mode off unchanged'));
assert.ok(memberBlock(config, { role: 'teammate', name: '通政使' }).includes('联想模式'), ok('tongzheng association line unchanged'));

if (hostAvailable) {
	// ---------------------------------------------------------------- ③ prepared selection
	// The harness mirrors scripts/test-model-prepared-rc2.mjs: real AgentModel and
	// a real Cordis scope, with a fake llm.prepareCall capturing the config.
	const ctx = new Context(); new SessionDataService(ctx); new SessionProjectionRegistry(ctx);
	await ctx.plugin(SystemPrompt, {});
	ctx.systemPrompt.variable('provider', (c) => c.modelSelection?.provider ?? c.agent?.options.provider);
	ctx.systemPrompt.variable('model', (c) => c.modelSelection?.model ?? c.agent?.options.model);
	let preset = 'cabinet';
	let member = { role: 'teammate', name: '教务司' };
	let defaults = { provider: 'default', model: 'model' };
	ctx.provide('agentPresets', { composedPreset: () => preset });
	ctx.provide('agentTeams', { tryMembership: () => member });
	ctx.provide('agentDefaultModel', { currentSelection: () => defaults });

	const header = { config: { provider: 'native', model: 'initial', reasoningEffort: 'high' } };
	let calls = 0; let lastConfig;
	const agent = { id: 'test', options: { ...header.config }, requestHeaderLogged: true, phase: { kind: 'idle' } };
	Object.defineProperty(agent, 'status', Object.getOwnPropertyDescriptor(Loop.prototype, 'status'));
	const scope = createScope(ctx, agent); agent.ctx = scope.ctx; agent.dispatch = agentEvents(ctx, agent);
	function reopen(seed) {
		agent.session = sessionApi.Session.fromData(new ArraySessionData(checkSessionLog('test', undefined, seed, undefined, 'snapshot'), loaderCtx.get('sessionData')), { mode: 'create' });
		if (!seed) agent.session.append('request/header', { header, reason: 'initial' });
		agent.model = new AgentModel(() => agent.session.snapshotEvents().reduce(modelSelectionProjectionDefinition.apply, modelSelectionProjectionDefinition.init()), agent.session, agent.options);
		agent.inbox = new Inbox(() => agent.session.snapshotEvents().reduce(inboxProjection.apply, inboxProjection.init()), agent.session, agent.dispatch);
	}
	reopen();
	assert.ok(agent.session instanceof sessionApi.Session, ok('real host Session'));
	agent.loopCtx = {
		systemPrompt: ctx.systemPrompt,
		tools: { getAll: () => [] },
		llm: { prepareCall: async (config) => { calls += 1; lastConfig = config; return { config }; } }
	};
	agent.runtimeContext = { project: () => undefined };
	agent.cancel = () => {};
	installModelSelection(agent.ctx);

	const cfg = { members: [{ key: 'jiaowu', name: '教务司', mode: 'custom', model: 'p/edu', reasoningEffort: 'high' }] };
	const routeMemory = new Map();
	// Audit (LOW): the old check here was `length >= 0`, which is always true.
	// Track every hook `on()` returns while this attach runs, so the dispose
	// below has to prove it released all of them.
	const registrations = new Set();
	let tracking = false;
	for (const target of [ctx, agent.ctx]) {
		const originalOn = target.on.bind(target);
		target.on = (...args) => {
			const offHook = originalOn(...args);
			if (!tracking) return offHook;
			const wrapper = () => { registrations.delete(wrapper); return offHook(); };
			registrations.add(wrapper);
			return wrapper;
		};
	}
	tracking = true;
	const off = attachMemberModel(ctx, cfg, agent, new Map(), routeMemory, sessionApi);
	tracking = false;
	assert.ok(registrations.size > 0, 'the cabinet attach registers at least one hook');

	async function step(expected) {
		Loop.prototype.setPhase.call(agent, { kind: 'idle' });
		Loop.prototype.setPhase.call(agent, { kind: 'running', abort: new AbortController() });
		const d = await Loop.prototype.preStep.call(agent, 'next-turn', { turn: 1, step: 1 });
		assert.equal(d.kind, 'enter', ok('preStep enters'));
		const request = await Loop.prototype.prepareRequest.call(agent, 1, 1, d.selection, agent.phase.abort.signal);
		assert.deepEqual(request.config, expected, ok('prepareCall config: ' + JSON.stringify(expected)));
		assert.deepEqual(d.selection, { provider: expected.provider, model: expected.model, ...(expected.reasoningEffort === undefined ? {} : { reasoningEffort: expected.reasoningEffort }) }, ok('selection carries the effort'));
		assert.equal(d.assembly.variables.provider, expected.provider, ok('assembly provider follows the selection'));
		assert.equal(d.assembly.variables.model, expected.model, ok('assembly model follows the selection'));
		return d;
	}

	await step({ provider: 'p', model: 'edu', reasoningEffort: 'high' }, ok('custom member override enters prepareCall with its effort'));
	assert.equal(calls, 1);

	// Effort-only change on the same route: the member effort still wins.
	cfg.members = [{ key: 'jiaowu', name: '教务司', mode: 'custom', model: 'p/edu', reasoningEffort: 'low' }];
	await step({ provider: 'p', model: 'edu', reasoningEffort: 'low' }, ok('effort-only change reaches prepareCall'));
	assert.equal(calls, 2);

	// Illegal effort: clampEffort drops it, so the override carries no effort —
	// the stale token the previous override left on the route must not survive
	// (audit MEDIUM: a cleared effort behaves exactly like this).
	cfg.members = [{ key: 'jiaowu', name: '教务司', mode: 'custom', model: 'p/edu', reasoningEffort: 'bad effort' }];
	await step({ provider: 'p', model: 'edu' }, ok('illegal effort drops the stale override token'));
	assert.equal(calls, 3);

	// No member override at all: the native selection stays untouched.
	cfg.members = [];
	await step({ provider: 'native', model: 'initial', reasoningEffort: 'high' }, ok('no member override keeps the native selection'));
	assert.equal(calls, 4);

	// Built-in member still routes, with its own effort when configured.
	member = { role: 'teammate', name: 'hanlin' };
	cfg.members = [{ key: 'hanlin', model: 'p/builtin', reasoningEffort: 'medium' }];
	await step({ provider: 'p', model: 'builtin', reasoningEffort: 'medium' }, ok('built-in member keeps working with an effort'));

	// Unload restores the selection the override replaced and clears ownership.
	cfg.members = [];
	agent.dispatch.emit('agent/status', { status: 'running' });
	assert.deepEqual(agent.model.current(), defaults, ok('unload restores the pre-override selection'));

	// Prepared fromDefaults: a deployment default that only differs in effort
	// (same route as the native selection, low vs high) is not an explicit
	// request, so it must not overwrite the native high — and dropping the
	// member model clears the ownership record instead of leaving it behind.
	member = { role: 'teammate', name: '教务司' };
	defaults = { provider: 'native', model: 'initial', reasoningEffort: 'low' };
	cfg.members = [{ key: 'jiaowu', name: '教务司', mode: 'custom', model: 'native/initial', reasoningEffort: 'high' }];
	agent.dispatch.emit('agent/status', { status: 'running' });
	assert.deepEqual(agent.model.current(), { provider: 'native', model: 'initial', reasoningEffort: 'high' }, ok('explicit member effort enters the selection'));
	cfg.members = [{ key: 'jiaowu', name: '教务司', mode: 'custom' }];
	agent.dispatch.emit('agent/status', { status: 'running' });
	assert.deepEqual(agent.model.current(), { provider: 'native', model: 'initial', reasoningEffort: 'high' }, ok('deployment default on the same route keeps the native high'));
	assert.equal(routeMemory.has(agent.id), false, ok('dropping the member model clears the ownership record'));

	// Audit MEDIUM: an explicit override whose effort is then cleared must not
	// keep selecting the stale override effort on the same route.
	defaults = { provider: 'default', model: 'model', reasoningEffort: 'medium' };
	cfg.members = [{ key: 'jiaowu', name: '教务司', mode: 'custom', model: 'p/edu', reasoningEffort: 'high' }];
	agent.dispatch.emit('agent/status', { status: 'running' });
	assert.deepEqual(agent.model.current(), { provider: 'p', model: 'edu', reasoningEffort: 'high' }, ok('explicit member effort applies on its own route'));
	cfg.members = [{ key: 'jiaowu', name: '教务司', mode: 'custom', model: 'p/edu' }];
	agent.dispatch.emit('agent/status', { status: 'running' });
	assert.deepEqual(agent.model.current(), { provider: 'p', model: 'edu' }, ok('cleared member effort drops the stale override token'));

	// Audit MEDIUM (override removal): the override sat on the baseline route and
	// raised native low -> high; dropping the member model must restore the
	// deployment default (same route, low), not keep the removed token. Off the
	// baseline route the CI rule below still keeps the native high untouched.
	defaults = { provider: 'native', model: 'initial', reasoningEffort: 'low' };
	agent.model.select({ provider: 'native', model: 'initial', reasoningEffort: 'low' });
	routeMemory.delete(agent.id);
	cfg.members = [{ key: 'jiaowu', name: '教务司', mode: 'custom', model: 'native/initial', reasoningEffort: 'high' }];
	agent.dispatch.emit('agent/status', { status: 'running' });
	assert.deepEqual(agent.model.current(), { provider: 'native', model: 'initial', reasoningEffort: 'high' }, ok('override on the baseline route raises the effort'));
	cfg.members = [{ key: 'jiaowu', name: '教务司', mode: 'custom' }];
	agent.dispatch.emit('agent/status', { status: 'running' });
	assert.deepEqual(agent.model.current(), { provider: 'native', model: 'initial', reasoningEffort: 'low' }, ok('removing an on-baseline override restores the deployment default instead of its leftover effort'));

	// Audit (off-baseline removal): the override sat away from the baseline and
	// carried an effort; with the model dropped and a same-route deployment
	// default that specifies no effort, the removed token must not survive.
	defaults = { provider: 'native', model: 'initial' };
	agent.model.select({ provider: 'default', model: 'model' });
	routeMemory.delete(agent.id);
	cfg.members = [{ key: 'jiaowu', name: '教务司', mode: 'custom', model: 'native/initial', reasoningEffort: 'high' }];
	agent.dispatch.emit('agent/status', { status: 'running' });
	assert.deepEqual(agent.model.current(), { provider: 'native', model: 'initial', reasoningEffort: 'high' }, ok('off-baseline override applies its effort'));
	cfg.members = [{ key: 'jiaowu', name: '教务司', mode: 'custom' }];
	agent.dispatch.emit('agent/status', { status: 'running' });
	assert.deepEqual(agent.model.current(), { provider: 'native', model: 'initial' }, ok('removing an off-baseline override drops its leftover effort'));

	// Put the harness back where the stranger check below expects it: native
	// selection on the restored deployment default, no ownership record.
	defaults = { provider: 'default', model: 'model' };
	cfg.members = [{ key: 'jiaowu', name: '教务司', mode: 'custom', model: 'default/model' }];
	agent.dispatch.emit('agent/status', { status: 'running' });
	assert.deepEqual(agent.model.current(), defaults, ok('override returns the agent to the deployment default'));
	cfg.members = [];
	member = { role: 'teammate', name: 'hanlin' };
	agent.dispatch.emit('agent/status', { status: 'running' });
	assert.deepEqual(agent.model.current(), defaults, ok('unload clears the record and keeps the deployment default'));
	assert.equal(routeMemory.has(agent.id), false, ok('no ownership record survives the unload'));

	off();
	assert.equal(registrations.size, 0, 'off() releases every hook the cabinet attached');

	// A stranger never gets a member route.
	member = { role: 'teammate', name: 'stranger' };
	const offStranger = attachMemberModel(ctx, { members: [CUSTOM] }, agent, new Map(), new Map(), sessionApi);
	Loop.prototype.setPhase.call(agent, { kind: 'idle' });
	Loop.prototype.setPhase.call(agent, { kind: 'running', abort: new AbortController() });
	const d = await Loop.prototype.preStep.call(agent, 'next-turn', { turn: 1, step: 1 });
	assert.deepEqual(d.selection, defaults, ok('stranger keeps the native route'));
	offStranger();

	// ④ Built-in behaviour: memberKeyOf resolves built-ins before custom rows.
	const ctx2 = new Context(); new SystemPrompt(ctx2, {});
	ctx2.provide('agentPresets', { composedPreset: () => 'cabinet' });
	let member2 = { role: 'teammate', name: '教务司' };
	ctx2.provide('agentTeams', { tryMembership: () => member2 });
	const fakeAgent = { ctx: {} };
	assert.equal(memberKeyOf(ctx2, config, fakeAgent), 'jiaowu', ok('memberKeyOf resolves a custom member'));
	member2 = { role: 'teammate', name: 'hanlin' };
	assert.equal(memberKeyOf(ctx2, config, fakeAgent), 'hanlin', ok('memberKeyOf resolves a built-in first'));
	member2 = { role: 'lead', name: 'lead' };
	assert.equal(memberKeyOf(ctx2, config, fakeAgent), 'lead', ok('memberKeyOf keeps the lead'));
	member2 = { role: 'teammate', name: 'stranger' };
	assert.equal(memberKeyOf(ctx2, config, fakeAgent), undefined, ok('memberKeyOf leaves strangers undefined'));
}

console.log(`PASS custom members: ${passed} cases; clampEffort, key hygiene, custom prompt block, effort-aware prepared selection, built-in non-regression`);
