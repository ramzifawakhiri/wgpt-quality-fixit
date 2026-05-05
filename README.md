# WhatsGPT Quality Fix-It

Two cooperating tools for diagnosing and fixing AI Employee quality issues on **platform.whatsgpt.ai**:

1. **`WhatsGPT-Quality-FixIt.user.js`** — a Tampermonkey userscript. Adds a 🔧 button to every evaluation criterion and recommendation on a bot's Quality page. Click it → Claude diagnoses the failure, proposes a token-optimal patch (FAQ append, tool description / step edit, stage edit, criterion toggle, or main_prompt advisory), shows a per-card todo list with discussion threads, and applies via the SPA's UI. Includes per-account version-control (history with one-click revert), accumulated lessons (the model learns when you push back), and a clipboard-friendly handoff briefing.

2. **`skills/whatsgpt-edit/`** — a Claude Code skill. Lets any Claude Code session (with the Claude in Chrome browser tools) execute the same edits via natural-language requests or by pasting a briefing the userscript copied. Always asks for `account_id` and `bot_id` before writing.

The userscript is what you click. The skill is what handles "Claude, change X" or "here's a briefing, apply it" requests outside the userscript flow.

---

## Install — copy & paste

### Step 1 — Install the Tampermonkey userscript

1. Install the [Tampermonkey](https://www.tampermonkey.net/) extension if you don't have it (Chrome / Edge / Brave / Firefox).
2. Click this link to open the script's raw URL — Tampermonkey will detect it and prompt to install:

   **[👉 Install WhatsGPT-Quality-FixIt.user.js](https://github.com/ramzifawakhiri/wgpt-quality-fixit/raw/main/WhatsGPT-Quality-FixIt.user.js)**

3. Click **Install** in the Tampermonkey dialog.
4. Reload `https://platform.whatsgpt.ai/app/accounts/.../edit/quality` — you should see `QC-FixIt v1.13.0 initialized` in the browser console and a 🕒 Fix-It history button at the bottom-right.

You'll need to paste **your own Anthropic API key** into the script before it works:

- Open Tampermonkey dashboard → click the script → find `ANTHROPIC_API_KEY:` near the top → replace the placeholder with your `sk-ant-...` key → Save (Ctrl+S).

### Step 2 — Install the Claude Code skill

This puts the `whatsgpt-edit` skill on disk where Claude Code auto-discovers it.

**macOS / Linux** — paste this into your terminal:

```bash
mkdir -p ~/.claude/skills && \
  cd ~/.claude/skills && \
  curl -L https://github.com/ramzifawakhiri/wgpt-quality-fixit/archive/refs/heads/main.tar.gz | \
  tar -xz --strip-components=2 wgpt-quality-fixit-main/skills/whatsgpt-edit && \
  echo "✅ whatsgpt-edit skill installed at ~/.claude/skills/whatsgpt-edit"
```

**Windows (Git Bash / WSL)** — same as above. **Windows PowerShell**:

```powershell
$skillsDir = "$env:USERPROFILE\.claude\skills"
New-Item -ItemType Directory -Force -Path $skillsDir | Out-Null
$tmp = New-TemporaryFile
Invoke-WebRequest -Uri "https://github.com/ramzifawakhiri/wgpt-quality-fixit/archive/refs/heads/main.zip" -OutFile "$tmp.zip"
Expand-Archive -Path "$tmp.zip" -DestinationPath "$env:TEMP\wgpt-fixit-extracted" -Force
Copy-Item -Path "$env:TEMP\wgpt-fixit-extracted\wgpt-quality-fixit-main\skills\whatsgpt-edit" -Destination $skillsDir -Recurse -Force
Remove-Item "$tmp.zip", "$env:TEMP\wgpt-fixit-extracted" -Recurse -Force
Write-Host "✅ whatsgpt-edit skill installed at $skillsDir\whatsgpt-edit"
```

After installing, **restart Claude Code** (or open a new session). Then verify:

```
/skills
```

You should see `whatsgpt-edit` in the list.

### Step 3 — (Recommended) Install the companion `whatsgpt-tool-builder` skill

The edit skill defers to `whatsgpt-tool-builder` for canvas authoring details (step types, variable system, output mapping schema). If you don't already have it, install it the same way you install any Anthropic skill — usually via `/plugin install` in Claude Code, or by following the skill author's instructions.

---

## Using it

### Inside the browser (userscript)

1. Open any bot's Quality page: `https://platform.whatsgpt.ai/app/accounts/<acct>/settings/wgpt-bots/<bot>/edit/quality`
2. **Evaluations tab** — expand any low-scoring conversation row → 🔧 buttons appear on each criterion box.
3. **Recommendations tab** — 🔧 buttons appear on each recommendation card.
4. Click 🔧 → side panel opens, Claude analyzes the failure with full bot inventory, produces a numbered todo-list of patches.
5. Per-card actions on each patch:
   - **+ Add notes** — refinement notes (when filled in, "Apply this" first asks Claude to refine the patch using your notes, then applies)
   - **💬 Discuss this patch** — independent chat thread per card. Push back, ask why, suggest alternatives. If you convince Claude, it records a `lesson_learned` for this account that's auto-injected into every future analysis.
   - **📤 Copy as briefing** — copies a self-contained Problem / Solution / Step-by-step text artifact to your clipboard. Paste into another Claude session for handoff, or into a ticket / Slack.
   - **Apply this** / **Skip**
6. **🕒 History button** (top-right of panel, also as a floating button bottom-right of the QC page) — per-account/per-bot list of every applied patch with one-click Revert.
7. **📚 Lessons button** — per-account list of accumulated principles. The badge shows the count.

### Outside the browser (skill)

In Claude Code, just say what you want — examples:

- *"On account 31 / bot 59, append a FAQ entry: Q is 'do you ship to Bahrain?' and A is 'yes within 2-3 business days'."*
- *"Change the description of tool 1482 on account 61 / bot 75 to make it fire when customers ask about phone numbers."*
- *"Here's a briefing — apply it: <paste briefing>"*
- *"Edit the Ordering stage on bot 75 to require address confirmation before placing the order."*

The skill always asks for `account_id` and `bot_id` if not provided. It confirms the plan before writing anything. It uses the SPA's UI for description / stage / FAQ edits (so frontend validation runs); for structural changes it uses the API PATCH path with explicit backups to localStorage.

---

## Architecture / concepts

### Tier hierarchy (token-optimal placement)

The userscript's analyzer assigns each fix to a tier based on token cost:

| Tier | Kind                         | Where the tokens live                  | When                                              |
|------|------------------------------|----------------------------------------|---------------------------------------------------|
| 1    | `faq_append`                 | FAQ tool's LLM Prompt step             | Missing facts (prices, hours, policies)           |
| 2A   | `tool_description_edit`      | Tool's `description` (loaded on every call decision) | Bot fails to call a tool, or calls when shouldn't |
| 2B   | `tool_step_edit`             | A specific step's `attributes.prompt` inside the tool | Tool fires correctly but output is misinterpreted |
| 2C   | `tool_architecture_change`   | Multiple steps / tree mutations        | The tool needs structural changes (new step, branch, etc.) |
| 3    | `stage_edit`                 | A workflow stage's description          | Behavior rule that applies only at one moment    |
| 4    | `main_prompt_advisory`       | Workflow main_prompt (always-on)        | Truly always-on operational rule (advisory only — never auto-applied) |
| 0    | `criterion_toggle`           | `eval_criteria.active`                  | Criterion is wrong / premature / not applicable  |

### Lessons learned

When the user pushes back inside a 💬 Discuss thread and Claude agrees, it calls `record_lesson_learned`. The principle is persisted per-account and prepended to every future system prompt, so across ~10 days of usage the analyzer should "master" the bot's idiosyncrasies. The 📚 Lessons view in the panel lists active lessons with timestamps and a "Forget" button.

### Briefings (handoff)

The 📤 Copy-as-briefing button produces a structured text artifact with:
- Account / bot / target IDs
- The problem (diagnosis)
- The solution (rationale + before/after)
- A numbered step-by-step block (deep-link URL + exact UI actions)

Any Claude Code session with the `whatsgpt-edit` skill can take a pasted briefing and execute it. So you can use the userscript to diagnose and copy, then hand off to a separate Claude session to do the actual write — useful when you want a different model or a clean context.

### Per-account isolation

History, notes, and lessons are all keyed by `(account_id, bot_id)` (history) or `account_id` (lessons). Tenants are fully isolated.

### Reverting

Every applied patch records a backup to localStorage (`qcfixit_backup__...`) and a history entry. The 🕒 History view's per-row **Revert** button re-PATCHes the original `before` value back. Architectural changes via API also store a localStorage backup whose key is printed in the Save confirmation.

---

## Verifying the install

### Userscript

```js
// In the browser console on platform.whatsgpt.ai/app/accounts/.../edit/quality
__qcfixit_diag()
```

Should print a table with the panel state, version, button positions. Version should read `1.13.0` or later.

### Skill

In Claude Code:

```
/skills
```

Should show `whatsgpt-edit`. Then test trigger:

> "On account 61 / bot 75, what would I do to change the contact_information tool's description?"

Claude should activate the skill, ask for clarification or recite the URL/flow, and confirm before any write.

---

## Troubleshooting

**Apply button isn't visible** — Force-reload the userscript: Tampermonkey dashboard → click the script → Ctrl+S → hard-reload the QC page. Verify the version banner reads ≥ 1.5.0.

**Skill isn't triggering** — Restart Claude Code. Check that `~/.claude/skills/whatsgpt-edit/SKILL.md` exists. Run `/skills` and confirm it's listed.

**"My platform.whatsgpt.ai session looks expired"** — Log in in the active tab and ask Claude to retry.

**Tier seems wrong** — Use the per-card 💬 Discuss thread to push back. If you convince Claude, it'll record a lesson and propose a corrected patch. Future analyses get it right on the first try.

**Briefing's BEFORE text doesn't match** — The field was edited since the briefing was generated. Re-copy from the userscript or ask the skill to re-plan.

---

## License

MIT. Use at your own risk on production tenants. Always review the proposed patch before clicking Apply, especially for `main_prompt_advisory` snippets and structural tool changes.
