#!/usr/bin/env node
/**
 * dsh-cabinet-mode — repository and package verification.
 *
 * Structural checks (always):
 *  - package.json fields for npm + DSH bundle semantics, no runtime dependencies,
 *    no `main`/`types` entries (the browser half ships through `exports."./client"`
 *    plus `dsh.client`, which the DSH client-plugin loader requires), and no DSH
 *    version gate
 *    (no `engines.dsh`, no DSH `peerDependencies`)
 *  - cordis.patch.yml preset declaration, 22-row plugin list, dual-identity persona,
 *    cross-platform `!!js process.platform` guards, no absolute paths / template vars
 *  - fallback scripts present and documented markers intact
 *  - README/docs consistency: DSH-side constraints sections, no hard DSH version
 *    gate, generalization of local paths, release URL matching package.version,
 *    CHANGELOG section for package.version
 *
 * Composition check (only when `dsh` is on PATH):
 *  - Install this checkout in a temporary DSH_HOME, then run
 *    `dsh --profile web --dump-config` (never uses the user profile).
 *    must exit 0, contain exactly one `preset-cabinet`, and keep the four shipped
 *    presets (standard/ptc/minimal/cordis) exactly once each.
 *  - The DSH version is printed informationally only. This repository declares no
 *    DSH version gate: running a different DSH version must not fail verification.
 *
 * Usage: node scripts/verify.mjs
 * Exit codes: 0 = all checks pass, 1 = failures.
 */

