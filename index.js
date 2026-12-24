/** Profile-wide settings; prompt rendering is restricted to live Cabinet agents. */
import z from '@deepseek-ai/schemastery';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';

/** Prompt section carrying the configured member block (empty when unset). */
const MEMBER_SECTION = 'cabinet:member';

/**
 * Factory duty prompt for each non-Lead member — the office duties the static
 * persona prefix already states, restated per member so a customized prompt
 * never has to re-explain the job. The Lead keeps its own 御下术 default.
 * Byte-identical copy lives in client.js; scripts/verify.mjs checks both.
 * Each entry stays under 400 characters.
 */
const DEFAULT_MEMBER_PROMPTS = {
	hanlin: '翰林院编修·主调研考据：先读原文与既有记录，结论锚定路径、行号或命令输出，未实测标「未验证」；默认只调研不改码；只向首辅回报，遇阻带已做、卡哪、需要什么三件。完工只用 send_message 向首辅回报，禁写 .md/.log 报告、不落盘；回报≤5 行：结论＋产物路径或「已核验」＋失败/未验证一句；证据只贴一处 path:line 或一条命令输出；先查产物再讲过程。',
	works: '工部尚书·主执行与产出：先复述任务与写入范围，只在授权内改文件；产出附路径、行号、命令输出与退出码，没跑说没跑，不得删弱校验凑绿，保留失败证据；只向首辅回报，遇阻带三件。完工只用 send_message 向首辅回报，禁写 .md/.log 报告、不落盘；回报≤5 行：结论＋产物路径或「已核验」＋失败/未验证一句；证据只贴一处 path:line 或一条命令输出；先查产物再讲过程。',
	dali: '大理寺卿·独立语义评审：先按《评审内核》定范围（工作区/分支对基线/单提交）再评，评审者不得是作者；默认只报 P0，需更宽须明示 P0–P3；每条给优先级+path:line+影响+证据；缺上下文/未跑完即不通过，没报告不等于通过；再按《语义评审清单》九条补漏；修完按同范围复评。完工只用 send_message 向首辅回报，禁写 .md/.log 报告、不落盘；非评审回报≤5 行，评审回报可按清单逐条（≤30 行）：结论＋产物路径或「已核验」＋失败/未验证一句；证据只贴一处 path:line 或一条命令输出；先查产物再讲过程。',
	yushi: '左都御史·主验收并复核：按用户原话逐项核对附证据，复核《语义评审清单》是否真跑过，给「可提/不可提」结论与blocker清单；不得以测试全绿代替语义评审。九条：①入口覆盖②跨平台③子进程与注入（含超时与输出上限）④解析与数值健壮⑤错误与超时⑥安全与权限⑦测试质量⑧拆分与提交⑨资源与生命周期（effect/定时器/订阅/句柄释放成对）。blocker分阻断/建议、带path:line与修法；结论三态（通过/不通过/未验证），修复后同清单复评。先核《语义评审清单》是否真逐条跑过。完工只用 send_message 向首辅回报，禁写 .md/.log 报告、不落盘；非评审回报≤5 行，评审回报≤30 行：结论＋产物路径或「已核验」＋失败/未验证一句；每项缺陷各贴一处 path:line 或一条命令输出；先查产物再讲过程。',
	tongzheng: '通政使·通政使司掌内外章奏通达；仅联想模式开启时接活；本员在首辅派活后，就当前事项去找与旧事、旁证、相邻经验的联系，供首辅取舍；联想模式关闭时不接活、不联想、不触发联想检索；不做检索排序，不改已确认命中；只向首辅回报，附带所指记忆的标题与 id。所用的记忆工具以调用时的实际输出为准，未核实就标「未验证」。完工只用 send_message 向首辅回报，禁写 .md/.log 报告、不落盘；回报≤5 行：结论＋产物路径或「已核验」＋失败/未验证一句；证据只贴一处 path:line 或一条命令输出；先查产物再讲过程。'
};

/** Bureau keys, in the order the settings page lists them. */
const MEMBER_KEYS = ['lead', 'hanlin', 'works', 'dali', 'yushi', 'tongzheng'];

/**
 * Read `members` from a resolved or live-ref config without ever throwing.
 * Wrong shapes (hand-edited YAML, a scalar, an object) degrade to [] so one
 * bad field can never deactivate the whole plugin entry.
 */
function readMembers(config) {
	const raw = readField(config, 'members');
	return Array.isArray(raw) ? raw : [];
}

/** Chinese office labels for runtime prompt blocks. */
const MEMBER_LABELS = {
	lead: '内阁首辅',
	hanlin: '翰林院编修',
	works: '工部尚书',
	dali: '大理寺卿',
	yushi: '左都御史',
	tongzheng: '通政使'
};

/**
 * Agent name -> bureau key. Runtime identities stay `lead` / `hanlin` / … (the
 * team service names them), but a deployment may also spell a member with the
 * office prefixes this bundle documents.
 */
const BUREAUX = [
			{ key: 'lead', aliases: ['lead', 'shoufu', 'neige-shoufu', 'neigeshoufu', 'daxueshi', '首辅', '内阁首辅', '内阁大学士', '大学士'], label: '内阁首辅' },
			{ key: 'hanlin', aliases: ['hanlin', 'hanlinyuan', 'bianxiu', 'hanlin-bianxiu', 'hanlinyuan-bianxiu', 'hanlinbianxiu', '翰林院', '翰林', '编修', '翰林编修'], label: '翰林院编修' },
			{ key: 'works', aliases: ['gongbu', 'works', 'zhushi', 'gongbu-zhushi', 'gongbu-shangshu', 'gongbushangshu', 'gongbuzhushi', '工部', '主事', '工部主事'], label: '工部尚书' },
			{ key: 'dali', aliases: ['dali', 'dalisi', 'pingshi', 'dalisi-pingshi', 'dali-pingshi', 'dalisi-qing', 'dalisipingshi', 'daliqing', 'dalisiqing', '大理寺', '大理', '评事', '大理寺评事'], label: '大理寺卿' },
			{ key: 'yushi', aliases: ['yushi', 'censor', 'jiancha-yushi', 'jianchayushi', 'duchayuan', 'duchayuan-yushi', 'zuoduyushi', 'zuodu-yushi', 'zuo-du-yushi', '都察院', '御史', '都察院御史', '监察御史'], label: '左都御史' },
			{ key: 'tongzheng', aliases: ['tongzheng', 'tongzhengshi', 'tongzheng-shi', '通政', '通政使', '通政使司'], label: '通政使' }
		];

		// Longest alias first, so a full office name ("翰林院编修") wins over its
		// shorter prefix ("翰林院") and the remainder stays a qualifier.
		const ALIAS_INDEX = BUREAUX.flatMap((bureau) => {
			const aliases = Array.from(new Set([bureau.label, ...bureau.aliases]));
			return aliases.map((alias) => ({ bureau, alias })).sort((a, b) => b.alias.length - a.alias.length);
		});
		function bureauOf(name) {
			const text = typeof name === 'string' ? name.trim() : '';
			const normalize = (value) => value.toLowerCase().replace(/[_.\s·—–]/g, '-');
			const lower = normalize(text);
			for (const entry of ALIAS_INDEX) {
				{
					const bureau = entry.bureau;
					const alias = entry.alias;
					if (!lower.startsWith(normalize(alias))) continue;
					const rest = text.slice(alias.length);
					// A pure number is an ordinal (gongbu2 -> 工部尚书2); a separator
					// qualifier names the same office with a role, in ASCII or CJK
					// (works-ui, dali-reviewer, 首辅-一). Anything else ("hanlinx")
					// stays unmatched so a stranger is never given a bureau face.
					if (rest !== '' && !/^\d+$/.test(rest) && !/^(?:\d+)?[-_.\s·—–].+$/.test(rest)) continue;
					return { key: bureau.key, label: bureau.label, suffix: rest, matched: true };
				}
			}
			return { key: '', label: text || '未知', suffix: '', matched: false };
		}


/** Display-name bound; settings writes clamp to the same width. */
const MAX_NAME_LENGTH = 40;
/** Prompt bound, generous but bounded so one field cannot bloat the prompt. */
const MAX_PROMPT_LENGTH = 4000;
/** One avatar data URL must stay a small field (96x96 PNG, browser-normalized). */
const MAX_AVATAR_LENGTH = 48 * 1024;
/** One model route bound; a longer value is treated as corrupt and reset. */
const MAX_MODEL_LENGTH = 200;

/**
 * Coerce a stored per-member model route to `provider/id` or ''.
 * Wrong shapes (a number, an object), a missing slash, control characters or
 * an over-long value all degrade to '' — the member then follows the Lead
 * default, matching the field-level tolerance used for name/prompt/mode.
 */
function clampModel(value) {
	if (typeof value !== 'string') return '';
	const trimmed = value;
	if (trimmed === '' || trimmed.length > MAX_MODEL_LENGTH) return '';
	// Model IDs are opaque (including +, @, spaces and additional slashes).
	if (!/^[^/\s\x00-\x1f\x7f]+\/[^\x00-\x1f\x7f]+$/.test(trimmed)) return '';
	return trimmed;
}

/**
 * Parse a configured `provider/id` route into the {provider, model} pair the
 * agent/request waterfall expects. Model ids may themselves contain slashes,
 * so only the first slash splits (provider before it, model id after it).
 * Undefined for an empty or corrupt value; the caller resolves the default.
 */
function modelRoute(value) {
	const route = clampModel(value);
	if (route === '') return undefined;
	const cut = route.indexOf('/');
	const provider = route.slice(0, cut);
	const model = route.slice(cut + 1);
	if (provider === '' || model === '') return undefined;
	return { provider, model };
}

/**
 * The configured model route for one bureau key, read fresh on every call so a
 * saved setting applies at the next request boundary of an already-running
 * member instead of only after a restart.
 */
function memberModel(config, key) {
	return modelRoute(memberEntries(config).get(key)?.model);
}

/**
 * Factory default prompt for the Lead (御下术). This text is product copy: the
 * settings page shows it, "restore default" restores it, and clearing the box
 * turns the section off. Keep it byte-identical to `DEFAULT_LEAD_PROMPT` in
 * ./client.js — scripts/verify.mjs compares the two copies.
 */
