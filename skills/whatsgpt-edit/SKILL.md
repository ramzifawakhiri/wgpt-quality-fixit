---
name: whatsgpt-edit
description: Edit WhatsGPT AI Employee configuration via the browser — stages, workflow main_prompt, FAQ entries, tool descriptions and tool internal steps. Use this skill whenever the user asks to change, update, edit, fix, append, modify, or apply a fix on WhatsGPT — including pasted "FIX BRIEFING" blocks from the Quality Fix-It userscript, natural-language requests like "change the contact_information description to …" or "add a FAQ entry about returns", and any reference to bot/workflow/stage/tool editing on platform.whatsgpt.ai. Use even when the user does not explicitly say "WhatsGPT" if the conversation context (URL, file paths like `wgpt-bots`, prior briefing) clearly involves it.
---

# WhatsGPT Edit

This skill drives the WhatsGPT admin UI at `platform.whatsgpt.ai` to perform configuration edits the operator requested. It uses the same routes, forms, and Save flows the QC-FixIt Tampermonkey userscript uses — but instead of running inside the page as a userscript, it runs in a Claude session that controls the user's Chrome browser via the `mcp__Claude_in_Chrome__*` tools.

The skill handles six edit kinds, plus reading structured briefings:

1. **Stage description edit** — workflow → stage description
2. **Workflow main_prompt edit** — workflow → main_prompt textarea
3. **FAQ append** — `faq` tool → first LLM Prompt step → append Q/A entries to its prompt
4. **Tool description edit** — tool's gear-icon Settings panel → Description field
5. **Tool internal step edit** — tool's canvas → click LLM Prompt step → Prompt textarea (single field on an existing step)
6. **Tool structural change** — insert / delete / reorder step nodes via the API PATCH path. The same `update_tool` PATCH endpoint that single-field edits use accepts a fully restructured `steps` tree. See [references/tool-structural-change.md](references/tool-structural-change.md).
7. **Read a FIX BRIEFING** — parse the structured text the QC-FixIt userscript copies to clipboard and execute the appropriate edit kind from above

## Required parameters — ALWAYS confirm before editing

Every edit needs **two** identifiers, no matter how the user phrases the request:

- **account_id** — integer in the URL after `/accounts/` (e.g. `61` in `/app/accounts/61/...`)
- **bot_id** — integer in the URL after `/wgpt-bots/` (e.g. `75`)

If either is missing from the user's request and not derivable from the current browser tab's URL or a pasted briefing, ask **once**:

> "I need the account ID and bot ID before I can edit. You can find them in the URL when you're inside the bot's settings: `/accounts/{account_id}/settings/wgpt-bots/{bot_id}/edit/...`. Please share both, or paste a URL I can read them from."

Don't proceed with placeholder values. Don't guess. Ask, get the answer, then continue. If a "FIX BRIEFING" was pasted, the IDs are inside it — extract them silently and skip the question.

## Decision flow

1. **Did the user paste a FIX BRIEFING?** (text block starting with `WHATSGPT FIX BRIEFING`)
   - YES → read [references/briefing-format.md](references/briefing-format.md) and extract `account`, `bot`, `kind`, and the kind-specific fields. Then go to the matching edit reference.
   - NO → continue.

2. **Classify the natural-language request** by the verb + target:
   - "change/update/fix the description of tool X" or "tighten the firing rule on tool X" → [references/tool-description-edit.md](references/tool-description-edit.md)
   - "add a FAQ" / "append FAQ entry" / "add Q&A about Y" → [references/faq-append.md](references/faq-append.md)
   - "edit stage X" / "update the [Greeting/Ordering/...] stage" → [references/stage-edit.md](references/stage-edit.md)
   - "edit the main prompt" / "add this rule to the main prompt" / "always do X" → [references/main-prompt-edit.md](references/main-prompt-edit.md)
   - "edit the LLM Prompt step inside tool X" / "fix the post-processing step" → single-field edit on an existing step → [references/tool-step-edit.md](references/tool-step-edit.md)
   - "add status mapping inside the tool" / "insert a new step" / "add a Branch" / "restructure the canvas" / Tier 2C briefing → structural mutation via API PATCH → [references/tool-structural-change.md](references/tool-structural-change.md)
   - Adding a wholly new tool to a toolset, or changing the trigger parameter schema → endpoints not yet verified for this skill; recite the steps and let the user do them in the Tool Builder UI.

3. **Reality-check the briefing before writing.** Briefings are snapshots — the live tool may have more steps, fewer steps, or a different topology than the briefing assumed. For any structural claim ("the tool has one HTTP step", "after the existing X step", "the only Return Value"), GET the live tool first and walk its `steps.v` tree. If reality doesn't match the briefing, surface the mismatch to the user with the actual structure and re-scope the plan. Don't paper over a wrong premise — a real briefing has been observed claiming "exactly one HTTP step, zero post-processing" for a tool that actually had 8 steps across 2 branches with 4 Return Value leaves.

4. **Confirm the plan in one short message** before navigating. Show:
   - What you're about to change (target + before/after)
   - The exact URL you'll navigate to
   - For structural changes: the count of insertions / edits / deletions you'll make and where
   - Then ask: "Proceed?" Wait for "yes" / "go" / "do it" before performing any write.