import { existsSync, readFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PATCH_PATH = join(ROOT, 'cordis.patch.yml');
const PACKAGE_PATH = join(ROOT, 'package.json');
const TESTS_ON = '0.2.2-rc.1';
const EXPECTED_PLUGINS = [
  'persona', 'agent-instructions', 'time-context', 'tool-bash', 'tool-pwsh',
  'tool-fs', 'tool-fs-search', 'tool-jobs', 'tool-schedule',
  'skill-filesystem', 'tool-skill', 'command-goal', 'tool-goal',
  'planning', 'compaction', 'delegation',
  'tool-ask-user', 'tool-todo', 'tool-web', 'present',
  'tool-plugin-manager', 'tool-plugin-market',
];

let pass = 0;
let fail = 0;
let warn = 0;
const failures = [];

function ok(name, detail = '') {
  pass++;
  console.log(`[PASS] ${name}${detail ? `  (${detail})` : ''}`);
}
function bad(name, detail = '') {
  fail++;
  failures.push(`${name}${detail ? `: ${detail}` : ''}`);
  console.log(`[FAIL] ${name}${detail ? `  (${detail})` : ''}`);
}
function warning(name, detail = '') {
  warn++;
  console.log(`[WARN] ${name}${detail ? `  (${detail})` : ''}`);
}
function countOccurrences(text, needle) {
  return text.split(needle).length - 1;
}
function findDsh() {
  const result = spawnSync('dsh --version', { shell: true, encoding: 'utf8', timeout: 30000, windowsHide: true });
  return result.status === 0 ? (result.stdout ?? '').trim() : null;
}

console.log('== dsh-cabinet-mode verification ==');
console.log(`  repository: ${ROOT}`);
console.log(`  DSH reference version (tested, NOT enforced): ${TESTS_ON}`);
console.log('');

// ---------- package.json ----------
let pkg = null;
try {
  pkg = JSON.parse(readFileSync(PACKAGE_PATH, 'utf8'));
  ok('package.json parses as JSON');
} catch (error) {
  bad('package.json parses as JSON', error.message);
}

if (pkg) {
  const problems = [];
  if (pkg.name !== 'dsh-cabinet-mode') problems.push(`name is ${pkg.name}`);
  if (pkg.license !== 'MIT') problems.push('license is not MIT');
  if (pkg.private !== false) problems.push('private is not false');
  if (!pkg.description) problems.push('description missing');
  if (!pkg.repository?.url) problems.push('repository.url missing');
  if (!pkg.homepage) problems.push('homepage missing');
  if (!pkg.bugs?.url) problems.push('bugs.url missing');
  if (!Array.isArray(pkg.keywords) || pkg.keywords.length === 0) problems.push('keywords missing');
  if (!Array.isArray(pkg.files) || !pkg.files.includes('cordis.patch.yml')) problems.push('files does not include cordis.patch.yml');
  if (!existsSync(join(ROOT, 'icon.svg'))) problems.push('icon.svg missing at package root');
  if (pkg.icon !== './icon.svg') problems.push(`package.json icon is ${JSON.stringify(pkg.icon) ?? 'missing'}, expected './icon.svg'`);
  if (Array.isArray(pkg.files) && !pkg.files.includes('icon.svg')) problems.push('files does not include icon.svg');
  if (!/>=?\s*20/.test(String(pkg.engines?.node ?? ''))) problems.push('engines.node is not >=20');
  if (pkg.dsh?.bundle?.patch !== './cordis.patch.yml') problems.push('dsh.bundle.patch is not ./cordis.patch.yml');
  if (!pkg.dependencies?.['@deepseek-ai/schemastery']) problems.push('missing runtime schema dependency');
  if (pkg.main || pkg.types) problems.push('main/types entry present; the browser half must ship through exports."./client" + dsh.client, not a main/types entry');
  if (problems.length === 0) ok('package.json fields (npm + DSH bundle, declared schema dependency, no main/types entry; exports + dsh.client allowed)');
  else bad('package.json fields', problems.join('; '));

  // No DSH version gate: docs claim the bundle declares no DSH version dependency.
  const gateFields = [];
  if (pkg.engines && pkg.engines.dsh) gateFields.push('engines.dsh');
  if (pkg.peerDependencies && Object.keys(pkg.peerDependencies).length > 0) gateFields.push('peerDependencies');
  if (gateFields.length === 0) ok('no DSH version gate declared (no engines.dsh / DSH peerDependencies)');
  else bad('no DSH version gate declared', gateFields.join(', '));

  const libDir = join(ROOT, 'lib');
  if (existsSync(libDir) && readdirSync(libDir).length > 0) bad('no lib/ build output in repository');
  else ok('no lib/ build output in repository');
}

// Browser half + avatars: the client plugin must ship, parse, and carry six avatars.
{
  const AVATAR_KEYS = ['lead', 'hanlin', 'works', 'dali', 'yushi', 'neutral'];
  const clientJsPath = join(ROOT, 'client.js');
  const avatarsJsPath = join(ROOT, 'src', 'avatars.js');

  const missingHalf = ['index.js', 'client.js'].filter((file) => !existsSync(join(ROOT, file)));
  if (missingHalf.length > 0) bad('browser half files exist', `missing ${missingHalf.join(', ')}`);
  else {
    const syntaxErrors = ['index.js', 'client.js'].map((file) => {
      const result = spawnSync(process.execPath, ['--check', join(ROOT, file)], { encoding: 'utf8', timeout: 30000, windowsHide: true });
      if (result.status === 0) return null;
      return `${file}: ${String(result.stderr || result.stdout || '').trim().split('\n')[0]}`;
    }).filter(Boolean);
    if (syntaxErrors.length > 0) bad('index.js/client.js pass node --check', syntaxErrors.join(' | '));
    else ok('index.js/client.js present and pass node --check');
  }

  if (existsSync(clientJsPath) && existsSync(avatarsJsPath)) {
    const clientSrc = readFileSync(clientJsPath, 'utf8');
    const avatarsSrc = readFileSync(avatarsJsPath, 'utf8');
    const dataUrlCount = (clientSrc.match(/data:image\/png;base64/g) ?? []).length;
    const clientKeys = AVATAR_KEYS.filter((key) => new RegExp(`\\b${key}:\\s*'data:image/png;base64`, 'u').test(clientSrc));
    const moduleKeys = AVATAR_KEYS.filter((key) => new RegExp(`export const ${key} = 'data:image/png;base64`, 'u').test(avatarsSrc));
    if (dataUrlCount !== AVATAR_KEYS.length) bad('client.js avatar data URLs', `found ${dataUrlCount}, expected ${AVATAR_KEYS.length}`);
    else if (clientKeys.length !== moduleKeys.length) bad('avatar key parity (client.js vs src/avatars.js)', `client.js=${clientKeys.length}, src/avatars.js=${moduleKeys.length}`);
    else ok(`client.js carries ${dataUrlCount} avatar data URLs; key count matches src/avatars.js (${moduleKeys.length})`);
  } else bad('client.js and src/avatars.js present for the avatar check', 'one of the two files is missing');

  const pngSize = (path) => {
    const buffer = readFileSync(path);
    if (buffer.length < 24 || buffer.readUInt32BE(0) !== 0x89504e47) return null;
    return [buffer.readUInt32BE(16), buffer.readUInt32BE(20)];
  };
  const resizedProblems = [];
  const sourceProblems = [];
  for (const key of AVATAR_KEYS) {
    const resizedPath = join(ROOT, 'src', 'avatars', `${key}.png`);
    const sourcePath = join(ROOT, 'docs', 'images', 'avatars', `${key}.png`);
    const dimension = existsSync(resizedPath) ? pngSize(resizedPath) : null;
    if (!dimension) resizedProblems.push(`${key}.png missing or not a PNG`);
    else if (dimension[0] !== 128 || dimension[1] !== 128) resizedProblems.push(`${key}.png is ${dimension[0]}x${dimension[1]}`);
    if (!existsSync(sourcePath) || readFileSync(sourcePath).length === 0) sourceProblems.push(`${key}.png missing or empty`);
  }
  if (resizedProblems.length === 0) ok('src/avatars/ has six 128x128 PNGs');
  else bad('src/avatars/ six 128x128 PNGs', resizedProblems.join('; '));
  if (sourceProblems.length === 0) ok('docs/images/avatars/ has six source PNGs');
  else bad('docs/images/avatars/ six source PNGs', sourceProblems.join('; '));
}

// ---------- member settings + runtime prompt injection (0.3.0, additive) ----------
{
  const indexSrc = existsSync(join(ROOT, 'index.js')) ? readFileSync(join(ROOT, 'index.js'), 'utf8') : '';
  const clientSrc = existsSync(join(ROOT, 'client.js')) ? readFileSync(join(ROOT, 'client.js'), 'utf8') : '';
  const problems = [];
  if (!/export\s*\{[^}]*\bConfig\b/.test(indexSrc)) problems.push('index.js does not export Config');
  if (!/systemPrompt\.section\s*\(/.test(indexSrc)) problems.push('index.js does not register a systemPrompt section');
  if (!/GET x/.test(indexSrc) && !/tryMembership/.test(indexSrc)) problems.push('index.js does not use tryMembership for team membership');
  if (!/interpolate:\s*false/.test(indexSrc)) problems.push('index.js member section does not disable interpolation');
  if (!/cabinet:member/.test(indexSrc)) problems.push('index.js is missing the cabinet:member section name');
  // Whitelist pinned to the one legitimate sink line (experience distill JSONL):
  // a line carrying the home env var must BE the return of experienceFilePath(),
  // anchored with no comment prefix. Any other read (import/require/join/comment
  // replica) turns this red.
  const distillSinkLine = /^\treturn path\.join\(process\.env\.DSH_HOME \|\| path\.join\(os\.homedir\(\), '\.dsh'\), 'logs', 'cabinet-experience\.jsonl'\);$/;
  // Second whitelist entry: the runtime guard's pinned audit sink line. A line
  // carrying the home env var must BE one of the two sink definitions
  // (anchored, tab-indented) — re-creating that text in a comment or any other
  // read turns this red. Enforced by test-guard too.
  const auditSinkLine = /^\tconst auditFile = \(\) => path\.join\(process\.env\.DSH_HOME \|\| path\.join\(os\.homedir\(\), '\.dsh'\), 'logs', 'cabinet-audit\.jsonl'\);$/;
  const dshHomeLines = indexSrc.split(/\r?\n/).filter((line) => line.includes('DSH_HOME'));
  const misplacedDshHome = dshHomeLines.filter((line) => !distillSinkLine.test(line) && !auditSinkLine.test(line));
  if (misplacedDshHome.length > 0) problems.push('index.js uses DSH_HOME outside the pinned cabinet-experience/cabinet-audit sink lines');
  if (problems.length === 0) ok('index.js: Config + cabinet:member section (per-assembly text, no interpolation, tryMembership, DSH_HOME only on the cabinet-experience/cabinet-audit sink lines)');
  else bad('index.js member injection', problems.join('; '));

  const injectUi = Array.isArray(pkg?.dsh?.client?.inject) && pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-settings');
  if (injectUi) ok('package.json dsh.client.inject includes @deepseek-ai/dsh-client-ui-settings');
  else bad('package.json dsh.client.inject', 'missing @deepseek-ai/dsh-client-ui-settings');

  if (pkg.dependencies?.['@deepseek-ai/schemastery'] && pkg.devDependencies?.['@deepseek-ai/dsh-plugin-market-index']) ok('schema runtime dependency and official market test dependency declared');
  else bad('dependencies', 'schema or market parser missing');

  // G1: the Lead's factory prompt is product copy and must exist byte-identically
  // in both halves; scripts/verify.mjs owns the cross-file equality check.
  const extract = (source) => {
    const match = source.match(/const DEFAULT_LEAD_PROMPT = `([\s\S]*?)`;/);
    return match === null ? null : match[1];
  };
  const hostDefault = extract(indexSrc);
  const browserDefault = extract(clientSrc);
  if (hostDefault === null) bad('Lead default prompt in index.js', 'DEFAULT_LEAD_PROMPT not found');
  else if (browserDefault === null) bad('Lead default prompt in client.js', 'DEFAULT_LEAD_PROMPT not found');
  else if (hostDefault !== browserDefault) bad('Lead default prompt parity (index.js vs client.js)', `host ${hostDefault.length} chars, browser ${browserDefault.length} chars`);
  else {
    const missing = ['【御下术·仅首辅适用】', '立威', '画饼', '施压', '打压', '拉踩', '情绪收放', '牵制互查', '责任到人', '反制糊弄', '收束', '红线', '绝不对陛下（用户）使用'];
    const absent = missing.filter((needle) => !hostDefault.includes(needle));
    if (absent.length > 0) bad('Lead default prompt copy', `missing: ${absent.join(', ')}`);
    else if (hostDefault.length > 2000) bad('Lead default prompt length', `${hostDefault.length} chars (max 2000)`);
    else ok(`Lead default prompt: identical in both halves, ${hostDefault.length} chars, carries 御下术 copy and red lines`);
  }

  // The Lead default must not be smuggled into the static persona in the patch.
  const patchForLead = existsSync(PATCH_PATH) ? readFileSync(PATCH_PATH, 'utf8') : '';
  if (patchForLead.includes('御下术')) bad('persona static prefix', 'contains 御下术; the Lead policy must only be injected at runtime');
  else ok('persona static prefix carries no 御下术 (runtime injection only)');

  // The four non-Lead members need their own factory duty prompt, byte-identical
  // in both halves, so a customized prompt never has to re-explain the job.
  const extractMembers = (source) => {
    const match = source.match(/const DEFAULT_MEMBER_PROMPTS = \{([\s\S]*?)\n\t*\};/);
    if (match === null) return null;
    const entries = {};
    // Each entry is one `key: 'text',` line; the closing quote may carry the
    // trailing comma (the last entry omits it).
    for (const line of match[1].split('\n')) {
      const item = line.match(/^\s+(\w+): '([\s\S]*?)',?\s*$/);
      if (item !== null) entries[item[1]] = item[2];
    }
    return entries;
  };
  const labelsMatch = indexSrc.match(/const MEMBER_LABELS = \{([\s\S]*?)\n\t\};/);
  const officeOf = (key) => {
    if (labelsMatch === null) return '';
    const item = labelsMatch[1].match(new RegExp(`${key}: '([^']+)'`));
    return item === null ? '' : item[1];
  };
  const hostMembers = extractMembers(indexSrc);
  const browserMembers = extractMembers(clientSrc);
  const dutyKeys = ['hanlin', 'works', 'dali', 'yushi', 'tongzheng'];
  if (hostMembers === null) bad('member duty prompts in index.js', 'DEFAULT_MEMBER_PROMPTS not found');
  else if (browserMembers === null) bad('member duty prompts in client.js', 'DEFAULT_MEMBER_PROMPTS not found');
  else if (JSON.stringify(hostMembers) !== JSON.stringify(browserMembers)) {
    bad('member duty prompt parity', `host keys ${Object.keys(hostMembers).join(',')} vs browser keys ${Object.keys(browserMembers).join(',')}`);
  } else {
    const problems = [];
    for (const key of dutyKeys) {
      const text = hostMembers[key];
      if (typeof text !== 'string' || text === '') problems.push(`${key} missing`);
      else if ([...text].length > 400) problems.push(`${key} ${[...text].length} chars (max 400)`);
      else if (officeOf(key) !== '' && !text.includes(officeOf(key))) problems.push(`${key} does not name its office (${officeOf(key)})`);
    }
    const extra = Object.keys(hostMembers).filter((key) => !dutyKeys.includes(key));
    if (extra.length > 0) problems.push(`unexpected keys ${extra.join(',')}`);
    if (problems.length > 0) bad('member duty prompts', problems.join('; '));
    else ok('member duty prompts: identical in both halves, one per non-Lead member, each names its office');
    const gateProblems = [];
    if (typeof hostMembers.dali !== 'string' || !hostMembers.dali.includes('评审内核')) gateProblems.push('dali must follow the review kernel');
    if (typeof hostMembers.dali !== 'string' || !hostMembers.dali.includes('path:line')) gateProblems.push('dali must cite path:line');
    if (typeof hostMembers.dali !== 'string' || !hostMembers.dali.includes('P0')) gateProblems.push('dali must default to P0');
    if (typeof hostMembers.yushi !== 'string' || !hostMembers.yushi.includes('可提')) gateProblems.push('yushi must demand a 可提 verdict');
    if (gateProblems.length > 0) bad('review gate in duty prompts', gateProblems.join('; '));
  }

  // The association office is a Ming title (通政使), and the removed instruction
  // sentence must not survive anywhere in the shipped text.
  const retiredNeedles = ['不要 spawn', 'lianxiang', '联想阁臣', 'rsrs related'];
  // Shipped product text only: the tests assert against these words as
  // negatives, so the scan must not read the test files themselves.
  const scanFiles = ['index.js', 'client.js', 'cordis.patch.yml', 'CHANGELOG.md', 'README.md', 'README.zh.md'];
  const retiredHits = [];
  for (const relative of scanFiles) {
    const full = join(ROOT, relative);
    if (!existsSync(full)) continue;
    const text = readFileSync(full, 'utf8');
    for (const needle of retiredNeedles) if (text.includes(needle)) retiredHits.push(`${relative}: ${needle}`);
  }
  if (retiredHits.length === 0) ok('no retired association text (通政使 only, no off sentence)');
  else bad('retired association text', retiredHits.join('; '));

  // P0 guard: the settings page decodes its value by rehydrating the WIRE copy of
  // this schema (`settings.describe` carries `schema.toJSON()`; the shell rebuilds
  // it with `new Function("return " + cb)()` for every transform callback, in a
  // scope with no access to this module). A callback closing over a module binding
  // (the old `isAllowedAvatar`) threw `isAllowedAvatar is not defined`, the shell
  // caught it and returned `undefined`, and every member showed as unset after a
  // refresh. Assert the round trip end to end.
  try {
    const { Config } = await import(pathToFileURL(join(ROOT, 'index.js')).href);
    if (Config === undefined) {
      bad('settings wire round trip', 'Config is undefined (schemastery not resolvable)');
    } else {
      const wire = JSON.parse(JSON.stringify(Config));
      const rehydrated = new (await import('@deepseek-ai/schemastery')).default(JSON.parse(JSON.stringify(wire)));
      const samples = [
        ['saved values', { members: [{ key: 'hanlin', name: 'VISIBLE_WRITE_OK', prompt: '', mode: '' }], avatarLead: 'data:image/png;base64,AAA' }],
        ['empty object', {}],
        ['corrupt members', { members: 'oops-not-an-array' }],
        ['wrong avatar type', { avatarLead: 12345 }],
        ['non-whitelisted image', { avatarLead: 'data:image/svg+xml;base64,X' }],
      ];
      const failed = [];
      for (const [label, value] of samples) {
        try { rehydrated(value); } catch (error) { failed.push(`${label}: ${error.message}`); }
      }
      // The gate must also PASS with the saved values (decode() returns view.value
      // only when validate() does not throw).
      if (failed.length > 0) bad('settings wire round trip', failed.join('; '));
      else ok('settings wire round trip: schema.toJSON() -> rehydrate -> validate survives all samples (no module-closure refs)');
    }
  } catch (error) {
    bad('settings wire round trip', error?.message ?? String(error));
  }
}

if (existsSync(PATCH_PATH)) ok('cordis.patch.yml exists');
else bad('cordis.patch.yml exists');

let patchText = '';
if (existsSync(PATCH_PATH)) {
  patchText = readFileSync(PATCH_PATH, 'utf8');

  const required = [
    ['top-level insert list', /^- insert:\s*$/m],
    ['preset declaration id', /^    - id: preset-cabinet\s*$/m],
    ['preset plugin package', /^      name: '@deepseek-ai\/dsh-agent-preset'\s*$/m],
    ['config id cabinet', /^        id: cabinet\s*$/m],
    ['config display name', /^        name: 内阁模式\s*$/m],
    ['config description', /^        description: \S+/m],
    ['config order 5', /^        order: 5\s*$/m],
    ['preset plugins list', /^        plugins:\s*$/m],
    ['persona plugin row', /^          - id: persona\s*$/m],
    ['persona package', /^            name: '@deepseek-ai\/dsh-persona'\s*$/m],
    ['persona prefix block', /^              prefix: \|-\s*$/m],
  ];
  const missing = required.filter(([, pattern]) => !pattern.test(patchText)).map(([label]) => label);
  if (missing.length === 0) ok('preset declaration fields');
  else bad('preset declaration fields', `missing: ${missing.join(', ')}`);

  const pluginIds = [];
  for (const line of patchText.split(/\r?\n/)) {
    const match = line.match(/^          - id: (\S+)\s*$/);
    if (match) pluginIds.push(match[1]);
  }
  if (pluginIds.join('|') === EXPECTED_PLUGINS.join('|')) {
    ok(`22-row plugin list order matches the DSH ${TESTS_ON} reference Standard Mode`);
  } else {
    bad('22-row plugin list order', `actual: ${pluginIds.join(',')}`);
  }

  // Real-host evidence (maintainer 2026-12-04): the committed evidence file must
  // exist with both dispatch-path sections non-empty — CI has no /tmp files, so
  // the guard checks the in-repo excerpt instead (sanitized, host 3097).
  const evidenceFile = join(ROOT, 'docs', 'evidence', 'cabinet-card-paths.md');
  const evidenceProblems = [];
  if (!existsSync(evidenceFile)) {
    evidenceProblems.push('docs/evidence/cabinet-card-paths.md missing');
  } else {
    const text = readFileSync(evidenceFile, 'utf8');
    const sections = [
      ['path-1 new member card+onboarding', /^## 路径①[^\n]*\n([\s\S]*?)(?=^## |^# |$(?![\s\S]))/m],
      ['path-2 missing-card report then topped-up card', /^## 路径②[^\n]*\n([\s\S]*?)(?=^## |^# |$(?![\s\S]))/m],
    ];
    for (const [label, re] of sections) {
      const m = text.match(re);
      if (!m) evidenceProblems.push(`${label}: section marker missing`);
      else if (m[1].trim().length < 80) evidenceProblems.push(`${label}: section empty`);
    }
    if (!text.includes('编制卡') || !text.includes('入职包')) evidenceProblems.push('path-1 keywords 编制卡/入职包 missing');
    if (!text.includes('缺卡七项') || !text.includes('补齐后我立即执行')) evidenceProblems.push('path-2 missing-card/top-up quotes missing');
  }
  // P1 packaging: the evidence file must also ship in the npm tarball, or a
  // consumer running verify from an installed package fails the check above.
  try {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    const filesField = Array.isArray(pkg.files) ? pkg.files : [];
    const ships = filesField.some((entry) => entry === 'docs/evidence' || entry === 'docs/evidence/' || entry.startsWith('docs/evidence/'));
    if (!ships) evidenceProblems.push('package.json files lacks docs/evidence — tarball would not ship the evidence file');
  } catch (error) {
    evidenceProblems.push(`package.json unreadable for files check: ${error.message}`);
  }
  if (evidenceProblems.length === 0) ok('real-host evidence: committed file has both dispatch paths (card+onboarding / missing-card report)');
  else bad('real-host evidence', evidenceProblems.join('; '));

  const personaChecks = [
    ['Lead identity phrase', 'You are the Team Lead named "lead".'],
    ['teammate identity phrase', 'You are teammate "<name>".'],
    ['teammate lead phrase', 'Your Team Lead is named "lead".'],
    ['root identity phrase (0.3)', 'You are the root agent. Your name is "lead".'],
    ['subagent identity phrase (0.3)', 'You are a subagent delegated by agent "<parent>".'],
    ['forbids claiming Lead', '不得自称「首辅」'],
    ['Lead duties: investigate', '审题'],
    ['Lead duties: split work', '拟旨拆解'],
    ['Lead duties: assign', '分派'],
    ['Lead duties: adjudicate', '裁断'],
    ['Lead duties: summarize', '汇总'],
    ['Lead duties: close loop', '闭环'],
    ['research-only default', '默认只调研不改码'],
    ['no fabricated sources', '不编造数据来源'],
    ['dispatch budget is prompt-only', '分派预算约定（提示词约束，非运行时计数器）'],
    ['single-file budget', '≤30 次工具调用'],
    ['integration budget', '≤100 次'],
    ['retry budget', '同一失败重试 ≤2 次'],
    ['budget exhaustion disclosure', '到限未完成就交「失败 / 未验证」'],
    ['code gate', '代码交付门禁（强制）'],
    ['semantic checklist', '《语义评审清单》'],
    ['review kernel', '评审内核'],
    ['P0 severity', 'P0'],
    ['toolchain applicability', '没有该工具链'],
    ['no fake pass', '不得以不适用冒充通过'],
    ['no reply refusal', '不要因阻塞而拒绝回复'],
    ['reviewer must not be author', '非作者'],
    ['no independent reviewer fallback', '找不到独立评审'],
    ['staff card sentence', '缺项不许 spawn'],
    ['default deny policy', '默认拒绝'],
    ['permission red lines', '权限红线'],
    ['onboarding pack', '入职包'],
    ['five-part task card', '五段任务卡'],
    ['task card completeness', '缺段不许派活'],
    ['task card field reference', '字段见职责二'],
    ['red line refusal semantics', '不得以拒绝为由中止整个任务'],
    ['onboarding no memory dump', '禁止把整份记忆塞进去'],
  ];
  const personaMissing = personaChecks.filter(([, needle]) => !patchText.includes(needle)).map(([label]) => label);
  if (personaMissing.length === 0) ok('dual-identity persona keywords');
  else bad('dual-identity persona keywords', personaMissing.join(', '));

  const replicated = [];
  if ((patchText.match(/不得以不适用冒充通过/g) || []).length < 2) replicated.push('mechanical-gate sentence must appear in both duty-7 and order-7');
  if ((patchText.match(/若实在找不到独立评审人/g) || []).length < 2) replicated.push('reviewer-absence closure must appear in both duty-7 and order-7');
  if (replicated.length > 0) bad('review gate replicated in both places', replicated.join('; '));

  // Missing-card guard: the lead must top up an existing member's card before
  // dispatch, and the member must report the gap instead of inferring scope.
  // Both sentences are guarded verbatim — deleting either one turns this red.
  const missingCardSentences = [
    '须先补齐七项（名称、衙门、汇报对象、可读范围、可写范围、工具调用预算、可调用工具）并在任务书首行传达；阁臣收到无卡任务应回报「缺卡，请首辅补齐」，不得自行推定范围',
    '本会话没有编制卡时先回报「缺卡，请首辅补齐」再开工，不得自行推定范围',
  ];
  const missingCardMissing = missingCardSentences.filter((needle) => !patchText.includes(needle));
  if (missingCardMissing.length === 0) ok('missing-card path: lead tops up card + member reports gap, never infers scope');
  else bad('missing-card path sentence', `missing ${missingCardMissing.length} of ${missingCardSentences.length} verbatim sentence(s) — a deleted sentence must fail`);

  // Slice-gain dispatch rule: the lead computes the slice gain
  // before dispatching; only *parallel*-dispatches when the slices are
  // write-exclusive, each slice >= 2 steps, and there are >= 2 distinct
  // recipients; a task with only 1 slice, 1 recipient or a serial chain is not
  // split (whole task to one member; ≤2-step micro jobs may be handled by the
  // lead per rule 3); <=2-step micro jobs may be executed directly without
  // re-confirming for dispatch only. It also guards the granularity sentences
  // forbidding single-operation tasks / a subagent per operation.
  // Three added needles (11 -> 14): the 门禁分工 split of gate work
  // (author runs everything / re-check only spot-checks / final check one
  // full run) is appended as the last sentence of mechanical gate ①, and the
  // 门禁分工 sentence appears TWICE in cordis.patch.yml — once in 职责七
  // (persona, order-7 ①, followed by 「②独立语义评审：」) and once in 首辅令制
  // 第 7 条 (followed by 「②独立语义评审——」). Each copy gets its own needle
  // ending in that punctuation anchor, so deleting either copy alone fails
  // (the old single shared needle did not: it matched whichever copy
  // survived). Also guarded, the whole 轮次效率四法 clause (order-11: write
  // the task card once, reuse the same subagent, batch non-blocking
  // suggestions, lead does <=2-step jobs — no new delegation round; any
  // delivery touching code or release config still goes through order-7
  // checks and non-author independent review).
  // COVERAGE, stated honestly: this is a VERBATIM substring guard over the
  // sentences listed below — it does NOT verify whole-paragraph semantics, and
  // it does NOT assert the four routing scenarios (two-step micro job / one-member
  // larger task / must-be-serial task / parallel write-exclusive tasks); those four
  // are rule-text reasoning only, with no automated assertion here.
  // The key sentences below are guarded verbatim; add new ones here.
  const sliceGainSentences = [
    '派活前先算切片收益：收益＝各片并行省下的墙钟 −（每路冷启动约34s＋首请求约22k tokens＋任务书编制＋回报汇总）。',
    '能切成≥2个写入互斥且每片≥2步的片才并行派，且同一条 assistant message 一次性全发；',
    '同一文件禁止两路并行写',
    '此例外不替代宿主权限，也不替代原本需要的用户确认',
    '≤2 步的小活首辅可直接执行，无需为了分派再确认',
    '拆解最小单位是可独立交付的完整任务片（≥2 步、写入范围互斥）',
    '禁止把单个操作、单条命令或同一文件里的连续小步切成单独任务，禁止为单个操作单独创建子智能体',
    '并行片（≥2 片）须分给≥2 名不同阁臣（不同会话）各领一片，同一接收者不得领多片',
    '拆完只有 1 片、只有 1 名接收者或只能串行的，不拆：整件事一次交一名对应阁臣；≤2 步小活按第 3 条可由首辅亲办，>2 步确需首辅亲办须按第 3 条先获用户同意',
    '或每片盖不过固定开销的，同样不拆：整件事一次交一名对应阁臣；>2 步确需首辅亲办仍须按第 3 条先获用户同意',
    '任务少首辅亲办，任务多才切片：切片以二分为默认起点，不分衙门——执行（工部）、调研（翰林院编修）、评审（大理寺卿／左都御史）都先对半分（调研按主题分半、评审按对象分半、执行按写入范围分半），由首辅汇总整理；任务够多可自然三分、四分，写入范围仍须互斥，有依赖的环节仍串行',
    '不得以不适用冒充通过；门禁分工：作者全量自跑并贴全证据；复评只抽查（删句负例至少 2 组、核对作者证据，不重跑全量单测与装机）；终核跑一次全量——每轮省约 15 分钟。②独立语义评审：',
    '不得以不适用冒充通过；门禁分工：作者全量自跑并贴全证据；复评只抽查（删句负例至少 2 组、核对作者证据，不重跑全量单测与装机）；终核跑一次全量——每轮省约 15 分钟。②独立语义评审——',
    '轮次效率四法：①任务书一次写全——开工前把已知要求（外部复审意见、仓库惯例、PR 元数据、门禁清单）全部灌入任务书，砍返工轮；②复用子代理——同衙多轮续用同一子代理（send_message 续聊），不重复 spawn，省冷启动约 34s＋首请求约 22k tokens；③建议攒批——非阻断建议（P2/P3 类）攒一轮一起修，不一轮一推一评；④小活亲办——≤2 步的句号、注释、元数据类按第 3 条首辅亲办，不另起委派轮；涉及代码或发布配置的交付仍按第 7 条走必要检查和非作者独立评审。',
  ];
  // Fixed-count guard: the ok/bad messages below both read this constant, so
  // the expected count exists in exactly one place. Deleting any needle from the
  // array used to leave the substring guard green (the guard only checks that
  // the *remaining* needles are present); this assertion turns that silent
  // downgrade into a hard failure.
  const EXPECTED_SLICE_GAIN_COUNT = 14;
  if (sliceGainSentences.length !== EXPECTED_SLICE_GAIN_COUNT) {
    bad('slice-gain needle count', `expected ${EXPECTED_SLICE_GAIN_COUNT} needles, actual ${sliceGainSentences.length} — a needle was added or removed; the guard must not silently drift`);
  }
  const sliceGainMissing = sliceGainSentences.filter((needle) => !patchText.includes(needle));
  if (sliceGainMissing.length === 0) ok(`slice-gain dispatch rules (verbatim substring guard, ${EXPECTED_SLICE_GAIN_COUNT} needles (actual ${sliceGainSentences.length}): gain formula, parallel-only dispatch condition, write-mutual-exclusion, <=2-step direct-execution boundary, slice granularity / >=2 distinct recipients, one-slice/serial routing, bisection-default split, gate-work division 门禁分工 asserted twice — one needle per copy, anchored 「②独立语义评审：」 in 职责七 and 「②独立语义评审——」 in 首辅令制第 7 条, so deleting either copy alone fails — and round-efficiency four methods 轮次效率四法) — NOT a semantic check of the whole passage and NOT an assertion of the four routing scenarios`);
  else bad('slice-gain dispatch rule sentence', `missing ${sliceGainMissing.length} of ${sliceGainSentences.length} verbatim sentence(s) — a deleted sentence must fail (substring guard only: no whole-paragraph semantics, no four-scenario assertions; expected ${sliceGainSentences.length} sentences)`);

  if (patchText.includes('{{')) bad('persona uses no {{...}} template variables');
  else ok('persona uses no {{...}} template variables');

  // CI must actually run the distill tests. The gh token has no `workflow`
  // scope, so ci.yml cannot be pushed from here (403) and the CI-side step can
  // only be requested: package.json test chaining test-distill is the hard
  // assertion; a ci.yml that lists test-* steps without test-distill is a
  // warning (maintainer adds `node scripts/test-distill.mjs` beside them).
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const testScript = String(pkg?.scripts?.test ?? '');
  if (!/test-distill/.test(testScript)) {
    bad('package.json test chains test-distill', `scripts.test = ${JSON.stringify(testScript)} — deleting test-distill from npm test must fail here`);
  } else {
    ok('package.json test chains test-distill');
  }
  const ciPath = join(ROOT, '.github', 'workflows', 'ci.yml');
  if (existsSync(ciPath)) {
    const ciText = readFileSync(ciPath, 'utf8');
    const listsTestSteps = /node\s+scripts\/test-[a-z0-9-]+\.mjs/.test(ciText);
    if (!listsTestSteps) {
      ok('ci.yml runs no test-* step yet — npm-test chain is sufficient (ask maintainer to add `node scripts/test-distill.mjs`)');
    } else if (/node\s+scripts\/test-distill\.mjs/.test(ciText)) {
      ok('ci.yml references test-distill');
    } else {
      warning('ci.yml lists test-* steps but omits test-distill', 'add `node scripts/test-distill.mjs` beside the other test steps (cannot be changed from this PR: token lacks workflow scope)');
    }
  } else {
    ok('ci.yml absent — npm-test chain is sufficient (ask maintainer to add `node scripts/test-distill.mjs`)');
  }

  const guards = [
    ["tool-bash disabled on win32", "disabled: !!js process.platform === 'win32'"],
    ["tool-pwsh disabled on non-win32", "disabled: !!js process.platform !== 'win32'"],
  ];
  const guardMissing = guards.filter(([, needle]) => !patchText.includes(needle)).map(([label]) => label);
  if (guardMissing.length === 0) ok('cross-platform platform guards (bash/pwsh)');
  else bad('cross-platform platform guards', guardMissing.join(', '));

  const absolute = patchText.match(/[A-Z]:[\\/]|\/home\/|\/Users\/|\/root\/|%USERPROFILE%/i);
  if (absolute) bad('no absolute paths in patch', absolute[0]);
  else ok('no absolute paths in patch');

  const presetCount = countOccurrences(patchText, 'id: preset-cabinet');
  if (presetCount === 1) ok('exactly one preset-cabinet declaration');
  else bad('exactly one preset-cabinet declaration', `found ${presetCount}`);
}

// ---------- fallback scripts ----------
for (const test of ['test-guard.mjs', 'test-member-settings.mjs', 'test-model-routing.mjs', 'test-model-picker.mjs', 'test-install.mjs', 'test-client.mjs', 'test-pr42-safe.mjs', 'test-rail-redesign-regression.mjs', 'test-browser-runner-cleanup.mjs', 'test-groupchat-reducer.mjs', 'test-groupchat-v2-regression.mjs', 'test-groupchat-lifecycle.mjs', 'test-client-inject.mjs', 'test-avatars.mjs', 'test-roster.mjs']) {
  const result = spawnSync(process.execPath, [join(ROOT, 'scripts', test)], {
    encoding: 'utf8', timeout: 30000, windowsHide: true,
  });
  if (result.status === 0) {
    ok(test);
    // 通过的测试也透传显式 SKIP 行（环境绑定类检查），让 CI 日志一眼看到
    // 「跳过」而不是沉默通过；不影响上面的 ok/bad 计数。
    for (const line of String(result.stdout || '').split('\n')) {
      if (line.startsWith('SKIP')) console.log('  ' + line);
    }
  } else bad(test, result.stderr || result.stdout || String(result.error));
}
const scripts = ['install.mjs', 'uninstall.mjs', 'verify.mjs'];
const scriptProblems = [];
for (const script of scripts) {
  if (!existsSync(join(ROOT, 'scripts', script))) scriptProblems.push(`${script} missing`);
}
if (scriptProblems.length === 0) {
  const install = readFileSync(join(ROOT, 'scripts', 'install.mjs'), 'utf8');
  const uninstall = readFileSync(join(ROOT, 'scripts', 'uninstall.mjs'), 'utf8');
  if (!install.includes('--apply')) scriptProblems.push('install.mjs lacks --apply');
  if (!install.includes('isEmptyYamlTarget')) scriptProblems.push('install.mjs lacks empty-target handling');
  if (!uninstall.includes('--apply')) scriptProblems.push('uninstall.mjs lacks --apply');
  if (!install.includes('dsh-cabinet-mode: preset-cabinet BEGIN')) scriptProblems.push('install.mjs marker missing');
  if (!uninstall.includes('dsh-cabinet-mode: preset-cabinet BEGIN')) scriptProblems.push('uninstall.mjs marker missing');
  if (!install.includes('slice(0, 15)')) scriptProblems.push('install.mjs backup timestamp is not second-granularity');
  if (!uninstall.includes('slice(0, 15)')) scriptProblems.push('uninstall.mjs backup timestamp is not second-granularity');
}
if (scriptProblems.length === 0) ok('fallback scripts present (node, dry-run default, markers, second-granularity backups)');
else bad('fallback scripts', scriptProblems.join('; '));

// ---------- docs + READMEs + release assets ----------
const docsPath = join(ROOT, 'docs', 'cross-platform.md');
let docsText = '';
if (existsSync(docsPath)) {
  docsText = readFileSync(docsPath, 'utf8');
  if (docsText.includes('未实测') || /not tested/i.test(docsText)) ok('docs/cross-platform.md marks untested platforms');
  else warning('docs/cross-platform.md', 'does not mention "未实测"/not tested');
  const docsProblems = [];
  if (!docsText.includes('<DSH_HOME>')) docsProblems.push('no <DSH_HOME> placeholder');
  if (/[A-Z]:[\\/](Users|sources)/i.test(docsText)) docsProblems.push('contains a local absolute path');
  if (docsProblems.length === 0) ok('docs/cross-platform.md generalizes local paths to <DSH_HOME>/<repo>');
  else bad('docs/cross-platform.md paths', docsProblems.join('; '));
} else {
  warning('docs/cross-platform.md', 'not present');
}

const readmePath = join(ROOT, 'README.md');
const readmeZhPath = join(ROOT, 'README.zh.md');
if (existsSync(readmePath) && existsSync(readmeZhPath)) {
  const readme = readFileSync(readmePath, 'utf8');
  const readmeZh = readFileSync(readmeZhPath, 'utf8');
  const consistency = [];
  if (!readme.includes('DSH-side constraints')) consistency.push('README.md lacks the "DSH-side constraints" section');
  if (!readmeZh.includes('DSH 侧限制与说明')) consistency.push('README.zh.md lacks the "DSH 侧限制与说明" section');
  if (!readme.includes('no hard DSH version gate')) consistency.push('README.md lacks the no-hard-DSH-version-gate statement');
  if (!readmeZh.includes('无 DSH 版本硬限制')) consistency.push('README.zh.md lacks the no-DSH-version-gate statement');
  if (pkg && pkg.version) {
    const url = `releases/download/v${pkg.version}/dsh-cabinet-mode-${pkg.version}.tgz`;
    if (!readme.includes(url)) consistency.push(`README.md release URL is not v${pkg.version}`);
    if (!readmeZh.includes(url)) consistency.push(`README.zh.md release URL is not v${pkg.version}`);
  }
  if (consistency.length === 0) ok('READMEs: constraints sections, no version gate, release URL matches package.version');
  else bad('README consistency', consistency.join('; '));
} else bad('README.md/README.zh.md exist');

if (existsSync(join(ROOT, 'CHANGELOG.md')) && pkg?.version) {
  const changelog = readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8');
  if (changelog.includes(`## [${pkg.version}]`)) ok(`CHANGELOG has a [${pkg.version}] section`);
  else bad('CHANGELOG version section', `missing [${pkg.version}]`);
} else bad('CHANGELOG.md exists');

const workflowPath = join(ROOT, '.github', 'workflows', 'release.yml');
if (existsSync(workflowPath)) {
  const workflow = readFileSync(workflowPath, 'utf8');
  if (workflow.includes('npm pack') && workflow.includes('SHA256SUMS') && workflow.includes('GITHUB_TOKEN')) {
    ok('.github/workflows/release.yml has pack + checksums + token');
  } else bad('.github/workflows/release.yml incomplete');
  if (/dsh[\s._-]*version/i.test(workflow) || workflow.includes('allow-version')) {
    bad('.github/workflows/release.yml has no DSH version gate');
  } else ok('.github/workflows/release.yml has no DSH version gate');
} else bad('.github/workflows/release.yml exists');

// Native coverage runs in browser-regression CI; optionally run real React DOM locally.
{
  const args = process.env.DSH_BROWSER_TEST_ROOT ? ['scripts/test-subagent-browser.mjs'] : ['--check', 'scripts/test-subagent-browser.mjs'];
  const result = spawnSync(process.execPath, args, { cwd: ROOT, env: process.env, encoding: 'utf8', timeout: 30000 });
  if (result.status === 0) ok(process.env.DSH_BROWSER_TEST_ROOT ? 'dynamic subagent React DOM regression' : 'dynamic subagent browser fixture syntax (native coverage in CI)');
  else bad('dynamic subagent regression', String(result.stderr || result.stdout).slice(0, 1000));
}

// ---------- composition check (needs dsh) ----------
const dshVersion = findDsh();
if (!dshVersion) {
  warning('composition check skipped', 'dsh CLI not on PATH; structural checks only');
} else {
  console.log(`  dsh version (informational only, no gate): ${dshVersion}`);
  if (dshVersion.includes(TESTS_ON)) {
    console.log(`  matches the tested reference DSH ${TESTS_ON}`);
  } else {
    warning('dsh version differs from the tested reference', `${TESTS_ON} tested, running ${dshVersion}; informational only, no version gate and no failure`);
  }
  // Install this checkout into an isolated profile: existing profiles can contain
  // older bundles, and dump-config can write to them.
  const testHome = mkdtempSync(join(tmpdir(), 'cabinet-compose-'));
  // Remove only this process's own mkdtemp directory, and only while it still
  // sits under os.tmpdir(); both the success and the failure path clean up.
  const removeTestHome = () => {
    if (testHome.startsWith(join(tmpdir(), 'cabinet-compose-'))) {
      rmSync(testHome, { recursive: true, force: true });
    }
  };
  try {
    console.log('  isolated DSH_HOME: ' + testHome);
    const runDsh = (command) => spawnSync(command, {
      shell: true, cwd: ROOT, env: { ...process.env, DSH_HOME: testHome },
      encoding: 'utf8', timeout: 180000, windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
    });
    let result = runDsh('dsh --profile web --dump-config');
    if (result.status === 0) result = runDsh('dsh plugin --profile web add .');
    if (result.status === 0) result = runDsh('dsh --profile web --dump-config');
    if (result.status !== 0) {
      bad('dump-config composition', `exit=${result.status} ${(result.stderr ?? '').slice(0, 500)}`);
    } else {
      const output = `${result.stdout ?? ''}`;
      const count = countOccurrences(output, '- id: preset-cabinet');
      if (count === 1) ok('dump-config composition inserts preset-cabinet exactly once');
      else bad('dump-config composition', `preset-cabinet entries: ${count}`);
      if (countOccurrences(output, '- id: cabinet-ui') === 1) ok('dump-config loads cabinet-ui exactly once');
      else bad('dump-config cabinet-ui declaration');
      const shipped = ['preset-standard', 'preset-ptc', 'preset-minimal', 'preset-cordis'];
      const missingShipped = shipped.filter((id) => countOccurrences(output, `- id: ${id}`) !== 1);
      if (missingShipped.length === 0) ok('dump-config keeps the four shipped presets');
      else bad('dump-config shipped presets', missingShipped.join(', '));
      if (output.includes('分派预算约定（提示词约束，非运行时计数器）') && output.includes('≤30 次工具调用') && output.includes('≤100 次') && /同一失败重试\s+≤2\s+次/.test(output)) ok('dump-config contains the new prompt-only dispatch budgets');
      else bad('dump-config dispatch budgets');
      if (output.includes('内阁模式')) ok('dump-config contains the Cabinet Mode display name');
      else bad('dump-config contains 内阁模式');
    }
  } finally {
    removeTestHome();
  }
}

console.log('');
console.log('='.repeat(60));
console.log(`Result: PASS=${pass} FAIL=${fail} WARN=${warn}`);
if (fail > 0) {
  console.log('Verification failed:');
  for (const item of failures) console.log(`  - ${item}`);
  process.exit(1);
}
console.log('Verification passed.');
process.exit(0);