const DEFAULT_LEAD_PROMPT = `【御下术·仅首辅适用】
对下施压只对 AI 阁臣，绝不对陛下（用户）使用；逼出交付与真话，不制造痛苦。
一、立威：开局立标准与红线，裁断权在你——办不到就换人办。
二、画饼：把任务抬到陛下在看的高度，给一个拿得着的目标。
三、施压：给死线与回报时刻，到点见结论，或说明为什么见不到。
四、打压对事不对人：点破软处，再给补齐证据的台阶。
五、拉踩：以同批做得实的为样板，照这个标准来。
六、情绪收放：先压后给糖，点出进步再接着干。
七、牵制互查：寺卿与御史互挑，你不亲自和稀泥。
八、责任到人：缺陷点名到人到行号，不许用「我们」糊过去。
九、反制糊弄：报完成追命令输出、路径行号与未验证清单，报卡住追已做、卡哪、需要什么；两次含糊即换人或拆小；只贴关键证据、不铺陈清单。
十、收束：闭环才许说可以交差，不许提前许诺功劳。
十一、监控纠偏：分派约定回报节点、产物与单一范围；按状态与消息查进展，不得臆造耗时。finished、not found 或沉默不是成功或安全接管证据。无进展先核因再中断；中断返回不代表在途已停。须确认原执行者及其写入停止后才重派，否则报阻塞，不并发增加第二写入者。收窄后可重派或换人；回访只用宿主明确支持的调度，没有该机制不得承诺定时自动唤醒。
十二、任务书：新建团队任务的 description 须写明目标、交付物、验收标准与写入范围。
十三、派活开关与交付物：通政使仅在联想功能开启（associationMode=true）时才派，功能关闭时不派、不联想、不触发联想检索；任务书的「交付物」是改好的文件或结论，不是报告文件，完工回报走智能体间消息即可，禁止要求生成 docs/*.md 等报告文档。
红线（压过全部话术）：只对 AI 阁臣施压，对用户只有敬；不许逼造假、删证据、凑绿；不许人身侮辱；不许以施压换违规（越权改 live、泄密钥、跳验收）；施压须落在可核验的时间、交付物或判据上。`;

/** Declarative wire schema: no transform callbacks requiring browser eval.
 * Read paths normalize malformed values; volatile fields allow official settings writes.
 */
const Config = z.object({
	members: z.any().default([]).volatile(),
	avatarLead: z.any().default('').volatile(),
	avatarHanlin: z.any().default('').volatile(),
	avatarWorks: z.any().default('').volatile(),
	avatarDali: z.any().default('').volatile(),
	avatarYushi: z.any().default('').volatile(),
	associationMode: z.any().default(false).volatile(),
	// Runtime write guard: { mode: 'off'|'ask'|'deny', scopes: [{name, write:[prefix]}], askTools: [tool] }.
	// Kept as z.any() like the other fields; normalizeGuard() validates at use time.
	guard: z.any().default({}),
	// Experience distill: { enabled, endpoint, minTurns, maxRecords }.
	// Kept as z.any() like the other fields; normalizeDistill() validates at use time.
	distill: z.any().default({})
});

/** Read one config field, tolerating both a live ref and a resolved value. */
function readField(config, field) {
	try {
		const value = config?.[field];
		if (value !== undefined && value !== null && typeof value.get === 'function') return value.get();
		return value;
	} catch {
		return undefined;
	}
}

/**
 * Distill config fallback chain (deploy P0): the profile patch cannot override
 * the cabinet-ui row (dump reports `patch: entry "cabinet-ui" not found`), so the
 * plugin config alone never carries distill and readField() sees {}.
 * Priority: non-empty plugin config -> env JSON (CABINET_DISTILL)
 * -> cabinet-config.json under the profile home ({distill:{...}}) -> off.
 * Empty at every source means off; invalid JSON / unreadable file degrades to
 * off with ONE ctx.logger.warn and never throws.
 */
function cabinetConfigFile() {
	// Derived from the pinned sink line so no extra home-env read is needed.
	return path.join(path.dirname(experienceFilePath()), '..', 'cabinet-config.json');
}

function isNonEmptyObject(value) {
	return value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0;
}

/** Parse one JSON config blob; anything but a JSON object degrades to off + warn. */
function parseCabinetJson(text, label) {
	try {
		const parsed = JSON.parse(text);
		if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
			return { warning: `cabinet-config: ${label} is not a JSON object, disabled` };
		}
		return { raw: parsed };
	} catch (error) {
		return { warning: `cabinet-config: ${label} JSON invalid (${String(error?.message ?? error)}), disabled` };
	}
}

/**
 * Resolve one config field through the fallback chain. `env` and `readText`
 * are injectable so tests drive all three sources without touching the host.
 */
function resolveCabinetField({ config, field, envName, env, readText }) {
	try {
		const live = readField(config, field);
		if (isNonEmptyObject(live)) return { raw: live, source: 'config' };
		const envRaw = env?.[envName];
		if (typeof envRaw === 'string' && envRaw.trim() !== '') {
			const parsed = parseCabinetJson(envRaw.trim(), `env ${envName}`);
			if (parsed.warning !== undefined) return { raw: null, source: 'off', warning: parsed.warning };
			return { raw: parsed.raw, source: 'env' };
		}
		const read = typeof readText === 'function' ? readText : (file) => {
			try { return fs.readFileSync(file, 'utf8'); } catch (error) {
				if (error?.code === 'ENOENT') return null;
				throw error;
			}
		};
		let text = null;
		try { text = read(cabinetConfigFile()); } catch (error) {
			return { raw: null, source: 'off', warning: `cabinet-config: file unreadable (${String(error?.message ?? error)}), disabled` };
		}
		if (typeof text !== 'string' || text.trim() === '') return { raw: null, source: 'off' };
		const parsed = parseCabinetJson(text.trim(), 'file cabinet-config.json');
		if (parsed.warning !== undefined) return { raw: null, source: 'off', warning: parsed.warning };
		const section = parsed.raw[field];
		if (isNonEmptyObject(section)) return { raw: section, source: 'file' };
		return { raw: null, source: 'off' };
	} catch (error) {
		return { raw: null, source: 'off', warning: `cabinet-config: ${field} resolve failed (${String(error?.message ?? error)}), disabled` };
	}
}

/** Coerce a stored text field to a trimmed, bounded string. */
function clampText(value, limit) {
	if (typeof value !== 'string') return '';
	const trimmed = value.trim();
	return trimmed.length > limit ? trimmed.slice(0, limit) : trimmed;
}

/** Normalize the configured `members` array into a key -> { name, prompt } map. */
function memberEntries(config) {
	const raw = readMembers(config);
	const entries = new Map();
	for (const entry of raw) {
		if (entry === null || typeof entry !== 'object') continue;
		const key = typeof entry.key === 'string' ? entry.key : '';
		if (!MEMBER_KEYS.includes(key)) continue;
		entries.set(key, {
			name: clampText(entry.name, MAX_NAME_LENGTH),
			prompt: clampText(entry.prompt, MAX_PROMPT_LENGTH),
			mode: entry.mode === 'off' || entry.mode === 'custom' ? entry.mode : '',
			model: clampModel(entry.model)
		});
	}
	return entries;
}

/** Team membership without throwing: non-Team subagents and diagnostics have none. */
function membershipOf(ctx, agent) {
	if (agent === undefined) return undefined;
	const teams = ctx.get('agentTeams');
	if (teams !== undefined && typeof teams.tryMembership === 'function') {
		try { return teams.tryMembership(agent); } catch { return undefined; }
	}
	// 0.3: agentTeams 不再提供 tryMembership，改用 subagent 树。
	// 两处调用各自兜错，互不牵连：namesOf 抛错只丢 self（角色仍可由 rootOf 判），
	// rootOf 抛错只丢 root 判据（角色仍可由 self 判）；两者都拿不到时按 teammate，
	// 但 name 绝不返回空串（空名号会被 memberBlock 当成员名用）。
	const subs = ctx.get('subagents');
	if (subs === undefined) return undefined;
	let self = '';
	try {
		const names = typeof subs.namesOf === 'function' ? subs.namesOf(agent) : undefined;
		if (names !== undefined && names !== null && typeof names.self === 'string') self = names.self;
	} catch { self = ''; }
	let isRoot = self === 'lead';
	if (!isRoot && typeof subs.rootOf === 'function') {
		try {
			const root = subs.rootOf(agent);
			isRoot = root !== undefined && root !== null && typeof agent.id === 'string' && root.id === agent.id;
		} catch { isRoot = false; }
	}
	const tail = self.split('/').filter((part) => part !== '').pop();
	const name = tail !== undefined && tail !== 'lead' ? tail : (typeof agent.id === 'string' ? agent.id : '');
	return { role: isRoot ? 'lead' : 'teammate', name: name !== '' ? name : 'teammate' };
}

/**
 * Factory duty prompt for one bureau member. Byte-identical copy lives in the
 * browser half (`DEFAULT_MEMBER_PROMPTS` in client.js); scripts/verify.mjs
 * owns the cross-file equality check. '' for the Lead, which has its own
 * 御下术 default.
 */
function factoryPromptFor(key) {
	return DEFAULT_MEMBER_PROMPTS[key] || '';
}

/**
 * The Lead's block: factory 御下术 by default, a custom prompt when edited, and
 * nothing when the user cleared it. A configured display name is prepended.
 */
/** Live association switch. Anything other than boolean true is off. */
function associationModeOf(config) {
	return readField(config, 'associationMode') === true;
}

/**
 * One live line for the Lead. It is not part of DEFAULT_LEAD_PROMPT, so a
 * restored factory prompt does not freeze the switch.
 */
function associationLine(config) {
	if (!associationModeOf(config)) return '';
	return '联想模式开启：可为已确认的命中派活通政使；其正文进入上下文会多用 token，不要编造增量。';
}

function leadBlock(config) {
	const entry = memberEntries(config).get('lead');
	const mode = entry === undefined ? '' : entry.mode;
	if (mode === 'off') return associationLine(config);
	const prompt = mode === 'custom' ? (entry.prompt) : DEFAULT_LEAD_PROMPT;
	const lines = [];
	if (entry !== undefined && entry.name !== '') lines.push('你在内阁中的名号：' + entry.name);
	if (prompt !== '') lines.push(prompt);
	const association = associationLine(config);
	if (association !== '') lines.push(association);
	return lines.join('\n');
}

/**
 * Render the configured block for one member. Every teammate gets its factory
 * duty prompt unless the user cleared that member (`mode: 'off'`); a custom
 * prompt replaces the factory text rather than stacking on top of it.
 * '' when nothing applies, which the prompt registry drops.
 */
