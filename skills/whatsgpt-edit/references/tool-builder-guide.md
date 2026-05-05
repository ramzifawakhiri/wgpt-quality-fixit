# Tool builder guide — what fixes go where

A WhatsGPT tool has three distinct surfaces. Knowing which one to edit is half the battle: putting the wrong rule on the wrong surface is the most common cause of fixes that don't actually fix anything.

## The three surfaces

**1. Tool description** (the gear-icon Settings panel)

ONE job: tell the main agent **when to call this tool**. It's read at routing time, not at execution time.

Edit description for *firing* problems only:
- False positive (tool fires when it shouldn't) → tighten the description, name what it isn't for
- False negative (tool doesn't fire when it should) → broaden the description, list more phrasings

NEVER put status mappings, lookup tables, output formatting rules, or interpretation logic in a description. The main agent doesn't re-read the description after the tool returns; the description has zero effect on output.

**2. Tool internal logic** (the canvas — steps, branches, HTTP requests, LLM Prompts, Return Values)

This is what runs when the tool fires. Edit canvas steps for *behavior* problems:
- Wrong API call → edit the HTTP request step
- Wrong logic split → edit a Branch's conditions
- Output looks right but reads wrong (raw enum, missing translation, leaked internal token) → insert or edit an LLM Prompt step that maps before the Return Value
- The literal text the agent sees → edit the relevant Return Value template

**3. Stage / workflow text** (separate from tool, lives in the bot's main prompt and stage descriptions)

Per-conversation behavior rules. NOT the place for per-tool output mappings — those belong inside the tool. A stage rule fires every turn; it's expensive and unreliable for things a tool can enforce locally.

## Common misdiagnoses

**"The agent rendered the status wrong, so let's add a stage rule that maps statuses."** — No. Stage rules don't reliably enforce per-tool output interpretation. Put the mapping inside the tool that emits the status.

**"The tool returned the wrong field, so the description should say 'don't return that field.'"** — No. The description is read at routing, not at execution. Edit the actual data flow inside the canvas.

**"The tool fires too often. Let me add a Return Value early-exit step."** — No. If the tool shouldn't have fired, fix the firing rule (description). The Return Value runs after firing, which is too late.

## Edit-kind decision tree

```
Problem is "tool runs at the wrong time"
  ├─ Fires when it shouldn't       → tool-description-edit (Tier 2A)
  └─ Doesn't fire when it should   → tool-description-edit (Tier 2A)

Problem is "tool runs but output is wrong"
  ├─ One existing LLM Prompt step has a bad rule  → tool-step-edit (Tier 2B)
  ├─ One Return Value template needs a string fix → tool-step-edit (Tier 2B, attributes.value)
  └─ Need to add/remove/reorder steps             → tool-structural-change (Tier 2C)

Problem is "behavior is wrong every turn"
  ├─ Per-conversation rule    → main-prompt-edit
  └─ Per-stage behavior       → stage-edit

New question/answer pair the agent should know   → faq-append
```

## Step types you'll see on the canvas

For full schema, see [tool-structural-change.md](tool-structural-change.md). Short version:

- **`http_request`** — calls an external API. Top-level JSON keys in the response auto-extract as `%{key}` variables for downstream steps.
- **`branch`** — splits the workflow on conditions. Has `branches: [{name, conditions, steps}]` and `default: {steps}`.
- **`llm_prompt`** — runs a sub-prompt. Declares output variables in `output_mapping.response_structure`.
- **`return_value`** — emits a final string back to the main agent. `attributes.value` is a `%{var}`-templated string.
- **`for_each`** — iterates over a list (verify schema before mutating).

## Variable scope

A variable declared by an LLM Prompt's `output_mapping` is visible to all steps after it in the same path. Variables go out of scope when their parent branch closes. If two parallel branches both need the same mapped variable, they need their own mapper step each — there is no shared "before the branch" scope.

HTTP response keys auto-extract at the top level. So a Salla response `{ status: "under_review", tracking_number: "ABC", ... }` exposes `%{status}` and `%{tracking_number}` to downstream steps without explicit declaration. (You won't see them in any output_mapping — it's implicit.)
