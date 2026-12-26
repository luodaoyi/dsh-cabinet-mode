# Changelog

All notable changes to this project are documented in this file.

## [Unreleased]

### Changed
- Rework the cabinet settings page from five tabs into a single member list plus one modal per member (Esc, backdrop, close and cancel all route through one `closeEditor()` that discards the in-progress draft first), and extend the member contract to 20 rows with custom keys, per-member `reasoningEffort` and per-custom-member avatars. The model catalog now reads `remote.models.catalog()` (DSH 0.3.0-rc.2) and falls back to `remote.session.modelCatalog()` on older hosts.

### Fixed
- Resolve built-in members by their runtime name on DSH 0.3: `subagentCatalog` entries carry only the runtime slug (`gongbu-shangshu`, `hanlin-bianxiu`, `dalisi-qing-2`) and never the configured key, so `memberFor` now falls back to `bureauOfName(member.name) === key` for a built-in key, picking the session with the newest `createdAt` when one member owns several (`…`, `-2`, `-3`). The roster keeps `createdAt` through from the catalog view; legacy `agentTeam.members` and the synthetic `lead` entry are untouched. Before this, the modal printed 当前模型：未设置 and 上下文窗口：未知 while the host routed the model correctly.
- Invalidate in-flight avatar uploads when a modal cancel restores its snapshot: `cancelModal` bumps the upload epoch and clears the token map first, so a decode that resolves after Cancel can no longer write the discarded image (or its decode error) back into the restored draft.
- Stop a stale modal snapshot from undoing a modal Save: `closeEditor` only passes the snapshot to `cancelModal` while its revision still matches the live editor state; after a save (or any external form write) it falls back to the legacy cancel, which adopts the current form — the saved name stays, the list is not re-dirtied and the revision does not roll back.
- Reject a custom member row with an empty display name in `memberEntries`: the settings editor already treats the name as required, so a hand-edited config row without one no longer bypasses that check.
- Keep unsaved list edits when a member modal is cancelled: `closeEditor` now restores the editor snapshot captured when the modal opened (`editor.cancelModal`) instead of adopting the form snapshot, so the association switch and any other list-level edits survive the cancel while the modal's own field edits are discarded; a modal opened from a clean list still runs the legacy full cancel, dropping a freshly added custom row. The list-level 取消 button keeps its full-adopt semantics.
- Narrow the stale-effort rule to `current` being literally the previous override's own selection: an explicit override without an effort no longer clears a native effort picked after it was installed (prepared rc.2 leg expects `{native,initial,high}`), while a cleared effort still drops the previous override's token.
- Not inherit a removed override's effort: dropping the member model now falls back to `desired` (deployment default or native baseline) when the removed override sat on the baseline route **or** when `current` is literally the removed override's own selection and the deployment default specifies no effort of its own. A default that carries its own effort keeps the CI rule untouched (a deployment default never overwrites a native high, 0.2.1-rc.5) — the two removal shapes are structurally identical there, so the default's own effort field is the discriminator.
- Survive an external settings sync that deletes the member being edited: `promptOf` reads a missing draft row defensively and an effect closes the modal once the row disappears from the draft, so the modal never renders a stub for a deleted member.
- Resolve builtin avatars through `Object.hasOwn`: `key='constructor'` no longer returns the `Object` constructor (truthy) and skip the neutral portrait.
- Stop swallowing projection errors: `projectionWindow` drops its silent `try/catch` and keeps only the function/property guards, so a throwing `projectionOf` surfaces instead of rendering a fake 「未知」.
- Resolve a custom member in the settings page by its configured display name: `memberFor` keeps its original key/name/lead matching and falls back to `memberConfig.names` for a key the 0.3 `subagentCatalog` never carries (the catalog holds the runtime name only), so `selectionOf`/`projectionOf` show the current model and context window on custom rows too.
- Drop a stale per-member effort when the configured `reasoningEffort` is cleared: an explicit override without an effort no longer keeps the previous override's token on an unchanged route — `syncSelection` restores the native baseline effort when the route still matches it, otherwise falls back to the model default, and keeps `current` only when it still equals the native selection or carries no effort. The deployment-default-vs-native-high rule on `fromDefaults` is unchanged.
- Never render `<img src=undefined>` for a fresh custom member row: `memberAvatarOf` falls back to the neutral portrait on both the upload and config paths when neither the draft nor a builtin key has an image.
- Use a custom (or renamed) member's uploaded avatar in the panel and the native roster: `avatarFor` maps the display name back to its config key through `memberConfig.names` before falling back to the neutral portrait.
- Keep the native effort on an unchanged route when the route only fell back to the deployment default (`attachMemberModel` legacy and prepared paths): a default of `low` no longer overwrites a native `high` — only an explicit per-member effort may. This is the CI failure in `scripts/test-model-selection.cjs` on DSH 0.2.1-rc.5.
- Persist a custom member's uploaded avatar: `editor.upload` now writes `entry.avatar` as well as the top-level avatar field, so the image survives Save.
- Always render the effort picker, including when the selected model publishes no efforts: a residual `reasoningEffort` stays visible as an option and can be cleared to follow the model default (Save then omits the field).
- Ignore Esc while no member modal is open (the document listener reads the live key through a ref).