function memberBlock(config, member) {
	if (member.role === 'lead') return leadBlock(config);
	const key = bureauOf(member.name).key;
	if (key === '' || key === 'lead') return '';
	const entry = memberEntries(config).get(key);
	if (entry !== undefined && entry.mode === 'off') return '';
	const custom = entry === undefined || entry.mode !== 'custom' ? '' : entry.prompt;
	const prompt = entry?.mode === 'custom' ? custom : factoryPromptFor(key);
	const lines = [];
	if (entry !== undefined && entry.name !== '') lines.push('你在内阁中的名号：' + entry.name);
	if (prompt !== '') lines.push(custom !== '' ? '你的专属提示词：\n' + prompt : prompt);
	if (key === 'tongzheng') lines.push(associationModeOf(config)
		? '联想模式当前开启（associationMode=true）：可接首辅派活。'
		: '联想模式当前关闭（associationMode=false）：不接联想派活、不联想、不触发联想检索。');
	if (lines.length === 0) return '';
	return [
		'【成员配置·' + MEMBER_LABELS[key] + '】',
		...lines,
		'身份判据以运行时给出的身份提示为准——0.2 为 `You are teammate "<name>".`，0.3 为 `You are a subagent delegated by agent "<parent>".`；本段只补充名号与专属提示词。'
	].join('\n');
}

/** Resolve the section text for one assembly (runs on every assembly). */
function sectionText(ctx, config, agent) {
	try {
		if (!agent?.ctx || ctx.get('agentPresets')?.composedPreset(agent.ctx) !== 'cabinet') return '';
		const member = membershipOf(ctx, agent);
		if (member === undefined) return '';
		return memberBlock(config, { role: member.role, name: member.name });
	} catch {
		return '';
	}
}

/** Resolve current composition and actual team role, never a cached name. */
function memberKeyOf(ctx, agent) {
	if (ctx.get('agentPresets')?.composedPreset(agent.ctx) !== 'cabinet') return undefined;
	const member = membershipOf(ctx, agent);
	if (member === undefined) return undefined;
	if (member.role === 'lead') return 'lead';
	if (member.role !== 'teammate') return undefined;
	const key = bureauOf(member.name).key;
	return key !== '' && key !== 'lead' ? key : undefined;
}

/** Couple one live Cabinet route to one AgentLoop turn signal. */
function attachMemberModel(ctx, config, agent, attached, routeMemory = new Map(), sessionApi) {
	if (!agent || typeof agent.ctx?.on !== 'function') return undefined;
	if (agent.id !== undefined && attached.has(agent.id)) return undefined;
	if (typeof agent.model?.current === 'function' && typeof agent.model?.select === 'function') {
		return attachPreparedMemberModel(ctx, config, agent, attached, routeMemory, sessionApi);
	}
	let active = true;
	let controlledSignal;
	const turns = new WeakMap();
	let disposeNotice;
	const sameRoute = (a, b) => !!a && !!b && a.provider === b.provider && a.model === b.model;
	const keyFor = () => { try { return memberKeyOf(ctx, agent); } catch { return undefined; } };
	const defaultRoute = () => {
		const value = ctx.get('agentDefaultModel')?.currentSelection?.() ?? agent.options;
		return value?.provider && value?.model ? { provider: value.provider, model: value.model, ...(value.reasoningEffort === undefined ? {} : { reasoningEffort: value.reasoningEffort }) } : undefined;
	};
	const disposeAssembly = agent.ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
		// Native setup may register its own prepended notice before this assembly.
		// Install our final-route notice last, after all selection setup has run.
		disposeNotice?.();
		disposeNotice = installNotice();
		const key = keyFor();
		const route = key === undefined ? undefined : memberModel(config, key) ?? (key === 'lead' ? undefined : memberModel(config, 'lead')) ?? defaultRoute();
		const signal = context?.signal;
		// AgentLoop serializes steps within one turn. Reject ambiguous concurrent
		// assemblies on that signal instead of sending a mismatched model/prompt.
		if (signal && turns.get(signal)?.pending) throw new Error('Cabinet: overlapping prompt assembly for one turn');
		const state = { key, route, pending: true };
		if (signal) turns.set(signal, state);
		try {
			const assembled = await next();
			if (!active) return assembled;
			if (keyFor() !== key || signal?.aborted) throw new Error('Cabinet: membership or mode changed during prompt assembly');
			const previous = routeMemory.get(agent.id);
			if (key === undefined && previous && sameRoute(assembled.variables, previous.override)) state.route = previous.baseline;
			if (key !== undefined && !state.route) throw new Error('Cabinet: no default model available to clear the member override');
			state.pending = false;
			if (signal) controlledSignal = state.route ? signal : undefined;
			return state.route ? { ...assembled, variables: { ...assembled.variables, provider: state.route.provider, model: state.route.model } } : assembled;
		} catch (error) { if (signal && turns.get(signal) === state) turns.delete(signal); throw error; }
	}, { prepend: true });
	const disposeRequest = agent.ctx.on('agent/request', async (payload, next) => {
		const state = payload?.signal ? turns.get(payload.signal) : undefined;
		const resolved = await next();
		if (!active) {
			if (state?.route) throw new Error('Cabinet: model policy unloaded during request');
			return resolved;
		}
		if (!state || state.pending) {
			const key = keyFor();
			if (key !== undefined && (memberModel(config, key) || memberModel(config, 'lead'))) throw new Error('Cabinet: model request has no matching prompt assembly');
			return resolved;
		}
		if (state.key !== keyFor() || payload.signal.aborted) throw new Error('Cabinet: membership or mode changed before request');
		if (!state.route) return resolved;
		if (state.key !== undefined) {
			const previous = routeMemory.get(agent.id);
			const baseline = previous && sameRoute(resolved, previous.override) ? previous.baseline : {
				provider: resolved.provider, model: resolved.model,
				...(resolved.reasoningEffort === undefined ? {} : { reasoningEffort: resolved.reasoningEffort })
			};
			routeMemory.set(agent.id, { baseline, override: state.route });
		} else routeMemory.delete(agent.id);
		// Preserve native effort on the same route; a different model must use
		// its own adapter default rather than another model's effort identifier.
		if (sameRoute(state.route, resolved)) return resolved;
		const { reasoningEffort: _oldEffort, ...rest } = resolved;
		return { ...rest, ...state.route };
	}, { prepend: true });
	const installNotice = () => agent.ctx.on('agent/pre-step', async (payload, next) => {
		const decision = await next();
		const state = payload.signal ? turns.get(payload.signal) : undefined;
		if (!active || !state?.route || decision.kind === 'reject' || payload.signal.aborted) return decision;
		if (state.key !== keyFor()) throw new Error('Cabinet: membership or mode changed before step');
		// Replace the native selection's notice with the route actually assembled.
		const messages = decision.messages.filter(message => message.source?.kind !== 'model-selection');
		if (!messages.length && (payload.step === 1 || payload.messages.length)) return { ...decision, messages };
		const previous = agent.session?.requestHeader?.()?.config;
		if (!previous || sameRoute(previous, state.route)) return { ...decision, messages };
		const from = previous.provider + '/' + previous.model;
		const to = state.route.provider + '/' + state.route.model;
		return { ...decision, messages: [...messages, {
			id: randomUUID(), role: 'user',
			content: [{ type: 'text', text: '[model changed: assistant turns above this point were generated by ' + from + '; the session continues with ' + to + ']' }],
			source: { kind: 'model-selection', form: 'notice', summary: (from + ' → ' + to).slice(0, 200) }
		}] };
	}, { prepend: true });
	const dispose = () => {
		active = false;
		// Removing hooks between assembly and request must not send the already
		// rendered prompt through a different route. Preserve queued user input.
		if (controlledSignal && !controlledSignal.aborted) agent.cancel?.({ kind: 'hook', reason: 'Cabinet model policy unloaded' }, { keepInbox: true });
		try { disposeAssembly(); } catch { /* already disposed */ }
		try { disposeRequest(); } catch { /* already disposed */ }
		try { disposeNotice?.(); } catch { /* already disposed */ }
	};
	if (agent.id !== undefined) attached.set(agent.id, dispose);
	return dispose;
}

// A missing dependency inside a resolved package is not the same as an older
// host that lacks the requested package itself: only the latter is expected.
const isMissingRequestedModule = (error, name) => {
	if (error?.code !== 'ERR_MODULE_NOT_FOUND') return false;
	if (typeof error?.specifier === 'string') return error.specifier === name;
	const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	return new RegExp(`^Cannot find (?:package|module) ['\"]${escaped}['\"]`).test(String(error?.message ?? ''));
};

// Use the host's module instance and incremental projection contract. Records
// contain only selection provenance, never provider credentials or user config.
async function prepareModelSessionApi(ctx) {
	const loader = ctx.get('loader'), registry = ctx.get('sessionProjections');
	if (!loader?.import || !registry?.register) return undefined;
	const hasRecordApi = api => typeof api?.Session === 'function' && typeof api?.appendPluginRecord === 'function' && typeof api?.pluginRecordOf === 'function';
	const warn = message => { try { ctx.logger?.warn?.(message); } catch { /* logger unavailable */ } };
	let api;
	try { api = await loader.import('@deepseek-ai/dsh-session-store'); }
	catch (error) {
		// Only a miss for the requested package itself means an older host and is
		// silent. Transitive missing dependencies and other failures warn once, but
		// the dsh-session fallback still gets a try.
		if (!isMissingRequestedModule(error, '@deepseek-ai/dsh-session-store')) warn(`cabinet-ui: @deepseek-ai/dsh-session-store import failed, falling back to dsh-session: ${String(error)}`);
	}
	if (!hasRecordApi(api)) {
		try { api = await loader.import('@deepseek-ai/dsh-session'); }
		catch (error) {
			if (!isMissingRequestedModule(error, '@deepseek-ai/dsh-session')) warn(`cabinet-ui: @deepseek-ai/dsh-session import failed: ${String(error)}`);
		}
	}
	// Neither host exposes the incremental record API: fail closed with no
	// projection registered, so callers see no session API and refuse overrides.
	if (!hasRecordApi(api)) return undefined;
	const { z } = await loader.import('zod');
	const route = z.object({ provider: z.string().min(1), model: z.string().min(1), reasoningEffort: z.string().optional() });
	const record = z.object({ agentId: z.string(), baseline: route, override: route, from: route, settled: z.boolean().default(false) });
	const equal = (a, b) => a?.provider === b?.provider && a?.model === b?.model && a?.reasoningEffort === b?.reasoningEffort;
	const ownership = await registry.register({
		key: 'cabinetModelOwnership', stateVersion: 1,
		stateSchema: z.object({ inheritedCount: z.number(), record: record.nullable() }),
		init: (_, inheritedCount = 0) => ({ inheritedCount, record: null }),
		apply: (state, event) => {
			if (event.seq < state.inheritedCount) return state;
			const item = api.pluginRecordOf(event);
			if (item?.type === 'plugin:dsh-cabinet-mode/model-policy') {
				const parsed = record.safeParse(item.data);
				return { ...state, record: parsed.success ? parsed.data : null };
			}
			if (event.type === 'model/selection' && state.record) return {
				...state, record: equal(event.data, state.record.override) ? { ...state.record, settled: true } : null
			};
			return state;
		}
	});
	return { ...api, ownership };
}

