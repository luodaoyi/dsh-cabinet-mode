import assert from 'node:assert/strict';
import {prepareModelSessionApi} from '../index.js';

// Behavior tests for the host-module fallback in prepareModelSessionApi: no
// DSH_MODULE_ROOT is needed. The loader/registry/logger are fakes; the zod
// schema builder is a chainable stub because these cases only exercise which
// module wins, whether a projection is registered, and what is returned.

const schema = () => {
	const s = {
		min: () => s,
		optional: () => s,
		default: () => s,
		nullable: () => s,
		safeParse: () => ({success: false}),
	};
	return s;
};
const fakeZod = {string: schema, boolean: schema, number: schema, object: () => schema()};

const notFound = name => {
	const error = new Error(`Cannot find package '${name}'`);
	error.code = 'ERR_MODULE_NOT_FOUND';
	return error;
};
const legacyApi = () => ({
	Session: function Session() {},
	appendPluginRecord: () => {},
	pluginRecordOf: () => {},
});

function makeEnv(imports) {
	const calls = [];
	const warnings = [];
	const registrations = [];
	const loader = {
		async import(spec) {
			calls.push(spec);
			if (spec === 'zod') return {z: fakeZod};
			const entry = imports[spec];
			if (entry instanceof Error) throw entry;
			if (entry !== undefined && (entry === null || typeof entry !== 'object')) throw entry;
			if (entry !== undefined) return entry;
			throw notFound(spec);
		},
	};
	const ownership = {key: 'cabinetModelOwnership'};
	const registry = {async register(definition) { registrations.push(definition); return ownership; }};
	const ctx = {
		get: name => name === 'loader' ? loader : name === 'sessionProjections' ? registry : undefined,
		logger: {warn: message => warnings.push(String(message))},
	};
	return {ctx, calls, warnings, registrations, ownership};
}

let passed = 0;

// 1. Old host: store is missing, dsh-session carries the record API. The store
// is tried first, the session package second, and ownership is registered once.
{
	const legacy = legacyApi();
	const env = makeEnv({
		'@deepseek-ai/dsh-session-store': notFound('@deepseek-ai/dsh-session-store'),
		'@deepseek-ai/dsh-session': legacy,
	});
	const result = await prepareModelSessionApi(env.ctx);
	assert.ok(result, 'legacy dsh-session API is returned');
	assert.equal(result.Session, legacy.Session);
	assert.equal(result.appendPluginRecord, legacy.appendPluginRecord);
	assert.equal(result.pluginRecordOf, legacy.pluginRecordOf);
	assert.equal(result.ownership, env.ownership);
	assert.deepEqual(env.calls.filter(spec => spec !== 'zod'), ['@deepseek-ai/dsh-session-store', '@deepseek-ai/dsh-session']);
	assert.equal(env.warnings.length, 0, 'a missing store package is expected on old hosts and stays silent');
	assert.equal(env.registrations.length, 1, 'ownership registers exactly once');
	passed++;
}

// 2. Neither host exposes all three record functions: fail closed, register
// nothing, and do not even load zod.
for (const imports of [
	{'@deepseek-ai/dsh-session-store': {}, '@deepseek-ai/dsh-session': {}},
	{},
	{'@deepseek-ai/dsh-session-store': {}, '@deepseek-ai/dsh-session': {Session: () => {}}},
]) {
	const env = makeEnv(imports);
	const result = await prepareModelSessionApi(env.ctx);
	assert.equal(result, undefined, 'no record API means no session API');
	assert.equal(env.registrations.length, 0, 'no ownership projection without record API');
	assert.equal(env.warnings.length, 0);
	assert.ok(!env.calls.includes('zod'));
	assert.deepEqual(env.calls.filter(spec => spec !== 'zod'), ['@deepseek-ai/dsh-session-store', '@deepseek-ai/dsh-session']);
	passed++;
}

// 3. Any other store import failure is not silent: it warns once and still
// falls back to a working dsh-session module.
{
	const legacy = legacyApi();
	const env = makeEnv({
		'@deepseek-ai/dsh-session-store': new Error('boom'),
		'@deepseek-ai/dsh-session': legacy,
	});
	const result = await prepareModelSessionApi(env.ctx);
	assert.ok(result, 'fallback succeeds after a non-missing store error');
	assert.equal(result.Session, legacy.Session);
	assert.equal(result.pluginRecordOf, legacy.pluginRecordOf);
	assert.equal(result.ownership, env.ownership);
	assert.deepEqual(env.calls.filter(spec => spec !== 'zod'), ['@deepseek-ai/dsh-session-store', '@deepseek-ai/dsh-session']);
	assert.equal(env.warnings.length, 1);
	assert.match(env.warnings[0], /boom/);
	assert.equal(env.registrations.length, 1);
	passed++;
}