### Tests
- Cover the runtime-name resolution in `scripts/test-client.mjs`: a 0.3 catalog of `gongbu-shangshu`/`gongbu-shangshu-2` resolves `works` to the newest `createdAt` (model `magpie/xiaomi/mimo-v2.6-flash`, window `123K`), the 0.2 legacy key path still resolves, and the synthetic `lead` entry still opens; the block drains `recordedEffects` so the following scenario d starts clean.
- Add the two review-edge cases to `scripts/test-client.mjs` behind a controllable `createImageBitmap` seam: a decode held open across a modal cancel writes nothing back, and a modal Save followed by close keeps the saved name with the revision advanced; `test-custom-members.mjs` goes 120 → 122 with the off-baseline override-removal regression (same-route default without an effort drops the leftover token; the effort-carrying default still keeps the native high).
- Drive HOLD scenario d in `scripts/test-client.mjs`: a list-level edit stays dirty through a modal open/edit/cancel cycle, the modal's display-name edit is discarded (nothing submitted), the list cancel still restores the saved state, a clean-list add is still dropped by cancel, and an external form sync that deletes the open member renders without crashing and closes the modal. `scripts/test-custom-members.mjs` goes 118 → 120 with the on-baseline override-removal regression.
- Add a 0.3 custom-member settings case (display name ≠ config key, `subagentCatalog` runtime name) to `scripts/test-client.mjs`, backed by a `setMemberWriter` seam that binds the shared config form the member editor writes through, and a cleared-effort case to `scripts/test-custom-members.mjs` (116 → 118 cases) that pins the stale-token drop; the illegal-effort expectation there now matches the audit behaviour (an effort-less override drops the previous token instead of keeping it).
- Drive the four modal close entries through the rendered component in `scripts/test-model-picker.mjs`, add a residual-effort clear case, replace the always-true hook-count assertion in `scripts/test-custom-members.mjs` with a registration spy that must reach zero after `off()`, and pin the deployment-default effort fallback in `scripts/test-model-routing.mjs`.
## [0.10.3] - 2026-12-24

### Fixed
- Read the host session plugin-record API from `@deepseek-ai/dsh-session-store` first and keep `@deepseek-ai/dsh-session` as the legacy fallback, so member model overrides still apply on DSH 0.3.0-rc.2. Only a missing requested package is silent; transitive missing dependencies and other import failures warn once. When neither package exposes `Session`/`appendPluginRecord`/`pluginRecordOf`, no ownership projection is registered and overrides stay fail-closed.

### Tests
- Add `scripts/test-model-fallback.mjs` (15 fake loader/registry/logger cases, including the store-success path) and run it in `npm test` and CI.
- Add a DSH 0.3.0-rc.2 leg to the CI model-compatibility matrix that runs the new `scripts/test-model-prepared-rc2.mjs` host-API suite; the 0.2.x `test-model-prepared.mjs` suite stays unchanged.

## [0.10.2] - 2026-12-24

### Changed
- Add the gate-work division sentence 「门禁分工：作者全量自跑并贴全证据；复评只抽查（删句负例至少 2 组、核对作者证据，不重跑全量单测与装机）；终核跑一次全量——每轮省约 15 分钟。」 twice to the lead rules — once at the end of mechanical gate ① in 职责七 (anchored by the following 「②独立语义评审：」) and once in 首辅令制第 7 条 (anchored by 「②独立语义评审——」) — and add order-11 「轮次效率四法」: write the task card once with all known requirements, reuse the same subagent instead of respawning (≈34s cold start plus ≈22k first-request tokens saved), batch non-blocking P2/P3 suggestions into one round, and ④ lead personally handles ≤2-step punctuation/comment/metadata jobs 「不另起委派轮」 while any delivery touching code or release config 「仍按第 7 条走必要检查和非作者独立评审」 still follows order-7 gates and non-author independent review. Extend the `scripts/verify.mjs` slice-gain guard from the 11 needles released in 0.10.1 to 14 verbatim needles: the two per-copy 门禁分工 needles (each anchored on its own punctuation so deleting either copy alone fails) plus the whole 轮次效率四法 clause, guarded under a fixed count assertion `EXPECTED_SLICE_GAIN_COUNT = 14` so a needle addition or removal fails verification instead of silently drifting; deleting any of the 14 needles exits 1.

## [0.10.1] - 2026-12-23

### Changed
- Add the cabinet lead rules 「派活前先算切片收益」 (compute slice gain before dispatching; parallel-dispatch only ≥2 write-exclusive slices of ≥2 steps each that go to ≥2 distinct ministers in different sessions, one slice per recipient) and the 「≤2 步小活」 exception (the lead may execute ≤2-step micro jobs directly, without re-confirming for the sake of dispatching — 「≤2 步的小活首辅可直接执行，无需为了分派再确认」; this exception replaces neither host permissions nor user confirmations that were originally required). Add slice-granularity bounds: never slice a single operation, a single command, or consecutive micro-steps of one file into separate tasks, and never spawn a subagent for a single operation; a task with only one slice, one recipient or a serial chain is not split — hand the whole task to one member, or the lead handles it directly (small job per the ≤2-step rule). Update the matching `scripts/verify.mjs` guard to 11 verbatim needles (slice-gain formula, parallel-dispatch condition, write-mutual-exclusion rule, ≤2-step direct-execution boundary, slice granularity / ≥2 distinct recipients, one-slice/serial routing, bisection-default sentence); deleting any guarded clause fails verification (11/11, `missing x of 11`). Coverage stated honestly: those 11 needles are **verbatim substring checks only**, they do not cover every sentence in the paragraph, and the routing scenarios (two-step micro job / a one-member task / must-be-serial task / parallel write-exclusive tasks) are **rule-text reasoning with no automated assertion**. Slice splitting defaults to bisection as the starting point, across all bureaus (「任务少首辅亲办，任务多才切片：切片以二分为默认起点，不分衙门」): small task counts are handled by the lead personally, otherwise execution (工部), research (翰林院编修) and review (大理寺卿／左都御史) are each halved first (research by topic, review by target, execution by write scope) and the lead consolidates the results; with enough tasks it can naturally grow to three or four lanes — write scopes must stay mutually exclusive and dependent steps stay serial.

## [0.10.0] - 2026-12-15