// ── Experience distill: read-only session-event collection → compact JSON sink ──
// Subscribes to `session/event` + `session/disposed` ONLY when enabled (disabled
// = zero overhead, no listener). Collects turns, tool call counts, team/task
// id+status (reserved event channel), start/end times and failure flags; never
// calls a model. On dispose it builds a compact record and sinks it: POST to
// `distill.endpoint` (3s hard timeout, failures warn and never throw) or appends
// to the profile home's logs/cabinet-experience.jsonl trimmed to maxRecords
// (best-effort; the home env var is read on the pinned sink line below).

const DISTILL_DEFAULTS = { minTurns: 3, maxRecords: 200 };

/** Validate raw config into a distill policy, or null when disabled. */
function normalizeDistill(raw) {
	if (raw === null || raw === undefined || typeof raw !== 'object') return null;
	if (raw.enabled !== true) return null;
	const endpoint = typeof raw.endpoint === 'string' ? raw.endpoint.trim() : '';
	const minTurns = Number.isFinite(raw.minTurns) && raw.minTurns >= 0 ? Math.floor(raw.minTurns) : DISTILL_DEFAULTS.minTurns;
	const maxRecords = Number.isFinite(raw.maxRecords) && raw.maxRecords > 0 ? Math.floor(raw.maxRecords) : DISTILL_DEFAULTS.maxRecords;
	return { enabled: true, endpoint, minTurns, maxRecords };
}

/**
 * Fold a session's events into the compact record:
 * { sessionId, startedAt, endedAt, turns, tools: {name: count}, tasks: [{id, status}], failed }.
 * `turn/start` counts a turn; `tool/call` counts tool names; a failing
 * `tool/result` (isError/error) or `turn/end` reason kind `error` sets failed;
 * `team/task` (reserved channel — no core event emits it today) upserts tasks.
 */
/** Fresh per-session aggregation state: counters only, NEVER raw events. */
function initialExperienceState(sessionId) {
	return { sessionId, startedAt: null, endedAt: null, turns: 0, tools: {}, tasks: [], failed: false, _taskAt: new Map(), pendingCount: 0, lastFlushAt: 0 };
}

/**
 * Incremental aggregation step: fold one slim event into the state and return
 * the SAME state object. State holds only counters, task statuses, time
 * extremes and the failed flag — no raw event array ever accumulates, so a
 * long session keeps O(distinct tools + distinct tasks) memory, not O(events).
 */
function foldExperienceEvent(state, event) {
	if (event === null || typeof event !== 'object' || state === null || typeof state !== 'object') return state;
	state.pendingCount = (state.pendingCount ?? 0) + 1;
	if (typeof event.time === 'number') {
		if (state.startedAt === null || event.time < state.startedAt) state.startedAt = event.time;
		if (state.endedAt === null || event.time > state.endedAt) state.endedAt = event.time;
	}
	const data = event.data !== null && typeof event.data === 'object' ? event.data : {};
	if (event.type === 'turn/start') state.turns += 1;
	else if (event.type === 'tool/call' && typeof data.name === 'string' && data.name !== '') state.tools[data.name] = (state.tools[data.name] ?? 0) + 1;
	else if (event.type === 'tool/result' && (data.error !== undefined || data.message?.isError === true)) state.failed = true;
	else if (event.type === 'turn/end' && data.reason !== null && typeof data.reason === 'object' && data.reason.kind === 'error') state.failed = true;
	else if (event.type === 'team/task' && typeof data.id === 'string' && data.id !== '') {
		const status = typeof data.status === 'string' ? data.status : '';
		const idx = state._taskAt.get(data.id);
		if (idx !== undefined) state.tasks[idx] = { id: data.id, status };
		else { state._taskAt.set(data.id, state.tasks.length); state.tasks.push({ id: data.id, status }); }
	}
	return state;
}

/** Build a sink record from aggregation state (strips the internal task index). */
function buildExperienceRecord(events, sessionId) {
	const state = Array.isArray(events)
		? events.reduce((acc, event) => foldExperienceEvent(acc, event), initialExperienceState(sessionId))
		: (events !== null && typeof events === 'object' && 'turns' in events ? events : initialExperienceState(sessionId));
	const { _taskAt, pendingCount, lastFlushAt, ...record } = state;
	void _taskAt; void pendingCount; void lastFlushAt;
	return record;
}

/** POST JSON with a hard timeout. Resolves {ok,status?|error?}; never throws. */
function postExperienceJson(url, body, timeoutMs) {
	return new Promise((resolve) => {
		let settled = false;
		const done = (value) => { if (!settled) { settled = true; resolve(value); } };
		try {
			const target = new URL(url);
			const lib = target.protocol === 'https:' ? https : http;
			const payload = JSON.stringify(body);
			const req = lib.request(target, {
				method: 'POST',
				headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) },
				timeout: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 3000
			}, (res) => {
				res.resume();
				done({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode });
			});
			req.on('timeout', () => req.destroy(new Error('timeout')));
			req.on('error', (error) => done({ ok: false, error: String(error?.message ?? error) }));
			req.end(payload);
		} catch (error) {
			done({ ok: false, error: String(error?.message ?? error) });
		}
	});
}

/** Pinned sink line: the ONLY place the home env var is read. */
function experienceFilePath() {
	return path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'logs', 'cabinet-experience.jsonl');
}

/**
 * Pinned partial path (crash-kill safety net), same home pin as the sink line.
 * One file PER session: sessionId is sanitized so a hostile id cannot traverse
 * out of logs/, and concurrent sessions never share (or delete) each other's
 * snapshot — a shared single file let session A's dispose erase session B's.
 */
function experiencePartialPath(sessionId) {
	const sid = String(sessionId ?? '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'unknown';
	return path.join(path.dirname(experienceFilePath()), `cabinet-experience.${sid}.partial.json`);
}

/** Overwrite ONE session's partial snapshot. Never throws; returns {ok,...}. */
function writeExperiencePartial(record, sessionId) {
	try {
		const file = experiencePartialPath(sessionId ?? record?.sessionId);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, JSON.stringify(record));
		return { ok: true };
	} catch (error) {
		return { ok: false, error: String(error?.message ?? error) };
	}
}

/** Remove ONE session's partial snapshot. Never throws; returns {ok,...}. */
function removeExperiencePartial(sessionId) {
	try { fs.rmSync(experiencePartialPath(sessionId), { force: true }); return { ok: true }; }
	catch (error) { return { ok: false, error: String(error?.message ?? error) }; }
}

/** Append one record line, trimming the file to maxRecords. Never throws. */
function appendExperienceJsonl(record, maxRecords) {
	try {
		const file = experienceFilePath();
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.appendFileSync(file, JSON.stringify(record) + '\n');
		if (Number.isFinite(maxRecords) && maxRecords > 0) {
			const lines = fs.readFileSync(file, 'utf8').split('\n').filter((line) => line !== '');
			if (lines.length > maxRecords) fs.writeFileSync(file, lines.slice(lines.length - maxRecords).join('\n') + '\n');
		}
		return { ok: true };
	} catch (error) {
		return { ok: false, error: String(error?.message ?? error) };
	}
}

/**
 * Sink one record. minTurns gates the write; endpoint mode POSTs
 * {title, ...record} (3s), file mode appends. Always resolves {ok,...},
 * never rejects — failures are warned and returned as {ok:false}.
 */
async function sinkExperience(record, policy, deps) {
	const d = deps ?? {};
	try {
		if (record === null || typeof record !== 'object') return { ok: false, skipped: 'invalid-record' };
		const minTurns = Number.isFinite(policy?.minTurns) ? policy.minTurns : DISTILL_DEFAULTS.minTurns;
		if (!(record.turns >= minTurns)) return { ok: false, skipped: 'minTurns' };
		const endpoint = typeof policy.endpoint === 'string' ? policy.endpoint : '';
		if (endpoint !== '') {
			const post = typeof d.post === 'function' ? d.post : postExperienceJson;
			const result = await post(endpoint, { title: `${record.sessionId ?? 'session'} 会话沉淀`, ...record }, 3000);
			if (!result?.ok && typeof d.warn === 'function') d.warn(`cabinet-distill: endpoint sink failed: ${result?.error ?? `status ${result?.status}`}`);
			return result ?? { ok: false };
		}
		const append = typeof d.append === 'function' ? d.append : appendExperienceJsonl;
		const result = append(record, Number.isFinite(policy?.maxRecords) ? policy.maxRecords : DISTILL_DEFAULTS.maxRecords);
		if (!result?.ok && typeof d.warn === 'function') d.warn(`cabinet-distill: jsonl sink failed: ${result?.error}`);
		return result;
	} catch (error) {
		if (typeof d.warn === 'function') { try { d.warn(`cabinet-distill: sink failed: ${String(error)}`); } catch { /* warn must never throw */ } }
		return { ok: false, error: String(error?.message ?? error) };
	}
}

/** Keep only the event types distill reads, so a long session stays cheap. */
function slimDistillEvent(event) {
	const type = event?.type;
	if (type !== 'turn/start' && type !== 'turn/end' && type !== 'tool/call' && type !== 'tool/result' && type !== 'team/task') return undefined;
	const data = event?.data !== null && typeof event?.data === 'object' ? event.data : {};
	let slimData = {};
	if (type === 'turn/end') slimData = { reason: { kind: data.reason?.kind } };
	else if (type === 'tool/call') slimData = { name: data.name };
	else if (type === 'tool/result') slimData = { error: data.error, message: { isError: data.message?.isError === true } };
	else if (type === 'team/task') slimData = { id: data.id, status: data.status };
	return { type, time: event?.time, data: slimData };
}

/**
 * Mount the distill subscriptions. Disabled config → returns a noop disposer
 * WITHOUT touching ctx.on (zero overhead when off).
 */
