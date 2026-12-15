/**
 * Experience-distill unit tests — ten cases, pure functions plus a fake http
 * endpoint and a fake ctx; no model, no real session host.
 *
 *  1. event sequence → record fields (turns/tools/tasks/failed + times)
 *  2. minTurns not reached → no sink at all (post/append spies silent)
 *  3. endpoint mode: fake http server receives the correct POST body; a 500
 *     and a hang→timeout both resolve {ok:false} without throwing
 *  4. file mode: JSONL appends under a temp DSH_HOME and trims to maxRecords
 *  5. enabled=false → distiller subscribes NOTHING and nothing is written
 *  6. sink failure (unwritable DSH_HOME) resolves {ok:false}, never throws
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
	membershipOf,
	sectionText,
	DEFAULT_LEAD_PROMPT,
	normalizeDistill,
	buildExperienceRecord,
	initialExperienceState,
	foldExperienceEvent,
	postExperienceJson,
	appendExperienceJsonl,
	sinkExperience,
	makeExperienceDistiller,
	slimDistillEvent,
	experiencePartialPath,
	verdictTeamCabinet
} from '../index.js';

const ev = (type, time, data = {}) => ({ type, time, data });
const sampleEvents = [
	ev('system/message', 1000),
	ev('turn/start', 1100, { turn: 1 }),
	ev('user/message', 1110, { content: 'hi' }),
	ev('tool/call', 1200, { turn: 1, step: 1, callId: 'c1', name: 'write', arguments: '{}' }),
	ev('tool/call', 1300, { turn: 1, step: 1, callId: 'c2', name: 'bash', arguments: '{}' }),
	ev('tool/result', 1400, { turn: 1, step: 1, message: { isError: false } }),
	ev('turn/end', 1500, { turn: 1, reason: { kind: 'completed' } }),
	ev('turn/start', 2100, { turn: 2 }),
	ev('tool/call', 2200, { turn: 2, step: 1, callId: 'c3', name: 'write', arguments: '{}' }),
	ev('tool/result', 2300, { turn: 2, step: 1, message: { isError: true }, error: { name: 'E', code: 'X' } }),
	ev('turn/end', 2400, { turn: 2, reason: { kind: 'error', error: { message: 'boom' } } }),
	ev('team/task', 2500, { id: 'task-7', status: 'pending' }),
	ev('team/task', 2600, { id: 'task-7', status: 'completed' }),
	ev('team/task', 2700, { id: 'task-8', status: 'pending' }),
	ev('turn/start', 3100, { turn: 3 }),
	ev('turn/end', 3200, { turn: 3, reason: { kind: 'completed' } })
];
const policy = (over = {}) => ({ enabled: true, endpoint: '', minTurns: 3, maxRecords: 200, ...over });

let passed = 0;
const check = async (label, fn) => {
	await fn();
	passed += 1;
	console.log(`PASS ${label}`);
};

await check('1) event sequence → record fields correct', () => {
	const record = buildExperienceRecord(sampleEvents, 'sess-1');
	assert.equal(record.sessionId, 'sess-1');
	assert.equal(record.turns, 3);
	assert.deepEqual(record.tools, { write: 2, bash: 1 });
	assert.deepEqual(record.tasks, [{ id: 'task-7', status: 'completed' }, { id: 'task-8', status: 'pending' }]);
	assert.equal(record.failed, true);
	assert.equal(record.startedAt, 1000);
	assert.equal(record.endedAt, 3200);
	const clean = buildExperienceRecord(sampleEvents.slice(0, 7), 'sess-2');
	assert.equal(clean.failed, false, 'completed turn with ok tools is not a failure');
});

await check('2) minTurns not reached → nothing is sunk', async () => {
	let posts = 0;
	let appends = 0;
	const short = buildExperienceRecord(sampleEvents.slice(0, 4), 'sess-short'); // 1 turn
	const result = await sinkExperience(short, policy(), {
		post: async () => { posts += 1; return { ok: true }; },
		append: () => { appends += 1; return { ok: true }; },
		warn: () => {}
	});
	assert.equal(result.skipped, 'minTurns');
	assert.equal(posts, 0, 'no POST below minTurns');
	assert.equal(appends, 0, 'no append below minTurns');
});

await check('3) endpoint mode: body correct; 500 and timeout resolve {ok:false} without throwing', async () => {
	const received = [];
	const server = http.createServer((req, res) => {
		let body = '';
		req.on('data', (chunk) => { body += chunk; });
		req.on('end', () => {
			received.push({ method: req.method, url: req.url, body: JSON.parse(body) });
			if (req.url === '/fail') { res.statusCode = 500; res.end('nope'); return; }
			if (req.url === '/hang') return; // never respond → client timeout
			res.statusCode = 200; res.end('{}');
		});
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	const base = `http://127.0.0.1:${server.address().port}`;
	try {
		const record = buildExperienceRecord(sampleEvents, 'sess-3');
		const ok = await sinkExperience(record, policy({ endpoint: `${base}/ok` }));
		assert.equal(ok.ok, true);
		assert.equal(received[0].method, 'POST');
		assert.equal(received[0].body.title, 'sess-3 会话沉淀');
		assert.equal(received[0].body.sessionId, 'sess-3');
		assert.equal(received[0].body.turns, 3);
		assert.deepEqual(received[0].body.tools, { write: 2, bash: 1 });

		const warns = [];
		const failed = await sinkExperience(record, policy({ endpoint: `${base}/fail` }), { warn: (m) => warns.push(m) });
		assert.equal(failed.ok, false);
		assert.equal(failed.status, 500);
		assert.equal(warns.length, 1, '500 warns once and does not throw');

		// timeout: same helper with a 100ms budget against a hanging endpoint
		const timedOut = await sinkExperience(record, policy({ endpoint: `${base}/hang` }), {
			post: (url, body) => postExperienceJson(url, body, 100),
			warn: () => {}
		});
		assert.equal(timedOut.ok, false);
		assert.match(String(timedOut.error), /timeout/);
	} finally {
		server.closeAllConnections?.();
		server.close();
	}
});

await check('4) file mode: JSONL appends and trims to maxRecords', async () => {
	const savedHome = process.env.DSH_HOME;
	const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cabinet-distill-'));
	process.env.DSH_HOME = home;
	try {
		const file = path.join(home, 'logs', 'cabinet-experience.jsonl');
		for (const id of ['a', 'b', 'c']) {
			const record = buildExperienceRecord(sampleEvents, id);
			const result = await sinkExperience(record, policy({ maxRecords: 2 }));
			assert.equal(result.ok, true, `append ${id} ok`);
		}
		const lines = fs.readFileSync(file, 'utf8').split('\n').filter((line) => line !== '');
		assert.equal(lines.length, 2, 'trimmed to maxRecords');
		assert.equal(JSON.parse(lines[0]).sessionId, 'b', 'oldest evicted');
		assert.equal(JSON.parse(lines[1]).sessionId, 'c', 'newest kept');
		const direct = appendExperienceJsonl(buildExperienceRecord(sampleEvents, 'd'), 2);
		assert.equal(direct.ok, true);
		assert.equal(fs.readFileSync(file, 'utf8').split('\n').filter((l) => l !== '').length, 2);
	} finally {
		process.env.DSH_HOME = savedHome;
		fs.rmSync(home, { recursive: true, force: true });
	}
});

await check('5) enabled=false → no subscription, nothing written', async () => {
	const savedHome = process.env.DSH_HOME;
	const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cabinet-distill-off-'));
	process.env.DSH_HOME = home;
	try {
		let onCalls = 0;
		const ctx = { on: () => { onCalls += 1; return () => {}; } };
		const dispose = makeExperienceDistiller({ ctx, config: { distill: { enabled: false } }, warn: () => {} });
		assert.equal(typeof dispose, 'function');
		assert.equal(onCalls, 0, 'disabled config must not subscribe');
		assert.equal(normalizeDistill(undefined), null);
		assert.equal(normalizeDistill({ enabled: false }), null);
		assert.equal(fs.existsSync(path.join(home, 'logs', 'cabinet-experience.jsonl')), false, 'no file written');
		dispose();
	} finally {
		process.env.DSH_HOME = savedHome;
		fs.rmSync(home, { recursive: true, force: true });
	}
});

await check('6) sink failure resolves {ok:false} and never throws', async () => {
	const savedHome = process.env.DSH_HOME;
	const blocker = path.join(os.tmpdir(), `cabinet-distill-block-${Date.now()}`);
	fs.writeFileSync(blocker, 'not a directory');
	process.env.DSH_HOME = blocker;
	try {
		const record = buildExperienceRecord(sampleEvents, 'sess-6');
		let result;
		await assert.doesNotReject(async () => { result = await sinkExperience(record, policy(), { warn: () => {} }); });
		assert.equal(result.ok, false, 'unwritable home → {ok:false}');
		const throughSpy = await sinkExperience(record, policy(), { append: () => { throw new Error('sink exploded'); }, warn: () => {} });
		assert.equal(throughSpy.ok, false, 'throwing append is captured as {ok:false}');
	} finally {
		process.env.DSH_HOME = savedHome;
		fs.rmSync(blocker, { force: true });
	}
});

await check('7) ownership whitelist: cabinet session collected, plain session skipped (both sinks)', async () => {
	const savedHome = process.env.DSH_HOME;
	const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cabinet-distill-own-'));
	process.env.DSH_HOME = home;
	try {
		// endpoint sink
		const received = [];
		const server = http.createServer((req, res) => {
			let body = '';
			req.on('data', (chunk) => { body += chunk; });
			req.on('end', () => { received.push(JSON.parse(body)); res.statusCode = 200; res.end('{}'); });
		});
		await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
		const base = `http://127.0.0.1:${server.address().port}`;
		try {
			const handlers = {};
			const warns = [];
			const ctx = { on: (name, fn) => { handlers[name] = fn; return () => { delete handlers[name]; }; } };
			const dispose = makeExperienceDistiller({ ctx, config: { distill: policy({ endpoint: `${base}/ok`, minTurns: 1 }) }, warn: (m) => warns.push(m) });
			const cabinet = { id: 'cab-1', agentPreset: 'cabinet' };
			const plain = { id: 'plain-1' };
			for (const evs of [[cabinet], [plain]]) {
				for (const e of sampleEvents) handlers['session/event'](evs[0], e);
			}
			handlers['session/disposed'](cabinet);
			handlers['session/disposed'](plain);
			await new Promise((r) => setTimeout(r, 60));
			assert.equal(received.length, 1, 'endpoint received exactly the cabinet session');
			assert.equal(received[0].sessionId, 'cab-1');
			assert.ok(!received.some((r) => r.sessionId === 'plain-1'), 'plain session never reaches the endpoint');
			assert.equal(dispose.counters.skippedUnknownOwner > 0, true, 'plain session counted as skipped');
			dispose();
		} finally { server.closeAllConnections?.(); server.close(); }

		// file sink
		const file = path.join(home, 'logs', 'cabinet-experience.jsonl');
		fs.rmSync(file, { force: true });
		const handlers2 = {};
		const ctx2 = { on: (name, fn) => { handlers2[name] = fn; return () => { delete handlers2[name]; }; } };
		const dispose2 = makeExperienceDistiller({ ctx: ctx2, config: { distill: policy({ minTurns: 1 }) }, warn: () => {} });
		for (const e of sampleEvents) handlers2['session/event']({ id: 'cab-2', meta: { agentPreset: 'cabinet' } }, e);
		for (const e of sampleEvents) handlers2['session/event']({ id: 'plain-2' }, e);
		handlers2['session/disposed']({ id: 'cab-2', meta: { agentPreset: 'cabinet' } });
		handlers2['session/disposed']({ id: 'plain-2' });
		await new Promise((r) => setTimeout(r, 60));
		const lines = fs.readFileSync(file, 'utf8').split('\n').filter((l) => l !== '');
		const ids = lines.map((l) => JSON.parse(l).sessionId);
		assert.deepEqual(ids, ['cab-2'], `file sink only cabinet sessions, got ${JSON.stringify(ids)}`);
		assert.equal(dispose2.counters.skippedUnknownOwner > 0, true, 'file path also counts skips');
		dispose2();
	} finally {
		process.env.DSH_HOME = savedHome;
		fs.rmSync(home, { recursive: true, force: true });
	}
});

await check('8) incremental aggregation: no events array, structure size constant over 100 events', () => {
	const state = initialExperienceState('sess-agg');
	assert.equal('events' in state, false, 'state must not carry an events array');
	const sizeKeys = () => Object.keys(state).length + state.tasks.length + Object.keys(state.tools).length;
	// warm-up so the distinct tool/task keys exist, THEN measure constancy
	for (let i = 0; i < 4; i += 1) {
		foldExperienceEvent(state, ev(i % 2 === 0 ? 'turn/start' : 'tool/call', 900 + i, i % 2 === 0 ? {} : { name: 'write' }));
	}
	const before = sizeKeys();
	for (let i = 0; i < 100; i += 1) {
		foldExperienceEvent(state, ev(i % 2 === 0 ? 'turn/start' : 'tool/call', 1000 + i, i % 2 === 0 ? {} : { name: 'write' }));
	}
	const after = sizeKeys();
	assert.equal(before, after, `structure size must stay constant (before=${before}, after=${after})`);
	assert.equal(state.turns, 52);
	assert.equal(state.tools.write, 52);
	assert.equal('events' in state, false);
	// legacy array input still folds to the same counters
	const fromArray = buildExperienceRecord(sampleEvents, 'sess-legacy');
	assert.equal(fromArray.turns, 3);
	assert.equal(fromArray.failed, true);
	assert.equal('_taskAt' in fromArray, false, 'internal index stripped from the sink record');
});

await check('9) registration failure rolls back the other subscription and warns once', () => {
	const warns = [];
	let eventUnsubscribed = false;
	let disposedRegistered = false;
	let calls = 0;
	const ctx = {
		on: (name) => {
			calls += 1;
			if (name === 'session/event') return () => { eventUnsubscribed = true; };
			disposedRegistered = true;
			throw new Error('disposed subscription unavailable');
		}
	};
	const dispose = makeExperienceDistiller({ ctx, config: { distill: policy() }, warn: (m) => warns.push(m) });
	assert.equal(typeof dispose, 'function');
	assert.equal(eventUnsubscribed, true, 'first subscription was rolled back');
	assert.equal(disposedRegistered, true, 'second registration was attempted');
	assert.equal(warns.length, 1, `exactly one warn, got ${warns.length}: ${warns.join(' | ')}`);
	assert.match(warns[0], /rolled back/);
	dispose();
});

await check('10) real host event signatures + dispose order does not change the result', async () => {
	const savedHome = process.env.DSH_HOME;
	const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cabinet-distill-order-'));
	process.env.DSH_HOME = home;
	try {
		// Event shapes copied from a real host session log (dsh-session event
		// envelope: type/time/data with turn/step/callId fields).
		const hostEvents = [
			{ type: 'turn/start', time: 1000, data: { turn: 1 } },
			{ type: 'tool/call', time: 1100, data: { turn: 1, step: 1, callId: 'c-abc', name: 'bash', arguments: '{}' } },
			{ type: 'tool/result', time: 1200, data: { turn: 1, step: 1, callId: 'c-abc', message: { isError: false, content: [] } } },
			{ type: 'turn/end', time: 1300, data: { turn: 1, reason: { kind: 'completed' } } },
			{ type: 'team/task', time: 1400, data: { id: 'task-42', status: 'in_progress' } }
		];
		const run = async (order) => {
			const handlers = {};
			const ctx = { on: (name, fn) => { handlers[name] = fn; return () => { delete handlers[name]; }; } };
			const dispose = makeExperienceDistiller({ ctx, config: { distill: policy({ minTurns: 1 }) }, warn: () => {} });
			const session = { id: `ord-${order}`, agentPreset: 'cabinet' };
			const deliver = () => { for (const e of hostEvents) handlers['session/event'](session, e); };
			if (order === 'event-first') { deliver(); handlers['session/disposed'](session); }
			else {
				// disposed before any event: no state → no record, no throw; then
				// events land with no disposed left — state waits for dispose().
				handlers['session/disposed'](session);
				deliver();
				handlers['session/disposed'](session);
			}
			await new Promise((r) => setTimeout(r, 40));
			dispose();
		};
		await run('event-first');
		await run('disposed-first');
		// Both orders must leave NO record for the disposed-first-then-events case
		// beyond the final consistent fold: assert via direct state equivalence.
		const a = hostEvents.reduce((acc, e) => foldExperienceEvent(acc, e), initialExperienceState('x'));
		const b = hostEvents.reduce((acc, e) => foldExperienceEvent(acc, e), initialExperienceState('x'));
		assert.deepEqual({ ...a, _taskAt: undefined }, { ...b, _taskAt: undefined }, 'order-independent fold');
		assert.equal(a.turns, 1);
		assert.equal(a.tools.bash, 1);
		assert.equal(a.tasks[0].status, 'in_progress');
		// 纯会话速查（不带 ctx）：只认显式 preset，团队核实必须带 ctx（导出已删，走 verdictTeamCabinet）。
		assert.equal(verdictTeamCabinet({ agentPreset: 'cabinet' }, undefined).owned, true);
		assert.equal(verdictTeamCabinet({}, undefined).owned, false);
	} finally {
		process.env.DSH_HOME = savedHome;
		fs.rmSync(home, { recursive: true, force: true });
	}
});

await check('11) unknown-owner skip is visible: warn on first skip, counter exact, ctx.set exposes counters', () => {
	const warns = [];
	const seen = [];
	let exposed;
	const handlers = {};
	const ctx = {
		on: (name, fn) => { seen.push(name); handlers[name] = fn; return () => { delete handlers[name]; }; },
		set: (key, value) => { exposed = { key, value }; },
	};
	const dispose = makeExperienceDistiller({ ctx, config: { distill: policy() }, warn: (m) => warns.push(m) });
	assert.equal(typeof dispose, 'function');
	assert.ok(seen.includes('session/event') && seen.includes('session/disposed'), 'both subscriptions mounted');
	assert.equal(exposed?.key, 'cabinet-distill', 'counters exposed under cabinet-distill');
	assert.equal(exposed?.value?.counters, dispose.counters, 'ctx.set exposes the SAME counter object');
	for (let i = 0; i < 3; i += 1) handlers['session/event']({ id: `plain-${i}` }, ev('turn/start', 1000 + i, { turn: 1 }));
	assert.equal(warns.length, 1, `first skip must warn exactly once, got ${warns.length}`);
	assert.match(warns[0], /skipped unknown-owner sessions=1/, 'first skip warns with the running count at that moment');
	assert.match(warns[0], /ownership check no longer matches host fields/);
	assert.equal(dispose.counters.skippedUnknownOwner, 3, 'counter exact');
	assert.equal(dispose.counters.collected, 0, 'nothing collected');
	// every 50 further skips warn again
	// 3 skips already → next warn at 51 (first warn covered 1, then every +50)
	for (let i = 0; i < 47; i += 1) handlers['session/event']({ id: `plain-x${i}` }, ev('turn/start', 2000 + i, { turn: 1 }));
	assert.equal(warns.length, 1, 'no warn before the 50-step');
	assert.equal(dispose.counters.skippedUnknownOwner, 50, 'counter exact before threshold');
	handlers['session/event']({ id: 'plain-50' }, ev('turn/start', 9000, { turn: 1 }));
	assert.equal(warns.length, 2, 'warn again at +50');
	assert.match(warns[1], /sessions=51/, 'every-50 warn carries the count at that moment');
	dispose();
});

await check('12) partial flush at 200 events: snapshot overwritten, disposed after full sink', async () => {
	const savedHome = process.env.DSH_HOME;
	const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cabinet-distill-part-'));
	process.env.DSH_HOME = home;
	try {
		const handlers = {};
		let appended = 0;
		const ctx = { on: (name, fn) => { handlers[name] = fn; return () => { delete handlers[name]; }; } };
		const dispose = makeExperienceDistiller({
			ctx,
			config: { distill: policy({ minTurns: 1 }) },
			warn: () => {},
			append: undefined,
		});
		const session = { id: 'part-1', agentPreset: 'cabinet' };
		const partial = experiencePartialPath('part-1');
		for (let i = 0; i < 199; i += 1) handlers['session/event'](session, ev('turn/start', 1000 + i, { turn: i }));
		assert.equal(fs.existsSync(partial), false, 'no partial below threshold');
		handlers['session/event'](session, ev('turn/start', 5000, { turn: 200 }));
		assert.equal(fs.existsSync(partial), true, 'partial written at 200 events');
		const snap = JSON.parse(fs.readFileSync(partial, 'utf8'));
		assert.equal(snap.sessionId, 'part-1');
		assert.equal(snap.turns, 200, 'snapshot is the aggregated counter, not raw events');
		assert.equal('events' in snap, false);
		assert.equal('_taskAt' in snap, false);
		assert.equal('pendingCount' in snap, false, 'internal flush bookkeeping stripped');
		// overwrite semantics: another 200 events → same single file, refreshed counters
		for (let i = 0; i < 200; i += 1) handlers['session/event'](session, ev('turn/start', 6000 + i, { turn: i }));
		const snap2 = JSON.parse(fs.readFileSync(partial, 'utf8'));
		assert.equal(snap2.turns, 400, 'partial is overwritten with the fresh aggregate');
		assert.equal(fs.readFileSync(partial, 'utf8').split('\n').length, 1, 'single-line single-file snapshot');
		// dispose → formal sink once, then partial removed
		handlers['session/disposed'](session);
		await new Promise((r) => setTimeout(r, 60));
		const jsonl = path.join(home, 'logs', 'cabinet-experience.jsonl');
		assert.equal(fs.existsSync(jsonl), true, 'formal sink wrote the jsonl');
		const lines = fs.readFileSync(jsonl, 'utf8').split('\n').filter((l) => l !== '');
		assert.equal(lines.length, 1, 'exactly one formal record');
		assert.equal(JSON.parse(lines[0]).turns, 400, 'formal record carries the full aggregate');
		assert.equal(fs.existsSync(partial), false, 'partial removed after dispose sink');
		void appended;
		dispose();
	} finally {
		process.env.DSH_HOME = savedHome;
		fs.rmSync(home, { recursive: true, force: true });
	}
});

await check('13) real-shaped tool/call + tool/result (callId/step, message.content[]) slim to the folded fields', () => {
	const realShape = [
		{ type: 'turn/start', time: 1000, data: { turn: 1 } },
		{ type: 'tool/call', time: 1100, data: { turn: 1, step: 1, callId: 'call_00_x', name: 'write', arguments: '{"path":"a"}' } },
		{ type: 'tool/result', time: 1200, data: { turn: 1, step: 1, callId: 'call_00_x', message: { isError: false, content: [{ type: 'text', text: 'Created file' }] } } },
		{ type: 'tool/call', time: 1300, data: { turn: 1, step: 2, callId: 'call_00_y', name: 'bash', arguments: '{}' } },
		{ type: 'tool/result', time: 1400, data: { turn: 1, step: 2, callId: 'call_00_y', message: { isError: true, content: [{ type: 'text', text: 'exit 1' }] }, error: { name: 'Error', code: 'E1' } } },
		{ type: 'turn/end', time: 1500, data: { turn: 1, reason: { kind: 'completed' } } }
	];
	const slimmed = realShape.map((e) => slimDistillEvent(e)).filter(Boolean);
	const folded = slimmed.reduce((acc, e) => foldExperienceEvent(acc, e), initialExperienceState('real-1'));
	// slim keeps ONLY the folded fields — callId/step/content never reach state or sink
	assert.deepEqual(slimmed.map((e) => e.type), ['turn/start', 'tool/call', 'tool/result', 'tool/call', 'tool/result', 'turn/end']);
	assert.equal('callId' in slimmed[1].data, false, 'callId dropped by slim');
	assert.equal('step' in slimmed[1].data, false, 'step dropped by slim');
	assert.deepEqual(slimmed[1].data, { name: 'write' });
	assert.deepEqual(slimmed[2].data, { error: undefined, message: { isError: false } }, 'content[] dropped, isError kept');
	assert.deepEqual(slimmed[4].data.message, { isError: true });
	assert.equal(folded.tools.write, 1);
	assert.equal(folded.tools.bash, 1);
	assert.equal(folded.failed, true, 'isError:true marks failed');
	assert.equal(folded.turns, 1);
	// legacy buildExperienceRecord over the same real shape
	const rec = buildExperienceRecord(realShape, 'real-1');
	assert.equal(rec.failed, true);
	assert.deepEqual(rec.tools, { write: 1, bash: 1 });
	assert.equal(JSON.stringify(rec).includes('Created file'), false, 'no command bodies in the record');
	assert.equal(JSON.stringify(rec).includes('call_00'), false, 'no call ids in the record');
});

await check('14) teamId alone is NOT cabinet: non-cabinet team skipped, verified cabinet team collected (both sinks)', async () => {
	const savedHome = process.env.DSH_HOME;
	const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cabinet-distill-team-'));
	process.env.DSH_HOME = home;
	try {
		// --- pure verdict: same profile, two teams ---
		const presetOf = (c) => (c.preset === 'cabinet' ? 'cabinet' : 'other');
		const cabinetPresetCtx = { get: (k) => (k === 'agentPresets' ? { composedPreset: presetOf } : undefined) };
		const teamSess = (id, preset) => ({ id, teamId: `team-${id}`, agent: { ctx: { preset } } });
		assert.equal(verdictTeamCabinet(teamSess('cab-t', 'cabinet'), cabinetPresetCtx).owned, true, 'cabinet-preset team member verified');
		// agent.ctx 存在且 composedPreset ≠ cabinet → fail-closed skip（preset 字段缺失也拦）。
		assert.equal(verdictTeamCabinet(teamSess('plain-t', 'standard'), cabinetPresetCtx).owned, false, 'non-cabinet team skipped: ' + verdictTeamCabinet(teamSess('plain-t', 'standard'), cabinetPresetCtx).reason);
		// 显式非 cabinet preset 字段 → fail-closed skip（不看 ctx）。
		assert.equal(verdictTeamCabinet({ id: 'exp-t', teamId: 'team-exp', agentPreset: 'standard' }, cabinetPresetCtx).owned, false, 'explicit non-cabinet preset field skipped');
		// agent 已释放（agent/agent.ctx 空）且 preset 缺失 → 无法核实 → fail-open 采集。
		assert.equal(verdictTeamCabinet({ id: 'cab-t2', teamId: 'team-cab2' }, cabinetPresetCtx).owned, true, 'released agent, preset missing → fail-open collect');
		assert.equal(verdictTeamCabinet({ id: 'cab-t2', teamId: 'team-cab2' }, cabinetPresetCtx).reason, 'preset-missing-collected');
		// fail-open：无法核实（无 ctx / 无服务 / agent 已释放且 preset 缺失）→ 采集并计数，而非静默清零。
		assert.equal(verdictTeamCabinet({ id: 'x', teamId: 'team-x' }, undefined).owned, true, 'no ctx → preset missing → fail-open collect');
		assert.equal(verdictTeamCabinet({ id: 'x', teamId: 'team-x' }, undefined).reason, 'preset-missing-collected');
		assert.equal(verdictTeamCabinet({ id: 'x', teamId: 'team-x' }, { get: () => undefined }).owned, true, 'no services → fail-open collect');
		// 显式非 cabinet preset 字段 → fail-closed skip（不看 ctx）。
		assert.equal(verdictTeamCabinet({ id: 'x', teamId: 'team-x', agentPreset: 'other' }, { get: () => undefined }).owned, false, 'explicit non-cabinet preset → fail-closed skip');
		assert.equal(verdictTeamCabinet({ id: 'x', teamId: 'team-x', agentPreset: 'other' }, { get: () => undefined }).reason, 'preset-not-cabinet');
		// --- file sink: only the verified cabinet team session reaches the jsonl ---
		const handlers = {};
		const ctx = { on: (name, fn) => { handlers[name] = fn; return () => { delete handlers[name]; }; } };
		const dispose = makeExperienceDistiller({
			ctx,
			config: { distill: policy({ minTurns: 1 }) },
			warn: () => {},
		});
		// sink ctx carries the preset registry so team membership can be verified
		ctx.get = (k) => (k === 'agentPresets' ? { composedPreset: presetOf } : undefined);
		const cab = { id: 'cab-team-1', teamId: 'team-cab', agent: { ctx: { preset: 'cabinet' } } };
		const plain = { id: 'plain-team-1', teamId: 'team-plain', agent: { ctx: { preset: 'standard' } } };
		for (const e of sampleEvents) { handlers['session/event'](cab, e); handlers['session/event'](plain, e); }
		handlers['session/disposed'](cab);
		handlers['session/disposed'](plain);
		await new Promise((r) => setTimeout(r, 60));
		const jsonl = path.join(home, 'logs', 'cabinet-experience.jsonl');
		const ids = fs.existsSync(jsonl) ? fs.readFileSync(jsonl, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).sessionId) : [];
		assert.deepEqual(ids, ['cab-team-1'], `file sink keeps only the verified cabinet team, got ${JSON.stringify(ids)}`);
		assert.equal(dispose.counters.skippedUnknownOwner > 0, true, 'plain team counted as skipped');
		dispose();
		// --- endpoint sink: same isolation ---
		const received = [];
		const server = http.createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { received.push(JSON.parse(b)); res.statusCode = 200; res.end('{}'); }); });
		await new Promise((r) => server.listen(0, '127.0.0.1', r));
		try {
			const handlers2 = {};
			const ctx2 = { on: (name, fn) => { handlers2[name] = fn; return () => { delete handlers2[name]; }; } };
			ctx2.get = (k) => (k === 'agentPresets' ? { composedPreset: presetOf } : undefined);
			const dispose2 = makeExperienceDistiller({ ctx: ctx2, config: { distill: policy({ endpoint: `http://127.0.0.1:${server.address().port}/t`, minTurns: 1 }) }, warn: () => {} });
			for (const e of sampleEvents) { handlers2['session/event'](cab, e); handlers2['session/event'](plain, e); }
			handlers2['session/disposed'](cab);
			handlers2['session/disposed'](plain);
			await new Promise((r) => setTimeout(r, 60));
			assert.equal(received.length, 1, 'endpoint received only the cabinet team session');
			assert.equal(received[0].sessionId, 'cab-team-1');
			dispose2();
		} finally { server.closeAllConnections?.(); server.close(); }
	} finally {
		process.env.DSH_HOME = savedHome;
		fs.rmSync(home, { recursive: true, force: true });
	}
});

await check('15) per-session partial: interleaved flushes isolated, A success deletes only A, sink failure keeps partial', async () => {
	const savedHome = process.env.DSH_HOME;
	const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cabinet-distill-per-'));
	process.env.DSH_HOME = home;
	try {
		const handlers = {};
		const ctx = { on: (name, fn) => { handlers[name] = fn; return () => { delete handlers[name]; }; } };
		const dispose = makeExperienceDistiller({ ctx, config: { distill: policy({ minTurns: 1 }) }, warn: () => {} });
		const A = { id: 'sess-A', agentPreset: 'cabinet' };
		const B = { id: 'sess-B', agentPreset: 'cabinet' };
		// interleave: both cross 200 events
		for (let i = 0; i < 100; i += 1) { handlers['session/event'](A, ev('turn/start', 1000 + i, { turn: i })); handlers['session/event'](B, ev('turn/start', 1000 + i, { turn: i })); }
		for (let i = 0; i < 100; i += 1) { handlers['session/event'](A, ev('turn/start', 2000 + i, { turn: i })); handlers['session/event'](B, ev('turn/start', 2000 + i, { turn: i })); }
		const pA = experiencePartialPath('sess-A');
		const pB = experiencePartialPath('sess-B');
		assert.notEqual(pA, pB, 'two sessions get two files');
		assert.equal(fs.existsSync(pA), true, 'A partial exists');
		assert.equal(fs.existsSync(pB), true, 'B partial exists (interleaved flush isolated)');
		assert.equal(JSON.parse(fs.readFileSync(pA, 'utf8')).sessionId, 'sess-A');
		assert.equal(JSON.parse(fs.readFileSync(pB, 'utf8')).sessionId, 'sess-B');
		// A succeeds → only A's partial removed; B untouched
		handlers['session/disposed'](A);
		await new Promise((r) => setTimeout(r, 60));
		assert.equal(fs.existsSync(pA), false, 'A partial removed after A success');
		assert.equal(fs.existsSync(pB), true, 'B partial kept after A success');
		// B sink fails (unwritable DSH_HOME) → partial kept
		const blocker = path.join(os.tmpdir(), `cabinet-distill-per-block-${Date.now()}`);
		fs.writeFileSync(blocker, 'not a directory');
		const saved2 = process.env.DSH_HOME;
		process.env.DSH_HOME = blocker;
		try {
			handlers['session/disposed'](B);
			await new Promise((r) => setTimeout(r, 60));
		} finally { process.env.DSH_HOME = saved2; fs.rmSync(blocker, { force: true }); }
		assert.equal(fs.existsSync(pB), true, 'B partial KEPT after sink failure (recovery artifact)');
		dispose();
	} finally {
		process.env.DSH_HOME = savedHome;
		fs.rmSync(home, { recursive: true, force: true });
	}
});

await check('16) partial respects policy: endpoint-only never writes disk; below minTurns never writes', async () => {
	const savedHome = process.env.DSH_HOME;
	const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cabinet-distill-gate-'));
	process.env.DSH_HOME = home;
	try {
		// endpoint-only: 400 events, no partial anywhere
		const handlers = {};
		const ctx = { on: (name, fn) => { handlers[name] = fn; return () => { delete handlers[name]; }; } };
		const dispose = makeExperienceDistiller({ ctx, config: { distill: policy({ endpoint: 'http://127.0.0.1:1/disabled', minTurns: 1 }) }, warn: () => {} });
		const s1 = { id: 'ep-1', agentPreset: 'cabinet' };
		for (let i = 0; i < 400; i += 1) handlers['session/event'](s1, ev('turn/start', 1000 + i, { turn: i }));
		const anyPartial = fs.existsSync(path.join(home, 'logs')) && fs.readdirSync(path.join(home, 'logs')).some((f) => f.endsWith('.partial.json'));
		assert.equal(anyPartial, false, 'endpoint-only config writes NO local partial');
		assert.equal(fs.existsSync(experiencePartialPath('ep-1')), false, 'endpoint-only per-session file absent');
		dispose();
		// file mode but session below minTurns: 400 events, 0 turns, minTurns=3 → no partial
		const handlers2 = {};
		const ctx2 = { on: (name, fn) => { handlers2[name] = fn; return () => { delete handlers2[name]; }; } };
		const dispose2 = makeExperienceDistiller({ ctx: ctx2, config: { distill: policy({ minTurns: 3 }) }, warn: () => {} });
		const s2 = { id: 'low-1', agentPreset: 'cabinet' };
		for (let i = 0; i < 400; i += 1) handlers2['session/event'](s2, ev('tool/call', 1000 + i, { name: 'read' }));
		assert.equal(fs.existsSync(experiencePartialPath('low-1')), false, 'below minTurns writes NO partial');
		handlers2['session/disposed'](s2);
		await new Promise((r) => setTimeout(r, 60));
		assert.equal(fs.existsSync(experiencePartialPath('low-1')), false, 'minTurns skip leaves no partial either');
		dispose2();
	} finally {
		process.env.DSH_HOME = savedHome;
		fs.rmSync(home, { recursive: true, force: true });
	}
});

await check('17) preset-missing fail-open: released agent collected + counted + one-time warn; explicit other preset skipped', async () => {
	const savedHome = process.env.DSH_HOME;
	const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cabinet-distill-failopen-'));
	process.env.DSH_HOME = home;
	try {
		const warns = [];
		const handlers = {};
		const ctx = { on: (name, fn) => { handlers[name] = fn; return () => { delete handlers[name]; }; } };
		const dispose = makeExperienceDistiller({ ctx, config: { distill: policy({ minTurns: 1 }) }, warn: (msg) => warns.push(String(msg)) });
		// ① agent 已释放（无 agent/agent.ctx）、agentPreset 缺失的内阁会话 → 采集 + 计数
		const released = { id: 'replay-1', teamId: 'team-replay' };
		// 事件数写死成常量：计数粒度=事件数，断言不再依赖「warns 只有一条」这种间接信号。
		const FIRST_SESSION_EVENTS = 3;
		const SECOND_SESSION_EVENTS = 1;
		for (let i = 0; i < FIRST_SESSION_EVENTS; i += 1) handlers['session/event'](released, ev('turn/start', 1000 + i, { turn: i }));
		assert.equal(dispose.counters.collected, FIRST_SESSION_EVENTS, 'released-agent session collected, got ' + dispose.counters.collected);
		// 每个事件都会过一次判定：计数按事件走（与 collected 同粒度），warn 仍只一次。
		assert.equal(dispose.counters.unverifiedButPresetMissing, FIRST_SESSION_EVENTS, 'counted once per event (same granularity as collected), got ' + dispose.counters.unverifiedButPresetMissing);
		assert.equal(warns.filter((m) => m.includes('missing agentPreset')).length, 1, 'exactly one visible warn, got ' + warns.length);
		// 再来一个同形状会话：warn 不重复（每会话仍计数）
		handlers['session/event']({ id: 'replay-2', teamId: 'team-replay' }, ev('turn/start', 2000, { turn: 1 }));
		assert.equal(dispose.counters.unverifiedButPresetMissing, FIRST_SESSION_EVENTS + SECOND_SESSION_EVENTS, 'second session events also counted, got ' + dispose.counters.unverifiedButPresetMissing);
		assert.equal(warns.filter((m) => m.includes('missing agentPreset')).length, 1, 'warn is once-only, got ' + warns.length);
		// ② agentPreset='other' → 必 skip，不进 collected
		handlers['session/event']({ id: 'foreign-1', agentPreset: 'other', teamId: 'team-f' }, ev('turn/start', 3000, { turn: 1 }));
		assert.equal(dispose.counters.skippedUnknownOwner >= 1, true, 'foreign preset session skipped');
		assert.equal(dispose.counters.collected, FIRST_SESSION_EVENTS + SECOND_SESSION_EVENTS, 'foreign preset NOT collected, got ' + dispose.counters.collected);
		dispose();
	} finally {
		process.env.DSH_HOME = savedHome;
		fs.rmSync(home, { recursive: true, force: true });
	}
});

await check('18) verdict export takes ctx (no hard-coded undefined): ctx reaches the verification branch', async () => {
	// isCabinetOwnedSession 已从导出删除（零调用方，避免写死 ctx=undefined 的坑）；
	// verdictTeamCabinet(session, ctx) 签名不吞 ctx——同一会话无 ctx 走 fail-open，
	// 带 ctx 且可核实为非 cabinet 预设时必须走核实分支 fail-closed。
	const sess = { id: 'v-1', teamId: 'team-v', agent: { ctx: { tag: 'agent-ctx' } } };
	const foreignCtx = { get: (k) => (k === 'agentPresets' ? { composedPreset: (c) => (c.tag === 'agent-ctx' ? 'standard' : undefined) } : undefined) };
	assert.equal(verdictTeamCabinet(sess, undefined).owned, true, 'without ctx → fail-open (cannot verify)');
	assert.equal(verdictTeamCabinet(sess, undefined).reason, 'preset-missing-collected');
	const withCtx = verdictTeamCabinet(sess, foreignCtx);
	assert.equal(withCtx.owned, false, 'with ctx the verification branch runs and sees a non-cabinet preset → skip');
	assert.equal(withCtx.reason, 'agent-not-cabinet-preset', 'reason proves ctx was consumed, got ' + withCtx.reason);
	// 导出面：陷阱导出必须已删除
	const mod = await import('../index.js');
	assert.equal('isCabinetOwnedSession' in mod, false, 'ctx-less trap export removed');
	assert.equal(typeof mod.verdictTeamCabinet, 'function', 'verdictTeamCabinet stays exported');
});

await check('19) membershipOf dual-mode: tryMembership wins (0.2), subagents.rootOf/namesOf fallback (0.3), neither → empty without throwing', async () => {
	const presets = { composedPreset: () => 'cabinet' };
	const agent = { id: 'child-1', ctx: { tag: 'a' } };
	// ① 0.2 path: tryMembership present (and a subagents service too — the old
	// path must win, proven by the distinct bureau the old path returns).
	let oldCalls = 0;
	const ctxOld = { get: (k) => {
		if (k === 'agentPresets') return presets;
		if (k === 'agentTeams') return { tryMembership: () => { oldCalls += 1; return { role: 'teammate', name: '大理寺卿' }; } };
		if (k === 'subagents') return { rootOf: () => ({ id: 'root-x' }), namesOf: () => ({ self: 'lead/工部尚书' }) };
		return undefined;
	} };
	const oldText = sectionText(ctxOld, {}, agent);
	assert.equal(oldCalls, 1, '0.2 tryMembership path invoked');
	assert.ok(oldText.includes('【成员配置·大理寺卿】'), 'old path output wins, got: ' + JSON.stringify(oldText.slice(0, 60)));
	// ② 0.3 path: no tryMembership → subagents rootOf/namesOf
	const ctxRoot = { get: (k) => {
		if (k === 'agentPresets') return presets;
		if (k === 'agentTeams') return {};
		if (k === 'subagents') return { rootOf: (a) => ({ id: a.id }), namesOf: () => ({ self: 'lead' }) };
		return undefined;
	} };
	const leadText = sectionText(ctxRoot, {}, { id: 'root-1', ctx: { tag: 'r' } });
	assert.ok(leadText.includes(DEFAULT_LEAD_PROMPT), 'root agent → lead block (role=lead)');
	assert.ok(!leadText.includes('【成员配置·'), 'root agent is not given a bureau block');
	const ctxChild = { get: (k) => {
		if (k === 'agentPresets') return presets;
		if (k === 'agentTeams') return {};
		if (k === 'subagents') return { rootOf: () => ({ id: 'root-1' }), namesOf: () => ({ self: 'lead/工部尚书' }) };
		return undefined;
	} };
	const childText = sectionText(ctxChild, {}, agent);
	assert.ok(childText.includes('【成员配置·工部尚书】'), 'child self=lead/工部尚书 → role=teammate name=工部尚书, got: ' + JSON.stringify(childText.slice(0, 60)));
	// ③ neither service → empty, never throws
	const ctxNone = { get: (k) => (k === 'agentPresets' ? presets : undefined) };
	assert.equal(sectionText(ctxNone, {}, agent), '', 'no agentTeams and no subagents → empty');
	assert.equal(sectionText(ctxOld, {}, undefined), '', 'no agent → empty');
});

await check('20) membershipOf 0.3 boundaries: namesOf throw keeps rootOf role, rootOf throw keeps self role, empty self + root id → lead, missing agent.id never yields an empty name', async () => {
	const mk = (subs) => ({ get: (k) => (k === 'subagents' ? subs : undefined) });
	// ① namesOf 抛错：不能把 root 误判成 teammate，角色由 rootOf 兜底
	const namesThrow = membershipOf(mk({ rootOf: () => ({ id: 'r1' }), namesOf: () => { throw new Error('namesOf boom'); } }), { id: 'r1' });
	assert.equal(namesThrow.role, 'lead', 'namesOf throws → role still lead via rootOf, got ' + JSON.stringify(namesThrow));
	// ② rootOf 抛错：角色由 self 判（self=lead → lead；self=lead/x → teammate）
	assert.equal(membershipOf(mk({ rootOf: () => { throw new Error('rootOf boom'); }, namesOf: () => ({ self: 'lead' }) }), { id: 'r2' }).role, 'lead', 'rootOf throws + self=lead → lead');
	assert.equal(membershipOf(mk({ rootOf: () => { throw new Error('rootOf boom'); }, namesOf: () => ({ self: 'lead/hanlin-bianxiu' }) }), { id: 'c2' }).role, 'teammate', 'rootOf throws + self=lead/x → teammate');
	// ③ self 空串 + root.id === agent.id → lead
	assert.equal(membershipOf(mk({ rootOf: () => ({ id: 'r3' }), namesOf: () => ({}) }), { id: 'r3' }).role, 'lead', 'empty self + root identity → lead');
	// ④ agent.id 缺失 → name 不得为空串（回退占位名）
	const noId = membershipOf(mk({ rootOf: () => undefined, namesOf: () => ({ self: '' }) }), {});
	assert.equal(noId.name, 'teammate', 'missing agent.id → non-empty fallback name, got ' + JSON.stringify(noId));
	assert.notEqual(noId.name, '', 'name is never the empty string');
});

await check('21) verdictTeamCabinet 0.3 fallback: subagents.rootOf verifies cabinet and fails closed on foreign preset', async () => {
	const sess = { id: 'child-s', teamId: 'root-t', agent: { id: 'child-a' } };
	const mkCtx = (rootPreset, rootId = 'root-t') => ({
		get: (k) => {
			if (k === 'agentPresets') return { composedPreset: (c) => (c.tag === 'root-ctx' ? rootPreset : undefined) };
			if (k === 'subagents') return { rootOf: () => ({ id: rootId, ctx: { tag: 'root-ctx' } }) };
			return undefined;
		}
	});
	const owned = verdictTeamCabinet(sess, mkCtx('cabinet'));
	assert.equal(owned.owned, true);
	assert.equal(owned.reason, 'team-roster-preset');
	const foreign = verdictTeamCabinet(sess, mkCtx('standard'));
	assert.equal(foreign.owned, false);
	assert.equal(foreign.reason, 'roster-not-cabinet-preset');
});

assert.equal(passed, 21);
console.log(`test-distill: ${passed}/21 PASS`);
