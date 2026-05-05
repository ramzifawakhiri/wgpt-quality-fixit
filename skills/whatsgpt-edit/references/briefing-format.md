# Reading a FIX BRIEFING

The QC-FixIt Tampermonkey userscript (`WhatsGPT-Quality-FixIt.user.js`) emits a structured text artifact when the operator clicks "📤 Copy as briefing" on a proposed patch. The format is stable; you can parse it with simple line-based logic.

## Header (always present)

```
========================================================================
WHATSGPT FIX BRIEFING — 2026-05-03T14:32:18.943Z
========================================================================

ACCOUNT:    61
BOT ID:     75
TENANT URL: https://platform.whatsgpt.ai/app/accounts/61
SOURCE:     Customer Intent Recognition — 58/100 — conv #386
```

Extract:
- `account_id`  ← line starting with `ACCOUNT:`
- `bot_id`      ← line starting with `BOT ID:`
- `source_label` (optional, for your own reference) ← `SOURCE:` line

## Then a PATCH KIND line

After the PROBLEM and SOLUTION blocks, look for a line like:

```
PATCH KIND:  stage_edit
PATCH KIND:  main_prompt_advisory  (manual paste — this script does NOT auto-edit main_prompt)
PATCH KIND:  faq_append
PATCH KIND:  tool_description_edit  (Tier 2A — fires-when rules only)
PATCH KIND:  tool_step_edit  (Tier 2B — internal logic edit)
PATCH KIND:  tool_architecture_change  (Tier 2C — STRUCTURAL canvas edit, manual only)
PATCH KIND:  criterion_toggle
```

The first whitespace-separated token after `PATCH KIND:` is the kind.

## Kind-specific fields

### `stage_edit`
```
STAGE ID:    480
STAGE NAME:  Ordering
URL:         https://...edit/workflows
...
── BEFORE (...) ──
<exact substring or full text>

── AFTER (...) ──
<replacement>
```

The lines `── BEFORE (...) ──` and `── AFTER (...) ──` introduce the before / after blocks. Read everything from after the marker line until the next marker (or `END OF BRIEFING`). The parenthetical hint after `BEFORE` says either `"current full text — informational"` (full replacement) or `"exact substring to find"` (substring replacement).

### `tool_description_edit`
```
TOOLSET:     288
LEAF:        1482  (contact_information)
URL:         https://...?selected=settings
...
── BEFORE ──
<text>

── AFTER ──
<text>
```

Extract `toolset_id`, `leaf_id`, optional tool name from parentheses on the LEAF line.

### `tool_step_edit`
```
TOOLSET:     222
LEAF:        1175  (check_status)
STEP ID:     b3f4a2c891de
URL:         https://...
...
── BEFORE ──
<text>

── AFTER ──
<text>
```

`STEP ID:` is a hex string identifying a node in the tool's `steps.v` tree. The UI doesn't display it directly — you'll need to match the step by its surrounding context (the BEFORE text appearing in its prompt textarea). Reference [tool-step-edit.md](tool-step-edit.md) for the matching strategy.

### `faq_append`
```
TOOLSET:     226
LEAF (FAQ):  1748
URL:         https://...
...
── ENTRIES TO APPEND ──
  Q1: <question>
  A1: <answer>

  Q2: <question>
  A2: <answer>
```

The entries are paired Q/A blocks. Each pair becomes one new entry appended to the FAQ tool's first LLM Prompt step's prompt. See [faq-append.md](faq-append.md).

### `main_prompt_advisory`
```
URL:         https://...edit/workflows
...
── WHERE ──   (optional — informational hint, may be absent)
<excerpt of where in main_prompt to insert>

── SNIPPET TO INSERT ──
<text>
```

This is the brief for a manual paste. If the user is asking you to apply it (despite the script's read-only stance on main_prompt), reference [main-prompt-edit.md](main-prompt-edit.md). Otherwise just confirm it's a manual operation and walk the user through where to paste.

### `tool_architecture_change`
```
TOOLSET:     ...
LEAF:        ...
URL:         ...
CHANGE SUMMARY
...
OPERATIONS
  1. <action>
  2. <action>
```

This is a multi-step canvas edit (adding a step, changing parameter schema, splitting tools, etc.). The previous version of this skill said it could not be automated. That was wrong: most of these changes (insert / delete / reorder steps, edit Return Value templates, add output mappings to existing LLM Prompt steps) ARE automatable through the same `update_tool` PATCH endpoint that single-field edits use — the body just carries a fully restructured `steps.v` tree. Route to [tool-structural-change.md](tool-structural-change.md) and follow its workflow.

Two caveats:

- The briefing's `OPERATIONS` list is the AUTHOR's plan against THEIR snapshot. Verify the live tool's structure first (the briefing in the very session this capability was built claimed "exactly one HTTP step" for a tool that actually had 8 across 2 branches). If reality and briefing disagree, surface to the user and re-scope.
- Schema changes to the trigger block (parameter types, enum constraints) and adding wholly new tools to a toolset have not been verified through this PATCH path. For those, recite operations one at a time and let the user click.

### `criterion_toggle`
```
CRITERION:   71  (Customer Intent Recognition)
ACTION:      PAUSE measuring (incubate)   |   RESUME measuring
URL:         https://...edit/quality
```

Extract `criterion_id`, the desired active state (PAUSE = false, RESUME = true). The QC page's Criteria tab is where the toggle lives — see the per-kind reference if it exists, or fall back to: navigate, click the Criteria tab, find the named row, click its toggle.

## Trailing footer (skip)

```
========================================================================
END OF BRIEFING
========================================================================
```

Stop parsing here.

## Robustness notes

- Whitespace inside before / after blocks is significant — preserve it exactly.
- The briefing was generated at the time the operator clicked Copy. The actual current state of the bot may have changed since. Always read the live value before writing, and if the briefing's `BEFORE` doesn't appear verbatim, stop and ask the user.
- If the briefing is incomplete or doesn't match this format, ask the user to re-copy from the userscript rather than guessing.