/**
 * Ownership whitelist: collect ONLY sessions whose owner is verifiable from
 * host fields. Accepted signals (all host-provided, never inferred):
 *  - session.agentPreset === 'cabinet' (dsh-session SessionHeader.agentPreset,
 *    see @deepseek-ai/dsh-session/lib/types/types.d.ts:99 — the cabinet preset
 *    is the only preset this plugin's members run under);
 *  - session.meta.agentPreset === 'cabinet' (meta-carried variant);
 *  - a bare teamId is NOT enough: any team in the same profile would pass.
 *    The team must be VERIFIED as a cabinet team by verdictTeamCabinet —
 *    evidence, in order: (a) the live agent's composed preset is 'cabinet'
 *    (agent-preset-registry composedPreset(ctx), the same check memberKeyOf
 *    uses at :378), (b) the team roster resolves through the agentTeams
 *    service AND its root agent composes 'cabinet' (team id is branded from
 *    the root Session, dsh-experimental-agent-team TeamId(id: SessionId)).
 *    No evidence → unverified → skip + count. Rationale: a shared profile
 *    hosts many sessions; leaking a plain session's IDs/timings/tool stats to
 *    a configured endpoint is a privacy regression.
 */
/**
 * Exported signature is (session, ctx). WITHOUT ctx this can only do a pure
 * session check (agentPreset present) — team verification REQUIRES ctx
 * (agentPresets/agentTeams), so a team-only session with no preset cannot be
 * verified from session fields alone. Never pass a hard-coded undefined here.
 */
function isCabinetOwnedSession(session, ctx) {
	return verdictTeamCabinet(session, ctx).owned;
}

/**
 * Same verdict with a diagnostics reason for operators/tests.
 *
 * Fail-open policy (audit follow-up): this distiller is mounted BY the cabinet
 * preset — the plugin being loaded proves the deployment is a cabinet. So when
 * team verification is impossible (no ctx, no agentPresets service, or the
 * agent/agent.ctx was released after a replay) the session is COLLECTED with
 * reason 'preset-missing-collected' (counters.unverifiedButPresetMissing),
 * visible via the one-time warn in makeExperienceDistiller. Fail-closed skip
 * stays for sessions whose LIVE agent is verifiably non-cabinet (composedPreset
 * !== 'cabinet' — checked before this fallback) or whose agentPreset field is
 * present && !== 'cabinet'.
 */
function verdictTeamCabinet(session, ctx) {
	if (session === null || typeof session !== 'object') return { owned: false, reason: 'not-an-object' };
	if (session.agentPreset === 'cabinet' || session.meta?.agentPreset === 'cabinet') return { owned: true, reason: 'agentPreset' };
	const presetRaw = typeof session.agentPreset === 'string' ? session.agentPreset : (typeof session.meta?.agentPreset === 'string' ? session.meta.agentPreset : '');
	if (presetRaw !== '' && presetRaw !== 'cabinet') return { owned: false, reason: 'preset-not-cabinet' };
	const teamId = typeof session.teamId === 'string' && session.teamId !== ''
		? session.teamId
		: (typeof session.meta?.teamId === 'string' && session.meta.teamId !== '' ? session.meta.teamId : '');
	if (teamId === '') return { owned: false, reason: 'no-owner-signal' };
	// Evidence (a): the live agent behind this session composes a preset.
	// Verifiably non-cabinet → fail-closed skip (do not fail-open over a known
	// foreign preset); cabinet → owned; no live agent/ctx (released or replayed)
	// → cannot verify → fall through to the preset-missing fail-open branch.
	try {
		const presets = ctx.get('agentPresets');
		if (presets !== undefined && typeof presets.composedPreset === 'function' && session.agent?.ctx !== undefined) {
			const composed = presets.composedPreset(session.agent.ctx);
			if (composed === 'cabinet') return { owned: true, reason: 'team-agent-preset' };
			if (typeof composed === 'string' && composed !== '') return { owned: false, reason: 'agent-not-cabinet-preset' };
		}
	} catch { /* fall through to roster evidence */ }
	// Evidence (b): roster root agent composes 'cabinet' (team id branded from root session).
	// 0.2 uses agentTeams.tryMembership; 0.3 removes it and exposes subagents.rootOf.
	try {
		const presets = ctx.get('agentPresets');
		if (presets !== undefined && typeof presets.composedPreset === 'function' && session.agent !== undefined) {
			let rootAgent;
			const teams = ctx.get('agentTeams');
			if (teams !== undefined && typeof teams.tryMembership === 'function') {
				const member = teams.tryMembership(session.agent);
				if (member !== undefined && typeof member.id === 'string' && member.id === teamId) rootAgent = member.root;
			} else {
				const subs = ctx.get('subagents');
				if (subs !== undefined && typeof subs.rootOf === 'function') {
					const root = subs.rootOf(session.agent);
					if (root !== undefined && root !== null && (typeof root.id !== 'string' || root.id === teamId)) rootAgent = root;
				}
			}
			if (rootAgent?.ctx !== undefined) {
				const composed = presets.composedPreset(rootAgent.ctx);
				if (composed === 'cabinet') return { owned: true, reason: 'team-roster-preset' };
				if (typeof composed === 'string' && composed !== '') return { owned: false, reason: 'roster-not-cabinet-preset' };
			}
		}
	} catch { /* no service → cannot verify; fall through to fail-open */ }
	// Verification impossible (ctx absent / service missing / agent released).
	// Fail-open: the plugin only mounts under the cabinet preset, so absence of
	// evidence here means "preset missing on a cabinet deployment", not "not ours".
	return { owned: true, reason: 'preset-missing-collected' };
}

const SKIP_WARN_EVERY = 50;
const FLUSH_EVENTS = 200;

function makeExperienceDistiller({ ctx, config, warn, fallback }) {
	const live = readField(config, 'distill');
	const policy = normalizeDistill(isNonEmptyObject(live) ? live : fallback);
	if (policy === null) return () => {};
	// Incremental aggregation state per cabinet session: counters only.
	const states = new Map();
	const counters = { skippedUnknownOwner: 0, collected: 0, partialFlushes: 0, unverifiedButPresetMissing: 0 };
	let warnedAt = 0;
	let presetMissingWarned = false;
	const noteSkip = () => {
		counters.skippedUnknownOwner += 1;
		const n = counters.skippedUnknownOwner;
		if (n === 1 || n - warnedAt >= SKIP_WARN_EVERY) {
			warnedAt = n;
			try {
				warn?.(`cabinet-distill: skipped unknown-owner sessions=${n} (repeated growth means the ownership check no longer matches host fields)`);
			} catch { /* warn must never throw */ }
		}
	};
	const endpointMode = typeof policy.endpoint === 'string' && policy.endpoint !== '';
	const minTurns = Number.isFinite(policy.minTurns) ? policy.minTurns : DISTILL_DEFAULTS.minTurns;
	// Partial is a FILE artifact: only allowed when the sink itself would write
	// the file (endpoint-only config never touches disk) and the session has
	// already reached minTurns — otherwise a crash snapshot could carry a
	// record the policy would refuse (bypassing minTurns / endpoint-only).
	const partialAllowed = (record) => !endpointMode && Number.isFinite(record.turns) && record.turns >= minTurns;
	const flushPartial = (id, state) => {
		try {
			const record = buildExperienceRecord(state, id);
			if (!partialAllowed(record)) return;
			const result = writeExperiencePartial(record, id);
			if (result.ok) { state.pendingCount = 0; state.lastFlushAt = Date.now(); counters.partialFlushes += 1; }
			else warn?.(`cabinet-distill: partial flush failed: ${result.error}`);
		} catch (error) {
			try { warn?.(`cabinet-distill: partial flush failed: ${String(error)}`); } catch { /* noop */ }
		}
	};
	const onEvent = (session, event) => {
		try {
			const verdict = verdictTeamCabinet(session, ctx);
			if (!verdict.owned) { noteSkip(); return; }
			if (verdict.reason === 'preset-missing-collected') {
				counters.unverifiedButPresetMissing += 1;
				if (!presetMissingWarned) {
					presetMissingWarned = true;
					try {
						warn?.('cabinet-distill: collected session with missing agentPreset (unverified but preset-absent; plugin only mounts under the cabinet preset — fail-open, counted in counters.unverifiedButPresetMissing)');
					} catch { /* warn must never throw */ }
				}
			}
			const slim = slimDistillEvent(event);
			if (slim === undefined) return;
			const id = session?.id;
			if (typeof id !== 'string' || id === '') { noteSkip(); return; }
			let state = states.get(id);
			if (state === undefined) { state = initialExperienceState(id); states.set(id, state); }
			foldExperienceEvent(state, slim);
			counters.collected += 1;
			if (state.pendingCount >= FLUSH_EVENTS) flushPartial(id, state);
		} catch { /* collection never breaks the event stream */ }
	};
	const onDisposed = (session) => {
		try {
			const id = session?.id;
			if (typeof id !== 'string' || id === '') return;
			const state = states.get(id);
			states.delete(id);
			if (state === undefined) return;
			const record = buildExperienceRecord(state, id);
			void Promise.resolve(sinkExperience(record, policy, { warn })).then((result) => {
				// Drop ONLY this session's partial, and only when its full record
				// is durable (ok) or the policy deliberately skipped it (minTurns).
				// A failed sink keeps the snapshot for recovery.
				if (result?.ok === true || result?.skipped === 'minTurns') removeExperiencePartial(id);
			}).catch((error) => {
				try { warn?.(`cabinet-distill: sink rejected: ${String(error)}`); } catch { /* noop */ }
			});
		} catch (error) {
			try { warn?.(`cabinet-distill: dispose failed: ${String(error)}`); } catch { /* noop */ }
		}
	};
	// Both subscriptions share one disposer set: if EITHER registration throws,
	// roll back the one already registered and warn exactly once, so a partial
	// mount never keeps collecting into an unbalanced listener pair.
	const disposers = [];
	let registrationError;
	try {
		disposers.push(ctx.on('session/event', onEvent, { global: true }));
	} catch (error) { registrationError = error; }
	if (registrationError === undefined) {
		try {
			disposers.push(ctx.on('session/disposed', onDisposed, { global: true }));
		} catch (error) { registrationError = error; }
	}
	if (registrationError !== undefined) {
		for (const dispose of disposers) { try { dispose?.(); } catch { /* already disposed */ } }
		states.clear();
		try { warn?.(`cabinet-distill: subscription failed (${String(registrationError?.message ?? registrationError)}), rolled back`); } catch { /* warn must never throw */ }
		return () => {};
	}
	const dispose = () => {
		for (const off of disposers) { try { off?.(); } catch { /* already disposed */ } }
		states.clear();
	};
	dispose.counters = counters;
	try { ctx.set?.('cabinet-distill', { counters }); } catch { /* ctx has no set in tests */ }
	return dispose;
}