### Added
- Support DSH 0.3.0 dual-mode membership (`membershipOf` and `verdictTeamCabinet` via `subagents.rootOf`/`namesOf`), `subagentCatalog` roster fallback and bureau-name admission heuristic, and dual-generation 0.2/0.3 identity phrases and `subagent`/`subagent_fork` tool names while keeping 0.2.x priority.
- Replace the timeline pill stream with a collaboration pulse view (delegation, relay, and settlement markers landed in recipient lanes with SVG connectors and task-number track).
- Add staff cards (bureau label, reporting line, task write-scope preview) and a collapsible team overview in the panel.
- Add optional experience distillation (`distill`) to an HTTP endpoint or local JSONL log with per-session partial snapshots and preset ownership verification.
- Add self-contained prompt-level review gate, permission red lines, five-part task cards, and onboarding pack rules.

### Fixed
- Render teammate cards when `agentTeam.members` contains only the lead alongside `subagentCatalog` teammates.
- Keep the timeline search/navigation toolbar and loaded-record count sticky on horizontal scroll, and include pulse collaboration events in the loaded-record count.
- Fix Windows CRLF line splitting in `scripts/verify.mjs` and run `node scripts/test-distill.mjs` explicitly in `.github/workflows/ci.yml`.

## [0.9.3] - 2026-11-17

### Changed
- Keep real lead-to-member hierarchy across visual rows; omit currency estimates without historical billing attribution.
- Keep task activity animation and compact member controls without task-dependency overlay clutter.
- Restore accessible process status and unclipped, narrow-card dispatch editors.
- Make association mode explicit for the association member and preserve per-defect review evidence.

## [0.9.2] - 2026-11-13

### Changed

- Use shared bus connectors for later roster rows while preserving Lead-to-member topology. Validate the trunk against every card row, with an outside routing fallback when no shared gap is clear.
- Omit the redundant unknown activity-count placeholder without inventing activity counts.
- Preserve independent process/task status: no-task is not idle, and stale in-progress bookkeeping does not enable the running animation.
- Continue to omit currency estimates because historical provider/model billing context is unavailable.

### Tests

- Add multi-row connector and independent process/task-state regressions, including the three-plus-two-card layout.

## [0.9.1] - 2026-11-13

### Changed

- Replace the running-card rotating gradient with a bounded Motion Path dot. Only actual agent activity enables it; stale in-progress tasks do not imply an active agent.
- Hide the dot for reduced-motion preferences and unsupported Motion Path engines; restore normal behavior when reduced motion is disabled.
- This maintenance release does not add currency or model-cost estimates.

### Tests

- Restore 11 browser-runner failure-injection regressions covering diagnostic screenshots, original-error preservation, and browser/server cleanup, adapted to the current native-send workflow.
- Add native computed-style checks for normal/reduced/resumed motion and an isolated unsupported-feature-query fallback check. The latter verifies the fallback declaration, not compatibility with every older browser engine.

## [0.9.0] - 2026-11-13

### Added

- Add the standalone Cabinet page with workspace-grouped conversations, readable message bubbles, Markdown, expandable tools, native session navigation, and a resizable persistent roster rail.
- Add native group-chat submission to the Lead or an explicitly selected member.

### Fixed

- Keep tool-result memoization, workspace grouping, message identity, and unavailable-session rows stable across updates; refresh group-chat names immediately after custom member settings change.
- Release session subscriptions and references across navigation, roster changes, failed loads, and unmounts; clear stale content on failures.
- Never automatically resend a member submission to the Lead after uncertain delivery. Retain the draft and show an explicit unknown-delivery warning for lost acknowledgements, including official gateway transport failures.
- Preserve contributor improvements and the existing association-mode behavior; do not reintroduce the reverted association-mode changes.

### Tests

- Add real Chromium lifecycle, workspace/navigation, source-attribution, keyboard, and interrupted-delivery regressions.
- Verify the exact package in an isolated official DSH rc.1 host: authentication, actual Cabinet UI, deterministic team orchestration, normal and accepted-ACK-lost Lead/member sends, real persistence, and native ordinary-session creation.
- The loopback protocol fixture uses fixed responses, not real model reasoning. Ordinary-session creation is distinguished from reuse of an initialized blank and from UI-created Cabinet teams.

## [0.8.0] - 2026-11-11

### Added

- Task rows show the description and write scopes already stored on the team task. A missing description or write scope is shown as unrecorded, not inferred.
- The default Lead prompt tells the Lead that every new team task description states the objective, deliverable, acceptance check, and write scope.
- Add the sixth standing office 通政使 (`tongzheng`, the Ming 通政使司) with the existing neutral portrait; it looks for links to earlier matters, side evidence and adjacent experience after the Lead dispatches it, and never re-ranks or overrides a confirmed hit. Association mode defaults to off and, when off, renders nothing at all.
- The static cabinet persona names the sixth office and keeps one turn, the existing tool-step budget, and recall-then-show memory order.
- The right sidebar gains a 群聊 tab that merges the Lead's and each member's messages in time order with portraits and office names; tool calls collapse into one counted 「N 个工具」 row instead of separate entries; a member whose session cannot be retained degrades to its own 不可用 row instead of disappearing.

### Fixed

- Read user messages from the official event payload and retire live text by the settled reply's turn and step, avoiding missing prompts and duplicate replies.
- Count each tool call once under its preceding assistant message; keep calls without an assistant in a separate collapsed row.
- Keep group-chat polling attached to the current roster, report snapshot/subscription failures, and release session references on tab changes, service loss and unmount.
- Reattach roster layout observers after returning from group chat, keep expanded tool rows tied to their message, and place unavailable members after messages.
- Reset association mode with the corresponding member or all settings, keep it independent of the Lead prompt, and omit missing built-in portraits and duplicate English translation keys.

## [0.7.1] - 2026-11-09

### Fixed

- Count elapsed time for stopped members through the recorded active window end instead of letting an unclosed window grow.
- Keep blocker chips informational by stopping click propagation before task-row navigation.
- Include the lead in the team usage total and label the aggregation clearly.
- Verify that a ready projection load short-circuits on retry and that host-pushed frames update usage without another read.

## [0.7.0] - 2026-11-09

### Added