5. **Execute via the matching reference file**. Each reference has:
   - The deep-link URL pattern
   - The DOM/form details (selectors that have been verified live), or the API endpoint + body shape
   - The Save / PATCH + persistence verification

6. **Report what happened**: state the field that changed, paste the before-snippet and after-snippet so the user can audit, confirm the Save returned success, and (for API mutations) print the localStorage backup keys so they can roll back if needed.

## Tool builder context — when working on tools

Tool edits are tier-sensitive. Before proposing or executing a tool-level edit, read [references/tool-builder-guide.md](references/tool-builder-guide.md) to understand:
- A tool's description has ONE job: tell the AI when to call it. Edit description for *firing* problems only (false positive / false negative). Never put status mappings, lookup tables, or output-formatting rules in a description.
- For output / interpretation problems, edit the tool's **internal LLM Prompt step** — not the description.
- Tools can take actions, run logic, and produce side-effects. They are not just information retrievers.

If the user asks for a tool description edit but their description suggests an output-interpretation problem, push back gently: "That looks like an interpretation issue, not a firing issue — should we edit the tool's internal LLM Prompt step instead? It keeps the description short and the rule fires only when the tool runs."

## Browser tool requirements

This skill expects the `mcp__Claude_in_Chrome__*` tools to be available:
- `mcp__Claude_in_Chrome__tabs_context_mcp` — get current tab
- `mcp__Claude_in_Chrome__navigate` — change URL
- `mcp__Claude_in_Chrome__javascript_tool` — run JS in the page (for form fills, value reads, and Vue Router navigation)
- `mcp__Claude_in_Chrome__read_page` / `find` — locate elements
- `mcp__Claude_in_Chrome__browser_batch` — batch sequential operations

If those tools aren't available in the current session, tell the user: "I need the Claude in Chrome browser tools to do this edit. Please enable them and re-ask, or hand me the briefing as a text file and I can produce a precise step-by-step instead."

## Authentication

`platform.whatsgpt.ai` is a Vue SPA on Rails DeviceTokenAuth. The browser session has the auth credentials but the browser MCP **blocks direct cookie / localStorage / base64 reads of auth-shaped strings** — you cannot just dump them. The skill does **not** handle login. If a navigation lands on a sign-in page, stop and tell the user: "Your platform.whatsgpt.ai session looks expired — please log in in the active tab and tell me to retry."

**For UI-driven edits** (description / step prompt textarea / Save button click): no auth handling needed — the page does it for you.

**For API-driven edits** (any structural change, or precision PATCH by step id): you need to capture the auth headers (`access-token`, `token-type: Bearer`, `client`, `expiry`, `uid`) by intercepting the app's own XHR/fetch calls. See the `Capturing auth headers` section in [references/tool-structural-change.md](references/tool-structural-change.md). The interceptor survives Vue Router pushes but is wiped by full navigations — install it AFTER the page has loaded, then trigger an in-app router push to fill it.

**Backups, when mutating via API:** the same exfiltration block prevents you from reading the backup JSON back out of the page. Persist backups to `localStorage` under a timestamped key and tell the user the key. To roll back, read the localStorage value in-page and PATCH it back through the same endpoint.

## Key invariant: minimal edits

When making a substring edit, the "before" text must appear **verbatim** in the target field. Always:
1. Read the current field value first (via `javascript_tool` reading `.value` of the textarea / input).
2. Verify the before-substring is present.
3. If it isn't — STOP. Don't degrade to a full-replacement guess. Tell the user: "The before-text doesn't appear in the current field. The field may have been edited since the briefing was generated. Want me to show you what's there now and re-plan?"

## Vue Router navigation pattern

The SPA uses Vue Router exposed at `document.querySelector('#app').__vue_app__.config.globalProperties.$router`. To navigate without a full page reload:

```js
const router = document.querySelector('#app').__vue_app__.config.globalProperties.$router;
router.push('/app/accounts/{account}/settings/wgpt-bots/{bot}/edit/...');
```

Each reference file uses this pattern; don't fall back to `location.href` (full reload loses script context).

## Setting Vue/React-bound input values

`element.value = "new"` does **not** trigger `v-model` reactivity. Always set values via the native setter and dispatch input events:

```js
const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
setter.call(el, newValue);
el.dispatchEvent(new Event('input',  { bubbles: true }));
el.dispatchEvent(new Event('change', { bubbles: true }));
```

This pattern is repeated in every reference; use it whenever you set an input value.

## Saving and verifying

After clicking the **Save Changes** button, poll the page (or re-fetch via the WhatsGPT API if the user has shared an access token) until the new value appears persisted. If after ~8 seconds the value hasn't persisted, surface the error rather than silently claiming success.

## Output format

When the edit completes, summarize as:

```
✅ Applied: <kind>
Account: <acct> · Bot: <bot>
Target: <stage_name | tool_name | workflow.main_prompt | FAQ leaf>
Before: <one-line excerpt>
After:  <one-line excerpt>
Saved at: <timestamp>
```

If something failed, replace `✅ Applied` with `⚠️ Did not save` and explain which step failed (navigation / textarea-not-found / save-button-disabled / persistence-check).