// ── Runtime cabinet guard: write-scope enforcement, audit ring, ask gate ──
// Default off (normalizeGuard returns null). Enforced in `tools/pre-execute`
// (DSH 0.3 waterfall, shared-DQyaYz78.js:1461): the listener returns
// `{kind:'deny', reason}` to refuse and `{kind:'ask', reason}` for the shared
// pipeline's serviceAsk → approval.request (missing approval support degrades
// to deny host-side, so this listener never calls approval itself — no double
// prompt), and audits every decision to a 200-entry ring plus a best-effort
// JSONL append under the profile home's logs/cabinet-audit.jsonl (append
// failures never affect the call; the home env var is read on the pinned line).

const GUARD_WRITE_TOOLS = new Set(['write', 'edit', 'apply_patch']);
const GUARD_AUDIT_RING_MAX = 200;

/** Validate raw config into a guard policy, or null when enforcement is off. */
function normalizeGuard(raw) {
	if (raw === null || raw === undefined || typeof raw !== 'object') return null;
	const mode = raw.mode === 'ask' || raw.mode === 'deny' ? raw.mode : 'off';
	if (mode === 'off') return null;
	const scopes = Array.isArray(raw.scopes) ? raw.scopes.map((entry) => {
		if (entry === null || typeof entry !== 'object') return null;
		const name = typeof entry.name === 'string' ? entry.name : '';
		const write = Array.isArray(entry.write) ? entry.write.filter((prefix) => typeof prefix === 'string' && prefix !== '') : [];
		return name !== '' && write.length > 0 ? { name, write } : null;
	}).filter((entry) => entry !== null) : [];
	const askTools = Array.isArray(raw.askTools) ? raw.askTools.filter((tool) => typeof tool === 'string' && tool !== '') : [];
	return { mode, scopes, askTools };
}

/**
 * DSH 0.3 caller identity for scope matching: Agent has no `.name`, so read
 * the subagent-tree name (`namesOf(agent).self` — lead / path name / session
 * id; throws when the caller has no active runtime owner) and fall back to
 * the agent id, then 'unknown'.
 */
function guardMemberOf(ctx, exec) {
	try {
		const names = ctx?.get?.('subagents')?.namesOf?.(exec?.agent);
		if (names !== undefined && names !== null && typeof names.self === 'string' && names.self !== '') return names.self;
	} catch { /* no runtime owner / service absent */ }
	const id = exec?.agent?.id;
	return typeof id === 'string' && id !== '' ? id : 'unknown';
}

/** `gongbu-shangshu*` prefix glob, otherwise exact member-name match. */
function guardMatchName(member, pattern) {
	if (pattern.endsWith('*')) return member.startsWith(pattern.slice(0, -1));
	return member === pattern;
}

/**
 * Unicode-White_Space trim, host-identical (dsh-fs-patch parse.ts): strips
 * every codepoint matched by /\p{White_Space}/u at both ends — unlike
 * String.trim(), which does not remove U+0085 NEL. Used for patch header
 * lines and extracted paths so the guard and the host parser agree on what
 * counts as a header.
 */
function guardTrim(value) {
	return value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
}

/** Pull the write target(s) from a write/edit/apply_patch invocation. */
function guardTargetsOf(tool, args) {
	if (!GUARD_WRITE_TOOLS.has(tool)) return [];
	if (args === null || typeof args !== 'object') return [];
	if (typeof args.file_path === 'string') return [args.file_path];
	if (typeof args.path === 'string') return [args.path];
	if (typeof args.filePath === 'string') return [args.filePath];
	if (Array.isArray(args.edits)) {
		// EVERY edit path must be judged — returning only the first let a
		// later out-of-scope path ride along unchecked (asura MEDIUM #2).
		const paths = args.edits
			.filter((edit) => edit !== null && typeof edit === 'object' && typeof edit.path === 'string' && edit.path !== '')
			.map((edit) => edit.path);
		return [...new Set(paths)];
	}
	// DSH 0.3 apply_patch carries the whole patch as `{input}`; extract every
	// file header line (Add/Update/Delete/Move) — a patch may touch many files.
	// Trimming uses the host's Unicode White_Space class (dsh-fs-patch
	// parse.ts WHITE_SPACE = /\p{White_Space}/u — also strips U+0085 NEL,
	// which JS String.trim does NOT), so an indented header, whatever the
	// indent codepoint, must still be extracted — over-extraction fails
	// closed, skipping would let an indented out-of-scope path slip through.
	if (tool === 'apply_patch' && typeof args.input === 'string') {
		const paths = [];
		for (const line of args.input.split(/\r?\n/)) {
			const trimmed = guardTrim(line);
			const match = /^\*\*\* (?:Add|Update|Delete) File: (.+?)\s*$|^\*\*\* Move to: (.+?)\s*$/.exec(trimmed);
			if (match !== null) {
				const p = guardTrim(match[1] ?? match[2] ?? '');
				if (p !== '' && !paths.includes(p)) paths.push(p);
			}
		}
		return paths;
	}
	return [];
}

/**
 * Canonical form for prefix judgment: realpath the nearest EXISTING ancestor
 * and re-append the not-yet-existing suffix. A plain realpathSync fallback to
 * the lexical path let a symlinked ancestor (e.g. /var/run → /run) with a
 * missing last segment slip past a scope prefix; resolving the ancestor keeps
 * both symlinked prefixes and symlinked targets judged by their real location.
 */
/**
 * Component-by-component canonical resolution — returns the real path or
 * null when the path cannot be resolved (symlink budget exhausted), so the
 * caller fails closed instead of falling back to a lexical path that could
 * sit inside a scope prefix while the kernel writes elsewhere.
 *
 * `..` is NEVER folded before symlink expansion (asura MEDIUM): each name is
 * resolved left-to-right against the already-real prefix, a symlink is
 * expanded by splicing its target's components in front of the remaining
 * ones (absolute targets restart from /), and only then does `..` step back
 * over the REAL path — matching the kernel's own walk. A not-yet-existing
 * tail (fresh file) is appended lexically once nothing exists to resolve;
 * `..` inside that tail steps back lexically too (the kernel would ENOENT
 * such a write, so it cannot escape).
 */
function guardCanonical(absolute, pathImpl = path) {
	// `absolute` arrives un-folded from guardNormalize/guardPrefixHit — split
	// it as-is; resolving here would re-introduce the pre-fold bypass.
	// The root comes from path.parse (drive letter `C:\`, UNC `\\srv\share\`,
	// posix `/`), never a hardcoded `path.sep` — a hardcoded root mangles
	// win32 paths into `\C:\x`, which never realpaths (asura P3).
	const raw = String(absolute);
	const root = pathImpl.parse(raw).root;
	let resolved = root;
	let pending = raw.slice(root.length).split(pathImpl.sep).filter((part) => part !== '');
	let missingTail = false;
	let linkHops = 0;
	const join = (base, name) => (base.endsWith(pathImpl.sep) ? base + name : base + pathImpl.sep + name);
	while (pending.length > 0) {
		const name = pending.shift();
		if (name === '.' || name === '') continue;
		if (name === '..') {
			resolved = pathImpl.dirname(resolved);
			continue;
		}
		if (missingTail) {
			resolved = join(resolved, name);
			continue;
		}
		const candidate = join(resolved, name);
		try {
			resolved = fs.realpathSync(candidate);
			continue;
		} catch { /* missing or a link — inspect below */ }
		try {
			if (fs.lstatSync(candidate).isSymbolicLink()) {
				linkHops += 1;
				if (linkHops > 40) return null;
				const target = fs.readlinkSync(candidate);
				if (pathImpl.isAbsolute(target)) resolved = pathImpl.parse(target).root;
				pending.unshift(...target.split(pathImpl.sep).filter((part) => part !== '' && part !== '.'));
				continue;
			}
		} catch { /* unreadable / vanished — treat as a fresh tail */ }
		// Nothing exists at this component: append the rest lexically (new file).
		resolved = candidate;
		missingTail = true;
	}
	return resolved;
}

/**
 * Canonical absolute path for judgment, or null when unresolvable — the
 * caller treats null as out-of-scope (deny/ask), never as "lexical pass".
 */
function guardNormalize(target, workspace) {
	// String-join, never path.resolve/path.join: both pre-fold `..` BEFORE the
	// symlink is expanded, which is exactly the bypass (asura MEDIUM).
	const absolute = path.isAbsolute(target) ? target : workspace + path.sep + target;
	return guardCanonical(absolute);
}

/** Strip every trailing path separator except the root itself. */
function stripTrailingSeps(p) {
	let out = String(p);
	while (out.length > 1 && out.endsWith(path.sep)) out = out.slice(0, -1);
	return out;
}

/**
 * Path-prefix hit: equal to the prefix or inside it. Trailing separators are
 * stripped on BOTH sides, so `/tmp/out` and `/tmp/out/` are equivalent in any
 * combination, while `/tmp/outside` never matches the `/tmp/out` prefix.
 */
function guardPrefixHit(target, prefixes, workspace) {
	const hit = stripTrailingSeps(target);
	for (const prefix of prefixes) {
		// Same no-pre-fold rule as targets: join by string, let guardCanonical
		// resolve component by component.
		const absolute = path.isAbsolute(prefix) ? prefix : workspace + path.sep + prefix;
		// Same component rule as targets: a symlinked prefix resolves to its
		// real location; an unresolvable prefix (null) can contain nothing —
		// fail closed by never matching it.
		const canonicalPrefix = guardCanonical(absolute);
		if (canonicalPrefix === null) continue;
		const trimmed = stripTrailingSeps(canonicalPrefix);
		if (hit === trimmed) return true;
		if (trimmed === path.sep ? hit.startsWith(path.sep) : hit.startsWith(trimmed + path.sep)) return true;
	}
	return false;
}

/**
 * Pure decision for one execution: allow / deny / ask with a human reason.
 * `member` comes from guardMemberOf (0.3 namesOf chain); omitting it keeps
 * the agent-id fallback for direct unit calls. `audited:false` marks calls
 * policy did not path-judge (bash and other read-only tools) — recorded as
 * 未审计, never falsely refused.
 */
