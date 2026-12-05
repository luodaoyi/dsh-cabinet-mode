/**
 * Cabinet runtime guard unit tests — six cases driven by a fake ctx and a fake
 * approval service; no server is started.
 *
 *  1. write inside the member's allowed prefix        → allow (+audited entry)
 *  2. write outside any allowed prefix (mode=deny)    → deny, reason names
 *     member, tool, target path, and the allowed ranges
 *  3. mode=ask: approval rejects → deny; approval allows → allow
 *  4. mode=ask with no approval service               → degrade to deny
 *  5. audit ring keeps insertion order; recent(1) returns only the last entry
 *     (and the JSONL append lands in a temp DSH_HOME, in order)
 *  6. bash is never path-judged: allow + audited:false (未审计), not refused
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
	normalizeGuard, resolveCabinetField, cabinetConfigFile,
	guardDecide,
	createGuardAudit,
	makeCabinetGuardListener
} from '../index.js';

const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'cabinet-guard-'));
process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cabinet-guard-home-'));

const makeExec = (name, args, member = 'gongbu-shangshu') => ({
	callId: 'call-1',
	name,
	arguments: args,
	agent: { name: member, id: member }
});
const next = async () => ({ kind: 'allow' });
const denyPolicy = {
	mode: 'deny',
	scopes: [{ name: 'gongbu-shangshu*', write: ['cabinet-fork/'] }],
	askTools: ['spawn_teammate']
};
const askPolicy = { ...denyPolicy, mode: 'ask' };
const mkListener = (policy, approval) => {
	const audit = createGuardAudit();
	const ctx = { get: (key) => (key === 'approval' ? approval : undefined) };
	return { audit, listen: makeCabinetGuardListener({ ctx, config: { guard: policy }, audit, workspace: () => workspace }) };
};

let passed = 0;
const check = async (label, fn) => {
	await fn();
	passed += 1;
	console.log(`PASS ${label}`);
};

await check('1) write inside allowed prefix → allow', async () => {
	const { audit, listen } = mkListener(denyPolicy, undefined);
	const decision = await listen(makeExec('write', { file_path: 'cabinet-fork/notes.txt' }), next);
	assert.equal(decision.kind, 'allow');
	const [entry] = audit.recent();
	assert.equal(entry.decision, 'allow');
	assert.equal(entry.audited, true);
	assert.equal(entry.member, 'gongbu-shangshu');
});

await check('2) write outside scope in deny mode → deny with member/tool/target/ranges', async () => {
	const { audit, listen } = mkListener(denyPolicy, undefined);
	const decision = await listen(makeExec('write', { file_path: 'elsewhere/leak.txt' }), next);
	assert.equal(decision.kind, 'deny');
	assert.match(decision.reason, /gongbu-shangshu/);
	assert.match(decision.reason, /write/);
	assert.match(decision.reason, /elsewhere\/leak\.txt/);
	assert.match(decision.reason, /cabinet-fork/);
	assert.match(decision.reason, /允许范围/);
	const [entry] = audit.recent();
	assert.equal(entry.decision, 'deny');
	assert.equal(entry.audited, true);
});

await check('3) mode=ask: approval reject → deny, approval allow → allow', async () => {
	const rejecting = mkListener(askPolicy, { request: async () => 'rejected' });
	const denied = await rejecting.listen(makeExec('edit', { file_path: 'elsewhere/x.txt' }), next);
	assert.equal(denied.kind, 'deny');
	assert.match(denied.reason, /rejected/);
	const [deniedEntry] = rejecting.audit.recent();
	assert.equal(deniedEntry.decision, 'ask-denied');

	const allowing = mkListener(askPolicy, { request: async () => 'allowed-once' });
	const allowed = await allowing.listen(makeExec('edit', { file_path: 'elsewhere/x.txt' }), next);
	assert.equal(allowed.kind, 'allow');
	const [allowedEntry] = allowing.audit.recent();
	assert.equal(allowedEntry.decision, 'allow');
});

await check('4) mode=ask without approval service → degrade to deny', async () => {
	const { listen } = mkListener(askPolicy, undefined);
	const decision = await listen(makeExec('spawn_teammate', { name: 'hanlin-2' }), next);
	assert.equal(decision.kind, 'deny');
	assert.match(decision.reason, /无审批服务/);
	assert.match(decision.reason, /降级拒绝/);
});

await check('5) audit keeps insertion order; recent(1) returns only the last entry', async () => {
	const { audit, listen } = mkListener(denyPolicy, undefined);
	await listen(makeExec('write', { file_path: 'cabinet-fork/a.txt' }), next);
	await listen(makeExec('write', { file_path: 'elsewhere/b.txt' }), next);
	await listen(makeExec('write', { file_path: 'cabinet-fork/c.txt' }), next);
	const all = audit.recent();
	assert.equal(all.length, 3);
	assert.deepEqual(all.map((entry) => entry.decision), ['allow', 'deny', 'allow']);
	const last = audit.recent(1);
	assert.equal(last.length, 1);
	assert.equal(last[0].target, path.join(fs.realpathSync(workspace), 'cabinet-fork', 'c.txt'));
	const readLines = () => fs.readFileSync(path.join(process.env.DSH_HOME, 'logs', 'cabinet-audit.jsonl'), 'utf8')
		.split('\n').filter((line) => line !== '');
	const before = readLines().length;
	await listen(makeExec('write', { file_path: 'cabinet-fork/d.txt' }), next);
	const appended = readLines().slice(before);
	assert.equal(appended.length, 1, 'one JSONL line appended per decision');
	assert.equal(JSON.parse(appended[0]).decision, 'allow');
	assert.deepEqual(readLines().slice(before - 3, before).map((line) => JSON.parse(line).decision), ['allow', 'deny', 'allow']);
	// Ring cap: 200 entries max, oldest evicted.
	for (let i = 0; i < 210; i += 1) audit.push({ member: 'm', tool: 'write', target: `/x/${i}`, decision: 'allow', audited: true, reason: 'cap' });
	assert.equal(audit.recent().length, 200);
	assert.equal(audit.recent()[0].target, '/x/10');
});

await check('6) bash is not path-judged: allow + audited:false (未审计)', async () => {
	const { audit, listen } = mkListener(denyPolicy, undefined);
	const decision = await listen(makeExec('bash', { command: 'rm -rf /' }), next);
	assert.equal(decision.kind, 'allow');
	const [entry] = audit.recent();
	assert.equal(entry.tool, 'bash');
	assert.equal(entry.audited, false);
	assert.match(entry.reason, /未审计/);
});

await check('7) approval.request throwing → deny with 审批异常，降级拒绝', async () => {
	const { listen } = mkListener(askPolicy, { request: async () => { throw new Error('boom'); } });
	const decision = await listen(makeExec('spawn_teammate', { name: 'hanlin-2' }), next);
	assert.equal(decision.kind, 'deny');
	assert.match(decision.reason, /审批异常，降级拒绝/);
});

await check('8) unwritable DSH_HOME → write denied fail-closed, ring records it, no JSONL', async () => {
	const savedHome = process.env.DSH_HOME;
	const blocker = path.join(os.tmpdir(), `cabinet-guard-block-${Date.now()}`);
	fs.writeFileSync(blocker, 'not a directory');
	process.env.DSH_HOME = blocker;
	try {
		const { audit, listen } = mkListener(denyPolicy, undefined);
		const decision = await listen(makeExec('write', { file_path: 'cabinet-fork/ok.txt' }), next);
		assert.equal(decision.kind, 'deny', 'audit sink down → write refused, not passed');
		assert.match(decision.reason, /审计不可用，拒绝写入/);
		const last = audit.recent(1)[0];
		assert.equal(last.decision, 'deny');
		assert.match(last.reason, /审计不可用/);
		assert.equal(fs.existsSync(path.join(blocker, 'logs', 'cabinet-audit.jsonl')), false, 'no JSONL written when the sink is down');
		const off = mkListener({ mode: 'off' }, undefined);
		const allowed = await off.listen(makeExec('write', { file_path: 'cabinet-fork/ok.txt' }), next);
		assert.equal(allowed.kind, 'allow', 'mode=off stays silent and allows');
	} finally {
		process.env.DSH_HOME = savedHome;
		fs.rmSync(blocker, { force: true });
	}
});

await check('9) sink down → available pre-check denies the NEXT write before approval', async () => {
	const savedHome = process.env.DSH_HOME;
	const blocker = path.join(os.tmpdir(), `cabinet-guard-block2-${Date.now()}`);
	fs.writeFileSync(blocker, 'not a directory');
	process.env.DSH_HOME = blocker;
	try {
		let requests = 0;
		const policy = { ...askPolicy };  // mode=ask: an out-of-scope write would ask
		const { audit, listen } = mkListener(policy, { request: async () => { requests += 1; return 'allowed-once'; } });
		// First call: the allow-branch append fails and flips the sink.
		const first = await listen(makeExec('write', { file_path: 'cabinet-fork/one.txt' }), next);
		assert.equal(first.kind, 'deny');
		assert.match(first.reason, /审计不可用，拒绝写入/);
		assert.equal(audit.available, false, 'sink marked unavailable after the failed append');
		// Second call (out of scope → would ask): the available pre-check must
		// refuse it outright — approval is never invoked.
		const second = await listen(makeExec('write', { file_path: 'elsewhere/two.txt' }), next);
		assert.equal(second.kind, 'deny');
		assert.match(second.reason, /审计不可用，拒绝写入/);
		assert.equal(requests, 0, 'pre-check fires before the approval round-trip');
	} finally {
		process.env.DSH_HOME = savedHome;
		fs.rmSync(blocker, { force: true });
	}
});

assert.equal(normalizeGuard(undefined), null);
assert.equal(normalizeGuard({ mode: 'off' }), null);
assert.equal(guardDecide(makeExec('read', {}), denyPolicy, workspace).audited, false);
await check('10) config source wins over env and file (priority)', () => {
	const resolved = resolveCabinetField({
		config: { guard: { mode: 'deny' } },
		field: 'guard', envName: 'CABINET_GUARD',
		env: { CABINET_GUARD: '{"mode":"ask"}' },
		readText: () => '{"guard":{"mode":"off"}}'
	});
	assert.equal(resolved.source, 'config');
	assert.equal(resolved.raw.mode, 'deny');
	assert.equal(resolved.warning, undefined);
});

await check('11) env JSON source when plugin config is empty', () => {
	const resolved = resolveCabinetField({
		config: { guard: {} }, field: 'guard', envName: 'CABINET_GUARD',
		env: { CABINET_GUARD: '{"mode":"ask","scopes":[{"name":"probe*","write":["/tmp/out"]}]}' },
		readText: () => '{"guard":{"mode":"deny"}}'
	});
	assert.equal(resolved.source, 'env');
	assert.equal(resolved.raw.mode, 'ask');
	assert.equal(resolved.raw.scopes[0].write[0], '/tmp/out');
});

await check('12) invalid env JSON degrades to off with one warning, never throws', () => {
	const resolved = resolveCabinetField({
		config: {}, field: 'guard', envName: 'CABINET_GUARD',
		env: { CABINET_GUARD: '{oops' }, readText: () => null
	});
	assert.equal(resolved.source, 'off');
	assert.equal(resolved.raw, null);
	assert.match(resolved.warning, /CABINET_GUARD JSON invalid/);
	const notObject = resolveCabinetField({
		config: {}, field: 'guard', envName: 'CABINET_GUARD',
		env: { CABINET_GUARD: '[1,2]' }, readText: () => null
	});
	assert.equal(notObject.source, 'off');
	assert.match(notObject.warning, /not a JSON object/);
});

await check('13) file source under the profile home; missing and invalid both safe', () => {
	const onFile = resolveCabinetField({
		config: {}, field: 'guard', envName: 'CABINET_GUARD',
		env: {}, readText: () => '{"guard":{"mode":"deny"}}'
	});
	assert.equal(onFile.source, 'file');
	assert.equal(onFile.raw.mode, 'deny');
	const missing = resolveCabinetField({
		config: {}, field: 'guard', envName: 'CABINET_GUARD',
		env: {}, readText: () => null
	});
	assert.equal(missing.source, 'off');
	assert.equal(missing.warning, undefined, 'absent file is plain off, no warn');
	const broken = resolveCabinetField({
		config: {}, field: 'guard', envName: 'CABINET_GUARD',
		env: {}, readText: () => '{oops'
	});
	assert.equal(broken.source, 'off');
	assert.match(broken.warning, /cabinet-config\.json JSON invalid/);
	const unreadable = resolveCabinetField({
		config: {}, field: 'guard', envName: 'CABINET_GUARD',
		env: {}, readText: () => { throw new Error('EACCES'); }
	});
	assert.equal(unreadable.source, 'off');
	assert.match(unreadable.warning, /file unreadable/);
	assert.ok(cabinetConfigFile().endsWith('cabinet-config.json'), 'config path derives from the pinned sink line');
});

await check('14) trailing separators: /tmp/out equals /tmp/out/, /tmp/outside never hits', () => {
	const policy = normalizeGuard({ mode: 'deny', scopes: [{ name: 'probe*', write: ['/tmp/cab-out/'] }], askTools: [] });
	assert.ok(policy !== null, 'policy built');
	const decide = (target) => guardDecide({ name: 'write', arguments: { file_path: target }, agent: { name: 'probe-mate' } }, policy, '/tmp/cab-ws');
	assert.equal(decide('/tmp/cab-out').kind, 'allow', 'target without slash vs prefix with slash');
	assert.equal(decide('/tmp/cab-out/').kind, 'allow', 'target with slash vs prefix with slash');
	assert.equal(decide('/tmp/cab-out/nested.txt').kind, 'allow', 'inside the prefix');
	assert.equal(decide('/tmp/cab-outside').kind, 'deny', 'sibling sharing the prefix never hits');
	assert.equal(decide('/tmp/cab-outside/').kind, 'deny', 'sibling with slash never hits');
	const rel = normalizeGuard({ mode: 'deny', scopes: [{ name: 'probe*', write: ['allowed/'] }], askTools: [] });
	const relDecide = (target) => guardDecide({ name: 'write', arguments: { file_path: target }, agent: { name: 'probe-mate' } }, rel, '/tmp/cab-ws');
	assert.equal(relDecide('allowed').kind, 'allow', 'relative prefix without slash');
	assert.equal(relDecide('allowed/').kind, 'allow', 'relative prefix with slash');
	assert.equal(relDecide('allowedish').kind, 'deny', 'relative sibling never hits');
});

await check('15) P0-a: exec-carried session cwd beats the listener workspace', async () => {
	// Service cwd (listener workspace) differs from the exec's session cwd:
	// relative allowed/ok.txt must resolve under the session workspace, and
	// the audit row must carry NO fallback marker.
	const p0aPolicy = normalizeGuard({ mode: 'deny', scopes: [{ name: 'gongbu-shangshu*', write: ['allowed'] }], askTools: [] });
	const audit = createGuardAudit();
	const ctx = { get: () => undefined };
	const listen = makeCabinetGuardListener({ ctx, config: { guard: p0aPolicy }, audit, workspace: () => workspace });
	const wsRoot = path.join(os.tmpdir(), 'cabinet-p0a-ws');
	const exec = makeExec('write', { file_path: 'allowed/ok.txt' });
	exec.agent.session = { meta: { cwd: wsRoot } };
	const decision = await listen(exec, next);
	assert.equal(decision.kind, 'allow', 'session workspace resolves the relative write into scope');
	const [entry] = audit.recent();
	assert.ok(entry.target.startsWith(wsRoot + path.sep), `target must resolve under exec cwd, got ${entry.target}`);
	assert.ok(!entry.target.startsWith(workspace + path.sep), 'service cwd must not be used while exec carries cwd');
	assert.ok(!entry.reason.includes('workspace=process-cwd-fallback'), 'no marker when exec carries cwd');
});

await check('16) P0-a: exec without cwd falls back and the audit reason is marked', async () => {
	const p0aPolicy = normalizeGuard({ mode: 'deny', scopes: [{ name: 'gongbu-shangshu*', write: ['allowed'] }], askTools: [] });
	const audit = createGuardAudit();
	const ctx = { get: () => undefined };
	const listen = makeCabinetGuardListener({ ctx, config: { guard: p0aPolicy }, audit, workspace: () => workspace });
	const decision = await listen(makeExec('write', { file_path: 'allowed/ok.txt' }), next);
	assert.equal(decision.kind, 'allow', 'fallback workspace still judges the relative write');
	const [entry] = audit.recent();
	assert.ok(entry.target.startsWith(workspace + path.sep), `target resolves under the fallback workspace, got ${entry.target}`);
	assert.ok(entry.reason.includes('workspace=process-cwd-fallback'), `audit reason must carry the fallback marker, got ${entry.reason}`);
});

assert.equal(passed, 16);
console.log(`test-guard: ${passed}/16 PASS`);