- Open teammate sessions from member cards, task rows and Owner labels, with native keyboard buttons and single-navigation event propagation.
- Show member token totals, elapsed time and approximate context composition from host projections. Missing data remains unknown; cached snapshots are not guaranteed final usage.

### Fixed

- Keep usage hooks stable when team data arrives or disappears; handle initial idle reads, running/stopped transitions, optional service arrival and timer cleanup.
- Validate isolated real React lifecycle and keyboard navigation without restarting existing DSH or calling models.

## [0.6.4] - 2026-11-09

### Documentation

- Add bilingual update notes and clarify network requirements for local installation, the limited absolute-path checks, and role-dependent prompt size changes.
- Describe task budgets and retry limits as prompt-level guidance, not runtime enforcement. No fixed per-turn character or token savings are promised.
- Runtime behavior is unchanged from 0.6.3.

## [0.6.3] - 2026-11-08

### Changed

- Shorten default Lead/member prompts while preserving authorized writes, evidence, stopped-writer and truthful-reporting requirements.
- Permit risk-based sampling without replacing required gates or independent review. Reused results must match the final exact commit, configuration and environment; changes require affected checks to rerun.
- Keep explicit task budgets and stop conditions. Historical token observations are not reproducible savings evidence; no model-token reduction is claimed.

## [0.6.2] - 2026-11-08

### Fixed

- Disclose local-source fallback to the registry and show installed provenance from the host inventory, or Unknown when absent.
- Scope installed source, fallback notices and operation state to their connection; late replies cannot lock or mutate a replacement connection.
- Retain timeout/no-fallback safeguards and test connection changes during inspection and installation.

## [0.6.1] - 2026-11-08

### Fixed

- Add an optional host-local source for first-time Respire installation; dependencies can still require network access. Local-source updates are explicitly refused by the card.
- Use the current input even when browser storage fails; allow registry fallback only for pre-install inspection failure, never after installation or enablement.
- Exercise actual install calls and storage-denied, existing-install and enable-failure regressions.

## [0.6.0] - 2026-11-08

### Added

- Five member-settings tabs and an optional Respire memory-plugin card using the public pinned package source.
- Lead monitoring guidance that requires confirming stopped writers before reassignment; no runtime watchdog or scheduled wake-up is implied.

### Fixed

- Read official remote result envelopes; use the host update API for installed bundles and confirm installation and enable outcomes separately.
- Bound remote waits, block duplicate uncertain operations, preserve restart notices across card remounts, and ignore stale UI writes after unmount.
- Report unknown installed versions honestly rather than substituting a developer-machine snapshot.

## [0.5.4] - 2026-11-07

### Fixed

- Draw task dependencies from the blocker to the blocked task; keep the endpoint
  dot on the blocked task and animate active edges in that direction.
- Open teammate sessions from task titles and member cards through the optional
  native workspace service. Current, failed and provisioning members stay inert;
  lead-owned and unassigned task titles remain plain text.

### Verification

- Passed the existing client regressions and all 43 package/composition checks
  with the local DSH 0.2.2-rc.1 runtime on Windows.
- Exercised the installed plugin in an isolated DSH web profile with browser-only
  team projection fixtures and real empty sessions: measured edge endpoints and
  animation, then confirmed task-title and member-card clicks selected the target
  session. No model calls or full agent-team task execution were exercised.

## [0.5.3] - 2026-11-07

### Fixed

- Select Cabinet member models through the public rc.1 AgentModel API before
  step preparation, preserving one frozen selection for tools, prompts and requests.
- Observe entry-scoped volatile saves without remounting; use real empty-inbox
  regressions and refuse stale owned routes after mode changes.
- Persist minimal ownership with host-loaded Session plugin records and an
  incremental projection; recover interrupted writes and preserve later native
  choices when clearing, exiting Cabinet or unloading. Standard mode restores
  the original reasoning effort even when its route matches the last override.
- Keep the legacy rc.5 model path; the shipped preset still targets rc.1.
  Existing unmarked overrides require a one-time native selection on migration.
- Update bilingual compatibility guidance, website versions and download links;
  retain 0.5.2 locale/icon exports. Add official-component regressions without
  model calls; these do not claim full browser/team end-to-end coverage.

## [0.5.2] - 2026-11-07

### Fixed

- Export the bundle icon and English/Chinese display metadata so DSH plugin
  management shows the Cabinet title, description, and portrait instead of the
  package name and generic artwork. Include locale files in the published package.

## [0.5.1] - 2026-11-07

### Fixed

- Make the Cabinet preset load again on DSH 0.2.2-rc.1. The preset still listed
  `@deepseek-ai/dsh-tool-subagent-control/list-agents`, a subpath that
  0.2.2-rc.1 no longer exports; the row failed to resolve, the preset registry
  marked the whole preset broken, and the mode picker hid it while the settings
  page showed a load-failure badge.
- Drop that row (`list_agents` now comes from the control entry itself), rename
  `modelSelectionSettings` to `modelSelection: true` plus `modelDiscovery: true`,
  and set `applyPatch: false` on the `tool-fs` row to match the shipped
  Standard Mode.

### Changed

- The tested reference DSH is now 0.2.2-rc.1. Users still on 0.2.1-rc.5 should
  stay on the 0.4.x line: those releases ship `list_agents` through the removed
  subpath, so this release trades that tool away on rc.5.

## [0.5.0] - 2026-11-06

### Added

- Task dependency curves and blocker endpoint dots in the Cabinet panel, using
  existing blockedBy data. Completed blockers are green, pending blockers grey,
  and active blockers blue with flowing dashes; running owners brighten the flow.
- Resize, scrolling, task updates and dependency-chip expansion remeasure geometry.
  Reduced motion disables the flow animation. Card content masks prevent curves
  crossing unrelated text; same-column dependencies use the right gutter.
- Regression coverage for opaque IDs, duplicate dependencies, deleted/missing
  tasks and geometry updates. No host protocol or model-routing changes.

## [0.4.1] - 2026-11-06

### Tests