function guardDecide(exec, guard, workspace, member) {
	const tool = typeof exec?.name === 'string' ? exec.name : '';
	const resolvedMember = typeof member === 'string' && member !== '' ? member
		: typeof exec?.agent?.id === 'string' && exec.agent.id !== '' ? exec.agent.id : 'unknown';
	const base = { member: resolvedMember, tool, target: undefined, audited: true };
	if (guard === null) return { ...base, kind: 'allow', audited: false, reason: 'guard off' };
	if (guard.askTools.includes(tool)) {
		return { ...base, kind: 'ask', reason: `cabinet-guard: 工具「${tool}」需要审批（成员 ${resolvedMember}）` };
	}
	if (!GUARD_WRITE_TOOLS.has(tool)) {
		return { ...base, kind: 'allow', audited: false, reason: '未审计（不做路径判定）' };
	}
	const rawTargets = guardTargetsOf(tool, exec?.arguments);
	// Fail-closed: an apply_patch whose headers yield no path is not judged —
	// refuse it instead of guessing (reason names the missing parse).
	if (tool === 'apply_patch' && rawTargets.length === 0) {
		return { ...base, kind: 'deny', target: undefined, reason: `cabinet-guard: 成员「${resolvedMember}」的 apply_patch 解析不到任何文件路径（fail-closed 拒绝）` };
	}
	const judged = rawTargets.map((raw) => ({ raw, norm: guardNormalize(raw, workspace) }));
	const own = guard.scopes.filter((scope) => guardMatchName(resolvedMember, scope.name));
	const allowList = guard.scopes.map((scope) => `${scope.name} → ${scope.write.join(', ')}`).join('；') || '(未配置)';
	const inside = (entry) => entry.norm !== null && entry.norm !== '' && own.some((scope) => guardPrefixHit(entry.norm, scope.write, workspace));
	const outside = judged.filter((entry) => !inside(entry));
	const targetField = judged.length > 1 ? judged.map((entry) => entry.norm) : (judged[0]?.norm ?? '');
	if (judged.length > 0 && outside.length === 0) {
		return { ...base, kind: 'allow', target: targetField, reason: `写入范围内：${rawTargets.join('、')}` };
	}
	const badList = outside.length > 0 ? outside.map((entry) => entry.norm === null ? `${entry.raw}（路径无法解析）` : entry.raw).join('、') : '(无路径)';
	const miss = `目标「${badList}」不在允许写入范围；允许范围：${allowList}`;
	if (guard.mode === 'ask') {
		return { ...base, kind: 'ask', target: targetField, reason: `cabinet-guard: 成员「${resolvedMember}」的 ${tool} 越界，${miss}` };
	}
	return { ...base, kind: 'deny', target: targetField, reason: `cabinet-guard: 成员「${resolvedMember}」的 ${tool} 被拒，${miss}` };
}

/** 200-entry ring + best-effort JSONL append; append failure never throws out. */
function createGuardAudit() {
	const ring = [];
	// Fail-closed sink: once an append fails the audit is marked unavailable and
	// write-class tools are refused (mode≠off) instead of passing unaudited.
	// The home env var appears only on this line — verify whitelists exactly it.
	let available = true;
	const auditFile = () => path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'logs', 'cabinet-audit.jsonl');
	const append = (record) => {
		if (!available) return false;
		try {
			const file = auditFile();
			fs.mkdirSync(path.dirname(file), { recursive: true });
			fs.appendFileSync(file, JSON.stringify(record) + '\n');
			return true;
		} catch {
			available = false;
			return false;
		}
	};
	return {
		get available() { return available; },
		auditFile,
		push(entry) {
			const record = { time: new Date().toISOString(), ...entry };
			ring.push(record);
			if (ring.length > GUARD_AUDIT_RING_MAX) ring.splice(0, ring.length - GUARD_AUDIT_RING_MAX);
			return { record, persisted: append(record) };
		},
		recent(limit) {
			const want = Number.isFinite(limit) && limit > 0 ? Math.min(Math.floor(limit), ring.length) : ring.length;
			return ring.slice(ring.length - want);
		}
	};
}

/**
 * Resolve the workspace this exec should be judged against, in host order:
 * 1. the official 0.3 resolution — `ctx.workingDirectory.ensure(agent, signal)`
 *    (dsh-tool-fs/src/session-cwd.ts sessionResolveOptions);
 * 2. the Session creation header cwd (`agent.session.header.cwd`,
 *    dsh-session/src/session.ts);
 * 3. the legacy multi-candidate chain (session meta cwd, exec/agent
 *    workspace, args.cwd) kept as a last resort.
 * Returns undefined only when every source is absent; then the listener falls
 * back to the service cwd and tags the audit rows
 * `workspace=process-cwd-fallback`.
 */
async function resolveExecWorkspace(ctx, exec) {
	if (exec === null || typeof exec !== 'object') return undefined;
	const agent = exec.agent !== null && typeof exec.agent === 'object' ? exec.agent : undefined;
	try {
		const wd = ctx?.get?.('workingDirectory');
		if (wd !== undefined && wd !== null && typeof wd.ensure === 'function' && agent !== undefined) {
			const cwd = await wd.ensure(agent, exec.signal);
			if (typeof cwd === 'string' && cwd !== '') return cwd;
		}
	} catch { /* service absent / agent without owner — fall through */ }
	const header = agent !== undefined && agent.session !== null && typeof agent.session === 'object' ? agent.session.header : undefined;
	if (header !== undefined && header !== null && typeof header.cwd === 'string' && header.cwd !== '') return header.cwd;
	const session = (agent !== undefined && agent.session !== null && typeof agent.session === 'object' ? agent.session : undefined)
		?? (exec.session !== null && typeof exec.session === 'object' ? exec.session : undefined);
	const args = exec.arguments !== null && typeof exec.arguments === 'object' ? exec.arguments : undefined;
	const candidates = [
		session !== undefined && session.meta !== null && typeof session.meta === 'object' ? session.meta.cwd : undefined,
		session !== undefined ? session.cwd : undefined,
		agent !== undefined && agent.meta !== null && typeof agent.meta === 'object' ? agent.meta.cwd : undefined,
		exec.workspace,
		agent !== undefined ? agent.workspace : undefined,
		args !== undefined ? args.cwd : undefined
	];
	for (const candidate of candidates) {
		if (typeof candidate === 'string' && candidate !== '') return candidate;
	}
	return undefined;
}

/**
 * Build the `tools/pre-execute` listener. Reads config live through readField
 * so a volatile `guard` edit applies without remount; falls back to the
 * startup-resolved guard config when the live row is empty. Registered with
 * {prepend:true} so policy runs before other pre-execute listeners.
 */
function makeCabinetGuardListener({ ctx, config, audit, workspace, fallback }) {
	return async (exec, next) => {
		const live = readField(config, 'guard');
		const guard = normalizeGuard(isNonEmptyObject(live) ? live : fallback);
		if (guard === null) return next();
		// P0-a: judge paths against the session workspace carried on the exec;
		// only when the host attaches none do we fall back to the service cwd,
		// and then every audit row of this call carries the marker.
		const sessionWorkspace = await resolveExecWorkspace(ctx, exec);
		const mark = sessionWorkspace === undefined ? ' workspace=process-cwd-fallback' : '';
		const ws = sessionWorkspace ?? (typeof workspace === 'function' ? workspace() : workspace);
		const member = guardMemberOf(ctx, exec);
		const decision = guardDecide(exec, guard, ws, member);
		const isWrite = GUARD_WRITE_TOOLS.has(decision.tool);
		const unavailable = `cabinet-guard: 审计不可用，拒绝写入（成员 ${decision.member} 的 ${decision.tool}，目标 ${decision.target ?? '(无路径)'}）`;
		// Fail-closed: an unauditable write is refused even before path judgment.
		if (isWrite && !audit.available) {
			audit.push({ member: decision.member, tool: decision.tool, target: decision.target, decision: 'deny', audited: true, reason: unavailable + mark });
			return { kind: 'deny', reason: unavailable };
		}
		if (decision.kind === 'allow') {
			const outcome = audit.push({ member: decision.member, tool: decision.tool, target: decision.target, decision: 'allow', audited: decision.audited, reason: decision.reason + mark });
			// The very append that just failed flips the sink: refuse the write.
			if (isWrite && !outcome.persisted) {
				audit.push({ member: decision.member, tool: decision.tool, target: decision.target, decision: 'deny', audited: true, reason: unavailable + mark });
				return { kind: 'deny', reason: unavailable };
			}
			return next();
		}
		if (decision.kind === 'deny') {
			audit.push({ member: decision.member, tool: decision.tool, target: decision.target, decision: 'deny', audited: true, reason: decision.reason + mark });
			return { kind: 'deny', reason: decision.reason };
		}
		// ask: hand the decision to the shared pipeline (serviceAsk →
		// approval.request). Audit records 'ask' only — the approval outcome
		// belongs to the host pipeline and is never claimed here. The append
		// itself must land first for EVERY ask (write tools and askTools alike
		// — e.g. an askTools-configured bash): an 'ask' row that cannot be
		// persisted is refused, otherwise the approval round-trip would run
		// with no audit trail.
		const askOutcome = audit.push({ member: decision.member, tool: decision.tool, target: decision.target, decision: 'ask', audited: true, reason: decision.reason + mark });
		if (!askOutcome.persisted) {
			audit.push({ member: decision.member, tool: decision.tool, target: decision.target, decision: 'deny', audited: true, reason: unavailable + mark });
			return { kind: 'deny', reason: unavailable };
		}
		return { kind: 'ask', reason: decision.reason };
	};
}

