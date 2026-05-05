# Workflow main_prompt edit

The workflow's `main_prompt` is the always-on operational instruction the AI sees on **every** turn. Editing it is sometimes necessary but expensive — every word costs tokens forever. Reserve this for truly always-on rules ("always call conversation_history at the start of every conversation"; "never reveal that you are an AI"; "always reply in the customer's language").

The QC-FixIt userscript intentionally does **not** auto-write to main_prompt — it surfaces an advisory snippet for manual paste. This skill **may** apply main_prompt edits when the user explicitly requests it, but always confirm before writing.

## URL

```
https://platform.whatsgpt.ai/app/accounts/{account_id}/settings/wgpt-bots/{bot_id}/edit/workflows
```

## Inputs needed

- `account_id`, `bot_id`
- `before` substring of the current main_prompt (or `full_replacement: true`)
- `after` replacement text
- Explicit user confirmation: "Yes, write to main_prompt" — main_prompt is a high-blast-radius field; never apply without it.

## Step-by-step

```js
// 1. Navigate
const router = document.querySelector('#app').__vue_app__.config.globalProperties.$router;
router.push(`/app/accounts/${account_id}/settings/wgpt-bots/${bot_id}/edit/workflows`);

// 2. Locate the main_prompt editor. Typically a large textarea labelled "Main Prompt" or rendered as a CodeMirror / monaco editor.
//    Use read_page (filter "interactive") to find it. The textarea usually has the longest .value among inputs on the page.
```

If it's a `<textarea>`, use the same setReactiveValue pattern as other refs. If it's a CodeMirror / Monaco editor, the API is different:

- **CodeMirror 6**: `editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: newValue } })` — needs access to the `EditorView` instance. Often exposed via `document.querySelector('.cm-editor').cmView.view`.
- **Monaco**: `editor.setValue(newValue)` then `editor.trigger('source', 'editor.action.formatDocument', null)`.

If you can't find a programmatic API, fall back to:
1. Click into the editor to focus it
2. `Ctrl+A` to select all
3. Type the new value (works in both CodeMirror and Monaco via the standard input event chain)

```js
// 3. Verify before-substring is present
const cur = /* read current value via the editor's API or textarea.value */;
if (!full_replacement && !cur.includes(before)) {
  // STOP and ask the user
}

// 4. Write
const newValue = full_replacement ? after : cur.replace(before, after);
// (use editor-specific write API)

// 5. Save
const saveBtn = [...document.querySelectorAll('button')].find(b => /save/i.test(b.textContent || ''));
saveBtn.click();
```

## API fallback

```
PATCH /wgpt/api/v1/accounts/{account_id}/bots/{bot_id}/workflows/{workflow_id}
Content-Type: application/json
{ "main_prompt": "<full new prompt>" }
```

When using the API, you must compute the entire new main_prompt (the API doesn't accept patches/diffs; it's full-field replace). Read the current via `GET /workflows`, mutate the relevant substring, send the whole thing back.

## Verification

After save, re-fetch the workflow (`GET /workflows`) or re-read the editor value. Confirm the new substring is present.

## Confirmation prompt template

Before writing, show the user:

```
About to update the main_prompt for account <acct> / bot <bot>.

Current excerpt being replaced:
> <before>

New text:
> <after>

This change applies to EVERY conversation turn for the lifetime of this bot.
Confirm? (yes/no)
```

Wait for explicit yes.
