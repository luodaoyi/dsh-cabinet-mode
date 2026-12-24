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
 *     (JSONL append lands in a temp DSH_HOME, in order) + 200 cap
 *  9. bash is never path-judged: allow + audited:false (未审计), not refused
 * 10. unwritable DSH_HOME → write denied fail-closed, ring records it, no JSONL
 * 11. sink down → available pre-check denies the NEXT write before any ask
 * 12-14. config → env → file fallback priority (guard field, CABINET_GUARD)
 * 15. trailing separators: /tmp/out equals /tmp/out/, /tmp/outside never hits
 * 16. workspace order: workingDirectory.ensure wins (official 0.3 resolution)
 * 17. workspace order: session header.cwd when the service is absent
 * 18. no workspace source → service-cwd fallback, audit marker present
 * 19. verify whitelist: DSH_HOME only on the pinned distill+audit sink lines
 * 20. symlinked ancestor inside the prefix pointing OUTSIDE + new file → deny
 *     (nearest-existing-ancestor realpath; lexical fallback would allow it)
 * 21. target reached through a symlink INTO an allowed prefix → allow
 * 22. apply_patch multi-file: every path inside the prefix → allow
 * 23. apply_patch with one out-of-scope path → deny naming that path
 * 24. apply_patch parsing no file header → deny fail-closed
 * 25. mode=ask with an unwritable DSH_HOME → deny (the ask audit row must
 *     persist first; no unaudited approval round-trip)
 * 26. indented header mixed with a legal one → deny naming the indented
 *     out-of-scope path (host parser trims per line — dsh-fs-patch parse.ts)
 * 27. a patch consisting only of an indented header → deny (extracted, out
 *     of scope), never silently skipped
 * 28. askTools non-write tool (bash) + unwritable DSH_HOME → deny (every
 *     ask row must persist, not just write-class asks)
 * 29. U+0085 (NEL) indented header mixed with a legal one → deny naming the
 *     out-of-scope path (host trim uses /\p{White_Space}/, JS trim does not
 *     strip NEL — the guard must match the host parser)
 * 30. patch with only a U+0085-indented header → deny (extracted, judged)
 * 31. dangling symlink inside the prefix pointing OUTSIDE (target absent)
 *     → deny (asura MEDIUM #1: lstat/readlink resolve the link destination)
 * 32. dangling symlink whose destination is INSIDE an allowed prefix → allow
 * 33. symlink cycle → the decision terminates (40-hop cap, no hang)
 * 34. edit with multiple edits[].path all in scope → allow (MEDIUM #2)
 * 35. edits containing one out-of-scope path → deny naming that path
 * 36. edits with no parseable path → deny fail-closed
 * 37. >40 non-existent path components below the dangling link → the
 *     walk-up is NOT hop-capped, the link is still reached and resolved:
 *     out-of-scope destination is denied (symlink budget counts links only)
 * 38. symlink + `..` (asura MEDIUM): `allowed/out/../x.txt` with
 *     allowed/out -> outside-dir — `..` must step over the REAL resolved
 *     path, never the pre-folded lexical one → deny
 * 39. plain `..` without symlinks (`allowed/sub/../ok.txt`) still resolves
 *     to the in-scope file → allow
 * 40. win32 root handling (path.parse root, injectable path module): drive
 *     letter and UNC paths resolve with the correct root and never a
 *     `\C:`-style mangled prefix — win32 resolution must not depend on the
 *     host posix separator
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	normalizeGuard, resolveCabinetField, cabinetConfigFile,
	guardDecide, guardMemberOf, guardTrim, guardCanonical,
	createGuardAudit,
	makeCabinetGuardListener
} from '../index.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'cabinet-guard-'));
const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'cabinet-guard-out-'));
process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cabinet-guard-home-'));
// Temp dirs are removed on a normal exit (assertion failures still keep them
// for post-mortem; the process exits non-zero either way).
process.on('exit', () => {
	for (const dir of [workspace, outside, process.env.DSH_HOME]) {
		try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
	}
});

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
const mkListener = (policy, { ctx = mkCtx(), namesOf, workingDirectory } = {}) => {
	const audit = createGuardAudit();
	const boundCtx = {
		get: (key) => {
			if (key === 'subagents' && namesOf !== undefined) return { namesOf };
			if (key === 'workingDirectory' && workingDirectory !== undefined) return workingDirectory;
			return ctx.get(key);
		}
	};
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

await check('16) workspace order: workingDirectory.ensure wins (official 0.3 resolution)', async () => {
	const p0aPolicy = normalizeGuard({ mode: 'deny', scopes: [{ name: 'gongbu-shangshu*', write: ['allowed'] }], askTools: [] });
	const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cabinet-p0a-ws-'));
	try {
		let ensureCalls = 0;
		const { audit, listen } = mkListener(p0aPolicy, {
			workingDirectory: { ensure: async (agent, signal) => { ensureCalls += 1; assert.equal(agent.id, 'gongbu-shangshu'); assert.equal(signal, undefined); return wsRoot; } }
		});
		const exec = makeExec('write', { file_path: 'allowed/ok.txt' });
		const decision = await listen(exec, next);
		assert.equal(decision.kind, 'allow', 'ensure-provided workspace resolves the relative write into scope');
		assert.equal(ensureCalls, 1, 'official resolution used');
		const [entry] = audit.recent();
		assert.ok(entry.target.startsWith(wsRoot + path.sep), `target must resolve under ensure cwd, got ${entry.target}`);
		assert.ok(!entry.reason.includes('workspace=process-cwd-fallback'), 'no marker when ensure resolves');
	} finally {
		fs.rmSync(wsRoot, { recursive: true, force: true });
	}
});

await check('17) workspace order: session header.cwd when the service is absent', async () => {
	const p0aPolicy = normalizeGuard({ mode: 'deny', scopes: [{ name: 'gongbu-shangshu*', write: ['allowed'] }], askTools: [] });
	const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cabinet-header-ws-'));
	try {
		const { audit, listen } = mkListener(p0aPolicy, { ctx: { get: () => undefined } });
		const exec = makeExec('write', { file_path: 'allowed/ok.txt' });
		exec.agent.session = { header: { cwd: wsRoot } };
		const decision = await listen(exec, next);
		assert.equal(decision.kind, 'allow', 'header cwd resolves the relative write into scope');
		const [entry] = audit.recent();
		assert.ok(entry.target.startsWith(wsRoot + path.sep), `target must resolve under header cwd, got ${entry.target}`);
		assert.ok(!entry.reason.includes('workspace=process-cwd-fallback'), 'no marker when header carries cwd');
	} finally {
		fs.rmSync(wsRoot, { recursive: true, force: true });
	}
});

await check('18) no workspace source → service-cwd fallback, audit marker present', async () => {
	const p0aPolicy = normalizeGuard({ mode: 'deny', scopes: [{ name: 'gongbu-shangshu*', write: ['allowed'] }], askTools: [] });
	const { audit, listen } = mkListener(p0aPolicy, { ctx: { get: () => undefined } });
	const decision = await listen(makeExec('write', { file_path: 'allowed/ok.txt' }), next);
	assert.equal(decision.kind, 'allow', 'fallback workspace still judges the relative write');
	const [entry] = audit.recent();
	assert.ok(entry.target.startsWith(workspace + path.sep), `target resolves under the fallback workspace, got ${entry.target}`);
	assert.ok(entry.reason.includes('workspace=process-cwd-fallback'), `audit reason must carry the fallback marker, got ${entry.reason}`);
});

await check('19) verify whitelist: DSH_HOME only on the pinned distill+audit sink lines', () => {
	// The dual-anchor whitelist verify.mjs enforces; a second DSH_HOME read
	// anywhere else in index.js (comment, import, other path join) must fail it.
	const distillSinkLine = /^\treturn path\.join\(process\.env\.DSH_HOME \|\| path\.join\(os\.homedir\(\), '\.dsh'\), 'logs', 'cabinet-experience\.jsonl'\);$/;
	const auditSinkLine = /^\tconst auditFile = \(\) => path\.join\(process\.env\.DSH_HOME \|\| path\.join\(os\.homedir\(\), '\.dsh'\), 'logs', 'cabinet-audit\.jsonl'\);$/;
	const indexSrc = fs.readFileSync(path.join(ROOT, 'index.js'), 'utf8');
	const dshHomeLines = indexSrc.split(/\r?\n/).filter((line) => line.includes('DSH_HOME'));
	assert.ok(dshHomeLines.length >= 2, `distill + audit sink lines expected, got ${dshHomeLines.length}`);
	const misplaced = dshHomeLines.filter((line) => !distillSinkLine.test(line) && !auditSinkLine.test(line));
	assert.deepEqual(misplaced, [], `DSH_HOME outside the pinned sink lines: ${misplaced.join(' | ')}`);
	// Negative: a smuggled line fails the anchored regex.
	const smuggled = "\tconst other = path.join(process.env.DSH_HOME, 'x');";
	assert.equal(auditSinkLine.test(smuggled), false, 'anchored regex rejects any non-sink DSH_HOME line');
});

await check('20) symlinked ancestor inside the prefix pointing OUTSIDE + new file → deny (P0)', async () => {
	// workspace/link → outside (an allowed prefix directory relocated by symlink).
	// The new file does not exist, so a plain realpath of the whole target
	// fails; the nearest-existing-ancestor resolution must see through the
	// symlink and refuse the out-of-scope write the lexical path would allow.
	const link = path.join(workspace, 'link');
	try { fs.rmSync(link, { force: true }); } catch { /* absent */ }
	fs.symlinkSync(outside, link, 'dir');
	const policy = normalizeGuard({ mode: 'deny', scopes: [{ name: 'gongbu-shangshu*', write: ['.'] }], askTools: [] });
	const decision = guardDecide({ name: 'write', arguments: { file_path: 'link/new.txt' }, agent: { id: 'gongbu-shangshu' } }, policy, workspace);
	assert.equal(decision.kind, 'deny', `symlink escape must be denied, got ${decision.kind}: ${decision.reason}`);
	assert.ok(String(decision.target).startsWith(fs.realpathSync(outside)), `judged by real location, got ${decision.target}`);
});

await check('21) target reached through a symlink INTO an allowed prefix → allow', async () => {
	// scope points at the real directory; the model writes through the
	// symlinked spelling — both must canonicalize to the same location.
	const link = path.join(workspace, 'inlink');
	try { fs.rmSync(link, { force: true }); } catch { /* absent */ }
	fs.mkdirSync(path.join(workspace, 'cabinet-fork'), { recursive: true });
	fs.symlinkSync(path.join(workspace, 'cabinet-fork'), link, 'dir');
	const policy = normalizeGuard({ mode: 'deny', scopes: [{ name: 'gongbu-shangshu*', write: ['cabinet-fork/'] }], askTools: [] });
	const decision = guardDecide({ name: 'write', arguments: { file_path: 'inlink/ok.txt' }, agent: { id: 'gongbu-shangshu' } }, policy, workspace);
	assert.equal(decision.kind, 'allow', `symlink into scope must be allowed, got ${decision.kind}: ${decision.reason}`);
});

await check('22) apply_patch multi-file: every path inside the prefix → allow', () => {
	const policy = normalizeGuard({ mode: 'deny', scopes: [{ name: 'gongbu-shangshu*', write: ['cabinet-fork/'] }], askTools: [] });
	const input = [
		'*** Begin Patch',
		'*** Add File: cabinet-fork/a.txt',
		'+one',
		'*** Update File: cabinet-fork/b.txt',
		'@@ -1 +1 @@',
		'-old',
		'+new',
		'*** End Patch'
	].join('\n');
	const decision = guardDecide({ name: 'apply_patch', arguments: { input }, agent: { id: 'gongbu-shangshu' } }, policy, workspace);
	assert.equal(decision.kind, 'allow', decision.reason);
	assert.ok(Array.isArray(decision.target), 'multi-path target recorded as array');
	assert.equal(decision.target.length, 2);
});

await check('23) apply_patch with one out-of-scope path → deny naming that path', () => {
	const policy = normalizeGuard({ mode: 'deny', scopes: [{ name: 'gongbu-shangshu*', write: ['cabinet-fork/'] }], askTools: [] });
	const input = [
		'*** Begin Patch',
		'*** Add File: cabinet-fork/ok.txt',
		'+in',
		'*** Add File: elsewhere/leak.txt',
		'+out',
		'*** End Patch'
	].join('\n');
	const decision = guardDecide({ name: 'apply_patch', arguments: { input }, agent: { id: 'gongbu-shangshu' } }, policy, workspace);
	assert.equal(decision.kind, 'deny', 'one bad path refuses the whole patch');
	assert.match(decision.reason, /elsewhere\/leak\.txt/);
	assert.ok(!/cabinet-fork\/ok\.txt/.test(decision.reason.split('允许范围')[0]), 'only the offending path is listed as bad');
});

await check('24) apply_patch parsing no file header → deny fail-closed', () => {
	const policy = normalizeGuard({ mode: 'deny', scopes: [{ name: 'gongbu-shangshu*', write: ['cabinet-fork/'] }], askTools: [] });
	const decision = guardDecide({ name: 'apply_patch', arguments: { input: '*** Begin Patch\nnot a header line\n*** End Patch' }, agent: { id: 'gongbu-shangshu' } }, policy, workspace);
	assert.equal(decision.kind, 'deny', 'unparseable patch is refused, never passed');
	assert.match(decision.reason, /解析不到任何文件路径/);
});

await check('25) mode=ask with an unwritable DSH_HOME → deny (ask audit must persist first)', async () => {
	const savedHome = process.env.DSH_HOME;
	const blocker = path.join(os.tmpdir(), `cabinet-guard-block3-${Date.now()}`);
	fs.writeFileSync(blocker, 'not a directory');
	process.env.DSH_HOME = blocker;
	try {
		let approvalCalls = 0;
		const { audit, listen } = mkListener(askPolicy, {
			ctx: { get: (key) => key === 'approval' ? { request: async () => { approvalCalls += 1; return 'allowed-once'; } } : mkCtx().get(key) }
		});
		// Fresh audit: the first out-of-scope write tries to append its 'ask'
		// row while available is still true, the append fails, and the guard
		// must refuse instead of launching an unaudited approval round-trip.
		const decision = await listen(makeExec('write', { file_path: 'elsewhere/x.txt' }), next);
		assert.equal(decision.kind, 'deny', 'unpersistable ask row → deny, not ask');
		assert.match(decision.reason, /审计不可用，拒绝写入/);
		assert.equal(audit.available, false, 'sink flipped by the failed ask append');
		assert.equal(approvalCalls, 0, 'no approval round-trip without an audit trail');
		const last = audit.recent(1)[0];
		assert.equal(last.decision, 'deny');
	} finally {
		process.env.DSH_HOME = savedHome;
		fs.rmSync(blocker, { force: true });
	}
});

await check('26) indented header mixed with a legal one → deny naming the indented path', () => {
	// The host parser trims every line before header recognition; a patch may
	// smuggle an indented out-of-scope header past an untrimmed extractor.
	const policy = normalizeGuard({ mode: 'deny', scopes: [{ name: 'gongbu-shangshu*', write: ['cabinet-fork/'] }], askTools: [] });
	const input = [
		'*** Begin Patch',
		'*** Add File: cabinet-fork/ok.txt',
		'+in',
		'   *** Add File: elsewhere/indented-leak.txt',
		'+smuggled',
		'*** End Patch'
	].join('\n');
	const decision = guardDecide({ name: 'apply_patch', arguments: { input }, agent: { id: 'gongbu-shangshu' } }, policy, workspace);
	assert.equal(decision.kind, 'deny', 'indented out-of-scope header must be extracted and refused');
	assert.match(decision.reason, /elsewhere\/indented-leak\.txt/);
});

await check('27) patch with only an indented header → deny (extracted, never skipped)', () => {
	const policy = normalizeGuard({ mode: 'deny', scopes: [{ name: 'gongbu-shangshu*', write: ['cabinet-fork/'] }], askTools: [] });
	const input = [
		'*** Begin Patch',
		'\t*** Add File: elsewhere/tab-leak.txt',
		'+smuggled',
		'*** End Patch'
	].join('\n');
	const decision = guardDecide({ name: 'apply_patch', arguments: { input }, agent: { id: 'gongbu-shangshu' } }, policy, workspace);
	assert.equal(decision.kind, 'deny', 'indented header is extracted and judged, not ignored');
	assert.match(decision.reason, /elsewhere\/tab-leak\.txt/);
});

await check('28) askTools non-write tool + unwritable DSH_HOME → deny (every ask row persists)', async () => {
	const savedHome = process.env.DSH_HOME;
	const blocker = path.join(os.tmpdir(), `cabinet-guard-block4-${Date.now()}`);
	fs.writeFileSync(blocker, 'not a directory');
	process.env.DSH_HOME = blocker;
	try {
		let approvalCalls = 0;
		const bashAskPolicy = { mode: 'deny', scopes: [{ name: 'gongbu-shangshu*', write: ['cabinet-fork/'] }], askTools: ['bash'] };
		const { audit, listen } = mkListener(bashAskPolicy, {
			ctx: { get: (key) => key === 'approval' ? { request: async () => { approvalCalls += 1; return 'allowed-once'; } } : mkCtx().get(key) }
		});
		// bash is not path-judged, but askTools promotes it to ask; the ask row
		// must land first — an unpersistable row denies instead of asking.
		const decision = await listen(makeExec('bash', { command: 'ls' }), next);
		assert.equal(decision.kind, 'deny', 'non-write ask must fail closed when the audit sink cannot persist');
		assert.match(decision.reason, /审计不可用，拒绝写入/);
		assert.equal(approvalCalls, 0, 'no approval round-trip without an audit trail');
		const last = audit.recent(1)[0];
		assert.equal(last.decision, 'deny');
	} finally {
		process.env.DSH_HOME = savedHome;
		fs.rmSync(blocker, { force: true });
	}
});

assert.equal(normalizeGuard(undefined), null);
assert.equal(normalizeGuard({ mode: 'off' }), null);
assert.equal(guardDecide(makeExec('read', {}), denyPolicy, workspace).audited, false);

await check('29) U+0085-indented header mixed with a legal one → deny naming the path', () => {
	const policy = normalizeGuard({ mode: 'deny', scopes: [{ name: 'gongbu-shangshu*', write: ['cabinet-fork/'] }], askTools: [] });
	const input = [
		'*** Begin Patch',
		'*** Add File: cabinet-fork/ok.txt',
		'+in',
		'\u0085*** Add File: /etc/nel-leak.txt',
		'+smuggled',
		'*** End Patch'
	].join('\n');
	const decision = guardDecide({ name: 'apply_patch', arguments: { input }, agent: { id: 'gongbu-shangshu' } }, policy, workspace);
	assert.equal(decision.kind, 'deny', 'NEL-indented out-of-scope header must be extracted and refused');
	assert.match(decision.reason, /\/etc\/nel-leak\.txt/);
});

await check('30) patch with only a U+0085-indented header → deny (extracted, judged)', () => {
	const policy = normalizeGuard({ mode: 'deny', scopes: [{ name: 'gongbu-shangshu*', write: ['cabinet-fork/'] }], askTools: [] });
	const input = ['*** Begin Patch', '\u0085*** Add File: /etc/nel-only.txt', '+smuggled', '*** End Patch'].join('\n');
	const decision = guardDecide({ name: 'apply_patch', arguments: { input }, agent: { id: 'gongbu-shangshu' } }, policy, workspace);
	assert.equal(decision.kind, 'deny', 'NEL header is extracted and judged, not ignored');
	assert.match(decision.reason, /\/etc\/nel-only\.txt/);
	// Path values are trimmed with the same Unicode class too.
	assert.equal(guardTrim('\u0085/tmp/x\u0085'), '/tmp/x');
});

await check('31) dangling symlink inside prefix pointing OUTSIDE → deny (asura MEDIUM #1)', () => {
	// workspace/escape → outside/nowhere-here (absent): realpath fails on the
	// whole target; the link itself must be read and judged by destination.
	const escape = path.join(workspace, 'escape');
	try { fs.rmSync(escape, { force: true }); } catch { /* absent */ }
	fs.symlinkSync(path.join(outside, 'nowhere-here'), escape, 'dir');
	const policy = normalizeGuard({ mode: 'deny', scopes: [{ name: 'gongbu-shangshu*', write: ['.'] }], askTools: [] });
	const decision = guardDecide({ name: 'write', arguments: { file_path: 'escape/x.txt' }, agent: { id: 'gongbu-shangshu' } }, policy, workspace);
	assert.equal(decision.kind, 'deny', `dangling escape link must be denied, got ${decision.kind}: ${decision.reason}`);
	assert.ok(String(decision.target).startsWith(fs.realpathSync(outside)), `judged by link destination, got ${decision.target}`);
});

await check('32) dangling symlink whose destination is inside an allowed prefix → allow', () => {
	const ghostLink = path.join(workspace, 'ghost');
	try { fs.rmSync(ghostLink, { force: true }); } catch { /* absent */ }
	fs.symlinkSync(path.join(workspace, 'ghost-target'), ghostLink, 'dir');
	const policy = normalizeGuard({ mode: 'deny', scopes: [{ name: 'gongbu-shangshu*', write: ['ghost-target'] }], askTools: [] });
	const decision = guardDecide({ name: 'write', arguments: { file_path: 'ghost/x.txt' }, agent: { id: 'gongbu-shangshu' } }, policy, workspace);
	assert.equal(decision.kind, 'allow', `dangling link into scope stays allowed, got ${decision.kind}: ${decision.reason}`);
	assert.ok(String(decision.target).startsWith(fs.realpathSync(workspace) + path.sep + 'ghost-target'), `resolved to the destination, got ${decision.target}`);
});

await check('33) symlink cycle → decision terminates (40-hop cap, no hang)', () => {
	const a = path.join(workspace, 'loop-a');
	const b = path.join(workspace, 'loop-b');
	try { fs.rmSync(a, { force: true }); } catch { /* absent */ }
	try { fs.rmSync(b, { force: true }); } catch { /* absent */ }
	fs.symlinkSync('loop-b', a, 'dir');
	fs.symlinkSync('loop-a', b, 'dir');
	const policy = normalizeGuard({ mode: 'deny', scopes: [{ name: 'gongbu-shangshu*', write: ['.'] }], askTools: [] });
	const decision = guardDecide({ name: 'write', arguments: { file_path: 'loop-a/x.txt' }, agent: { id: 'gongbu-shangshu' } }, policy, workspace);
	assert.equal(decision.kind, 'deny', `unresolvable cycle must fail closed to deny instead of hanging, got: ${String(decision.kind)}`);
	assert.match(decision.reason, /无法解析/);
});

await check('34) edit with multiple edits[].path all in scope → allow (asura MEDIUM #2)', () => {
	const policy = normalizeGuard({ mode: 'deny', scopes: [{ name: 'gongbu-shangshu*', write: ['cabinet-fork/'] }], askTools: [] });
	const exec = { name: 'edit', arguments: { edits: [{ path: 'cabinet-fork/a.txt' }, { path: 'cabinet-fork/b.txt' }] }, agent: { id: 'gongbu-shangshu' } };
	const decision = guardDecide(exec, policy, workspace);
	assert.equal(decision.kind, 'allow', decision.reason);
	assert.ok(Array.isArray(decision.target) && decision.target.length === 2, `both paths recorded, got ${JSON.stringify(decision.target)}`);
});

await check('35) edits containing one out-of-scope path → deny naming that path', () => {
	const policy = normalizeGuard({ mode: 'deny', scopes: [{ name: 'gongbu-shangshu*', write: ['cabinet-fork/'] }], askTools: [] });
	const exec = { name: 'edit', arguments: { edits: [{ path: 'cabinet-fork/ok.txt' }, { path: 'elsewhere/evil.txt' }] }, agent: { id: 'gongbu-shangshu' } };
	const decision = guardDecide(exec, policy, workspace);
	assert.equal(decision.kind, 'deny', 'the second edit path must be judged, not skipped');
	assert.match(decision.reason, /elsewhere\/evil\.txt/);
});

await check('36) edits with no parseable path → deny fail-closed', () => {
	const policy = normalizeGuard({ mode: 'deny', scopes: [{ name: 'gongbu-shangshu*', write: ['cabinet-fork/'] }], askTools: [] });
	const exec = { name: 'edit', arguments: { edits: [{ replace: 'no path here' }, null] }, agent: { id: 'gongbu-shangshu' } };
	const decision = guardDecide(exec, policy, workspace);
	assert.equal(decision.kind, 'deny', 'no path means no judgment basis — refuse');
	assert.match(decision.reason, /无路径/);
});

await check('37) deep path (>40 absent components) below a dangling link still resolves → deny', () => {
	// A shared hop counter let the 45 walk-up steps exhaust the budget before
	// the loop ever reached `escape`, returning the lexical in-scope path.
	const escape = path.join(workspace, 'escape-deep');
	try { fs.rmSync(escape, { force: true }); } catch { /* absent */ }
	fs.symlinkSync(path.join(outside, 'nowhere-deep'), escape, 'dir');
	const deepSuffix = Array.from({ length: 45 }, (_, i) => `d${i}`).join('/') + '/f.txt';
	const policy = normalizeGuard({ mode: 'deny', scopes: [{ name: 'gongbu-shangshu*', write: ['.'] }], askTools: [] });
	const decision = guardDecide({ name: 'write', arguments: { file_path: `escape-deep/${deepSuffix}` }, agent: { id: 'gongbu-shangshu' } }, policy, workspace);
	assert.equal(decision.kind, 'deny', `deep walk-up must still reach the link and refuse, got ${decision.kind}: ${decision.reason}`);
	assert.ok(String(decision.target).startsWith(fs.realpathSync(outside)), `judged by link destination, got ${decision.target}`);
});

await check('38) symlink + `..` does not pre-fold: allowed/out/../x.txt → deny', () => {
	// path.resolve would fold `out/..` to `allowed/` (in scope → allow) while
	// the kernel walks allowed/out (the link) then `..` from the REAL target.
	const allowedDir = path.join(workspace, 'allowed');
	fs.mkdirSync(allowedDir, { recursive: true });
	const outLink = path.join(allowedDir, 'out');
	try { fs.rmSync(outLink, { force: true }); } catch { /* absent */ }
	fs.symlinkSync(outside, outLink, 'dir');
	const policy = normalizeGuard({ mode: 'deny', scopes: [{ name: 'gongbu-shangshu*', write: ['allowed'] }], askTools: [] });
	const decision = guardDecide({ name: 'write', arguments: { file_path: 'allowed/out/../x.txt' }, agent: { id: 'gongbu-shangshu' } }, policy, workspace);
	assert.equal(decision.kind, 'deny', `` + `..` + ` after a symlink must resolve against the real target, got ${decision.kind}: ${decision.reason}`);
	assert.ok(String(decision.target).startsWith(fs.realpathSync(path.dirname(fs.realpathSync(outside))) + path.sep) || String(decision.target).endsWith('/x.txt'), `judged after the link, got ${decision.target}`);
	assert.ok(!String(decision.target).startsWith(fs.realpathSync(allowedDir) + path.sep), 'must not be the pre-folded in-scope path');
});

await check('39) plain `..` without symlinks still resolves in scope → allow', () => {
	const allowedDir = path.join(workspace, 'allowed');
	fs.mkdirSync(path.join(allowedDir, 'sub'), { recursive: true });
	const policy = normalizeGuard({ mode: 'deny', scopes: [{ name: 'gongbu-shangshu*', write: ['allowed'] }], askTools: [] });
	const decision = guardDecide({ name: 'write', arguments: { file_path: 'allowed/sub/../ok.txt' }, agent: { id: 'gongbu-shangshu' } }, policy, workspace);
	assert.equal(decision.kind, 'allow', `plain dot-dot stays resolvable, got ${decision.kind}: ${decision.reason}`);
	assert.equal(decision.target, path.join(fs.realpathSync(allowedDir), 'ok.txt'));
});

await check('40) win32 root: drive letter and UNC parse correctly, no \\C: prefix', () => {
	const win = path.win32;
	// Drive root: `..` steps back with win32 dirname after the components split
	// on `\` — a hardcoded posix root would yield `\\C:\ws\x`.
	const drive = guardCanonical('C:\\ws\\allowed\\..\\x', win);
	assert.equal(drive, 'C:\\ws\\x', `drive root + dot-dot, got ${drive}`);
	assert.ok(!String(drive).startsWith('\\C:'), 'no mangled \\C: prefix');
	// Fresh-file tail keeps the win32 structure verbatim.
	const fresh = guardCanonical('C:\\ws\\new\\file.txt', win);
	assert.equal(fresh, 'C:\\ws\\new\\file.txt', `win32 fresh tail, got ${fresh}`);
	// UNC root parses as its own root, not a bare separator.
	const unc = guardCanonical('\\\\srv\\share\\dir\\..\\f.txt', win);
	assert.equal(unc, '\\\\srv\\share\\f.txt', `UNC root + dot-dot, got ${unc}`);
	assert.ok(!String(unc).startsWith('\\\\srv\\share\\\\'), 'no doubled separator after the share');
});

assert.equal(passed, 40);
console.log(`test-guard: ${passed}/40 PASS`);