// 4. A non-missing dsh-session failure also warns once and still fails closed.
{
	const env = makeEnv({
		'@deepseek-ai/dsh-session-store': notFound('@deepseek-ai/dsh-session-store'),
		'@deepseek-ai/dsh-session': new Error('session boom'),
	});
	const result = await prepareModelSessionApi(env.ctx);
	assert.equal(result, undefined);
	assert.equal(env.warnings.length, 1);
	assert.match(env.warnings[0], /session boom/);
	assert.equal(env.registrations.length, 0);
	passed++;
}

// 5. A throwing logger must not break the fallback path.
{
	const legacy = legacyApi();
	const env = makeEnv({
		'@deepseek-ai/dsh-session-store': new Error('boom'),
		'@deepseek-ai/dsh-session': legacy,
	});
	env.ctx.logger = {warn: () => { throw new Error('logger unavailable'); }};
	const result = await prepareModelSessionApi(env.ctx);
	assert.ok(result);
	assert.equal(result.Session, legacy.Session);
	assert.equal(env.registrations.length, 1);
	passed++;
}

// 6. A transitive missing dependency inside the store package is not an older
// host: it warns once, then the complete dsh-session fallback still wins.
{
	const legacy = legacyApi();
	const transitive = new Error("Cannot find package 'inner-missing-xyz' imported from /tmp/dsh-session-store/lib/index.js");
	transitive.code = 'ERR_MODULE_NOT_FOUND';
	const env = makeEnv({
		'@deepseek-ai/dsh-session-store': transitive,
		'@deepseek-ai/dsh-session': legacy,
	});
	const result = await prepareModelSessionApi(env.ctx);
	assert.ok(result, 'fallback succeeds after a transitive missing dependency');
	assert.equal(result.Session, legacy.Session);
	assert.equal(result.appendPluginRecord, legacy.appendPluginRecord);
	assert.equal(result.pluginRecordOf, legacy.pluginRecordOf);
	assert.equal(result.ownership, env.ownership);
	assert.deepEqual(env.calls.filter(spec => spec !== 'zod'), ['@deepseek-ai/dsh-session-store', '@deepseek-ai/dsh-session']);
	assert.equal(env.warnings.length, 1);
	assert.match(env.warnings[0], /inner-missing-xyz/);
	assert.equal(env.registrations.length, 1, 'ownership registers exactly once');
	passed++;
}

// 7. Store resolves but lacks the complete record API (only Session present):
// fall back to dsh-session quietly, with no warnings.
{
	const legacy = legacyApi();
	const env = makeEnv({
		'@deepseek-ai/dsh-session-store': {Session: function PartialStoreSession() {}},
		'@deepseek-ai/dsh-session': legacy,
	});
	const result = await prepareModelSessionApi(env.ctx);
	assert.ok(result, 'partial store exports fall back to dsh-session');
	assert.equal(result.Session, legacy.Session);
	assert.equal(result.appendPluginRecord, legacy.appendPluginRecord);
	assert.equal(result.pluginRecordOf, legacy.pluginRecordOf);
	assert.equal(result.ownership, env.ownership);
	assert.deepEqual(env.calls.filter(spec => spec !== 'zod'), ['@deepseek-ai/dsh-session-store', '@deepseek-ai/dsh-session']);
	assert.equal(env.warnings.length, 0, 'a resolved but incomplete store package is not an import error');
	assert.equal(env.registrations.length, 1, 'ownership registers exactly once');
	passed++;
}

// 8. A bare CJS-style missing module message (no specifier property) still
// identifies a missing requested package and stays silent.
{
	const legacy = legacyApi();
	const missing = new Error("Cannot find module '@deepseek-ai/dsh-session-store'");
	missing.code = 'ERR_MODULE_NOT_FOUND';
	const env = makeEnv({
		'@deepseek-ai/dsh-session-store': missing,
		'@deepseek-ai/dsh-session': legacy,
	});
	const result = await prepareModelSessionApi(env.ctx);
	assert.ok(result, 'fallback succeeds after a missing module message');
	assert.equal(result.Session, legacy.Session);
	assert.equal(result.ownership, env.ownership);
	assert.deepEqual(env.calls.filter(spec => spec !== 'zod'), ['@deepseek-ai/dsh-session-store', '@deepseek-ai/dsh-session']);
	assert.equal(env.warnings.length, 0, 'a missing module message for the requested package is silent');
	assert.equal(env.registrations.length, 1);
	passed++;
}

