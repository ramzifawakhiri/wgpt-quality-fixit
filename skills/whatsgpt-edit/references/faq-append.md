# FAQ append

The FAQ tool is a special toolset/leaf with `name === 'faq'`. Its first step is an `llm_prompt` action whose `attributes.prompt` holds a Q/A list. Appending to this list is the most token-efficient way to teach the bot a fact — the entries only enter context when the FAQ tool is invoked.

## URL

```
https://platform.whatsgpt.ai/app/accounts/{account_id}/settings/wgpt-bots/{bot_id}/edit/toolsets/{toolset_id}/tools/{leaf_id}
```

The tool opens its canvas. Click into the LLM Prompt step (it's the topmost step) to expose its Prompt textarea.

## Inputs needed

- `account_id`, `bot_id`
- `toolset_id`, `leaf_id` — if not given, locate the FAQ tool by `name === 'faq'` in the tools API
- `entries` — array of `{question, answer}` pairs

## Locate the FAQ tool if not provided

```
GET /wgpt/api/v1/accounts/{account_id}/bots/{bot_id}/tools
```

Walk the array of toolsets, then each `tools` array (leaves). The FAQ leaf has `name: "faq"`. Capture its `toolset_id` (parent) and its own `id` (leaf_id).

If no leaf is named "faq", tell the user: "This bot doesn't have a FAQ tool. Want me to add the entries to the most relevant stage description instead?"

## Step-by-step (UI flow)

```js
// 1. Navigate
const router = document.querySelector('#app').__vue_app__.config.globalProperties.$router;
router.push(`/app/accounts/${account_id}/settings/wgpt-bots/${bot_id}/edit/toolsets/${toolset_id}/tools/${leaf_id}`);
```

The canvas renders. The top node is the Trigger; the next is an LLM Prompt step.

```js
// 2. Click the LLM Prompt step. Its right-side panel exposes a Prompt textarea
//    holding the existing Q/A list.
//    Use mcp__Claude_in_Chrome__find with query "LLM Prompt step in the canvas".
```

```js
// 3. Read the current prompt
const ta = /* the prompt textarea */;
const cur = (ta.value || '').trimEnd();

// 4. Compose the appended block — preserve everything that was there
const additions = entries.map(e => `- Q: ${e.question}\n  A: ${e.answer}`).join('\n');
const newPrompt = cur + (cur ? '\n\n' : '') + additions;

// 5. Write reactively
const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
setter.call(ta, newPrompt);
ta.dispatchEvent(new Event('input',  { bubbles: true }));
ta.dispatchEvent(new Event('change', { bubbles: true }));

// 6. Save
const saveBtn = [...document.querySelectorAll('button')].find(b => /save changes/i.test(b.textContent || ''));
saveBtn.click();
```

## API alternative (faster — recommended for batch appends)

The FAQ tool's full leaf object is required:

```js
// 1. Fetch the full leaf
const tools = await fetch(`/wgpt/api/v1/accounts/${acct}/bots/${bot}/tools`, { headers: authHeaders }).then(r => r.json());
const ts = tools.find(t => t.id === toolset_id);
const leaf = ts.tools.find(l => l.id === leaf_id);

// 2. Mutate a clone — find the first llm_prompt step and append
const clone = JSON.parse(JSON.stringify(leaf));
const stepsArr = (clone.steps && clone.steps.v) || [];
const llmStep = stepsArr.find(s => s.action === 'llm_prompt');
if (!llmStep) throw new Error('FAQ tool has no llm_prompt step');
llmStep.attributes = llmStep.attributes || {};
const cur = (llmStep.attributes.prompt || '').trimEnd();
const additions = entries.map(e => `- Q: ${e.question}\n  A: ${e.answer}`).join('\n');
llmStep.attributes.prompt = cur + (cur ? '\n\n' : '') + additions;

// 3. PATCH it back
await fetch(`/wgpt/api/v1/accounts/${acct}/bots/${bot}/tools/${toolset_id}/update_tool/${leaf_id}`, {
  method: 'PATCH',
  headers: { ...authHeaders, 'Content-Type': 'application/json' },
  body: JSON.stringify(clone),
});
```

## Format guidance

The Q/A list is freeform — there's no enforced format — but the established convention in this bot's prompt is:

```
- Q: <question>
  A: <answer>
```

Match the existing style. If the existing prompt uses a different convention (numbered list, headings, etc.), follow that style instead. Read 3-5 existing entries before deciding format.

## Verification

Re-fetch the tool via the API and confirm the new entries appear at the end of the LLM Prompt step's prompt.

## Don'ts

- Don't replace existing entries unless explicitly asked.
- Don't restructure the prompt's preamble (the operator's intro paragraph at the top of the prompt). Append after the existing list, never above it.
- Don't add behavior rules ("always be polite") to the FAQ — those go in stages or main_prompt. The FAQ is for **facts** the bot can look up.
