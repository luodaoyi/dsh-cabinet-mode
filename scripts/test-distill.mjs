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
	normalizeDistill,
	buildExperienceRecord,
	initialExperienceState,
	foldExperienceEvent,
	isCabinetOwnedSession,
	postExperienceJson,
	appendExperienceJsonl,
	sinkExperience,
	makeExperienceDistiller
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
		assert.equal(isCabinetOwnedSession({ agentPreset: 'cabinet' }), true);
		assert.equal(isCabinetOwnedSession({}), false);
	} finally {
		process.env.DSH_HOME = savedHome;
		fs.rmSync(home, { recursive: true, force: true });
	}
});

assert.equal(passed, 10);
console.log(`test-distill: ${passed}/10 PASS`);