- Add a client service-injection contract regression, including the exact undeclared
  Remote access found in unmerged PR #16, optional service presence/absence and disposal.
- Runtime behavior is unchanged. The PR #16 boot issue was fixed before 0.4.0
  shipped; this release strengthens tests, not a fix for a released 0.3.1 defect.

## [0.4.0] - 2026-11-05

### Added

- Per-office model settings from the official live model catalog, with explicit
  Save/Cancel, refresh, retained unavailable choices and opaque model IDs.
- Cabinet-only route policy: member override, configured Lead fallback, then
  the DSH deployment default. Clearing actively restores that default.
- Scoped prompt/request snapshots keyed by AgentLoop turn signal, actual role
  checks, live preset gating and native selection ordering/effort compatibility.
- Regression coverage with official Cordis/SystemPrompt/model-selection and
  catalog components, without external model calls. Isolated browser checks
  cover catalog selection, Save, reload, Cancel and clear.

### Fixed

- Declare the optional browser Remote services before access, preventing the
  plugin boot failure in the initial implementation.
- Reject invalid model input before Save instead of silently deleting a choice.
- Keep the published 0.3.0/0.3.1 changelog entries unchanged.

## [0.3.1] - 2026-11-05

### Changed

- Add a new Cabinet dispatch-budget policy: one deliverable/write scope per
  subtask, up to 30 tool calls for simple single-file work or 100 for multi-file
  merge/conflict/integration work, and at most two retries of the same failure.
  Task briefs must specify stop conditions; exhausted budgets require an honest
  failed/unverified report. Existing authorization and evidence rules remain.
- This is prompt-level guidance, not a runtime counter or enforced tool quota.
  It intentionally introduces a policy omitted from 0.3.0 during review, rather
  than restoring content supposedly lost in a merge conflict.
- Keep the existing explicit Save/Cancel settings behavior, canonical runtime
  identities, custom portrait precedence and neutral fallback unchanged.
- Clarify the policy in both READMEs while preserving market-first installation.

## [0.3.0] - 2026-11-05

### Added

- Profile-wide Cabinet member settings for display names, portraits and duty prompts.
- Explicit atomic Save/Cancel with revision checks to prevent stale tabs overwriting settings.
- Cabinet-only runtime prompt sections. Standard and other presets remain unchanged.
- Default Lead policy and four office duty prompts; clear disables a block and restore
  restores its factory default. Runtime identities and task ownership remain unchanged.
- Settings are shared by browsers connected to the same DSH_HOME/profile, not isolated
  by browser account. Native roster names remain runtime identities.

## [0.2.7] - 2026-11-05

### Fixed

- Cover composite and legacy official names including dalisi-pingshi and
  jiancha-yushi, separator variants, full pinyin bureaus and numeric suffixes.
  Preserve exact member/Owner identity and reject unrelated prefix lookalikes.
- Refresh native roster avatars when a row is reused or its text node changes,
  without observing injected attributes or repeatedly rewriting image sources.
- Replace dark initial-letter fallback blocks with a light, unranked portrait
  for unknown members. Add all-alias, panel and native DOM lifecycle regressions
  plus documented canonical spawn names. Existing README screenshots remain.

## [0.2.6] - 2026-11-05

### Changed

- Use the requested senior offices: 工部尚书 (second rank), 大理寺卿
  (third rank), and 左都御史 (second rank). Redraw Works with a golden-pheasant
  badge and Dali with a peacock badge, preserving the approved portrait style.
  The censor retains the appropriate xiezhi badge.
- Align persona, Chinese labels, README galleries and costume notes; preserve
  internal IDs, legacy lower-office aliases and distinct original member names.

## [0.2.5] - 2026-11-05

### Changed

- Use Chinese official titles consistently: 内阁首辅, 翰林院编修, 工部主事,
  大理寺评事 and 监察御史. Keep the existing rank-appropriate portraits,
  English internal keys, original member identities and legacy censor aliases.
- Align the persona and README galleries with these titles; the Lead tag remains
  Chinese in both UI locales. Add title, alias and identity regression checks.

## [0.2.4] - 2026-11-05

### Changed

- Replace all five Cabinet portraits with original Ming-style chibi officials,
  using role-specific crane, duck, egret and xiezhi rank badges. Document the
  chief secretary's additional-rank artistic setting and costume references.
- Preserve role matching and member identity labels; regenerate the 128px PNGs
  and embedded browser/module assets through the existing Pillow pipeline.
- Add byte-parity regression checks for the five PNGs and both embedded modules,
  and include exact illustration prompts and bilingual README galleries.

## [0.2.3] - 2026-11-05

### Documentation

- Include the separately required Enable now / Installed-page toggle after market
  installation; restarting alone does not activate a disabled bundle. Confirmed
  with a real rc.5 market uninstall/reinstall to 0.2.2 in an isolated web profile.

## [0.2.2] - 2026-11-05

### Documentation

- Make the plugin market the preferred installation path for users and AI
  assistants in both READMEs, with tested UI steps, the exact raw index URL,
  verification boundaries and explicit tarball/local-directory fallbacks.

## [0.2.1] - 2026-11-05

### Changed

