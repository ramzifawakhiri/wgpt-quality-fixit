# Stage description edit

A bot's behavior at specific moments in the conversation lives in **stages**. Editing a stage description is the right move when the rule applies only at one point (e.g. "when discussing returns" or "during ordering"), not always.

## URL

```
https://platform.whatsgpt.ai/app/accounts/{account_id}/settings/wgpt-bots/{bot_id}/edit/workflows
```

The workflows tab loads the bot's primary workflow with its main_prompt and stages list rendered as cards.

## Inputs needed

- `account_id`, `bot_id`
- One of:
  - `stage_id` (integer) — preferred; unambiguous
  - `stage_name` (string, e.g. "Greeting", "Ordering") — match by exact name in the page
- `before` — exact substring of the current description, OR
- `full_replacement: true` plus the entire new description
- `after` — replacement text

## Step-by-step

```js
// 1. Navigate via Vue Router (no full reload — keeps Claude in Chrome session intact)
const router = document.querySelector('#app').__vue_app__.config.globalProperties.$router;
router.push(`/app/accounts/${account_id}/settings/wgpt-bots/${bot_id}/edit/workflows`);
```

Wait for the workflows page to render. The stages appear as cards, each with:
- A title (the stage name)
- A description textarea (or expanded section)
- An edit / save affordance

Use `mcp__Claude_in_Chrome__find` with the query `"stage card titled <stage_name>"` or `"description textarea for <stage_name>"`. If multiple stages share text, fall back to `read_page` with `filter: "interactive"` and locate the right textarea by the value matching the briefing's BEFORE block.

```js
// 2. Read the current description to verify the BEFORE substring is present
const stageCards = document.querySelectorAll('[data-stage-id]'); // or a similar attribute selector
// alternatively, locate by walking from the stage's heading
```

Selectors aren't standardized across versions of the SPA — read the DOM with `read_page` (filter: "all", limited depth) the first time you do this and look for:
- The element whose text content equals the stage name
- Walk up to the card container
- Find the `<textarea>` inside (description) and the `<button>` whose text is "Save" / "Save Changes"

```js
// 3. Verify before
const ta = /* the description textarea */;
const cur = ta.value;
if (!cur.includes(before)) {
  // STOP and report — do not write
}

// 4. Compute new value
const newDesc = full_replacement ? after : cur.replace(before, after);

// 5. Set value reactively
const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
setter.call(ta, newDesc);
ta.dispatchEvent(new Event('input',  { bubbles: true }));
ta.dispatchEvent(new Event('change', { bubbles: true }));

// 6. Click Save
const saveBtn = /* the save button in the same card or a global save bar */;
saveBtn.click();
```

## Verification

After clicking Save, poll the textarea's value (or re-fetch the workflow via the WhatsGPT API if you have access to the captured auth headers — the userscript also has this). Persistence usually takes 200-1500ms.

If after ~6 seconds the value hasn't persisted, surface the error.

## API fallback

If the SPA UI selectors fail, the underlying API is:

```
PATCH /wgpt/api/v1/accounts/{account_id}/bots/{bot_id}/workflows/{workflow_id}/stages/{stage_id}
Content-Type: application/json
{ "description": "<new description>" }
```

This requires the auth headers (`access-token`, `client`, `expiry`, `uid`, `token-type`). The Tampermonkey userscript captures these from XHR/fetch interceptors; in a Claude in Chrome session you can read them by intercepting one navigation's network requests via `mcp__Claude_in_Chrome__read_network_requests`.

The UI flow is preferred (it triggers any frontend validation); the API fallback is for when the UI changes.

## Common pitfalls

- **Stage name is not unique enough**: if two stages both contain a search term, ask the user which `stage_id` they meant.
- **The description was edited since the briefing was generated**: BEFORE substring won't match. Stop, report, ask whether to re-plan.
- **Whitespace mismatch**: a single stray newline difference breaks the substring match. When parsing briefings, preserve whitespace exactly.
