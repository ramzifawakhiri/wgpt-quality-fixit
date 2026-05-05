# Tool description edit (Tier 2A)

A tool's top-level `description` has **one job**: tell the main AI agent **WHEN** to call this tool. Edit it only for *firing* problems:
- **False negative** — the bot did NOT call a tool it should have. Add a one-sentence trigger phrase (e.g. "Call this when the customer asks about delivery").
- **False positive** — the bot called a tool when it should not have. Tighten the description (e.g. "Do not call this when …").

If the failure is about how the tool's *output* is interpreted (status-code mappings, formatting, response-handling rules), DON'T edit the description. Use `tool-step-edit.md` instead. The description's tokens are loaded every time the AI considers calling the tool — bloating it with output rules is wasteful.

For full Tool Builder context, read the companion skill `whatsgpt-tool-builder` (already installed on this machine) — it covers all 27 step types, the variable system, and authoring best practices.

## URL

```
https://platform.whatsgpt.ai/app/accounts/{account_id}/settings/wgpt-bots/{bot_id}/edit/toolsets/{toolset_id}/tools/{leaf_id}?selected=settings
```

The `?selected=settings` query opens the gear-icon Settings panel directly. The page exposes:
- A `<input type="text">` with the tool's name (read-only-ish — don't edit the name unless the user explicitly asks)
- A `<textarea>` with the description
- A "Save Changes" button

## Inputs needed

- `account_id`, `bot_id`
- `toolset_id`, `leaf_id` (and optional `tool_name` for display)
- `before` substring (or `full_replacement: true`)
- `after` replacement text

## Step-by-step (UI flow — preferred)

```js
// 1. Navigate via Vue Router
const router = document.querySelector('#app').__vue_app__.config.globalProperties.$router;
router.push(`/app/accounts/${account_id}/settings/wgpt-bots/${bot_id}/edit/toolsets/${toolset_id}/tools/${leaf_id}?selected=settings`);
```

Wait ~500-2000ms for the form to render.

```js
// 2. Locate the description textarea. Heuristic: it's the largest textarea on the
//    page (the name is an <input>, not a textarea).
const textareas = [...document.querySelectorAll('textarea')];
const ta = textareas.sort((a, b) => (b.value || '').length - (a.value || '').length)[0];
//    OR — match by current description value if known:
const targetTa = textareas.find(t => (t.value || '').trim() === beforeFull.trim());
```

```js
// 3. Verify the BEFORE substring is present in the current value
const cur = ta.value || '';
if (!full_replacement && !cur.includes(before)) {
  // STOP — do not write. Tell the user what's currently there.
}

// 4. Compute and write
const newDesc = full_replacement ? after : cur.replace(before, after);
const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
setter.call(ta, newDesc);
ta.dispatchEvent(new Event('input',  { bubbles: true }));
ta.dispatchEvent(new Event('change', { bubbles: true }));

// 5. Click Save Changes (wait for the button to be enabled — it disables when the form is pristine)
const saveBtn = [...document.querySelectorAll('button')].find(b => (b.textContent || '').trim() === 'Save Changes');
saveBtn.click();
```

## Verification

After the click, poll the WhatsGPT API to confirm persistence:

```
GET /wgpt/api/v1/accounts/{account_id}/bots/{bot_id}/tools
```

Find `tools[ts_idx].tools[leaf_idx]` (where ts and leaf match the IDs) and confirm `description` equals `newDesc`. Up to ~8 seconds is normal.

## API alternative

```js
// 1. Fetch the leaf
const tools = await fetch(...).then(r => r.json());
const leaf = tools.find(t => t.id === toolset_id).tools.find(l => l.id === leaf_id);

// 2. Mutate clone
const clone = JSON.parse(JSON.stringify(leaf));
clone.description = newDesc;

// 3. PATCH
await fetch(`/wgpt/api/v1/accounts/${acct}/bots/${bot}/tools/${toolset_id}/update_tool/${leaf_id}`, {
  method: 'PATCH',
  headers: { ...authHeaders, 'Content-Type': 'application/json' },
  body: JSON.stringify(clone),
});
```

## Sanity check before saving

Re-read the new description. If it's longer than ~3 short sentences or contains lookup tables, status mappings, or output-format rules, you may have placed a Tier 2B fix in a Tier 2A field. Stop and reconsider. The description should answer "when do I call this?" — nothing else.

## Common pitfalls

- **Editing the name field by mistake**: the largest text input is sometimes the name on initial load. Verify by checking length and content.
- **Save button stays disabled**: this means the input event didn't fire. Re-do step 4 and confirm via `getComputedStyle(saveBtn).cursor !== 'not-allowed'`.
- **Trailing whitespace breaks substring match**: `BEFORE` blocks pasted from briefings may have trailing newlines. Trim consistently.