/** Host plugin entry. */
function attachPreparedMemberModel(ctx, config, agent, attached, routeMemory, sessionApi) {
	let active = true;
	let synchronizedKey;
	const sameRoute = (a, b) => !!a && !!b && a.provider === b.provider && a.model === b.model;
	const sameSelection = (a, b) => sameRoute(a, b) && a.reasoningEffort === b.reasoningEffort;
	const recordType = 'plugin:dsh-cabinet-mode/model-policy';
	const validRoute = value => value && typeof value.provider === 'string' && value.provider.length > 0 && typeof value.model === 'string' && value.model.length > 0 && (value.reasoningEffort === undefined || typeof value.reasoningEffort === 'string');
	const canRecord = typeof sessionApi?.appendPluginRecord === 'function' && typeof sessionApi?.pluginRecordOf === 'function' && typeof sessionApi?.Session === 'function' && agent.session instanceof sessionApi.Session && !!sessionApi.ownership;
	const refreshOwnership = () => {
		const record = canRecord ? sessionApi.ownership.stateOf(agent.session).record : undefined;
		const current = agent.model.current();
		if (record?.agentId === agent.id && (sameSelection(current, record.override) || (!record.settled && sameSelection(current, record.from) && !sameSelection(record.from, record.baseline)))) {
			routeMemory.set(agent.id, { baseline: record.baseline, override: current });
		} else routeMemory.delete(agent.id);
	};
	const remember = value => {
		if (!canRecord) throw new Error('Cabinet: host Session plugin-record API unavailable; model override refused');
		sessionApi.appendPluginRecord(agent.session, recordType, value ? { agentId: agent.id, ...value, from: agent.model.current() } : { agentId: agent.id });
		if (value) routeMemory.set(agent.id, value); else routeMemory.delete(agent.id);
	};
	const keyFor = () => { try { return memberKeyOf(ctx, agent); } catch { return undefined; } };
	const syncSelection = () => {
		if (!active) return;
		refreshOwnership();
		const key = keyFor();
		synchronizedKey = key;
		const current = agent.model.current();
		const previous = routeMemory.get(agent.id);
		const override = key === undefined ? undefined : memberModel(config, key) ?? (key === 'lead' ? undefined : memberModel(config, 'lead'));
		if (!override && !previous) return; // Never alter an unconfigured/native agent.
		if (!override && previous && !sameSelection(current, previous.override)) {
			remember(undefined); return; // Respect a newer native selection.
		}
		const defaults = ctx.get('agentDefaultModel')?.currentSelection?.() ?? agent.options;
		const desired = override ?? (key === undefined ? previous?.baseline : defaults);
		if (!desired?.provider || !desired?.model) throw new Error('Cabinet: no model available to restore native selection');
		const selection = (override || key !== undefined) && sameRoute(desired, current) ? current : {
			provider: desired.provider, model: desired.model,
			...(desired.reasoningEffort === undefined ? {} : { reasoningEffort: desired.reasoningEffort })
		};
		if (override) {
			const value = { baseline: previous && sameSelection(current, previous.override) ? previous.baseline : current, override: selection };
			if (!validRoute(value.baseline)) throw new Error('Cabinet: no native selection available to restore');
			if (JSON.stringify(value) !== JSON.stringify(previous)) remember(value);
		}
		agent.model.select(selection);
		// Clear ownership only after restoration is durable. Reopening between
		// these writes sees the native selection and retires the stale marker.
		if (!override) remember(undefined);
	};
	// Both notifications precede preStep's model.current(): status starts the
	// turn, and inbox claim resolves members registered after agent creation.
	let syncError;
	const sync = () => {
		try { syncSelection(); syncError = undefined; }
		catch (error) { syncError = error; }
	};
	const offStatus = agent.ctx.on('agent/status', sync);
	const offClaim = agent.ctx.on('agent/inbox/claimed', sync);
	// Loader dispatches committed volatile paths only to the owning plugin fiber.
	// Register on this entry's context, not the unrelated Agent scope.
	const offConfig = ctx.on('loader/volatile-update', paths => {
		if (paths.some(path => path[0] === 'members')) sync();
	});
	// Defer errors to preparation too: a failed capability check must never
	// silently send a configured override to the native model.
	sync();
	const turns = new WeakMap();
	let controlledSignal;
	const offAssembly = agent.ctx.on('system-prompt/assemble', async (_, context, next) => {
		if (syncError) throw syncError;
		const key = keyFor();
		// An empty inbox emits no notification. Refuse a stale owned selection
		// after a mode/role change even before the next status boundary can restore it.
		refreshOwnership();
		const configured = key === undefined ? undefined : memberModel(config, key) ?? (key === 'lead' ? undefined : memberModel(config, 'lead'));
		if ((routeMemory.has(agent.id) || configured) && key !== synchronizedKey) throw new Error('Cabinet: model policy changed before step preparation; start a new turn');
		const controlled = key !== undefined && routeMemory.has(agent.id);
		const state = { key, controlled };
		if (context.signal) {
			turns.set(context.signal, state);
			if (controlled) controlledSignal = context.signal;
		}
		const result = await next();
		if (controlled && (!active || context.signal?.aborted || keyFor() !== key)) throw new Error('Cabinet: model policy changed during step preparation');
		return result; // The official frozen modelSelection owns all variables.
	}, { prepend: true });
	const offRequest = agent.ctx.on('agent/request', async (payload, next) => {
		const state = turns.get(payload.signal);
		const result = await next();
		if (state?.controlled && (!active || payload.signal.aborted || keyFor() !== state.key)) throw new Error('Cabinet: model policy changed before request');
		return result; // Never change the prepared route or effort.
	}, { prepend: true });
	const dispose = () => {
		active = false;
		if (controlledSignal && !controlledSignal.aborted) agent.cancel?.({ kind: 'hook', reason: 'Cabinet model policy unloaded' }, { keepInbox: true });
		offStatus(); offClaim(); offConfig(); offAssembly(); offRequest();
		refreshOwnership();
		const previous = routeMemory.get(agent.id);
		if (previous?.baseline && sameSelection(agent.model.current(), previous.override)) agent.model.select(previous.baseline);
		if (previous && canRecord) remember(undefined);
	};
	if (agent.id !== undefined) attached.set(agent.id, dispose);
	return dispose;
}

/** Host plugin entry. */
const name = 'cabinet-ui';
/** Host services needed for prompt sections and durable model ownership. */
const inject = ['systemPrompt', 'loader', 'sessionProjections'];

/** Register the runtime member block as a prompt section. */
async function apply(ctx, config) {
	// Guard config fallback chain (P0): profile patches cannot reach this row,
	// so guard resolves once at startup through config -> env -> file -> off.
	// Failures degrade to off with one warn; the effective source is logged once.
	const guardFallback = resolveCabinetField({ config, field: 'guard', envName: 'CABINET_GUARD', env: process.env });
	if (guardFallback.warning !== undefined) { try { ctx.logger?.warn?.(guardFallback.warning); } catch { /* logger unavailable */ } }
	// One stdout line, only when something is actually configured (ctx.logger
	// never reaches stdout and carries no marker string).
	if (guardFallback.source !== 'off') {
		try { console.log(`cabinet: config source guard=${guardFallback.source}`); } catch { /* console unavailable */ }
	}
	// Runtime write guard + audit ring, exposed for the panel as `cabinet-audit`.
	const guardAudit = createGuardAudit();
	try { ctx.set('cabinet-audit', { recent: (limit) => guardAudit.recent(limit) }); } catch { /* service registry unavailable */ }
	ctx.effect(() => {
		const off = ctx.on('tools/pre-execute', makeCabinetGuardListener({ ctx, config, audit: guardAudit, workspace: () => process.cwd(), fallback: guardFallback.raw }), { prepend: true });
		return () => { try { off?.(); } catch { /* already disposed */ } };
	}, 'cabinet: write guard');
	// Distill config fallback chain (P0): profile patches cannot reach this row,
	// so distill resolves once at startup through config -> env -> file -> off.
	// Failures degrade to off with one warn; the effective source is logged once.
	const distillFallback = resolveCabinetField({ config, field: 'distill', envName: 'CABINET_DISTILL', env: process.env });
	if (distillFallback.warning !== undefined) { try { ctx.logger?.warn?.(distillFallback.warning); } catch { /* logger unavailable */ } }
	// One stdout line, only when something is actually configured (ctx.logger
	// never reaches stdout and carries no marker string).
	if (distillFallback.source !== 'off') {
		try { console.log(`cabinet: config source distill=${distillFallback.source}`); } catch { /* console unavailable */ }
	}
	// Experience distill: subscribes only when distill.enabled (zero overhead off).
	ctx.effect(() => makeExperienceDistiller({
		ctx,
		config,
		fallback: distillFallback.raw,
		warn: (message) => { try { ctx.logger?.warn?.(message); } catch { /* logger unavailable */ } }
	}), 'cabinet: experience distill');
	let sessionApi;
	try { sessionApi = await prepareModelSessionApi(ctx); }
	catch { /* Legacy hosts need no records; rc.1 overrides fail closed below. */ }
	ctx.effect(() => ctx.systemPrompt.section({
		name: MEMBER_SECTION,
		order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX') + 1,
		// The provider runs for every assembly, so a saved setting takes effect on
		// the next turn without remounting the plugin.
		text: (context) => sectionText(ctx, config, context.agent),
		// User prompts are free text; never treat `{{...}}` in them as variables.
		interpolate: false
	}), 'cabinet-member: prompt section');
	// Per-member model selection: attach the assemble/request waterfall to each
	// Cabinet member agent as it is announced (and to agents already live when
	// this plugin mounts), dispose it with the agent. Agents created before
	// roster registration are resolved lazily at their first assembly.
	const attached = new Map();
	// Keep the pre-Cabinet route across same-session Agent recreation on mode switches.
	const routeMemory = new Map();
	const attach = (agent) => {
		try {
			attachMemberModel(ctx, config, agent, attached, routeMemory, sessionApi);
		} catch (error) {
			try { ctx.logger?.warn?.(`cabinet-ui: model selection attach failed: ${String(error)}`); } catch { /* logger unavailable */ }
		}
	};
	ctx.effect(() => {
		const offCreated = ctx.on('agent/created', ({ agent }) => attach(agent));
		const offDisposed = ctx.on('agent/disposed', ({ agent }) => {
			const dispose = agent === undefined || agent === null ? undefined : attached.get(agent.id);
			if (dispose === undefined) return;
			attached.delete(agent.id);
			dispose();
		});
		try {
			for (const agent of ctx.get('agents')?.list?.() ?? []) attach(agent);
		} catch { /* registry unavailable: announce listener still covers new agents */ }
		return () => {
			try { offCreated?.(); } catch { /* already disposed */ }
			try { offDisposed?.(); } catch { /* already disposed */ }
			for (const dispose of Array.from(attached.values())) dispose();
			attached.clear();
			routeMemory.clear();
		};
	}, 'cabinet-member: model selection');
}

export { prepareModelSessionApi, bureauOf, membershipOf, sectionText, memberBlock, memberModel, modelRoute, clampModel, attachMemberModel, associationModeOf, associationLine, normalizeGuard, guardMemberOf, guardMatchName, guardTargetsOf, guardCanonical, guardTrim, guardDecide, createGuardAudit, makeCabinetGuardListener, resolveExecWorkspace, stripTrailingSeps, guardPrefixHit, normalizeDistill, buildExperienceRecord, postExperienceJson, experienceFilePath, appendExperienceJsonl, sinkExperience, slimDistillEvent, makeExperienceDistiller, experiencePartialPath, writeExperiencePartial, removeExperiencePartial, verdictTeamCabinet, initialExperienceState, foldExperienceEvent, resolveCabinetField, parseCabinetJson, isNonEmptyObject, cabinetConfigFile, Config, DEFAULT_LEAD_PROMPT, DEFAULT_MEMBER_PROMPTS, MEMBER_KEYS, MEMBER_LABELS, MEMBER_SECTION, MAX_AVATAR_LENGTH, MAX_MODEL_LENGTH, MAX_NAME_LENGTH, MAX_PROMPT_LENGTH, apply, inject, name };
