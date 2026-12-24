/**
 * Cabinet runtime guard unit tests — DSH 0.3 semantics, no server started.
 *
 *  1. write inside the member's allowed prefix        → allow (+audited entry)
 *  2. write outside any allowed prefix (mode=deny)    → deny, reason names
 *     member, tool, target path, and the allowed ranges
 *  3. mode=ask: out-of-scope write returns {kind:'ask'} for the shared
 *     pipeline's serviceAsk (approval never invoked here — audit records 'ask')
 *  4. askTools entry → {kind:'ask'}, audit 'ask'
 *  5. 0.3 member identity: namesOf(agent).self wins over agent.id
 *  6. namesOf throws (no runtime owner) → fall back to agent.id
 *  7. no subagents service → agent.id; no id → 'unknown'
 *  8. audit ring keeps insertion order; recent(1) returns only the last entry
 *     (and the JSONL append lands in a temp DSH_HOME, in order) + 200 cap
 *  9. bash is never path-judged: allow + audited:false (未审计), not refused
 * 10. unwritable DSH_HOME → write denied fail-closed, ring records it, no JSONL
 * 11. sink down → available pre-check denies the NEXT write before any ask
 * 12-14. config → env → file fallback priority (guard field, CABINET_GUARD)
 * 15. trailing separators: /tmp/out equals /tmp/out/, /tmp/outside never hits
 * 16. exec-carried session cwd beats the listener workspace (no marker)
 * 17. exec without cwd falls back and the audit reason is marked
 * 18. verify whitelist: DSH_HOME only on the pinned cabinet-audit.jsonl line
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	normalizeGuard, resolveCabinetField, cabinetConfigFile,
	guardDecide, guardMemberOf,
	createGuardAudit,
	makeCabinetGuardListener
} from '../index.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'cabinet-guard-'));
process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cabinet-guard-home-'));

// makeExec mirrors DSH 0.3: Agent carries no `.name` — identity comes from
// subagents.namesOf(agent).self, falling back to agent.id.
const makeExec = (name, args, member = 'gongbu-shangshu') => ({
	callId: 'call-1',
	name,
	arguments: args,
	agent: { id: member }
});
const next = async () => ({ kind: 'allow' });
const denyPolicy = {
	mode: 'deny',
	scopes: [{ name: 'gongbu-shangshu*', write: ['cabinet-fork/'] }],
	askTools: ['spawn_teammate']
};
const askPolicy = { ...denyPolicy, mode: 'ask' };
// Fake ctx: subagents service whose namesOf returns the exec agent's id as
// `self`, mirroring the 0.3 tree name; `namesOfMode` drives the variants.
const mkCtx = (namesOfMode = 'ok') => ({
	get: (key) => {
		if (key !== 'subagents') return undefined;
		if (namesOfMode === 'absent') return undefined;
		return {
			namesOf: (agent) => {
				if (namesOfMode === 'throw') throw new Error('no active runtime owner');
				if (namesOfMode === 'empty') return { self: '' };
				return { self: agent?.id ?? '' };
			}
		};
	}
});
const mkListener = (policy, { ctx = mkCtx(), namesOf } = {}) => {
	const audit = createGuardAudit();
	const boundCtx = namesOf !== undefined ? {
		get: (key) => key === 'subagents' ? { namesOf } : undefined
	} : ctx;
	return { audit, listen: makeCabinetGuardListener({ ctx: boundCtx, config: { guard: policy }, audit, workspace: () => workspace }) };
};

let passed = 0;
const check = async (label, fn) => {
	await fn();
	passed += 1;
	console.log(`PASS ${label}`);
};

await check('1) write inside allowed prefix → allow', async () => {
	const { audit, listen } = mkListener(denyPolicy);
	const decision = await listen(makeExec('write', { file_path: 'cabinet-fork/notes.txt' }), next);
	assert.equal(decision.kind, 'allow');
	const [entry] = audit.recent();
	assert.equal(entry.decision, 'allow');
	assert.equal(entry.audited, true);
	assert.equal(entry.member, 'gongbu-shangshu');
});

await check('2) write outside scope in deny mode → deny with member/tool/target/ranges', async () => {
	const { audit, listen } = mkListener(denyPolicy);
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

await check('3) mode=ask: out-of-scope write → {kind:ask} handed to the pipeline, approval NOT invoked here', async () => {
	let approvalCalls = 0;
	const { audit, listen } = mkListener(askPolicy, {
		ctx: { get: (key) => key === 'approval' ? { request: async () => { approvalCalls += 1; return 'allowed-once'; } } : mkCtx().get(key) }
	});
	const decision = await listen(makeExec('edit', { file_path: 'elsewhere/x.txt' }), next);
	assert.equal(decision.kind, 'ask', '0.3: the listener returns ask; shared pipeline serviceAsk owns the approval round-trip');
	assert.match(decision.reason, /越界/);
	assert.equal(approvalCalls, 0, 'the guard never calls approval.request itself (no double prompt)');
	const [entry] = audit.recent();
	assert.equal(entry.decision, 'ask', 'audit records ask only — outcome belongs to the host pipeline');
	assert.equal(entry.audited, true);
});

await check('4) askTools entry → {kind:ask} + audit ask', async () => {
	const { audit, listen } = mkListener(denyPolicy);
	const decision = await listen(makeExec('spawn_teammate', { name: 'hanlin-2' }), next);
	assert.equal(decision.kind, 'ask');
	assert.match(decision.reason, /需要审批/);
	const [entry] = audit.recent();
	assert.equal(entry.decision, 'ask');
});

await check('5) member identity: namesOf(agent).self wins over agent.id', async () => {
	const namesOf = () => ({ self: 'gongbu-shangshu' });
	assert.equal(guardMemberOf({ get: () => ({ namesOf }) }, { agent: { id: 'session-abc' } }), 'gongbu-shangshu');
	const { audit, listen } = mkListener(denyPolicy, { namesOf: () => ({ self: 'gongbu-shangshu' }) });
	const exec = makeExec('write', { file_path: 'cabinet-fork/ok.txt' }, 'session-abc');
	const decision = await listen(exec, next);
	assert.equal(decision.kind, 'allow', 'scope matched by the tree name, not the session id');
	assert.equal(audit.recent()[0].member, 'gongbu-shangshu');
});

await check('6) namesOf throws (no runtime owner) → fall back to agent.id', async () => {
	assert.equal(guardMemberOf({ get: () => ({ namesOf: () => { throw new Error('no owner'); } }) }, { agent: { id: 'session-xyz' } }), 'session-xyz');
	const { audit, listen } = mkListener(denyPolicy, { namesOf: () => { throw new Error('no active runtime owner'); } });
	const decision = await listen(makeExec('write', { file_path: 'elsewhere/x.txt' }, 'session-xyz'), next);
	assert.equal(decision.reason.includes('session-xyz'), true, `fallback id must appear in reason, got: ${decision.reason}`);
	assert.equal(audit.recent()[0].member, 'session-xyz');
});

await check('7) no subagents service → agent.id; empty self and no id → unknown', async () => {
	assert.equal(guardMemberOf({ get: () => undefined }, { agent: { id: 'sess-1' } }), 'sess-1');
	assert.equal(guardMemberOf({ get: () => ({ namesOf: () => ({ self: '' }) }) }, { agent: { id: 'sess-2' } }), 'sess-2');
	assert.equal(guardMemberOf({ get: () => undefined }, { agent: {} }), 'unknown');
	assert.equal(guardMemberOf({ get: () => undefined }, {}), 'unknown');
});

await check('8) audit keeps insertion order; recent(1) returns only the last entry; 200 cap', async () => {
	const { audit, listen } = mkListener(denyPolicy);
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
	// Ring cap: 200 entries max, oldest evicted.
	for (let i = 0; i < 210; i += 1) audit.push({ member: 'm', tool: 'write', target: `/x/${i}`, decision: 'allow', audited: true, reason: 'cap' });
	assert.equal(audit.recent().length, 200);
	assert.equal(audit.recent()[0].target, '/x/10');
});

await check('9) bash is not path-judged: allow + audited:false (未审计)', async () => {
	const { audit, listen } = mkListener(denyPolicy);
	const decision = await listen(makeExec('bash', { command: 'rm -rf /' }), next);
	assert.equal(decision.kind, 'allow');
	const [entry] = audit.recent();
	assert.equal(entry.tool, 'bash');
	assert.equal(entry.audited, false);
	assert.match(entry.reason, /未审计/);
});

await check('10) unwritable DSH_HOME → write denied fail-closed, ring records it, no JSONL', async () => {
	const savedHome = process.env.DSH_HOME;
	const blocker = path.join(os.tmpdir(), `cabinet-guard-block-${Date.now()}`);
	fs.writeFileSync(blocker, 'not a directory');
	process.env.DSH_HOME = blocker;
	try {
		const { audit, listen } = mkListener(denyPolicy);
		const decision = await listen(makeExec('write', { file_path: 'cabinet-fork/ok.txt' }), next);
		assert.equal(decision.kind, 'deny', 'audit sink down → write refused, not passed');
		assert.match(decision.reason, /审计不可用，拒绝写入/);
		const last = audit.recent(1)[0];
		assert.equal(last.decision, 'deny');
		assert.match(last.reason, /审计不可用/);
		assert.equal(fs.existsSync(path.join(blocker, 'logs', 'cabinet-audit.jsonl')), false, 'no JSONL written when the sink is down');
		const off = mkListener({ mode: 'off' });
		const allowed = await off.listen(makeExec('write', { file_path: 'cabinet-fork/ok.txt' }), next);
		assert.equal(allowed.kind, 'allow', 'mode=off stays silent and allows');
	} finally {
		process.env.DSH_HOME = savedHome;
		fs.rmSync(blocker, { force: true });
	}
});

await check('11) sink down → available pre-check denies the NEXT write before any ask', async () => {
	const savedHome = process.env.DSH_HOME;
	const blocker = path.join(os.tmpdir(), `cabinet-guard-block2-${Date.now()}`);
	fs.writeFileSync(blocker, 'not a directory');
	process.env.DSH_HOME = blocker;
	try {
		let approvalCalls = 0;
		const { audit, listen } = mkListener(askPolicy, {
			ctx: { get: (key) => key === 'approval' ? { request: async () => { approvalCalls += 1; return 'allowed-once'; } } : undefined }
		});
		// First call: the allow-branch append fails and flips the sink.
		const first = await listen(makeExec('write', { file_path: 'cabinet-fork/one.txt' }), next);
		assert.equal(first.kind, 'deny');
		assert.match(first.reason, /审计不可用，拒绝写入/);
		assert.equal(audit.available, false, 'sink marked unavailable after the failed append');
		// Second call (out of scope → would ask): the available pre-check must
		// refuse it outright — the pipeline never reaches approval.
		const second = await listen(makeExec('write', { file_path: 'elsewhere/two.txt' }), next);
		assert.equal(second.kind, 'deny');
		assert.match(second.reason, /审计不可用，拒绝写入/);
		assert.equal(approvalCalls, 0, 'pre-check fires before any approval round-trip');
	} finally {
		process.env.DSH_HOME = savedHome;
		fs.rmSync(blocker, { force: true });
	}
});

await check('12) config source wins over env and file (priority)', () => {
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

await check('13) env JSON source when plugin config is empty', () => {
	const resolved = resolveCabinetField({
		config: { guard: {} }, field: 'guard', envName: 'CABINET_GUARD',
		env: { CABINET_GUARD: '{"mode":"ask","scopes":[{"name":"probe*","write":["/tmp/out"]}]}' },
		readText: () => '{"guard":{"mode":"deny"}}'
	});
	assert.equal(resolved.source, 'env');
	assert.equal(resolved.raw.mode, 'ask');
	assert.equal(resolved.raw.scopes[0].write[0], '/tmp/out');
});

await check('14) file source under the profile home; missing and invalid both safe', () => {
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

await check('15) trailing separators: /tmp/out equals /tmp/out/, /tmp/outside never hits', () => {
	const policy = normalizeGuard({ mode: 'deny', scopes: [{ name: 'probe*', write: ['/tmp/cab-out/'] }], askTools: [] });
	assert.ok(policy !== null, 'policy built');
	const decide = (target) => guardDecide({ name: 'write', arguments: { file_path: target }, agent: { id: 'probe-mate' } }, policy, '/tmp/cab-ws');
	assert.equal(decide('/tmp/cab-out').kind, 'allow', 'target without slash vs prefix with slash');
	assert.equal(decide('/tmp/cab-out/').kind, 'allow', 'target with slash vs prefix with slash');
	assert.equal(decide('/tmp/cab-out/nested.txt').kind, 'allow', 'inside the prefix');
	assert.equal(decide('/tmp/cab-outside').kind, 'deny', 'sibling sharing the prefix never hits');
	assert.equal(decide('/tmp/cab-outside/').kind, 'deny', 'sibling with slash never hits');
	const rel = normalizeGuard({ mode: 'deny', scopes: [{ name: 'probe*', write: ['allowed/'] }], askTools: [] });
	const relDecide = (target) => guardDecide({ name: 'write', arguments: { file_path: target }, agent: { id: 'probe-mate' } }, rel, '/tmp/cab-ws');
	assert.equal(relDecide('allowed').kind, 'allow', 'relative prefix without slash');
	assert.equal(relDecide('allowed/').kind, 'allow', 'relative prefix with slash');
	assert.equal(relDecide('allowedish').kind, 'deny', 'relative sibling never hits');
});

await check('16) exec-carried session cwd beats the listener workspace (no marker)', async () => {
	const p0aPolicy = normalizeGuard({ mode: 'deny', scopes: [{ name: 'gongbu-shangshu*', write: ['allowed'] }], askTools: [] });
	const { audit, listen } = mkListener(p0aPolicy);
	const wsRoot = path.join(os.tmpdir(), 'cabinet-p0a-ws');
	const exec = makeExec('write', { file_path: 'allowed/ok.txt' });
	// DSH 0.3: Session carries creation meta with cwd (dsh-session types.d.ts).
	exec.agent.session = { meta: { cwd: wsRoot } };
	const decision = await listen(exec, next);
	assert.equal(decision.kind, 'allow', 'session workspace resolves the relative write into scope');
	const [entry] = audit.recent();
	assert.ok(entry.target.startsWith(wsRoot + path.sep), `target must resolve under exec cwd, got ${entry.target}`);
	assert.ok(!entry.target.startsWith(workspace + path.sep), 'service cwd must not be used while exec carries cwd');
	assert.ok(!entry.reason.includes('workspace=process-cwd-fallback'), 'no marker when exec carries cwd');
});

await check('17) exec without cwd falls back and the audit reason is marked', async () => {
	const p0aPolicy = normalizeGuard({ mode: 'deny', scopes: [{ name: 'gongbu-shangshu*', write: ['allowed'] }], askTools: [] });
	const { audit, listen } = mkListener(p0aPolicy);
	const decision = await listen(makeExec('write', { file_path: 'allowed/ok.txt' }), next);
	assert.equal(decision.kind, 'allow', 'fallback workspace still judges the relative write');
	const [entry] = audit.recent();
	assert.ok(entry.target.startsWith(workspace + path.sep), `target resolves under the fallback workspace, got ${entry.target}`);
	assert.ok(entry.reason.includes('workspace=process-cwd-fallback'), `audit reason must carry the fallback marker, got ${entry.reason}`);
});

await check('18) verify whitelist: DSH_HOME only on the pinned cabinet-audit.jsonl sink line', () => {
	// The whitelist regex verify.mjs enforces; a second DSH_HOME read anywhere
	// else in index.js (comment, import, other path join) must fail it.
	const auditSinkLine = /^\tconst auditFile = \(\) => path\.join\(process\.env\.DSH_HOME \|\| path\.join\(os\.homedir\(\), '\.dsh'\), 'logs', 'cabinet-audit\.jsonl'\);$/;
	const indexSrc = fs.readFileSync(path.join(ROOT, 'index.js'), 'utf8');
	const dshHomeLines = indexSrc.split(/\r?\n/).filter((line) => line.includes('DSH_HOME'));
	assert.ok(dshHomeLines.length >= 2, `distill + audit sink lines expected, got ${dshHomeLines.length}`);
	const misplaced = dshHomeLines.filter((line) => !auditSinkLine.test(line) && !/cabinet-experience\.jsonl/.test(line));
	assert.deepEqual(misplaced, [], `DSH_HOME outside the pinned sink lines: ${misplaced.join(' | ')}`);
	// Negative: a smuggled line fails the anchored regex.
	const smuggled = "\tconst other = path.join(process.env.DSH_HOME, 'x');";
	assert.equal(auditSinkLine.test(smuggled), false, 'anchored regex rejects any non-sink DSH_HOME line');
});

assert.equal(normalizeGuard(undefined), null);
assert.equal(normalizeGuard({ mode: 'off' }), null);
assert.equal(guardDecide(makeExec('read', {}), denyPolicy, workspace).audited, false);

assert.equal(passed, 18);
console.log(`test-guard: ${passed}/18 PASS`);