- Refresh the five member portraits with chibi artwork and recognize role aliases,
  numeric suffixes and common separators (#3).
- Preserve original member identities beside localized role labels, including
  task owners and foreign-owner groups; add identity collision regressions (#4).
- Explain the exact raw JSON market URL and recovery from GitHub webpage URLs
  producing `$.format must be 1`, including on the generated index branch.
- Describe the runtime sidebar and avatars correctly in the market listing.

### Fixed

- Publish icon and index README changes even when marketplace.json is unchanged.
  Preserve registry propagation waiting and protection against version loss.

## [0.2.0] - 2026-11-05

### Added

- **Host half `index.js` + browser half `client.js`.** The package is no longer
  YAML-only. `client.js` registers the right-Sidebar **「内阁」 / Cabinet** tab:
  the Lead → minister dispatch tree (each task hangs under its `ownerName`, with
  `blockedBy` dependencies shown as chips), running members highlighted with a
  pulsing status dot, task colours (pending gray / in progress blue / completed
  green), and a per-member row with avatar, name, status label and current model.
- **Five member avatars** embedded as 128px data URLs (square sources in
  `docs/images/avatars/`, downscaled by `src/build_avatars.py`; originals are
  1MB+ and are never embedded directly): 首辅 bright yellow, 翰林院编修 cyan,
  工部主事 red, 大理寺评事 dark, 都察院御史 crimson.
- **README (zh/en) sections** 「内阁面板与成员形象」/ "Cabinet panel and member
  avatars" and 「生效说明」/ "How it takes effect". The former "no runtime
  JavaScript" / "one preset row" wording now describes `index.js` + `client.js`
  and the two inserted rows.

### Changed

- **`package.json`**: `0.1.6` → `0.2.0`, plus `exports` (`.`, `./client`) and
  `dsh.client` (`platform: web`, `immediately`, `inject`). Both are hard
  requirements of the DSH client-plugin loader: it throws when a `dsh.client`
  declaration has no `exports."./client"` (`dsh-client-modules`).
- **`cordis.patch.yml`**: appends the Loader row `cabinet-ui` →
  `dsh-cabinet-mode` so the host scans the package as a client plugin. The
  `preset-cabinet` declaration, and the 22-row plugin list are retained; persona rules change as described below.
- **persona**: the Lead's rules are enforced — mandatory decomposition and
  delegation (`spawn_teammate` plus a `team_task_*` board) before any hands-on
  work, the single-user-facing interface (only the Lead talks to the user;
  members answer through the Lead), and a member task-status line.
- **`scripts/verify.mjs`**: the package-fields check now allows `exports` and
  `dsh.client` while still rejecting `main` / `types` entries.

### Fixed

- The fallback installer writes only the persona preset, without referring to an
  uninstalled UI package. Regression tests cover dry runs, backups, install and
  uninstall, duplicate prevention and existing bundle guards.
- Composition verification installs the current checkout into a temporary
  DSH_HOME, avoiding stale installed versions and changes to the user profile.
- Chinese bureau and role names resolve to the matching member avatars.
- Team read failures warn that retained members/tasks may be stale.

### Notes

- The full panel requires a bundle install and a DSH restart; the fallback path
  installs only the persona preset.
- README links target v0.2.0 and become available when that release is published.

## [0.1.6] - 2026-11-03

### Fixed

- **The rollback guard reads a fresh baseline.** It now requests the published
  index with a one-shot `?t=` cache-buster; without it, a five-minute-stale
  `raw.githubusercontent.com` copy could let a lagging registry shrink the index.
  (Dalisi verification §13, D-12.)
- **A missing published index is no longer confused with an unreadable one.** Only a
  `404`/`ENOENT` is treated as "first release, nothing to protect"; any other read
  or parse failure aborts the refresh instead of silently skipping the guard, unless
  `MARKET_ALLOW_SHRINK=1` is set. (Dalisi verification §13, D-13.)
- `--check` reads the published index through the same cache-buster, so a stale CDN
  copy can no longer fake a match or a mismatch.

These fixes ship in `0.1.6`; `0.1.5`'s tarball still contains the earlier script.
They only affect the maintainer-side index refresh, not installing the bundle.

## [0.1.5] - 2026-11-03

### Fixed

- **The market-index refresh no longer races npm propagation.** The index job now
  waits for the just-published version to appear in the registry packument
  (`MARKET_EXPECT_VERSION`, polled every 15 s for up to 10 min) instead of
  regenerating from a stale, partially propagated packument.
- **Registry reads bypass stale caches.** Every fetch sends
  `cache-control: no-cache` and `pragma: no-cache`, and the packument URL carries a
  one-shot `?t=` cache-buster.
- **The index can no longer shrink silently.** Before writing, the generator
  compares its version set with the currently published index and refuses to
  replace a larger index with a smaller one (for example while the registry lags),
  unless `MARKET_ALLOW_SHRINK=1` is set. The manual `Market index` workflow exposes
  this as the `allow_shrink` dispatch input for a legitimate shrink after
  `npm deprecate` or unpublish.
- **Prerelease tags no longer refresh the index.** The release workflow skips the
  market-index job for tags containing `-`: the index rules exclude prereleases, so
  a refresh would only fail with a false "no installable versions" error, and a
  prerelease must not touch the stable index.
- Removed the ineffective `package-manager-cache: false` input from
  `actions/setup-node` in the release workflow.

### Context

- `dsh-cabinet-mode@0.1.4` was published to npm on 2026-11-03 by the
  tag-triggered Trusted Publishing (OIDC) flow, with a provenance attestation on
  sigstore, and its GitHub Release was created. The market-index job that follows
  the publish failed twice because the registry still served a packument containing
  only the `0.0.0-stage` placeholder; this release fixes that chain and is the
  first end-to-end run of tag → npm publish → automatic index refresh.
- The first OIDC publish, the GitHub Release, the generated `market-index` branch,
  parsing the index, and installing from the npm spec were exercised while
  handling 0.1.4; a real install/update in the DSH plugin market GUI remains
  unverified.

## [0.1.4] - 2026-11-03

### Added

- **npm publication through npm Trusted Publishing (OIDC).** Pushing a `v*` tag
  now runs `.github/workflows/release.yml`, which verifies the tree, packs the
  tarball, publishes `dsh-cabinet-mode` to `registry.npmjs.org` with
  `npm publish --access public` authenticated by the workflow's OIDC identity
  (`id-token: write`, no `NPM_TOKEN`), creates the GitHub Release, and refreshes
  the plugin market index branch. The npm-side trusted publisher must be created
  on npmjs.com first; the preconditions are documented in both READMEs. The first
  version was bootstrapped with `npm stage publish` (the npm registry refuses a
  trusted publisher for a package that does not exist yet), which left the public
  prerelease placeholder `0.0.0-stage` on the registry. Prerelease versions are
  published with `--tag next` so `latest` never points at a version the index
  skips; the first bootstrap also needs that flag because npm rejects an untagged
  prerelease.
- **Plugin market index (format 1).** `scripts/market-index.mjs` builds
  `marketplace.json` from the npm registry: it lists every published version,
  skips prereleases and deprecated versions, keeps `engines.dsh` optional (this
  package still declares no DSH version gate, so entries carry no `engines`
  member), writes integer-second `publishTimestamp` values, and sorts versions in
  descending SemVer order. `--check` compares the registry with the published
  index byte for byte. The script uses only Node built-ins; two test seams
  (`MARKET_REGISTRY_MANIFEST`, and a local path / `file:` URL in
  `MARKET_INDEX_URL`) allow offline fixture runs without changing the production
  defaults.
- `scripts/publish-market-index.sh` publishes `marketplace.json`, `icon.svg` and a
  README to the orphan `market-index` branch, force-pushing only when the content
  changed (three attempts). It is the only publisher implementation (CI and
  `npm run market:publish` both call it) and refuses to run on a working tree with
  modified or staged tracked files; run it only in a disposable clone with no
  uncommitted work (Windows uses Git Bash).
- `.github/workflows/market-index.yml`: manual and weekly refresh of the index
  branch. `.github/workflows/ci.yml`: pull-request checks (repository
  verification, script syntax, `npm pack --dry-run` and tarball content checks).
- **Install/update from the plugin market.** Both READMEs document the index URL
  `https://raw.githubusercontent.com/luodaoyi/dsh-cabinet-mode/market-index/marketplace.json`,
  adding it as an index source in the DSH plugin market, installing from it, and
  the required DSH restart. The documented update path is the real one for
  third-party plugins — uninstall the old version, install the new one, restart —
  because the market has no in-place update.

### Changed

- The release workflow no longer says "Nothing is published to npm": the GitHub
  Release is now an additional artifact, not the only distribution channel.
- README install/upgrade examples point at the 0.1.4 GitHub Release assets, and
  the npm-related "unverified" statements now describe the npm/index flow
  accurately.
- `docs/cross-platform.md` records the npm Trusted Publishing path, the market
  index generator, and the code-level update chain (no in-place update, SemVer-only
  comparison, no periodic check, 10-minute index cache).
- `files` in `package.json` now lists `docs/cross-platform.md` and `docs/images`
  explicitly instead of the whole `docs/` directory, so internal research and
  verification material stays in git but out of the npm tarball.
- Removed the unused `@deepseek-ai/dsh-plugin-market-index` devDependency and the
  Windows-only Node copy of the branch publisher: the repository stays
  dependency-free and the publish pipeline needs no install step.

### Unverified

- The release workflow, the npm publish and the index refresh have **not run
  yet**: no version is on npm, the `market-index` branch does not exist, and a
  real plugin-market install/update has not been performed. The UI labels and
  click path of the plugin market are unverified. The
  `dsh-cabinet-mode@<version>` install spec was confirmed locally by executing the
  format-1 reader (`@deepseek-ai/dsh-plugin-market-index@0.2.1-rc.5`,
  `marketInstallTarget`). The market update path documented in the READMEs (no
  in-place update; uninstall → install → restart; SemVer-only comparison; no
  periodic auto-check; 10-minute index cache) is a code-level finding recorded in
  `docs/research/market-index-research.md` §5, not an end-to-end test.

## [0.1.3] - 2026-10-31

### Fixed

- **rc.5 install notes are now conditional and match observed behavior.** The
  desktop-carrier `dsh` CLI runs `dsh plugin --profile desktop list/add ...`
  (exit 0, verified on DSH 0.2.1-rc.5); the real gates are the profile
  initialization prompt (fully quit DeepSeek Harness before installing/upgrading)
  and the `--dump-config` rejection on desktop profiles. The previous blanket
  "rc.5 rejects `dsh plugin`" wording was wrong.
- **The unverified list now reflects reality**: DSH 0.2.1-rc.5 real install and
  upgrade were tested on Windows (2026-10-31); what remains untested is the
  post-restart UI (mode picker / preset card / icon display), teammate behavior,
  Linux/macOS, real `remove`, and other DSH versions.

### Added

- Explicit **Upgrade** section: the same install command with the new version
  URL, then fully quit and restart. Upgrades were performed and verified on
  Windows: v0.1.0 → v0.1.1 via the plugin CLI on DSH 0.2.1-rc.3, then
  v0.1.1 → v0.1.2 and v0.1.2 → v0.1.3 via the embedded-pnpm route on
  DSH 0.2.1-rc.5.

### Changed

- `scripts/verify.mjs` no longer hard-codes the package version; version sync is
  enforced by the CHANGELOG-section check and the README release-URL checks,
  both derived from `package.json`.

## [0.1.2] - 2026-10-31

### Added

- **Bundle icon**: the package now ships `icon.svg` (a Ming-dynasty
  grand-secretary portrait provided by the project owner, embedded as a bitmap
  inside the SVG) and declares it via `"icon": "./icon.svg"`, following the same
  convention as the shipped `dsh-experimental-agent-team-profile` bundle.
- **README hero image** (`docs/images/cabinet-portrait.jpg`) and a team-layout
  diagram (`docs/images/cabinet-team.svg`) in both READMEs, plus a Screenshots
  section inviting real runtime captures.
- **DSH 0.2.1-rc.5 install note**: desktop builds at rc.5 reject
  `dsh plugin --profile desktop ...`; the READMEs now document the plugin-page
  route and the embedded-pnpm route (with `dsh.profile.bundles` kept).

### Fixed

- `scripts/verify.mjs` now also asserts the icon file, the `icon` field and the
  `files` entry, and the package version was bumped so the release URLs in the
  READMEs stay in sync (`v0.1.2`).

## [0.1.1] - 2026-10-29

### Added

- **"DSH-side constraints" (中文：DSH 侧限制与说明) sections** in `README.md` and
  `README.zh.md`, recording verified facts instead of implying the mode is
  unrestricted: Agent Team member/task/message limits from the profile's
  `@deepseek-ai/dsh-experimental-agent-team-profile` configuration
  (`maxMembers: 8`, `maxTasks: 256`, `maxMessageBytes: 65536`,
  `disposalTimeoutMs: 5000`; the deployment default for `maxMembers` is 16 and this
  desktop profile sets 8), the Team-tool dependency on that profile bundle,
  permission/sandbox ownership by DSH permission presets, the trusted-configuration
  warning, and the no-OS-restriction / no-plugin-allowlist / no-npm-account facts.
- **No DSH version gate.** The package declares no `engines.dsh` and no DSH
  `peerDependencies`; the README no longer pins a DSH version and explains how to
  adapt the 22 plugin rows if a DSH version ships a different built-in Standard Mode
  plugin set. 0.2.1-rc.3 is recorded as the **tested reference only**; no
  multi-version testing has been performed.

### Changed

- **F1 (documentation timeliness):** `README.md`, `README.zh.md` and
  `docs/cross-platform.md` now record the Windows-tested GitHub Release asset URL
  installation and the real `dsh plugin --profile desktop add` (2026-10-29,
  `dsh plugin --profile desktop list` = 3 packages). Linux and macOS remain
  code-level inferences and are still marked as not tested.
- **F3 (docs wording/paths):** local absolute paths in `docs/cross-platform.md` are
  generalized to `<DSH_HOME>` / `<repo>` placeholders; README wording changed from
  "ships no JavaScript" to "no plugin-runtime JavaScript (no `main`/`lib`); optional
  Node.js fallback scripts only".
- Version bump to **0.1.1**; release URL and tarball filename examples in both
  READMEs now point at `v0.1.1` / `dsh-cabinet-mode-0.1.1.tgz`.

### Fixed

- **F2 (backup timestamp granularity):** `scripts/install.mjs` and
  `scripts/uninstall.mjs` backup names now use second-granularity timestamps
  (`YYYYMMDD-HHMMSS`) plus a short random suffix, so install → uninstall → install
  within the same minute never overwrites an earlier backup. Size and SHA-256
  verification are unchanged.
- `scripts/verify.mjs`: the DSH version check is informational only (no version
  gate, never fails on a different DSH version); added assertions for the absence of
  DSH version-gate fields, the DSH-side constraints sections, `<DSH_HOME>`
  placeholder usage, and version consistency across `package.json`, READMEs and
  `CHANGELOG.md`.

The preset itself is unchanged: the 22-row plugin list, the cross-platform
`!!js process.platform` guards for `tool-bash`/`tool-pwsh`, and the dual-identity
persona are byte-identical to 0.1.0.

## [0.1.0] - 2026-10-29

First public release.

### Added

- `cordis.patch.yml`: a pure declarative DSH bundle that inserts one
  `@deepseek-ai/dsh-agent-preset` declaration for **Cabinet Mode** (`config.id: cabinet`,
  display name `内阁模式`, `order: 5`).
- The preset's 22-row plugin list is copied verbatim from DeepSeek Harness 0.2.1-rc.3
  `@deepseek-ai/dsh-web-app` shipped `presets/standard.patch.yml`, except for the
  `persona` row, so the mode behaves exactly like the built-in Standard Mode apart
  from its identity prompt.
- Dual-identity persona: the same persona prefix is shared by the Lead and every
  teammate. Identity is decided only by the exact Team runtime-context phrases
  `You are the Team Lead named "lead".`, `You are teammate "<name>".`, and
  `Your Team Lead is named "lead".`; teammates must never claim to be the Lead.
  Lead duties: read the request, break it down, assign work, adjudicate, summarize,
  close the loop. Default posture is research-only; sources must never be fabricated.
- Cross-platform plugin rows: `tool-bash` is disabled on Windows via
  `!!js process.platform === 'win32'` and `tool-pwsh` on other platforms via
  `!!js process.platform !== 'win32'`, matching the shipped Standard Mode; Linux and
  macOS therefore use bash automatically. No absolute paths, no shell-specific install
  steps, no `lib/` build step.
- `README.md` (English) and `README.zh.md` (Chinese) with a first-screen copy-paste
  install prompt for AI agents, a three-line manual install, a Windows/Linux/macOS
  install matrix, rollback commands, and an explicit list of unverified items.
- Node.js fallback installer scripts (no third-party dependencies, dry-run by default):
  `scripts/install.mjs`, `scripts/uninstall.mjs`, `scripts/verify.mjs`. `--apply` writes
  the profile `cordis.patch.yml` with backup, SHA-256 verification, idempotency,
  BEGIN/END markers, empty/`[]`/comments-only target handling, and post-write
  structure checks with automatic restore on failure.
- `docs/cross-platform.md`: code-level cross-platform analysis of the bundle install
  chain, preset platform guards, and the fallback patch path. Windows was tested;
  Linux and macOS are code-level inferences and are marked as not tested.
- `.github/workflows/release.yml`: on a `v*` tag, packs the npm tarball, emits
  `SHA256SUMS.txt`, and publishes both as GitHub Release assets with the built-in
  `GITHUB_TOKEN`. Nothing is published to npm.

### Known limitations

- Real installation and the post-restart mode picker were only exercised on
  Windows with DSH 0.2.1-rc.3; Linux and macOS are code-level inferences.
- The mode is fixed for the lifetime of a session once the session has produced
  output.
- A preset is not a sandbox: declarations are trusted configuration and can run
  host code.
- Applying this bundle and also appending the same insert to a profile patch would
  declare `config.id: cabinet` twice; the preset declaration then fails to load.
  Use exactly one installation method.
- Teammate behavior under this persona (inheriting the same prefix and not claiming
  to be the Lead) was not live-tested.