// 9. A resolver error whose specifier names the requested package takes
// precedence over the message and stays silent.
{
	const legacy = legacyApi();
	const missing = new Error('resolver gave no message detail');
	missing.code = 'ERR_MODULE_NOT_FOUND';
	missing.specifier = '@deepseek-ai/dsh-session-store';
	const env = makeEnv({
		'@deepseek-ai/dsh-session-store': missing,
		'@deepseek-ai/dsh-session': legacy,
	});
	const result = await prepareModelSessionApi(env.ctx);
	assert.ok(result, 'fallback succeeds after specifier marks the requested package missing');
	assert.equal(result.Session, legacy.Session);
	assert.equal(result.ownership, env.ownership);
	assert.deepEqual(env.calls.filter(spec => spec !== 'zod'), ['@deepseek-ai/dsh-session-store', '@deepseek-ai/dsh-session']);
	assert.equal(env.warnings.length, 0, 'matching specifier is silent regardless of message');
	assert.equal(env.registrations.length, 1);
	passed++;
}

// 10. A different specifier wins over a misleading message: warn once, then
// still fall back to a complete dsh-session module.
{
	const legacy = legacyApi();
	const missing = new Error("Cannot find package '@deepseek-ai/dsh-session-store' (specifier says other-package)");
	missing.code = 'ERR_MODULE_NOT_FOUND';
	missing.specifier = '@deepseek-ai/other-package';
	const env = makeEnv({
		'@deepseek-ai/dsh-session-store': missing,
		'@deepseek-ai/dsh-session': legacy,
	});
	const result = await prepareModelSessionApi(env.ctx);
	assert.ok(result, 'fallback succeeds after a different package specifier');
	assert.equal(result.Session, legacy.Session);
	assert.equal(result.ownership, env.ownership);
	assert.deepEqual(env.calls.filter(spec => spec !== 'zod'), ['@deepseek-ai/dsh-session-store', '@deepseek-ai/dsh-session']);
	assert.equal(env.warnings.length, 1);
	assert.match(env.warnings[0], /other-package/);
	assert.equal(env.registrations.length, 1);
	passed++;
}

// 11. The store package exposes the complete record API: it wins outright and
// the legacy dsh-session package is never imported.
{
	const store = legacyApi();
	const env = makeEnv({'@deepseek-ai/dsh-session-store': store});
	const result = await prepareModelSessionApi(env.ctx);
	assert.ok(result, 'the complete store record API is returned');
	assert.equal(result.Session, store.Session);
	assert.equal(result.appendPluginRecord, store.appendPluginRecord);
	assert.equal(result.pluginRecordOf, store.pluginRecordOf);
	assert.equal(result.ownership, env.ownership);
	assert.deepEqual(env.calls.filter(spec => spec !== 'zod'), ['@deepseek-ai/dsh-session-store']);
	assert.equal(env.warnings.length, 0);
	assert.equal(env.registrations.length, 1);
	passed++;
}

// 12. A non-Error throw from the store import still warns with its string
// value, then falls back to a complete legacy dsh-session module.
{
	const legacy = legacyApi();
	const env = makeEnv({
		'@deepseek-ai/dsh-session-store': 'boom',
		'@deepseek-ai/dsh-session': legacy,
	});
	const result = await prepareModelSessionApi(env.ctx);
	assert.ok(result, 'fallback succeeds after a non-Error store failure');
	assert.equal(result.Session, legacy.Session);
	assert.equal(result.appendPluginRecord, legacy.appendPluginRecord);
	assert.equal(result.pluginRecordOf, legacy.pluginRecordOf);
	assert.equal(result.ownership, env.ownership);
	assert.deepEqual(env.calls.filter(spec => spec !== 'zod'), ['@deepseek-ai/dsh-session-store', '@deepseek-ai/dsh-session']);
	assert.equal(env.warnings.length, 1);
	assert.match(env.warnings[0], /boom/);
	assert.equal(env.registrations.length, 1);
	passed++;
}

// 13. ERR_MODULE_NOT_FOUND for another package with a non-string specifier is
// not a miss for the requested package: warn once, then fall back.
{
	const legacy = legacyApi();
	const missing = new Error("Cannot find package '@deepseek-ai/other'");
	missing.code = 'ERR_MODULE_NOT_FOUND';
	missing.specifier = 42;
	const env = makeEnv({
		'@deepseek-ai/dsh-session-store': missing,
		'@deepseek-ai/dsh-session': legacy,
	});
	const result = await prepareModelSessionApi(env.ctx);
	assert.ok(result, 'fallback succeeds when the missing package is not the requested one');
	assert.equal(result.Session, legacy.Session);
	assert.equal(result.ownership, env.ownership);
	assert.deepEqual(env.calls.filter(spec => spec !== 'zod'), ['@deepseek-ai/dsh-session-store', '@deepseek-ai/dsh-session']);
	assert.equal(env.warnings.length, 1);
	assert.match(env.warnings[0], /other/);
	assert.equal(env.registrations.length, 1);
	passed++;
}

console.log(`PASS ${passed} prepareModelSessionApi fallback cases; fake loader/registry/logger; no DSH_MODULE_ROOT`);
