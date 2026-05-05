# Tool internal step edit (Tier 2B)

When a tool fires correctly but its output is misinterpreted, mis-mapped, or mis-formatted, the right fix is usually inside the tool — typically the prompt of an LLM Prompt step that post-processes the tool's output, or a Return Value template.

## URL

```
https://platform.whatsgpt.ai/app/accounts/{account_id}/settings/wgpt-bots/{bot_id}/edit/toolsets/{toolset_id}/tools/{leaf_id}
```

This opens the canvas (no `?selected=settings` — we want the canvas, not the gear panel).

## Inputs needed

- `account_id`, `bot_id`
- `toolset_id`, `leaf_id`
- `step_id` — hex string identifying the node within `steps.v` (extracted from a briefing or located via `get_tool_detail`-style API inspection)
- `before` substring of the step's prompt (or `full_replacement: true`)
- `after` replacement

## Locating the right step

The `step_id` from the briefing is the canonical identifier but not visible in the UI. To find the corresponding node on the canvas:

**Strategy A — by surrounding text:** the BEFORE block of the briefing should appear in the step's Prompt textarea. After clicking each LLM Prompt node, the right-side panel shows its prompt. The one whose prompt contains the BEFORE text is the target.

**Strategy B — via API to confirm:** `GET /wgpt/api/v1/accounts/{a}/bots/{b}/tools` returns the toolset; walk into `tools[].tools[].steps.v` and find the step matching `step_id`. Read its current prompt to confirm.

If only one LLM Prompt step exists in the tool, use it.

## Step-by-step (UI flow)

```js
// 1. Navigate
const router = document.querySelector('#app').__vue_app__.config.globalProperties.$router;
router.push(`/app/accounts/${account_id}/settings/wgpt-bots/${bot_id}/edit/toolsets/${toolset_id}/tools/${leaf_id}`);
```

The canvas renders. Each step is a node; the LLM Prompt nodes are visually labelled. Use `mcp__Claude_in_Chrome__find` with query `"LLM Prompt step in the canvas"`.

```js
// 2. Click each LLM Prompt step in turn until the right-side Prompt textarea
//    contains the BEFORE substring
let target = null;
const llmNodes = /* find all LLM Prompt nodes */;
for (const node of llmNodes) {
  node.click();
  await sleep(200);
  const ta = document.querySelector('textarea'); // the right-side prompt textarea
  if ((ta.value || '').includes(before)) { target = ta; break; }
}
if (!target) {
  // STOP — couldn't locate the step. Tell the user.
}
```

```js
// 3. Set value reactively
const newPrompt = full_replacement ? after : target.value.replace(before, after);
const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
setter.call(target, newPrompt);
target.dispatchEvent(new Event('input',  { bubbles: true }));
target.dispatchEvent(new Event('change', { bubbles: true }));

// 4. Save Changes
const saveBtn = [...document.querySelectorAll('button')].find(b => /save changes/i.test(b.textContent || ''));
saveBtn.click();
```

## API alternative (recommended for precision)

The API path lets you target by `step_id` exactly, no canvas clicking:

```js
// 1. Fetch the leaf
const tools = await fetch(...).then(r => r.json());
const leaf = tools.find(t => t.id === toolset_id).tools.find(l => l.id === leaf_id);

// 2. Walk steps.v recursively (Branches and For Each loops nest steps)
function findStep(steps, id) {
  if (!Array.isArray(steps)) return null;
  for (const s of steps) {
    if (s.id === id) return s;
    if (Array.isArray(s.steps)) { const r = findStep(s.steps, id); if (r) return r; }
    if (s.default && Array.isArray(s.default.steps)) { const r = findStep(s.default.steps, id); if (r) return r; }
    if (Array.isArray(s.branches)) {
      for (const b of s.branches) { const r = findStep(b.steps, id); if (r) return r; }
    }
  }
  return null;
}

// 3. Mutate clone
const clone = JSON.parse(JSON.stringify(leaf));
const stepsArr = (clone.steps && clone.steps.v) || [];
const step = findStep(stepsArr, step_id);
if (!step) throw new Error('Step not found');
step.attributes = step.attributes || {};
const cur = step.attributes.prompt || '';
if (!full_replacement && !cur.includes(before)) throw new Error('BEFORE not in current prompt');
step.attributes.prompt = full_replacement ? after : cur.replace(before, after);

// 4. PATCH the entire leaf back
await fetch(`/wgpt/api/v1/accounts/${acct}/bots/${bot}/tools/${toolset_id}/update_tool/${leaf_id}`, {
  method: 'PATCH',
  headers: { ...authHeaders, 'Content-Type': 'application/json' },
  body: JSON.stringify(clone),
});
```

## Verification

Re-fetch the tool and find the step by id. Confirm `step.attributes.prompt` now contains the new substring (or matches `after` for full replacements).

## When NOT to use this

- The fix is a firing rule (when to call the tool) → use `tool-description-edit.md`.
- The tool needs a NEW step inserted, or steps deleted / reordered, or output mappings added → use [tool-structural-change.md](tool-structural-change.md). The same `update_tool` PATCH endpoint accepts a fully restructured `steps.v` tree.
- The fix targets a Return Value template (`step.attributes.value`) rather than an LLM Prompt's `step.attributes.prompt` → also use [tool-structural-change.md](tool-structural-change.md), which documents both fields and walks the tree generically.

## Pitfalls

- **Multiple LLM Prompt steps**: prefer the API approach with the briefing's `step_id`. Canvas-by-trial is fragile.
- **Step inside a Branch**: the recursive walker handles this, but make sure you re-render the canvas correctly. If using the UI flow and a step is inside a Branch, you may need to expand the Branch first.
- **Whitespace mismatch**: `before` must match exactly. Trailing newlines from briefings are common — preserve them.
