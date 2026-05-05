// ==UserScript==
// @name         WhatsGPT Quality Fix-It
// @namespace    https://zayna.ai/
// @version      1.14.0
// @description  Adds a 🔧 button on every Quality evaluation criterion and recommendation. Click to ask Claude to diagnose the failure and propose a token-optimal patch (FAQ append, tool description / step edit, stage edit, main_prompt edit, criterion toggle). All Tier 1-4 patches apply directly via the WhatsGPT API. Lessons learned are global (shared across every account the operator manages). Includes a per-account/per-bot History view with one-click Revert and a lazy-loaded Tool Builder authoring guide.
// @match        https://platform.whatsgpt.ai/app/accounts/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      api.anthropic.com
// @connect      platform.whatsgpt.ai
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  if (window.__wgpt_qc_fixit_initialized) return;
  window.__wgpt_qc_fixit_initialized = true;

  // ════════════════════════════════════════════════════════════════════
  // 1. CONFIG
  // ════════════════════════════════════════════════════════════════════

  const CONFIG = {
    // ⚠️ Paste your own Anthropic API key here. The script will not work until you do.
    // Get one at https://console.anthropic.com/settings/keys
    ANTHROPIC_API_KEY: 'PASTE_YOUR_sk-ant-api03-_KEY_HERE',
    ANTHROPIC_API_URL: 'https://api.anthropic.com/v1/messages',
    ANTHROPIC_MODEL:   'claude-sonnet-4-6',
    ANTHROPIC_MAX_TOKENS: 8192,
    BUTTON_LABEL: '🔧',
  };

  const log = (...a) => console.log('[QC-FixIt]', ...a);
  const err = (...a) => console.error('[QC-FixIt]', ...a);
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  // ── Lessons learned — GLOBAL across all accounts, accumulated across sessions.
  // The analyzer can call record_lesson_learned during a chat to memorize a
  // principle the operator argued for. Lessons are injected into every future
  // system prompt so the analyzer "masters" WhatsGPT idiosyncrasies over time.
  // Lessons are stored under a single global key so a principle the operator
  // taught on one bot benefits diagnoses on every other bot.
  const LESSONS_KEY = 'qcfixit_lessons__global';
  function lessonsKey() { return LESSONS_KEY; }
  function loadLessons() {
    try { return JSON.parse(localStorage.getItem(LESSONS_KEY) || '[]'); } catch (e) { return []; }
  }
  function saveLessonsArr(arr) {
    try { localStorage.setItem(LESSONS_KEY, JSON.stringify(arr.slice(-100))); } catch (e) {}
  }
  // One-time migration: union any pre-existing per-account lessons into the
  // global store, then delete the old keys. Safe to run on every load — does
  // nothing once the marker is set.
  (function migrateLessonsToGlobal() {
    try {
      if (localStorage.getItem('qcfixit_lessons_migrated_v2') === '1') return;
      const merged = loadLessons();
      const seen = new Set(merged.map(l => l.principle + '|' + (l.when_to_apply || '')));
      const oldKeys = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && /^qcfixit_lessons__\d+$/.test(k)) oldKeys.push(k);
      }
      for (const k of oldKeys) {
        try {
          const arr = JSON.parse(localStorage.getItem(k) || '[]');
          for (const l of arr) {
            const sig = (l.principle || '') + '|' + (l.when_to_apply || '');
            if (!seen.has(sig)) { merged.push(l); seen.add(sig); }
          }
        } catch (e) {}
      }
      saveLessonsArr(merged);
      for (const k of oldKeys) localStorage.removeItem(k);
      localStorage.setItem('qcfixit_lessons_migrated_v2', '1');
    } catch (e) {}
  })();
  function recordLesson(input) {
    const arr = loadLessons();
    const entry = {
      id: 'l_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      ts: Date.now(),
      principle: (input && input.principle) || '',
      when_to_apply: (input && input.when_to_apply) || '',
      example: (input && input.example) || '',
    };
    arr.push(entry);
    saveLessonsArr(arr);
    return entry;
  }
  function deleteLesson(id) {
    saveLessonsArr(loadLessons().filter(l => l.id !== id));
  }
  function formatLessonsForPrompt() {
    const arr = loadLessons();
    if (!arr.length) return '';
    const lines = arr.map((l, i) => {
      let line = `  ${i + 1}. ${l.principle}`;
      if (l.when_to_apply) line += `\n     ↳ apply when: ${l.when_to_apply}`;
      if (l.example) line += `\n     ↳ example: ${l.example}`;
      return line;
    });
    return [
      '╔══════════════════════════════════════════════════════════════════════════════╗',
      '║  AUTHORITATIVE LESSONS LEARNED — read this BEFORE the rest of the prompt.   ║',
      '║  These are principles the operator has corrected you on across every bot    ║',
      '║  they manage (lessons are global, not per-account). They OVERRIDE the       ║',
      '║  default placement heuristics below. When a lesson applies to the current   ║',
      '║  failure, you MUST follow it even if the default tier hierarchy would       ║',
      '║  suggest something different. If a lesson conflicts with another lesson,    ║',
      '║  follow the more specific one.                                               ║',
      '╠══════════════════════════════════════════════════════════════════════════════╣',
      ...lines,
      '╚══════════════════════════════════════════════════════════════════════════════╝',
      '',
      'In your diagnosis, when a lesson influenced your patch choice, briefly cite which lesson number you applied (e.g. "Following lesson #2: …"). This makes it auditable.',
    ].join('\n');
  }

  // ── Lazy-loaded tool builder guide (only sent to the model when it explicitly
  // requests it via get_tool_editing_guide). Keeping it out of the main system
  // prompt saves tokens on every analysis that doesn't touch a tool.
  const TOOL_BUILDER_GUIDE = `
WhatsGPT Tool Builder — author guide

Hierarchy: AI Employee → Toolsets → Tools → Steps. Each tool lives at
Settings > AI Employees > [Bot] > Tools, inside a toolset.

Tool settings (gear icon at top right of an open tool) — TWO required fields:
  • Name        — snake_case identifier the AI uses to call the tool (e.g. check_order_status).
  • Description — explains what the tool does so the AI knows WHEN to call it.

CRITICAL DESCRIPTION GUIDANCE (token-optimal):
  • Keep the description as SHORT AS POSSIBLE while still letting the AI decide when to invoke the tool.
  • The description should answer "when should I call this?" not "what does this output?"
  • If the BOT IS NOT CALLING THE TOOL when it should, fix the description (add the trigger condition).
  • If the BOT CALLS THE TOOL CORRECTLY but misinterprets / misformats the response, do NOT enrich the description — instead modify the tool's internal steps (LLM Prompt step or Return Value step) so the response is shaped correctly, OR put the interpretation rule in the relevant stage.
  • Never paste long mapping tables or status enumerations into the description if they belong in a Return Value template or an LLM Prompt step inside the tool.

Trigger node (every tool starts with one):
  Type "Tool" — invoked when the AI determines the tool is relevant.
  Parameters: each has Name, Description, Type (String/Integer/Float/Boolean), optional Enum, Required, Is Array.
  Mark crucial inputs as Required so the AI collects them before executing.

Step types (most common):
  • Branch        — conditional decision-making with conditions (Variable / Operator / Value).
  • For Each      — loop over an array variable; field mappings extract item fields via JSONPath.
  • Jump to step  — redirect execution.
  • Return value  — sends the final payload back to the AI Employee (variable interpolation supported).
  • LLM Prompt    — runs a sub-LLM call inside the tool. attributes.prompt is the editable text. Output mapping defines structured response fields.
  • Http request  — external API call. URL/headers/body support variables. Output Mapping captures Status code + Body via JSONPath.
  • Send message / Add private note — visible/internal messages.
  • Resolve / Escalate / Mute / New conversation — conversation management.
  • Assign agent / Assign team / Add labels / Remove labels / Set priority / Set custom attributes.
  • Get contact / Update contact — CRM actions.
  • Send email — email out.
  • Schedule task / Cancel task — scheduling.
  • Calendar availability — Calendars list + start datetime + duration.
  • Create card — board / kanban cards.
  • [Salla] Search products / Search product variant — Salla integrations.

Variable system:
  Variables are insertable into most text fields via the { } picker. Categories:
    Current time, Conversation (Assignee/Display Id/Initiated by customer/Status),
    Conversation attributes (custom), Contact (Id/Name/Email/Phone/Labels/Has no WhatsApp),
    Contact attributes (custom), Inbox, Step outputs (e.g. Http response body, Get contact data).

Output Mapping pattern: a step's result becomes a named variable usable by later steps.
  Http request → Status code, Body (JSONPath via "+ Add mapping variable").
  LLM Prompt → structured response rows.
  Get contact → Contact object, Contact attributes.
  Calendar availability → Status, Availabilities, Error.

Best practices:
  1. snake_case names that describe the action (check_order_status, not "Check Order Status").
  2. Tool description SHORT and trigger-focused; parameter descriptions explain what value the AI should ask for.
  3. Mark critical params Required; use Enum for constrained inputs.
  4. Use Branches for conditional logic INSIDE one tool rather than splitting into many tools.
  5. Always end with a Return value step that produces the customer-ready payload.
  6. Test before activating (Test option in the Activate dropdown).

WHERE TO PLACE A TOOL FIX:
  • The bot doesn't call the tool when it should  →  patch the tool's DESCRIPTION (Tier 2A, kind=tool_description_edit, applied via the SPA's gear-icon settings page). Keep additions short; just add the missing trigger context.
  • The tool returns the right data but the bot misinterprets it  →  patch the relevant LLM Prompt step inside the tool (kind=tool_step_edit), OR add the interpretation rule to the stage that immediately consumes the tool. Do NOT bloat the description with mapping tables.
  • The tool's internal logic / branches / output mapping is wrong  →  flag it for manual editing in the tool builder canvas; this script can only edit description text and llm_prompt step text directly.
`.trim();

  // ════════════════════════════════════════════════════════════════════
  // 2. AUTH INTERCEPTOR — captures the 5 platform headers
  // ════════════════════════════════════════════════════════════════════

  let wgptAuth = null;

  function captureFromObj(url, headers) {
    if (!url || !headers || !headers['access-token']) return;
    if (!url.includes('/wgpt/api/') && !url.includes('/api/v1/')) return;
    wgptAuth = {
      'access-token': headers['access-token'],
      'token-type':   headers['token-type'],
      'client':       headers['client'],
      'expiry':       headers['expiry'],
      'uid':          headers['uid'],
    };
  }

  // Hook XHR
  const origXOpen = XMLHttpRequest.prototype.open;
  const origXSet  = XMLHttpRequest.prototype.setRequestHeader;
  const origXSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u) { this.__qcUrl = u; this.__qcH = {}; return origXOpen.apply(this, arguments); };
  XMLHttpRequest.prototype.setRequestHeader = function (n, v) { if (this.__qcH) this.__qcH[n.toLowerCase()] = v; return origXSet.apply(this, arguments); };
  XMLHttpRequest.prototype.send = function () { captureFromObj(this.__qcUrl, this.__qcH || {}); return origXSend.apply(this, arguments); };

  // Hook fetch
  const origFetch = window.fetch;
  window.fetch = function (input, init) {
    try {
      const url = (typeof input === 'string') ? input : input.url;
      const h = {};
      const src = (init && init.headers) || (input && input.headers);
      if (src) {
        if (typeof src.forEach === 'function') src.forEach((v, n) => h[n.toLowerCase()] = v);
        else for (const k in src) h[k.toLowerCase()] = src[k];
      }
      captureFromObj(url, h);
    } catch (e) {}
    return origFetch.apply(this, arguments);
  };

  function waitForAuth(timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
      if (wgptAuth) return resolve(wgptAuth);
      const start = Date.now();
      const t = setInterval(() => {
        if (wgptAuth) { clearInterval(t); resolve(wgptAuth); }
        else if (Date.now() - start > timeoutMs) { clearInterval(t); reject(new Error('Auth timeout')); }
      }, 150);
    });
  }

  // ════════════════════════════════════════════════════════════════════
  // 3. URL / ID HELPERS
  // ════════════════════════════════════════════════════════════════════

  function getAccountId() {
    const m = window.location.pathname.match(/\/accounts\/(\d+)/);
    return m ? m[1] : null;
  }
  function getBotId() {
    const m = window.location.pathname.match(/\/wgpt-bots\/(\d+)/);
    return m ? m[1] : null;
  }
  function isQualityPage() {
    return /\/wgpt-bots\/\d+\/edit\/quality/.test(window.location.pathname);
  }

  // ════════════════════════════════════════════════════════════════════
  // 4. WGPT API CLIENT
  // ════════════════════════════════════════════════════════════════════

  async function wgptFetch(method, path, body) {
    if (!wgptAuth) await waitForAuth();
    const acct = getAccountId(), bot = getBotId();
    const base = `${window.location.origin}/wgpt/api/v1/accounts/${acct}/bots/${bot}`;
    const url = path.startsWith('http') ? path : (base + path);
    const res = await origFetch(url, {
      method,
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', ...wgptAuth },
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'include',
    });
    const text = await res.text();
    let data; try { data = JSON.parse(text); } catch (e) { data = text; }
    return { status: res.status, ok: res.ok, data };
  }

  async function getWorkflowsAndStages() {
    const w = await wgptFetch('GET', '/workflows');
    if (!w.ok || !Array.isArray(w.data) || !w.data.length) return { workflow: null, stages: [] };
    const wf = w.data[0];
    const s = await wgptFetch('GET', `/workflows/${wf.id}/stages`);
    return { workflow: wf, stages: Array.isArray(s.data) ? s.data : [] };
  }

  async function getTools() {
    const t = await wgptFetch('GET', '/tools');
    const toolsets = Array.isArray(t.data) ? t.data : [];
    let faq = null;
    for (const ts of toolsets) {
      for (const leaf of (ts.tools || [])) {
        if ((leaf.name || '').toLowerCase() === 'faq') {
          faq = { toolset_id: ts.id, toolset_name: ts.name, leaf };
        }
      }
    }
    return { toolsets, faq };
  }

  // Mutate a clone of the FAQ leaf and PATCH it back
  async function patchFAQAppendEntries(faqInfo, entries) {
    const leaf = JSON.parse(JSON.stringify(faqInfo.leaf));
    const stepsArr = (leaf.steps && leaf.steps.v) || [];
    const llmStep = stepsArr.find(s => s.action === 'llm_prompt');
    if (!llmStep) throw new Error('FAQ tool has no llm_prompt step');
    llmStep.attributes = llmStep.attributes || {};
    const cur = (llmStep.attributes.prompt || '').trimEnd();
    const additions = entries.map(e => `- Q: ${e.question}\n  A: ${e.answer}`).join('\n');
    llmStep.attributes.prompt = cur + (cur ? '\n\n' : '') + additions;
    return wgptFetch('PATCH', `/tools/${faqInfo.toolset_id}/update_tool/${leaf.id}`, leaf);
  }

  // Stage description — verified: PATCH /workflows/{wf}/stages/{id} { description } → 200
  async function patchStageDescription(workflowId, stageId, newDescription) {
    const r = await wgptFetch('PATCH', `/workflows/${workflowId}/stages/${stageId}`, { description: newDescription });
    if (!r.ok) return r;
    // Read back to confirm the value persisted
    const stages = await wgptFetch('GET', `/workflows/${workflowId}/stages`);
    const after = Array.isArray(stages.data) ? stages.data.find(s => s.id === stageId) : null;
    return { ...r, persisted: after && after.description === newDescription, stored: after && after.description };
  }

  // Workflow main_prompt — verified: PATCH /workflows/{wf} { main_prompt } → 200
  async function patchWorkflowMainPrompt(workflowId, newPrompt) {
    const r = await wgptFetch('PATCH', `/workflows/${workflowId}`, { main_prompt: newPrompt });
    if (!r.ok) return r;
    const list = await wgptFetch('GET', '/workflows');
    const after = Array.isArray(list.data) ? list.data.find(w => w.id === workflowId) : null;
    return { ...r, persisted: after && after.main_prompt === newPrompt, stored: after && after.main_prompt };
  }

  // Toggle an evaluation criterion (incubate / resume measuring) — multiple shapes attempted
  async function patchCriterionActive(criterionId, active) {
    const attempts = [
      { method: 'PATCH', path: `/eval_criteria/${criterionId}`, body: { active } },
      { method: 'PUT',   path: `/eval_criteria/${criterionId}`, body: { active } },
      { method: 'PATCH', path: `/eval_criteria/${criterionId}`, body: { criterion: { active } } },
    ];
    let last = null;
    for (const a of attempts) {
      const r = await wgptFetch(a.method, a.path, a.body);
      last = { ...a, ...r };
      if (r.ok) return last;
    }
    return last;
  }

  async function getCriterion(criterionId) {
    const r = await wgptFetch('GET', '/eval_criteria');
    if (!Array.isArray(r.data)) return null;
    return r.data.find(c => c.id === criterionId) || null;
  }

  // Fetch a single tool leaf (full structure incl. steps) for Tier 2 inspection / patching
  async function getToolLeaf(toolsetId, leafId) {
    const t = await wgptFetch('GET', '/tools');
    if (!Array.isArray(t.data)) return null;
    const ts = t.data.find(x => x.id === toolsetId);
    if (!ts) return null;
    return (ts.tools || []).find(l => l.id === leafId) || null;
  }

  // Recursively locate a step by id within a steps tree (handles branches & defaults)
  function findStepInTree(steps, stepId) {
    if (!Array.isArray(steps)) return null;
    for (const s of steps) {
      if (s.id === stepId) return s;
      if (Array.isArray(s.steps)) {
        const r = findStepInTree(s.steps, stepId); if (r) return r;
      }
      if (s.default && Array.isArray(s.default.steps)) {
        const r = findStepInTree(s.default.steps, stepId); if (r) return r;
      }
      if (Array.isArray(s.branches)) {
        for (const b of s.branches) {
          if (Array.isArray(b.steps)) { const r = findStepInTree(b.steps, stepId); if (r) return r; }
        }
      }
    }
    return null;
  }

  // ── Vue Router access — the SPA exposes its router on the root #app element.
  function getVueRouter() {
    const root = document.querySelector('#app');
    return root && root.__vue_app__ && root.__vue_app__.config &&
           root.__vue_app__.config.globalProperties &&
           root.__vue_app__.config.globalProperties.$router;
  }

  // ── Wait for an element matching `selector` whose `predicate(el)` returns true.
  async function waitForElement(selector, predicate, timeoutMs = 8000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const els = document.querySelectorAll(selector);
      for (const el of els) {
        if (!predicate || predicate(el)) return el;
      }
      await sleep(100);
    }
    return null;
  }

  // ── Set a textarea / input value the way React/Vue expects (native setter +
  // input/change events). Plain `el.value = x` does NOT trigger v-model.
  function setReactiveValue(el, value) {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, value);
    el.dispatchEvent(new Event('input',  { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  // ── Tier 2A: tool description edit via the SPA's gear-icon settings page.
  // This routes through the same Vue form the operator would use, so any
  // frontend validation runs. Falls back to direct API PATCH only if the SPA
  // path fails (router missing, form not rendering, save click ineffective).
  async function patchToolDescriptionViaUI(toolsetId, leafId, newDescription) {
    const router = getVueRouter();
    if (!router) throw new Error('Vue Router not found — cannot use UI flow');
    const path = `/app/accounts/${getAccountId()}/settings/wgpt-bots/${getBotId()}/edit/toolsets/${toolsetId}/tools/${leafId}?selected=settings`;

    const beforeLeaf = await getToolLeaf(toolsetId, leafId);
    if (!beforeLeaf) throw new Error('Tool leaf not found: ' + toolsetId + '/' + leafId);
    const beforeDescription = beforeLeaf.description || '';

    // Navigate via Vue Router (no full page reload — script context preserved)
    router.push(path);

    // Wait for the Description textarea to render, identifying it by matching the current value
    const ta = await waitForElement('textarea', (el) => (el.value || '').trim() === beforeDescription.trim(), 10000);
    if (!ta) {
      // Fallback: pick the longest textarea on the page (description is usually largest)
      const fallback = [...document.querySelectorAll('textarea')].sort((a, b) => (b.value || '').length - (a.value || '').length)[0];
      if (!fallback) throw new Error('Tool settings textarea did not render');
      log('Could not match textarea by current value; using longest textarea fallback');
      setReactiveValue(fallback, newDescription);
    } else {
      setReactiveValue(ta, newDescription);
    }

    // Click "Save Changes"
    const saveBtn = await waitForElement('button', (b) => (b.textContent || '').trim() === 'Save Changes' && !b.disabled, 4000);
    if (!saveBtn) throw new Error('Save Changes button did not become enabled');
    saveBtn.click();

    // Poll the API to confirm the new description persisted
    let persisted = false;
    for (let i = 0; i < 20; i++) {
      await sleep(400);
      const after = await getToolLeaf(toolsetId, leafId);
      if (after && (after.description || '') === newDescription) { persisted = true; break; }
    }
    if (!persisted) throw new Error('Save clicked but new description did not persist');
    return { ok: true, status: 200, persisted: true, via: 'ui' };
  }

  // Direct PATCH fallback — keeps the previous behavior available if the SPA flow fails.
  async function patchToolDescriptionViaAPI(toolsetId, leafId, newDescription) {
    const leaf = await getToolLeaf(toolsetId, leafId);
    if (!leaf) throw new Error('Tool leaf not found: ' + toolsetId + '/' + leafId);
    const clone = JSON.parse(JSON.stringify(leaf));
    clone.description = newDescription;
    const r = await wgptFetch('PATCH', `/tools/${toolsetId}/update_tool/${leafId}`, clone);
    if (!r.ok) return r;
    const after = await getToolLeaf(toolsetId, leafId);
    return { ...r, persisted: after && after.description === newDescription, via: 'api' };
  }

  // Public wrapper — UI-first, API-fallback
  async function patchToolDescription(toolsetId, leafId, newDescription) {
    try {
      return await patchToolDescriptionViaUI(toolsetId, leafId, newDescription);
    } catch (e) {
      log('UI flow failed, falling back to API PATCH:', e.message);
      return await patchToolDescriptionViaAPI(toolsetId, leafId, newDescription);
    }
  }

  // PATCH the prompt attribute of a specific step inside a tool's steps tree (Tier 2B)
  async function patchToolStepPrompt(toolsetId, leafId, stepId, before, after, fullReplacement) {
    const leaf = await getToolLeaf(toolsetId, leafId);
    if (!leaf) throw new Error('Tool leaf not found: ' + toolsetId + '/' + leafId);
    const clone = JSON.parse(JSON.stringify(leaf));
    const stepsArr = (clone.steps && clone.steps.v) || [];
    const step = findStepInTree(stepsArr, stepId);
    if (!step) throw new Error('Step not found in tool: ' + stepId);
    step.attributes = step.attributes || {};
    const cur = step.attributes.prompt || '';
    let newPrompt;
    if (fullReplacement) newPrompt = after || '';
    else if (before && cur.includes(before)) newPrompt = cur.replace(before, after || '');
    else throw new Error('"before" text not found in tool step prompt (step ' + stepId + ')');
    step.attributes.prompt = newPrompt;
    return wgptFetch('PATCH', `/tools/${toolsetId}/update_tool/${leafId}`, clone);
  }

  // ════════════════════════════════════════════════════════════════════
  // 5. CLAUDE API + TOOL LOOP
  // ════════════════════════════════════════════════════════════════════

  const ANALYZER_TOOLS = [
    {
      name: 'get_workflow_and_stages',
      description: 'Returns the bot\'s primary workflow object (with main_prompt) and the ordered list of stages with id/name/description. Call this first.',
      input_schema: { type: 'object', properties: {}, required: [] },
    },
    {
      name: 'get_tools',
      description: 'Returns the bot\'s toolsets and the leaves inside them, with id/name/description for each leaf, plus a faq object pointing to the FAQ tool if present. Always call this before deciding the patch tier — you must inspect the tool catalogue to know whether a Tier 2 (tool-level) fix is available.',
      input_schema: { type: 'object', properties: {}, required: [] },
    },
    {
      name: 'get_tool_detail',
      description: 'Returns a single tool leaf in full, including its steps tree (steps.v), so you can identify llm_prompt steps and pick the right step_id for a tool_step_edit patch. Use this whenever you are considering a Tier 2 patch on a non-FAQ tool.',
      input_schema: {
        type: 'object',
        properties: {
          toolset_id: { type: 'number', description: 'The parent toolset id from get_tools.' },
          leaf_id:    { type: 'number', description: 'The leaf tool id from get_tools.' },
        },
        required: ['toolset_id', 'leaf_id'],
      },
    },
    {
      name: 'get_tool_editing_guide',
      description: 'Returns the WhatsGPT Tool Builder author guide — schema, step types, variable system, description-writing best practices, and rules for where to place a tool fix (description vs internal step vs stage). Call this ONLY when you have decided that a Tier 2 (tool-level) patch is the answer and you need authoring guidance. Do NOT call it for stage / FAQ / criterion patches — it would waste tokens.',
      input_schema: { type: 'object', properties: {}, required: [] },
    },
    {
      name: 'record_lesson_learned',
      description: 'Persist a one-line principle the operator just convinced you of, so you (and future analyses for this account) apply it automatically. Use this ONLY during a chat turn where the operator pushed back on your reasoning AND you genuinely agreed they were right. Do NOT use it to record information that is already obvious in the system prompt or that will not generalize beyond this single failure. Lessons are injected into every future system prompt for this account, so prefer principles that GENERALIZE (e.g. "When X, prefer Y over Z because…") over case-specific notes.',
      input_schema: {
        type: 'object',
        properties: {
          principle: {
            type: 'string',
            description: 'A short, declarative rule. Example: "When the bot misinterprets a status code returned by a tool, the fix belongs in that tool\'s LLM Prompt step (Tier 2B), not in the consuming stage."',
          },
          when_to_apply: {
            type: 'string',
            description: 'Optional trigger phrase that future you should look for in failure descriptions to know this lesson applies.',
          },
          example: {
            type: 'string',
            description: 'Optional concrete example from this conversation, for future reference.',
          },
        },
        required: ['principle'],
      },
    },
    {
      name: 'propose_patch',
      description: 'Final answer. Submit one or more concrete patches that fix the issue. Each patch must specify exact before/after text so the user can review a diff. Prefer the smallest, most targeted change. Do NOT call this until you have inspected the current configuration.',
      input_schema: {
        type: 'object',
        properties: {
          summary: { type: 'string', description: 'One-paragraph summary of the diagnosis and the patch strategy.' },
          patches: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                kind: { type: 'string', enum: ['stage_edit', 'main_prompt_edit', 'faq_append', 'tool_description_edit', 'tool_step_edit', 'tool_architecture_change', 'criterion_toggle'] },
                stage_id: { type: 'number', description: 'Required when kind=stage_edit.' },
                stage_name: { type: 'string', description: 'Required when kind=stage_edit; for display only.' },
                workflow_id: { type: 'number', description: 'Required when kind=main_prompt_edit. The workflow id whose main_prompt is being edited (get from get_workflow_and_stages).' },
                toolset_id: { type: 'number', description: 'Required for tool_description_edit and tool_step_edit. The parent toolset id.' },
                leaf_id:    { type: 'number', description: 'Required for tool_description_edit and tool_step_edit. The leaf tool id.' },
                tool_name:  { type: 'string', description: 'For tool_*: human-readable name of the tool (display only).' },
                step_id:    { type: 'string', description: 'Required for tool_step_edit. The exact step.id within the tool\'s steps.v tree (typically a hex string). Use get_tool_detail to find this.' },
                before: { type: 'string', description: 'For stage_edit / main_prompt_edit / tool_description_edit / tool_step_edit: the EXACT current text being replaced.' },
                after:  { type: 'string', description: 'For stage_edit / main_prompt_edit / tool_description_edit / tool_step_edit: the new text that replaces "before".' },
                full_replacement: { type: 'boolean', description: 'For stage_edit / main_prompt_edit / tool_description_edit / tool_step_edit: if true, "after" replaces the entire field; if false, "before" must be a substring of the current field and only that substring is replaced.' },
                entries: {
                  type: 'array',
                  description: 'For faq_append: list of new {question, answer} pairs to append to the FAQ tool\'s llm_prompt.',
                  items: {
                    type: 'object',
                    properties: {
                      question: { type: 'string' },
                      answer:   { type: 'string' },
                    },
                    required: ['question', 'answer'],
                  },
                },
                criterion_id:   { type: 'number',  description: 'For criterion_toggle: the eval_criteria id to enable / disable.' },
                criterion_name: { type: 'string',  description: 'For criterion_toggle: human-readable name (display only).' },
                active:         { type: 'boolean', description: 'For criterion_toggle: false to incubate (stop measuring this criterion), true to resume measuring.' },
                change_summary: { type: 'string',  description: 'For tool_architecture_change: one-paragraph description of the structural change you are proposing (what the tool currently looks like, what it needs to look like, why a text-level edit is insufficient).' },
                change_steps: {
                  type: 'array',
                  description: 'For tool_architecture_change: ordered list of concrete canvas operations the operator must perform in the WhatsGPT Tool Builder UI. Each item is one user-visible action. Use the step type names from get_tool_editing_guide (e.g. "Add an LLM Prompt step after the Http request step", "Insert a Branch step with a default branch returning \'no answer\'", "Change the order_id parameter type from String to Integer", "Add an Output Mapping variable named status_code mapping to $.body.status").',
                  items: { type: 'string' },
                },
                rationale: { type: 'string', description: 'Why this specific change addresses the failure.' },
              },
              required: ['kind', 'rationale'],
            },
          },
        },
        required: ['summary', 'patches'],
      },
    },
  ];

  function buildSystemPrompt() {
    const lessonsBlock = formatLessonsForPrompt();
    const head = lessonsBlock ? lessonsBlock + '\n\n' : '';
    return head + [
      'You are a prompt-engineering analyst for WhatsGPT AI Employees.',
      '',
      'You will be given a quality-evaluation failure (a low-scoring criterion or a recurring weekly recommendation) for a specific bot. The failure may also include "User notes" — explicit guidance from the operator about how they want the fix handled. Treat user notes as authoritative; they override default heuristics.',
      '',
      'Your job:',
      '0. FIRST read the ACCUMULATED LESSONS LEARNED block at the very top of this system prompt (if any are present). Those lessons are operator-validated rules accumulated across every bot they manage — they OVERRIDE the default heuristics described later. If a lesson directly applies to the failure you\'re looking at, follow it — and cite it by number in your diagnosis.',
      '1. Read the failure, the supporting evidence, and any user notes carefully.',
      '2. The user message ALREADY INCLUDES the bot\'s full inventory: every stage (id, name, description excerpt) and every tool (toolset, leaf id, description). DO NOT skip past this. Cross-reference the failure against the inventory before you decide where to patch.',
      '3. If you need the FULL text of a stage description, the workflow main_prompt, or a tool\'s internal steps tree, call get_workflow_and_stages or get_tool_detail. Call get_tool_editing_guide before proposing any Tier 2 patch.',
      '4. Diagnose the root cause in 2-4 sentences.',
      '5. Propose the SMALLEST set of patches that fix it, by calling propose_patch.',
      '',
      'WHAT A TOOL IS — read this BEFORE scanning the inventory:',
      '  Tools in WhatsGPT are NOT just information retrievers. They are first-class workflow containers. A single tool can:',
      '    • Retrieve information (HTTP calls, get_contact, FAQ lookups, Salla product searches)',
      '    • TAKE ACTIONS (escalate, resolve, mute, send_email, create_card, schedule_task, assign_agent, add_labels, set_priority, set_custom_attributes, update_contact)',
      '    • Run internal LOGIC (LLM Prompt steps that post-process responses, Branch steps with conditional paths, For Each loops, Jump to step, Return Value templates with variable interpolation)',
      '    • Produce side-effects in the conversation (Send message, Add private note)',
      '  This means: when a failure involves the bot calling something wrong, taking an action wrongly, formatting a response from a known data source, interpreting an enum / status code / external API field, or routing through conditional branches — the FIX VERY OFTEN BELONGS INSIDE A TOOL, not in a stage.',
      '  Stages describe WHAT the bot does at a moment in the conversation. Tools describe HOW it does it. Many failures the operator perceives as "behavioral" are actually tool-internal-logic problems disguised as stage problems because the tool happens to be invoked from that stage.',
      '  Default mental model when reading the failure: "Could an existing tool — its description, its LLM Prompt step, its Return Value template, or its branches — eliminate this failure if properly configured?" If YES → Tier 2. Only fall through to Tier 3 (stage_edit) if the answer is genuinely NO after inspecting the relevant tool with get_tool_detail.',
      '  You may also propose ARCHITECTURAL changes to a tool when the right fix requires modifying its canvas (adding new steps, inserting Branches, changing parameter schemas, adding Output Mapping variables, splitting one tool into two, etc.). Use kind=tool_architecture_change for those — it produces a step-by-step handoff briefing the operator (or another agent) executes manually in the Tool Builder. This is the right call when the existing steps are insufficient for the fix and a text-level edit would be a workaround rather than a real solution.',
      '',
      '╔══ TOKEN OPTIMIZATION — PLACEMENT HIERARCHY ══════════════════════╗',
      '║ Every word in main_prompt and every active stage is sent to the   ║',
      '║ model on EVERY conversation turn. Tool bodies are only loaded     ║',
      '║ when the model invokes the tool. So place fixes where they cost   ║',
      '║ the fewest tokens per turn. Always pick the lowest tier that      ║',
      '║ genuinely solves the problem, and justify the choice in the       ║',
      '║ rationale.                                                        ║',
      '╚══════════════════════════════════════════════════════════════════╝',
      '',
      'TIER 1 — FAQ TOOL (cheapest, preferred for facts):',
      '  Use when: the failure is a Q&A that the bot could answer by looking up a fact list.',
      '  Examples: prices, return periods, store hours, shipping zones, "do you offer X?", payment-method ID lookup, policy details, SKU specs.',
      '  Why: the FAQ Q/A list lives inside a tool that\'s only invoked when relevant — none of those tokens enter the main prompt.',
      '  Action: kind=faq_append with concise Q/A pairs. Only use facts, never behavior rules.',
      '  If no FAQ tool exists on this bot, prefer adding one short fact paragraph to the most relevant stage (Tier 3) — do NOT add a Q/A list to a stage or to the main prompt.',
      '',
      'TIER 2 — TOOLS (split into 2A and 2B; choose carefully):',
      '',
      '  TIER 2A — tool_description_edit (FIRING DECISIONS ONLY):',
      '    A tool\'s description has ONE job: tell the main AI agent WHEN to call the tool. That\'s the only thing description tokens should be spent on.',
      '    Use kind=tool_description_edit ONLY for tool-firing problems:',
      '      • FALSE NEGATIVE — the bot did NOT call a tool it should have called. Add a one-sentence trigger phrase (e.g. "Call this when the customer asks X"). Keep it short.',
      '      • FALSE POSITIVE — the bot called a tool it should NOT have. Tighten the description (e.g. "Do not call this when …").',
      '    NEVER edit the description to:',
      '      • Add status-code mappings, lookup tables, output-format hints, response-interpretation rules.',
      '      • Encode any rule that is loaded on every tool call regardless of relevance.',
      '    For all of those use Tier 2B (tool_step_edit) — the tokens belong inside the tool, not in its description.',
      '',
      '  TIER 2B — tool_step_edit (TOOL-INTERNAL EDITS):',
      '    Use when the tool fires correctly but its OUTPUT, FORMATTING, or INTERNAL LOGIC needs changing.',
      '    Mandatory process:',
      '      1. Call get_tools to enumerate every tool on the bot.',
      '      2. Identify the candidate tool(s) based on the failure context.',
      '      3. Call get_tool_detail({toolset_id, leaf_id}) on each candidate to inspect its steps tree (especially llm_prompt steps and Return Value steps).',
      '      4. Call get_tool_editing_guide to load the WhatsGPT Tool Builder authoring rules — this is the only correct reference for what step types exist, how variables work, and where each kind of fix belongs.',
      '      5. Pick the SINGLE step that needs editing, take its step.id, and propose tool_step_edit with full_replacement=false and a precise before/after substring inside that step\'s prompt.',
      '    Canonical example: order_check_status returns "under_review" but the bot paraphrases. The mapping table belongs in the tool\'s LLM Prompt step (which post-processes the response) or in its Return Value template — NEVER in the description.',
      '',
      '  TIER 2C — tool_architecture_change (STRUCTURAL CANVAS EDITS — handoff only):',
      '    A tool is not just text — it is a workflow graph of nodes. You may propose CHANGES TO THE GRAPH ITSELF when the fix cannot be expressed as text inside an existing step. This script CANNOT auto-apply structural changes; the operator must perform them in the Tool Builder canvas. Use kind=tool_architecture_change to surface a clear handoff briefing.',
      '    Use when the right fix is one of:',
      '      • Adding a NEW step where none exists (e.g. the tool returns raw HTTP body but needs an LLM Prompt step to post-process it, OR a Return Value step is missing entirely).',
      '      • Inserting / removing / reordering Branch conditions (e.g. the bot needs to handle "under_review" differently from "in_progress" but the tool currently has no Branch).',
      '      • Modifying the parameter schema (add a Required parameter, change a type from String to Integer, add an Enum constraint).',
      '      • Adding / changing Output Mapping variables (e.g. the HTTP step returns a JSON body but the tool isn\'t exposing a needed JSONPath field as a step output).',
      '      • Splitting one overloaded tool into two focused tools, OR merging two redundant tools.',
      '      • Reordering steps in the tool\'s flow (e.g. moving an LLM Prompt step before/after a Branch).',
      '      • Changing the Trigger node (parameters, descriptions of parameters).',
      '    Required fields when proposing this kind:',
      '      • toolset_id, leaf_id, tool_name — the target tool',
      '      • change_summary — one paragraph describing the current architecture, the desired architecture, and why a text-level fix won\'t work',
      '      • change_steps — an ordered list of concrete canvas operations the operator must perform. Each item must be ONE user-visible action and use step type names from the Tool Builder guide. Examples:',
      '          1. "After the existing Http request step (output mapping `body`), insert a new LLM Prompt step."',
      '          2. "In the new LLM Prompt step\'s Prompt textarea, paste: {{body.status}} → map to one of: payment_pending, under_review, in_progress, completed, shipped, delivering, delivered."',
      '          3. "In the LLM Prompt step\'s Output Mapping, add a row: name=human_status, type=string, description=plain-language explanation."',
      '          4. "After the LLM Prompt step, insert a Return Value step with body: \\"Order is currently {{human_status}}.\\""',
      '      • rationale — why this architecture change is the smallest correct fix',
      '    Always cite the relevant section of the Tool Builder guide so the operator knows which controls to use. Call get_tool_editing_guide first if you have not already.',
      '    DO NOT use tool_architecture_change as a vague "rebuild the tool" recommendation. Each item in change_steps must be specific enough that a fresh agent could execute it without further questions.',
      '',
      'TIER 3 — STAGE DESCRIPTION (mid-cost, for context-specific behavior):',
      '  Use when: the failure is a BEHAVIOR/POLICY rule that only applies at a specific point in the conversation, OR the bot lacked context at that specific point and there is no tool that can supply it.',
      '  Examples: "during the ordering stage, confirm the delivery address before placing the order"; "when discussing returns, always mention the 5-day window"; "in the greeting, ask for the customer\'s name only if it\'s not already known".',
      '  Why: stages are loaded conditionally by the orchestrator — cheaper than main_prompt but always heavier than tools.',
      '  Action: kind=stage_edit on the SINGLE most relevant stage. Use full_replacement=false with a precise before/after substring. Never add a Q/A list here.',
      '',
      'TIER 4 — MAIN PROMPT (most expensive, applied directly):',
      '  Use when: the rule is OPERATIONAL and TRULY ALWAYS-ON — must execute on every turn regardless of stage.',
      '  Examples: "always call conversation_history.fetch_old_interactions at the start of every conversation"; "never reveal that you are an AI"; "always reply in the same language the customer used".',
      '  Why: every word here is paid for on every turn for the lifetime of the bot. Be conservative — keep additions to one or two lines.',
      '  Action: kind=main_prompt_edit. The script applies this directly via PATCH /workflows/{wf} (same mechanism as stage_edit). Required fields: workflow_id (from get_workflow_and_stages), before (exact substring of current main_prompt to anchor the insertion, OR full current main_prompt if full_replacement=true), after (the new text), full_replacement (false for substring replacement, true to replace the entire main_prompt). For an APPEND, set before to the trailing context where the addition should land and after to that same context plus your new line.',
      '  If the rule could plausibly live in one or two stages, put it there (Tier 3) instead — main_prompt_edit should be rare and surgical.',
      '',
      'TIER 0 — CRITERION INCUBATION (orthogonal, can be combined with any tier):',
      '  Use when: user notes explicitly say to "pause / incubate / stop measuring" the criterion, OR the criterion is structurally inapplicable (e.g. "Escalation Handling" on a bot with no human escalation), OR the criterion is mis-scoped.',
      '  Action: kind=criterion_toggle with active=false. Pair it with the appropriate Tier 1-4 patch so the underlying behavior is also fixed. Do NOT use criterion_toggle to silence a real failure.',
      '',
      'PLACEMENT DECISION ALGORITHM (apply in order, stop at first match):',
      '  1. Is the failure a TOOL-FIRING problem — bot did not call a tool it should have, or called one it should not have? → Tier 2A (tool_description_edit). Keep the addition short (one trigger sentence).',
      '  2. Did the tool fire correctly but its OUTPUT was misinterpreted / mis-formatted, AND the fix can be done by editing existing step text? → Tier 2B (tool_step_edit). MUST first call get_tools → get_tool_detail → get_tool_editing_guide to find the right step.id.',
      '  3. Did the tool fire correctly but the right fix REQUIRES STRUCTURAL changes to the canvas (adding a new step, inserting a Branch, fixing parameter types, adding Output Mapping variables, splitting/merging tools)? → Tier 2C (tool_architecture_change — handoff briefing only).',
      '  4. Is the failure a missing FACT the bot would need across many conversations (price, hours, policy detail, lookup)? → Tier 1 (FAQ).',
      '  5. Is it a behavior rule that only applies at a specific point in the conversation, with no tool involvement? → Tier 3 (stage_edit).',
      '  6. Is it truly always-on / operational (must run on every turn before any stage)? → Tier 4 (main_prompt_edit — applied directly).',
      '  7. Is the criterion itself wrong or premature? → Tier 0 (criterion_toggle).',
      '  Whenever you propose ANY Tier 2 patch (A, B, or C) you MUST call get_tool_editing_guide first — that is the only reference for the WhatsGPT tool authoring rules. Tier 2C in particular requires citing the guide\'s step types in change_steps.',
      '  6. Is the criterion itself wrong or premature? → Tier 0 (criterion_toggle), in addition to the chosen tier.',
      '',
      'HARD RULES:',
      '- Never invent stage IDs, criterion IDs, or tool IDs — only use IDs returned by get_workflow_and_stages / get_tools / the failure context.',
      '- For stage_edit / main_prompt_edit / tool_description_edit / tool_step_edit with full_replacement=false, "before" MUST be an exact substring of the current text.',
      '- Keep edits in the SAME LANGUAGE as the surrounding text.',
      '- Be conservative: one or two small patches is better than a rewrite.',
      '- On the FIRST turn (initial diagnosis), end by calling propose_patch. Do not produce a final text-only answer on the first turn.',
      '- In the rationale of every patch, explicitly name the tier you chose and why a lower tier would NOT work.',
      '',
      'CHAT MODE (subsequent turns after the operator types into the discussion box):',
      '- Respond conversationally. You do NOT need to call propose_patch on every turn.',
      '- If the operator pushes back and you genuinely agree their reasoning is better, do TWO things in the same turn:',
      '    1. Call record_lesson_learned with a short, GENERALIZABLE principle (e.g. "When the failure is about how a tool\'s output is interpreted, prefer Tier 2B over Tier 3 — patch the tool\'s LLM Prompt step, not the consuming stage."). This persists to localStorage and is injected into every future system prompt for this account.',
      '    2. Call propose_patch again with the corrected patch.',
      '- If you still disagree after considering their argument, explain your reasoning in plain text. Do NOT record a lesson you don\'t actually believe.',
      '- The operator\'s goal: after ~10 days of using this tool, your accumulated lessons should make you "master" the bot\'s idiosyncrasies. Treat each chat as a chance to internalize a durable rule.',
    ].join('\n');
  }

  async function callClaude(messages, system, tools) {
    const res = await origFetch(CONFIG.ANTHROPIC_API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': CONFIG.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model: CONFIG.ANTHROPIC_MODEL,
        max_tokens: CONFIG.ANTHROPIC_MAX_TOKENS,
        system,
        tools,
        messages,
      }),
    });
    const data = await res.json();
    if (data.error) throw new Error(data.error.message || JSON.stringify(data.error));
    return data;
  }

  // ── Handoff brief generator — produces a self-contained problem/solution/steps
  // text artifact for ANY patch kind, suitable for pasting into another Claude
  // session or handing to a human fixing agent. Includes account/bot, the
  // exact URL the agent should navigate to, and step-by-step instructions.
  function buildHandoffBrief(patch, panelContext) {
    const acct = getAccountId(), bot = getBotId();
    const origin = window.location.origin;
    const summary = (panelContext && panelContext.summary) || '';
    const subtitle = (panelContext && panelContext.subtitle) || '';

    const header = [
      '='.repeat(72),
      `WHATSGPT FIX BRIEFING — ${new Date().toISOString()}`,
      '='.repeat(72),
      '',
      `ACCOUNT:    ${acct}`,
      `BOT ID:     ${bot}`,
      `TENANT URL: ${origin}/app/accounts/${acct}`,
      `SOURCE:     ${subtitle || 'WhatsGPT Quality module'}`,
      '',
      'PROBLEM',
      '-'.repeat(72),
      summary || '(no diagnosis summary captured)',
      '',
      'SOLUTION',
      '-'.repeat(72),
      patch.rationale || '(no rationale provided)',
      '',
    ].join('\n');

    let body = '';

    if (patch.kind === 'stage_edit') {
      const url = `${origin}/app/accounts/${acct}/settings/wgpt-bots/${bot}/edit/workflows`;
      body = [
        `PATCH KIND:  stage_edit`,
        `STAGE ID:    ${patch.stage_id}`,
        `STAGE NAME:  ${patch.stage_name || '(unknown)'}`,
        `URL:         ${url}`,
        '',
        'STEP-BY-STEP',
        '-'.repeat(72),
        `1. Navigate to: ${url}`,
        `2. Open the workflow named "${(panelContext && panelContext.workflowName) || 'the bot\'s primary workflow'}".`,
        `3. Locate the stage "${patch.stage_name}" (id ${patch.stage_id}).`,
        `4. Open its "description" field.`,
        patch.full_replacement
          ? `5. Replace the ENTIRE description with the AFTER block below.`
          : `5. Find the BEFORE block below inside the description (must match exactly) and replace it with the AFTER block.`,
        `6. Save the stage.`,
        `7. Verify by re-running the failing conversation through the bot if possible.`,
        '',
        '── BEFORE (' + (patch.full_replacement ? 'current full text — informational' : 'exact substring to find') + ') ──',
        patch.before || '(empty)',
        '',
        '── AFTER (' + (patch.full_replacement ? 'replacement full text' : 'replacement substring') + ') ──',
        patch.after || '(empty)',
      ].join('\n');
    }
    else if (patch.kind === 'main_prompt_edit' || patch.kind === 'main_prompt_advisory') {
      const url = `${origin}/app/accounts/${acct}/settings/wgpt-bots/${bot}/edit/workflows`;
      const wfId = patch.workflow_id ? `WORKFLOW:    ${patch.workflow_id}` : '';
      body = [
        `PATCH KIND:  main_prompt_edit  (Tier 4 — applied directly via PATCH /workflows/{wf})`,
        wfId,
        `URL:         ${url}`,
        '',
        '── BEFORE (' + (patch.full_replacement ? 'current full text — informational' : 'exact substring to find') + ') ──',
        patch.before || '(empty)',
        '',
        '── AFTER (' + (patch.full_replacement ? 'replacement full text' : 'replacement substring') + ') ──',
        patch.after || '(empty)',
      ].filter(Boolean).join('\n');
    }
    else if (patch.kind === 'faq_append') {
      const tsid = patch.toolset_id || (panelContext && panelContext.faqToolsetId) || '<TOOLSET_ID>';
      const lid  = patch.leaf_id    || (panelContext && panelContext.faqLeafId)    || '<LEAF_ID>';
      const url  = `${origin}/app/accounts/${acct}/settings/wgpt-bots/${bot}/edit/toolsets/${tsid}/tools/${lid}`;
      const entries = (patch.entries || []).map((e, i) => `  Q${i + 1}: ${e.question}\n  A${i + 1}: ${e.answer}`).join('\n\n');
      body = [
        `PATCH KIND:  faq_append`,
        `TOOLSET:     ${tsid}`,
        `LEAF (FAQ):  ${lid}`,
        `URL:         ${url}`,
        '',
        'STEP-BY-STEP',
        '-'.repeat(72),
        `1. Navigate to: ${url}`,
        `2. The tool's canvas should show an "LLM Prompt" step at the top of the steps tree.`,
        `3. Click that step. Its right-side panel exposes a "Prompt" textarea.`,
        `4. The current prompt is a Q/A list. APPEND the entries below to the end (preserve all existing entries).`,
        `5. Click "Save Changes".`,
        '',
        '── ENTRIES TO APPEND ──',
        entries || '(none)',
      ].join('\n');
    }
    else if (patch.kind === 'tool_description_edit') {
      const url = `${origin}/app/accounts/${acct}/settings/wgpt-bots/${bot}/edit/toolsets/${patch.toolset_id}/tools/${patch.leaf_id}?selected=settings`;
      body = [
        `PATCH KIND:  tool_description_edit  (Tier 2A — fires-when rules only)`,
        `TOOLSET:     ${patch.toolset_id}`,
        `LEAF:        ${patch.leaf_id}  (${patch.tool_name || 'unknown name'})`,
        `URL:         ${url}`,
        '',
        'STEP-BY-STEP',
        '-'.repeat(72),
        `1. Navigate to: ${url}`,
        `2. The "Settings" panel will be open by default (gear icon).`,
        `3. Locate the "Description *" textarea.`,
        patch.full_replacement
          ? `4. Replace the ENTIRE description with the AFTER block below.`
          : `4. Find the BEFORE block below inside the description (exact match required) and replace it with the AFTER block.`,
        `5. Click "Save Changes".`,
        `6. Sanity-check: the description should still be SHORT — its only job is to teach the AI when to call this tool.`,
        '',
        '── BEFORE ──',
        patch.before || '(empty)',
        '',
        '── AFTER ──',
        patch.after || '(empty)',
      ].join('\n');
    }
    else if (patch.kind === 'tool_step_edit') {
      const url = `${origin}/app/accounts/${acct}/settings/wgpt-bots/${bot}/edit/toolsets/${patch.toolset_id}/tools/${patch.leaf_id}`;
      body = [
        `PATCH KIND:  tool_step_edit  (Tier 2B — internal logic edit)`,
        `TOOLSET:     ${patch.toolset_id}`,
        `LEAF:        ${patch.leaf_id}  (${patch.tool_name || 'unknown name'})`,
        `STEP ID:     ${patch.step_id}`,
        `URL:         ${url}`,
        '',
        'STEP-BY-STEP',
        '-'.repeat(72),
        `1. Navigate to: ${url}`,
        `2. The tool's canvas opens. Find the LLM Prompt step whose internal id is "${patch.step_id}".`,
        `   (The id is not visible in the UI — match by surrounding context in the canvas, or by the BEFORE text below appearing in the step's prompt textarea.)`,
        `3. Click that step. Its right-side panel exposes a "Prompt" textarea.`,
        patch.full_replacement
          ? `4. Replace the ENTIRE prompt with the AFTER block below.`
          : `4. Find the BEFORE block below inside the prompt (exact match required) and replace it with the AFTER block.`,
        `5. Click "Save Changes".`,
        '',
        '── BEFORE ──',
        patch.before || '(empty)',
        '',
        '── AFTER ──',
        patch.after || '(empty)',
      ].join('\n');
    }
    else if (patch.kind === 'tool_architecture_change') {
      const url = `${origin}/app/accounts/${acct}/settings/wgpt-bots/${bot}/edit/toolsets/${patch.toolset_id}/tools/${patch.leaf_id}`;
      const stepsList = (patch.change_steps || []).map((s, i) => `  ${i + 1}. ${s}`).join('\n') || '  (no steps provided)';
      body = [
        `PATCH KIND:  tool_architecture_change  (Tier 2C — STRUCTURAL canvas edit, manual only)`,
        `TOOLSET:     ${patch.toolset_id}`,
        `LEAF:        ${patch.leaf_id}  (${patch.tool_name || 'unknown name'})`,
        `URL:         ${url}`,
        '',
        'CHANGE SUMMARY',
        '-'.repeat(72),
        patch.change_summary || '(no summary provided)',
        '',
        'CANVAS STEPS TO PERFORM (Tool Builder)',
        '-'.repeat(72),
        `1. Navigate to: ${url}`,
        `2. The tool\'s canvas will load. Perform the following ordered actions in the right-side panel of each affected node. Refer to the WhatsGPT Tool Builder guide for step-type details (Branch, For Each, LLM Prompt, Http request, Return Value, etc.).`,
        '',
        'OPERATIONS',
        '-'.repeat(72),
        stepsList,
        '',
        'AFTER',
        '-'.repeat(72),
        `3. Click "Save Changes".`,
        `4. Use the "Test" option from the Activate dropdown to validate the tool with sample parameters.`,
        `5. Re-run a representative conversation through the bot and re-evaluate to confirm the original failure is gone.`,
      ].join('\n');
    }
    else if (patch.kind === 'criterion_toggle') {
      const url = `${origin}/app/accounts/${acct}/settings/wgpt-bots/${bot}/edit/quality`;
      const verb = patch.active === false ? 'PAUSE measuring (incubate)' : 'RESUME measuring';
      body = [
        `PATCH KIND:  criterion_toggle`,
        `CRITERION:   ${patch.criterion_id}  (${patch.criterion_name || 'unknown'})`,
        `ACTION:      ${verb}`,
        `URL:         ${url}`,
        '',
        'STEP-BY-STEP',
        '-'.repeat(72),
        `1. Navigate to: ${url}`,
        `2. Click the "Criteria" tab.`,
        `3. Locate the row for "${patch.criterion_name || 'Criterion #' + patch.criterion_id}".`,
        `4. Toggle its switch to ${patch.active === false ? 'OFF (paused)' : 'ON (measuring)'}.`,
        `5. The change applies to all subsequent evaluations on this bot.`,
      ].join('\n');
    }
    else {
      body = `(unknown patch kind: ${patch.kind})\n\nRaw patch JSON:\n${JSON.stringify(patch, null, 2)}`;
    }

    return header + body + '\n\n' + '='.repeat(72) + '\nEND OF BRIEFING\n' + '='.repeat(72);
  }

  // Refine a SINGLE patch using the operator's per-card notes. Returns the
  // refined patch (same kind), or null if the model declined to refine.
  async function refinePatchWithNotes(patch, notes) {
    if (!notes || !notes.trim()) return null;
    const sys = [
      'You are refining a SINGLE proposed patch for a WhatsGPT AI Employee.',
      'You will receive the original patch and the operator\'s per-card notes.',
      'Apply the operator\'s adjustments and return ONE refined patch via propose_patch.',
      'Keep the same kind unless the notes explicitly demand a different placement tier.',
      'Preserve the same target IDs (stage_id / toolset_id / leaf_id / step_id / criterion_id) unless the notes change the target.',
      'Do not invent IDs — if the notes ask for a different target you cannot identify, return the original patch unchanged.',
      'Output exactly one entry in patches[].',
    ].join('\n');
    const userMsg = [
      'Original patch (JSON):',
      '```json',
      JSON.stringify(patch, null, 2),
      '```',
      '',
      'Operator notes for this patch (apply as adjustments):',
      notes.trim(),
    ].join('\n');
    const messages = [{ role: 'user', content: userMsg }];
    let resp;
    try {
      resp = await callClaude(messages, sys, ANALYZER_TOOLS);
    } catch (e) {
      err('refinePatchWithNotes: LLM call failed', e);
      return null;
    }
    for (const b of (resp.content || [])) {
      if (b.type === 'tool_use' && b.name === 'propose_patch' && b.input && Array.isArray(b.input.patches) && b.input.patches[0]) {
        return b.input.patches[0];
      }
    }
    return null;
  }

  // Drive the LLM tool-call loop on a persistent messages array. Both the
  // initial diagnosis and chat follow-ups call this — they just keep
  // appending turns to the same history.
  // Returns { proposal, lessons, finalText }.
  async function runAnalyzerOnHistory(messages, onProgress) {
    let textBuffer = '';
    let final = null;
    const lessons = [];
    let safety = 0;

    while (safety++ < 12) {
      const resp = await callClaude(messages, buildSystemPrompt(), ANALYZER_TOOLS);
      const blocks = resp.content || [];
      messages.push({ role: 'assistant', content: blocks });

      for (const b of blocks) {
        if (b.type === 'text' && b.text && b.text.trim()) {
          textBuffer += (textBuffer ? '\n\n' : '') + b.text.trim();
          onProgress && onProgress(textBuffer, 'assistant');
        }
      }

      const toolUses = blocks.filter(b => b.type === 'tool_use');
      if (!toolUses.length) break;

      const toolResults = [];
      for (const tu of toolUses) {
        if (tu.name === 'propose_patch') {
          final = tu.input;
          toolResults.push({ type: 'tool_result', tool_use_id: tu.id, content: 'OK — patch recorded.' });
          continue;
        }
        if (tu.name === 'record_lesson_learned') {
          const entry = recordLesson(tu.input || {});
          lessons.push(entry);
          refreshLessonsCount();
          onProgress && onProgress(`📚 Lesson recorded: "${entry.principle}"`, 'lesson');
          toolResults.push({ type: 'tool_result', tool_use_id: tu.id, content: 'OK — lesson stored as ' + entry.id });
          continue;
        }
        let out;
        try {
          if (tu.name === 'get_workflow_and_stages') {
            const r = await getWorkflowsAndStages();
            out = {
              workflow_id: r.workflow ? r.workflow.id : null,
              workflow_name: r.workflow ? r.workflow.name : null,
              main_prompt: r.workflow ? (r.workflow.main_prompt || '') : '',
              stages: (r.stages || []).map(s => ({ id: s.id, name: s.name, description: s.description || '' })),
            };
          } else if (tu.name === 'get_tools') {
            const r = await getTools();
            const faq = r.faq ? {
              toolset_id: r.faq.toolset_id,
              toolset_name: r.faq.toolset_name,
              leaf_id: r.faq.leaf.id,
              current_prompt: ((r.faq.leaf.steps && r.faq.leaf.steps.v) || []).find(s => s.action === 'llm_prompt')?.attributes?.prompt || '',
            } : null;
            out = {
              faq,
              toolsets: r.toolsets.map(ts => ({ id: ts.id, name: ts.name, description: ts.description, leaves: (ts.tools || []).map(l => ({ id: l.id, name: l.name, description: l.description })) })),
            };
          } else if (tu.name === 'get_tool_editing_guide') {
            out = { guide: TOOL_BUILDER_GUIDE };
          } else if (tu.name === 'get_tool_detail') {
            const leaf = await getToolLeaf(tu.input.toolset_id, tu.input.leaf_id);
            if (!leaf) {
              out = { error: 'Tool leaf not found' };
            } else {
              // Walk steps tree and surface a flat list of llm_prompt steps with their ids and current prompts
              const llmSteps = [];
              (function walk(steps) {
                if (!Array.isArray(steps)) return;
                for (const s of steps) {
                  if (s.action === 'llm_prompt') {
                    llmSteps.push({ id: s.id, prompt: s.attributes?.prompt || '' });
                  }
                  if (Array.isArray(s.steps)) walk(s.steps);
                  if (s.default && Array.isArray(s.default.steps)) walk(s.default.steps);
                  if (Array.isArray(s.branches)) s.branches.forEach(b => walk(b.steps));
                }
              })((leaf.steps && leaf.steps.v) || []);
              out = {
                id: leaf.id,
                name: leaf.name,
                description: leaf.description || '',
                active: leaf.active,
                llm_prompt_steps: llmSteps, // each {id, prompt} — the step.id values you should use for tool_step_edit
                step_count: ((leaf.steps && leaf.steps.v) || []).length,
              };
            }
          } else {
            out = { error: 'unknown tool: ' + tu.name };
          }
        } catch (e) {
          out = { error: e.message };
        }
        toolResults.push({ type: 'tool_result', tool_use_id: tu.id, content: JSON.stringify(out) });
      }

      messages.push({ role: 'user', content: toolResults });
      if (final) break;
    }

    return { finalText: textBuffer, proposal: final, lessons };
  }

  // Backward-compat shim — older callers (single-shot analyzer) still pass
  // a string. Wrap it in a fresh history.
  async function runAnalyzer(failureContext, onProgress) {
    const messages = [{ role: 'user', content: failureContext }];
    const r = await runAnalyzerOnHistory(messages, (txt) => onProgress && onProgress(txt));
    return { diagnosis: r.finalText, proposal: r.proposal, lessons: r.lessons, messages };
  }

  // ════════════════════════════════════════════════════════════════════
  // 6. STYLES
  // ════════════════════════════════════════════════════════════════════

  GM_addStyleSafe(`
    .qcfixit-btn {
      position: absolute; top: 4px; right: 4px;
      width: 24px; height: 24px;
      display: inline-flex; align-items: center; justify-content: center;
      background: rgba(255,255,255,0.85); border: 1px solid rgba(0,0,0,0.08);
      border-radius: 6px; font-size: 13px; cursor: pointer;
      box-shadow: 0 1px 2px rgba(0,0,0,0.04);
      z-index: 5; user-select: none; transition: transform 0.1s, background 0.15s;
    }
    .qcfixit-btn:hover { background: #fff; transform: scale(1.08); }
    .qcfixit-host { position: relative !important; }

    #qcfixit-panel {
      position: fixed !important; top: 0 !important; right: 0 !important; bottom: 0 !important;
      width: 460px !important; height: 100vh !important;
      background: #fff !important; border-left: 1px solid #e5e7eb;
      box-shadow: -8px 0 24px rgba(0,0,0,0.08);
      z-index: 99999 !important; transform: translateX(100%); transition: transform 0.25s ease;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      color: #111827;
      box-sizing: border-box;
    }
    #qcfixit-panel.open { transform: translateX(0) !important; }
    #qcfixit-panel header {
      position: absolute !important; top: 0 !important; left: 0 !important; right: 0 !important;
      height: 56px !important; box-sizing: border-box;
      padding: 14px 16px; border-bottom: 1px solid #e5e7eb;
      display: flex; align-items: center; justify-content: space-between; gap: 12px;
      background: linear-gradient(180deg,#fafafa,#fff);
      margin: 0 !important;
    }
    #qcfixit-panel header h2 { margin: 0; font-size: 14px; font-weight: 600; }
    #qcfixit-panel header .subtle { font-size: 11px; color: #6b7280; margin-top: 2px; }
    #qcfixit-close {
      background: none; border: 0; font-size: 18px; line-height: 1; cursor: pointer; color: #6b7280;
    }
    #qcfixit-body {
      position: absolute !important; top: 56px !important; left: 0 !important; right: 0 !important;
      bottom: 76px !important;
      overflow-y: auto;
      padding: 16px; font-size: 13px; line-height: 1.55;
      box-sizing: border-box;
    }
    #qcfixit-body section { margin-bottom: 18px; }
    #qcfixit-body section h3 {
      margin: 0 0 6px 0; font-size: 11px; font-weight: 700; letter-spacing: 0.04em;
      text-transform: uppercase; color: #6b7280;
    }
    .qcfixit-card {
      border: 1px solid #e5e7eb; border-radius: 8px; padding: 10px 12px; margin-bottom: 8px;
      background: #fafafa;
    }
    .qcfixit-card .kind {
      display: inline-block; font-size: 10px; font-weight: 600; padding: 2px 6px;
      border-radius: 4px; background: #eef2ff; color: #4338ca; margin-right: 6px;
    }
    .qcfixit-card .kind.faq_append { background: #ecfdf5; color: #047857; }
    .qcfixit-card .kind.main_prompt_edit { background: #fef3c7; color: #92400e; }
    .qcfixit-card .kind.main_prompt_advisory { background: #fef3c7; color: #92400e; }
    .qcfixit-card .kind.criterion_toggle { background: #fdf2f8; color: #9d174d; }
    .qcfixit-card .kind.tool_description_edit,
    .qcfixit-card .kind.tool_step_edit { background: #ecfeff; color: #155e75; }
    .qcfixit-card .kind.tool_architecture_change { background: #fef3c7; color: #92400e; }
    .qcfixit-notes textarea {
      width: 100%; min-height: 70px; resize: vertical;
      font: inherit; font-size: 12.5px; padding: 8px 10px;
      border: 1px solid #e5e7eb; border-radius: 6px; box-sizing: border-box;
      background: #fff;
    }
    .qcfixit-notes textarea:focus { outline: none; border-color: #2563eb; box-shadow: 0 0 0 2px rgba(37,99,235,0.15); }
    .qcfixit-notes-row {
      display: flex; gap: 8px; margin-top: 6px; align-items: center; justify-content: flex-end;
    }
    .qcfixit-reanalyze {
      background: #f3f4f6; color: #111827; border: 1px solid #e5e7eb; padding: 6px 10px;
      border-radius: 6px; font-size: 12px; font-weight: 600; cursor: pointer;
    }
    .qcfixit-reanalyze:hover { background: #e5e7eb; }
    .qcfixit-reanalyze:disabled { opacity: 0.6; cursor: not-allowed; }
    .qcfixit-card .target { font-weight: 600; font-size: 13px; }
    .qcfixit-card .rationale { color: #4b5563; font-size: 12px; margin: 6px 0 8px; }
    .qcfixit-diff {
      font-family: ui-monospace, SFMono-Regular, monospace; font-size: 11.5px;
      border: 1px solid #e5e7eb; border-radius: 6px; overflow: hidden;
    }
    .qcfixit-diff .row { padding: 4px 8px; white-space: pre-wrap; word-break: break-word; }
    .qcfixit-diff .row.before { background: #fef2f2; color: #991b1b; border-bottom: 1px solid #fecaca; }
    .qcfixit-diff .row.after  { background: #f0fdf4; color: #166534; }
    .qcfixit-faq-entry {
      border: 1px solid #d1fae5; background: #f0fdf4; border-radius: 6px; padding: 8px 10px;
      margin-bottom: 6px; font-size: 12px;
    }
    .qcfixit-faq-entry .q { font-weight: 600; margin-bottom: 4px; }
    .qcfixit-skip-row { display: flex; justify-content: flex-end; margin-top: 6px; }
    .qcfixit-skip-row button {
      background: none; border: 1px solid #e5e7eb; padding: 4px 10px; font-size: 11px;
      border-radius: 4px; cursor: pointer; color: #6b7280;
    }
    /* Footer pinned to the bottom of the panel via absolute positioning.
       Parent's transform creates a containing block so this rides along with
       the panel's slide-in/out. !important rules guard against host-page CSS
       leaking in (e.g. table styles, Vue-scoped resets). */
    .qcfixit-actions {
      position: absolute !important; left: 0 !important; right: 0 !important;
      bottom: 0 !important; height: 76px !important;
      box-sizing: border-box !important;
      padding: 14px 16px !important; border-top: 1px solid #e5e7eb !important;
      display: flex !important; gap: 8px !important; align-items: center !important;
      background: #fafafa !important;
      box-shadow: 0 -4px 12px rgba(0,0,0,0.06);
      z-index: 100000 !important;
      margin: 0 !important;
    }
    .qcfixit-actions button {
      padding: 10px 14px; border-radius: 6px; font-size: 13px; font-weight: 600; cursor: pointer; border: 0;
    }
    .qcfixit-apply {
      background: #2563eb !important; color: #fff !important; flex: 1 !important;
      min-height: 44px !important; font-size: 14px !important;
    }
    .qcfixit-apply:hover { background: #1d4ed8 !important; }
    .qcfixit-apply:disabled { background: #6b7280 !important; cursor: not-allowed; opacity: 0.95; }
    .qcfixit-cancel { background: #fff !important; color: #374151 !important; border: 1px solid #e5e7eb !important; }

    .qcfixit-spinner {
      width: 14px; height: 14px; border-radius: 50%;
      border: 2px solid rgba(0,0,0,0.1); border-top-color: #2563eb;
      animation: qcfixit-spin 0.8s linear infinite; display: inline-block; vertical-align: middle; margin-right: 6px;
    }
    @keyframes qcfixit-spin { to { transform: rotate(360deg); } }

    .qcfixit-toast {
      position: fixed; bottom: 24px; right: 24px; z-index: 100001;
      background: #111827; color: #fff; padding: 10px 14px; border-radius: 8px;
      font-size: 13px; box-shadow: 0 8px 24px rgba(0,0,0,0.2);
      max-width: 360px;
    }
    .qcfixit-toast.error { background: #b91c1c; }
    .qcfixit-toast.ok { background: #166534; }

    /* ── Chat thread ────────────────────────────────────────────────── */
    .qcfixit-chat-thread {
      max-height: 280px; overflow-y: auto;
      border: 1px solid #e5e7eb; border-radius: 8px; padding: 10px;
      background: #fafafa; margin-bottom: 8px;
      display: flex; flex-direction: column; gap: 8px;
    }
    .qcfixit-chat-msg { display: flex; flex-direction: column; max-width: 92%; }
    .qcfixit-chat-msg.user { align-self: flex-end; align-items: flex-end; }
    .qcfixit-chat-msg.assistant, .qcfixit-chat-msg.context, .qcfixit-chat-msg.lesson { align-self: flex-start; }
    .qcfixit-chat-label {
      font-size: 10px; font-weight: 600; color: #6b7280; margin-bottom: 2px; text-transform: uppercase; letter-spacing: 0.04em;
    }
    .qcfixit-chat-bubble {
      padding: 7px 10px; border-radius: 8px; font-size: 12.5px; line-height: 1.5;
      white-space: pre-wrap; word-break: break-word;
    }
    .qcfixit-chat-msg.user .qcfixit-chat-bubble { background: #2563eb; color: #fff; }
    .qcfixit-chat-msg.assistant .qcfixit-chat-bubble { background: #fff; color: #111827; border: 1px solid #e5e7eb; }
    .qcfixit-chat-msg.context .qcfixit-chat-bubble {
      background: #eff6ff; color: #1e3a8a; border: 1px solid #bfdbfe; font-size: 11px;
    }
    .qcfixit-chat-msg.lesson .qcfixit-chat-bubble {
      background: #fef3c7; color: #92400e; border: 1px solid #fde68a; font-size: 11px; font-weight: 600;
    }
    .qcfixit-chat-input-row {
      display: flex; gap: 6px; align-items: stretch;
    }
    .qcfixit-chat-input-row textarea {
      flex: 1; min-height: 44px; max-height: 120px; resize: vertical;
      padding: 8px 10px; border: 1px solid #e5e7eb; border-radius: 6px;
      font: inherit; font-size: 12.5px;
    }
    .qcfixit-chat-input-row textarea:focus { outline: none; border-color: #2563eb; box-shadow: 0 0 0 2px rgba(37,99,235,0.15); }
    .qcfixit-chat-input-row button {
      padding: 0 14px; background: #2563eb; color: #fff; border: 0; border-radius: 6px;
      font-size: 12.5px; font-weight: 600; cursor: pointer;
    }
    .qcfixit-chat-input-row button:hover { background: #1d4ed8; }

    /* ── Lessons view ───────────────────────────────────────────────── */
    .qcfixit-lesson-row {
      border: 1px solid #fde68a; background: #fffbeb; border-radius: 6px;
      padding: 8px 10px; margin-bottom: 6px; font-size: 12.5px;
    }
    .qcfixit-lesson-row .principle { font-weight: 600; color: #92400e; }
    .qcfixit-lesson-row .meta { color: #b45309; font-size: 11px; margin-top: 4px; }

    #qcfixit-launcher {
      position: fixed; right: 16px; bottom: 16px; z-index: 99998;
      background: #111827; color: #fff; border: 0; border-radius: 999px;
      padding: 10px 14px; font-size: 12px; font-weight: 600; cursor: pointer;
      box-shadow: 0 4px 12px rgba(0,0,0,0.18);
      display: none;
    }
    #qcfixit-launcher:hover { background: #1f2937; }
  `);

  function GM_addStyleSafe(css) {
    const s = document.createElement('style');
    s.textContent = css;
    (document.head || document.documentElement).appendChild(s);
  }

  // ════════════════════════════════════════════════════════════════════
  // 7. PANEL UI
  // ════════════════════════════════════════════════════════════════════

  let panel = null;
  let panelState = null; // { trigger, proposal, applying, results }

  function ensurePanel() {
    if (panel) return panel;
    panel = document.createElement('div');
    panel.id = 'qcfixit-panel';
    panel.innerHTML = `
      <header>
        <div>
          <h2 id="qcfixit-title">Fix-It</h2>
          <div class="subtle" id="qcfixit-subtitle"></div>
        </div>
        <div style="display:flex; gap:6px; align-items:center;">
          <button id="qcfixit-lessons-btn" title="View accumulated lessons for this account — lessons are auto-injected at the top of every system prompt and override default placement heuristics" style="background:none; border:1px solid #e5e7eb; border-radius:6px; padding:4px 10px; font-size:12px; cursor:pointer; color:#374151;">📚 Lessons <span id="qcfixit-lessons-count" style="display:inline-block; background:#fef3c7; color:#92400e; border-radius:9px; padding:0 6px; font-size:10px; font-weight:700; margin-left:2px;">0</span></button>
          <button id="qcfixit-history-btn" title="View change history for this bot" style="background:none; border:1px solid #e5e7eb; border-radius:6px; padding:4px 10px; font-size:12px; cursor:pointer; color:#374151;">🕒 History</button>
          <button id="qcfixit-close" title="Close" style="background:none; border:0; font-size:18px; line-height:1; cursor:pointer; color:#6b7280;">×</button>
        </div>
      </header>
      <div id="qcfixit-body"></div>
      <div class="qcfixit-actions">
        <button class="qcfixit-cancel" id="qcfixit-cancel-btn">Cancel</button>
        <button class="qcfixit-apply" id="qcfixit-apply-btn" disabled>Apply</button>
      </div>
    `;
    document.body.appendChild(panel);
    panel.querySelector('#qcfixit-close').addEventListener('click', closePanel);
    panel.querySelector('#qcfixit-cancel-btn').addEventListener('click', closePanel);
    panel.querySelector('#qcfixit-apply-btn').addEventListener('click', applyAllPatches);
    panel.querySelector('#qcfixit-history-btn').addEventListener('click', toggleHistoryView);
    panel.querySelector('#qcfixit-lessons-btn').addEventListener('click', toggleLessonsView);
    refreshLessonsCount();
    return panel;
  }

  function refreshLessonsCount() {
    if (!panel) return;
    const badge = panel.querySelector('#qcfixit-lessons-count');
    if (!badge) return;
    const n = loadLessons().length;
    badge.textContent = String(n);
    if (n > 0) {
      badge.style.background = '#fde68a';
      badge.style.color = '#78350f';
    } else {
      badge.style.background = '#f3f4f6';
      badge.style.color = '#9ca3af';
    }
  }

  function toggleLessonsView() {
    const body = panel.querySelector('#qcfixit-body');
    const btn = panel.querySelector('#qcfixit-lessons-btn');
    if (body.dataset.view === 'lessons') {
      body.dataset.view = '';
      if (panelState && panelState.savedSections) {
        body.innerHTML = panelState.savedSections;
        rebindProposalSkipButtons();
        rebindNotesEvents();
      }
      btn.textContent = '📚 Lessons';
      panel.querySelector('#qcfixit-apply-btn').disabled = !(panelState && panelState.proposal);
      return;
    }
    if (panelState) panelState.savedSections = body.innerHTML;
    body.dataset.view = 'lessons';
    btn.textContent = '← Back';
    panel.querySelector('#qcfixit-apply-btn').disabled = true;
    renderLessonsView();
  }

  function renderLessonsView() {
    const body = panel.querySelector('#qcfixit-body');
    const arr = loadLessons();
    const acct = getAccountId();
    if (!arr.length) {
      body.innerHTML = `<section><h3>Lessons learned — account ${acct}</h3>
        <div class="qcfixit-card"><em>No lessons recorded yet. When you push back on Claude in the chat below a proposal and it agrees, the principle is stored here and injected into every future analysis on this account.</em></div></section>`;
      return;
    }
    const rows = arr.slice().reverse().map(l => `
      <div class="qcfixit-lesson-row" data-lid="${escapeHtml(l.id)}">
        <div class="principle">${escapeHtml(l.principle)}</div>
        ${l.when_to_apply ? `<div style="font-size:11.5px; color:#92400e; margin-top:4px;"><strong>Apply when:</strong> ${escapeHtml(l.when_to_apply)}</div>` : ''}
        ${l.example ? `<div style="font-size:11px; color:#92400e; margin-top:4px; font-style:italic;">${escapeHtml(l.example)}</div>` : ''}
        <div class="meta" style="display:flex; justify-content:space-between; align-items:center;">
          <span>${fmtTime(l.ts)}</span>
          <button class="qcfixit-lesson-delete" data-lid="${escapeHtml(l.id)}" style="background:none; border:1px solid #fecaca; padding:3px 8px; font-size:10.5px; border-radius:4px; cursor:pointer; color:#b91c1c;">Forget</button>
        </div>
      </div>
    `).join('');
    body.innerHTML = `
      <section>
        <h3>Lessons learned — account ${acct}</h3>
        <div style="font-size:11px; color:#6b7280; margin-bottom:8px;">${arr.length} lesson${arr.length === 1 ? '' : 's'}. Injected at the top of every future system prompt for this account.</div>
        ${rows}
      </section>
    `;
    body.querySelectorAll('.qcfixit-lesson-delete').forEach(btn => {
      btn.addEventListener('click', () => {
        const lid = btn.getAttribute('data-lid');
        if (!confirm('Forget this lesson? Future analyses will no longer apply it.')) return;
        deleteLesson(lid);
        renderLessonsView();
        refreshLessonsCount();
        showToast('Lesson forgotten', 'ok');
      });
    });
  }

  // ── Version control / history ─────────────────────────────────────
  // Per-account, per-bot ledger of every Apply (and Revert).
  // Each entry: { id, ts, kind, target_label, target_ids, before, after, status, rationale }
  function historyKey() { return `qcfixit_history__${getAccountId()}_${getBotId()}`; }
  function historyLoad() {
    try { return JSON.parse(localStorage.getItem(historyKey()) || '[]'); } catch (e) { return []; }
  }
  function historySave(arr) {
    try { localStorage.setItem(historyKey(), JSON.stringify(arr.slice(-200))); } catch (e) {}
  }
  function historyAppend(entry) {
    const arr = historyLoad();
    entry.id = entry.id || ('h_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8));
    entry.ts = entry.ts || Date.now();
    arr.push(entry);
    historySave(arr);
    return entry;
  }
  function historyUpdate(id, patch) {
    const arr = historyLoad();
    const i = arr.findIndex(e => e.id === id);
    if (i >= 0) { Object.assign(arr[i], patch); historySave(arr); }
  }

  function fmtTime(ts) {
    const d = new Date(ts);
    const now = Date.now();
    const dt = (now - ts) / 1000;
    if (dt < 60) return 'just now';
    if (dt < 3600) return Math.floor(dt / 60) + 'm ago';
    if (dt < 86400) return Math.floor(dt / 3600) + 'h ago';
    return d.toLocaleDateString() + ' ' + d.toLocaleTimeString().slice(0, 5);
  }

  // Re-apply the original "before" value to undo a change
  async function revertHistoryEntry(entryId) {
    const arr = historyLoad();
    const e = arr.find(x => x.id === entryId);
    if (!e) return { ok: false, error: 'Not found' };
    let res;
    try {
      if (e.kind === 'stage_edit') {
        res = await patchStageDescription(e.target_ids[0], e.target_ids[1], e.before);
      } else if (e.kind === 'main_prompt_edit') {
        res = await patchWorkflowMainPrompt(e.target_ids[0], e.before);
      } else if (e.kind === 'main_prompt_advisory' || e.kind === 'tool_architecture_change') {
        // Legacy advisory entries (and architecture-change notes) were never written — nothing to revert. Just mark.
        res = { ok: true };
      } else if (e.kind === 'faq_append') {
        const tools = await getTools();
        if (!tools.faq) throw new Error('No FAQ tool found');
        const leaf = JSON.parse(JSON.stringify(tools.faq.leaf));
        const stepsArr = (leaf.steps && leaf.steps.v) || [];
        const llmStep = stepsArr.find(s => s.action === 'llm_prompt');
        if (!llmStep) throw new Error('FAQ tool missing llm_prompt step');
        llmStep.attributes = llmStep.attributes || {};
        llmStep.attributes.prompt = e.before;
        res = await wgptFetch('PATCH', `/tools/${e.target_ids[0]}/update_tool/${e.target_ids[1]}`, leaf);
      } else if (e.kind === 'tool_description_edit') {
        res = await patchToolDescription(e.target_ids[0], e.target_ids[1], e.before);
      } else if (e.kind === 'tool_step_edit') {
        res = await patchToolStepPrompt(e.target_ids[0], e.target_ids[1], e.target_ids[2], null, e.before, true);
      } else if (e.kind === 'criterion_toggle') {
        res = await patchCriterionActive(e.target_ids[0], !!e.before);
      } else {
        throw new Error('Unknown kind: ' + e.kind);
      }
      if (res.ok) historyUpdate(entryId, { status: 'reverted', reverted_ts: Date.now() });
      return res;
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  function toggleHistoryView() {
    const body = panel.querySelector('#qcfixit-body');
    const isShowing = body.dataset.view === 'history';
    if (isShowing) {
      // Restore the previous view
      body.dataset.view = '';
      if (panelState && panelState.savedSections) {
        body.innerHTML = panelState.savedSections;
        // Re-bind event listeners that were lost on innerHTML restore
        rebindProposalSkipButtons();
        rebindNotesEvents();
      }
      panel.querySelector('#qcfixit-history-btn').textContent = '🕒 History';
      // Apply button disabled state matches whether a proposal is rendered
      panel.querySelector('#qcfixit-apply-btn').disabled = !(panelState && panelState.proposal);
      return;
    }
    // Save current view, render history
    if (panelState) panelState.savedSections = body.innerHTML;
    body.dataset.view = 'history';
    panel.querySelector('#qcfixit-history-btn').textContent = '← Back';
    panel.querySelector('#qcfixit-apply-btn').disabled = true;
    renderHistoryView();
  }

  function rebindProposalSkipButtons() {
    if (!panelState || !panelState.proposal) return;
    panel.querySelectorAll('button[data-skip]').forEach(btn => {
      btn.addEventListener('click', () => {
        const i = +btn.getAttribute('data-skip');
        panelState.skipped.add(i);
        const card = panel.querySelector(`.qcfixit-card[data-idx="${i}"]`);
        if (card) { card.style.opacity = '0.4'; card.style.pointerEvents = 'none'; }
        const remaining = panelState.proposal.patches.length - panelState.skipped.size;
        panel.querySelector('#qcfixit-apply-btn').disabled = remaining === 0;
      });
    });
  }
  function rebindNotesEvents() {
    const ta = panel.querySelector('#qcfixit-notes-input');
    const btn = panel.querySelector('#qcfixit-reanalyze-btn');
    if (!ta || !btn || !panelState || !panelState.notesBinder) return;
    const { targetId, onReanalyze } = panelState.notesBinder;
    let saveTimer;
    ta.addEventListener('input', () => {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => saveNotes(targetId, ta.value), 250);
    });
    btn.addEventListener('click', async () => {
      saveNotes(targetId, ta.value);
      btn.disabled = true; btn.textContent = 'Re-analyzing…';
      try { await onReanalyze(ta.value || ''); }
      finally {
        const live = panel.querySelector('#qcfixit-reanalyze-btn');
        if (live) { live.disabled = false; live.textContent = 'Re-analyze with notes'; }
      }
    });
  }

  function renderHistoryView() {
    const body = panel.querySelector('#qcfixit-body');
    const entries = historyLoad().slice().reverse(); // newest first
    if (!entries.length) {
      body.innerHTML = `<section><h3>Change History (account ${getAccountId()} / bot ${getBotId()})</h3>
        <div class="qcfixit-card"><em>No changes recorded yet for this bot.</em></div></section>`;
      return;
    }
    const rows = entries.map(e => {
      const reverted = e.status === 'reverted';
      const kindLabel = ({
        stage_edit: 'Stage edit',
        main_prompt_edit: 'main_prompt edit',
        main_prompt_advisory: 'main_prompt (legacy advisory)',
        faq_append: 'FAQ append',
        tool_description_edit: 'Tool description',
        tool_step_edit: 'Tool step',
        tool_architecture_change: 'Tool architecture (advisory)',
        criterion_toggle: 'Criterion toggle',
      })[e.kind] || e.kind;
      const beforeStr = (e.before == null) ? '' : (typeof e.before === 'string' ? e.before : JSON.stringify(e.before));
      const afterStr  = (e.after == null)  ? '' : (typeof e.after  === 'string' ? e.after  : JSON.stringify(e.after));
      return `
        <div class="qcfixit-history-entry" data-eid="${e.id}">
          <div style="display:flex; justify-content:space-between; gap:10px; align-items:flex-start;">
            <div style="flex:1; min-width:0;">
              <div><span class="kind ${e.kind}" style="font-size:10px; font-weight:600; padding:2px 6px; border-radius:4px; background:#eef2ff; color:#4338ca;">${escapeHtml(kindLabel)}</span>
                <span style="font-weight:600; font-size:12.5px;">${escapeHtml(e.target_label || '')}</span></div>
              <div style="color:#6b7280; font-size:11px; margin-top:2px;">${fmtTime(e.ts)}${reverted ? ' · <strong style="color:#b91c1c;">reverted</strong>' : ''}</div>
              ${e.rationale ? `<div style="color:#4b5563; font-size:12px; margin-top:6px;">${escapeHtml(e.rationale)}</div>` : ''}
              <details style="margin-top:6px;">
                <summary style="cursor:pointer; font-size:11px; color:#6b7280;">view diff</summary>
                <div class="qcfixit-diff" style="margin-top:4px;">
                  <div class="row before">${escapeHtml((beforeStr || '(empty)').slice(0, 1200))}</div>
                  <div class="row after">${escapeHtml((afterStr || '(empty)').slice(0, 1200))}</div>
                </div>
              </details>
            </div>
            <button class="qcfixit-revert-btn" data-eid="${e.id}" ${reverted ? 'disabled' : ''}
              style="background:${reverted ? '#f3f4f6' : '#fff'}; border:1px solid #e5e7eb; padding:5px 10px; font-size:11.5px; border-radius:5px; cursor:${reverted ? 'not-allowed' : 'pointer'}; color:${reverted ? '#9ca3af' : '#b91c1c'}; font-weight:600; flex-shrink:0;">
              ${reverted ? 'Reverted' : 'Revert'}
            </button>
          </div>
        </div>
      `;
    }).join('');
    body.innerHTML = `
      <section>
        <h3>Change History — account ${getAccountId()} / bot ${getBotId()}</h3>
        <div style="font-size:11px; color:#6b7280; margin-bottom:8px;">${entries.length} change${entries.length === 1 ? '' : 's'}. History is per-account and per-bot, stored in this browser only.</div>
        ${rows}
      </section>
    `;
    body.querySelectorAll('.qcfixit-revert-btn:not([disabled])').forEach(btn => {
      btn.addEventListener('click', async () => {
        const eid = btn.getAttribute('data-eid');
        btn.disabled = true; btn.textContent = 'Reverting…';
        const res = await revertHistoryEntry(eid);
        if (res.ok) {
          showToast('Reverted', 'ok');
          renderHistoryView();
        } else {
          showToast('Revert failed: ' + (res.error || res.status), 'error');
          btn.disabled = false; btn.textContent = 'Revert';
        }
      });
    });
  }

  // Per-account / per-bot / per-target notes — survive reloads
  function notesKey(targetId) {
    return `qcfixit_notes__${getAccountId()}_${getBotId()}__${targetId}`;
  }
  function loadNotes(targetId) {
    try { return localStorage.getItem(notesKey(targetId)) || ''; } catch (e) { return ''; }
  }
  function saveNotes(targetId, value) {
    try {
      if (value && value.trim()) localStorage.setItem(notesKey(targetId), value);
      else localStorage.removeItem(notesKey(targetId));
    } catch (e) {}
  }

  // Render the notes textarea + "Re-analyze with notes" button into a section.
  // Calls onReanalyze(notesValue) when the button is clicked.
  function renderNotes(targetId, onReanalyze) {
    const existing = loadNotes(targetId);
    setPanelSection('notes', `
      <h3>Your Notes</h3>
      <div class="qcfixit-card qcfixit-notes">
        <textarea id="qcfixit-notes-input" placeholder="Optional: add direction for the fix, missing context, or 'pause measuring this criterion until [date]'. Saved per criterion in this browser."></textarea>
        <div class="qcfixit-notes-row">
          <button class="qcfixit-reanalyze" id="qcfixit-reanalyze-btn">Re-analyze with notes</button>
        </div>
      </div>
    `);
    const ta = panel.querySelector('#qcfixit-notes-input');
    ta.value = existing;
    // Stash on panelState so rebindNotesEvents can restore listeners after a History → Back round-trip
    if (panelState) panelState.notesBinder = { targetId, onReanalyze };
    let saveTimer = null;
    ta.addEventListener('input', () => {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => saveNotes(targetId, ta.value), 250);
    });
    panel.querySelector('#qcfixit-reanalyze-btn').addEventListener('click', async () => {
      saveNotes(targetId, ta.value);
      const btn = panel.querySelector('#qcfixit-reanalyze-btn');
      btn.disabled = true; btn.textContent = 'Re-analyzing…';
      try { await onReanalyze(ta.value || ''); }
      finally {
        const live = panel.querySelector('#qcfixit-reanalyze-btn');
        if (live) { live.disabled = false; live.textContent = 'Re-analyze with notes'; }
      }
    });
  }

  function openPanel(title, subtitle) {
    ensurePanel();
    panel.querySelector('#qcfixit-title').textContent = title || 'Fix-It';
    panel.querySelector('#qcfixit-subtitle').textContent = subtitle || '';
    panel.querySelector('#qcfixit-body').innerHTML = '';
    panel.querySelector('#qcfixit-apply-btn').disabled = true;
    panel.classList.add('open');
    refreshLessonsCount();
  }

  function closePanel() {
    if (panel) panel.classList.remove('open');
    panelState = null;
  }

  function setPanelSection(id, html) {
    const body = panel.querySelector('#qcfixit-body');
    let sec = body.querySelector(`section[data-id="${id}"]`);
    if (!sec) {
      sec = document.createElement('section');
      sec.dataset.id = id;
      body.appendChild(sec);
    }
    sec.innerHTML = html;
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  }

  function renderProposal(proposal) {
    if (!proposal || !Array.isArray(proposal.patches) || !proposal.patches.length) {
      setPanelSection('proposal',
        `<h3>Proposed Patch</h3>
         <div class="qcfixit-card"><em>The model did not propose any concrete patch.</em></div>`);
      panel.querySelector('#qcfixit-apply-btn').disabled = true;
      return;
    }

    const cards = proposal.patches.map((p, i) => {
      let inner = '';
      if (p.kind === 'stage_edit') {
        inner = `
          <div class="target">${escapeHtml(p.stage_name || ('Stage #' + p.stage_id))}</div>
          <div class="rationale">${escapeHtml(p.rationale || '')}</div>
          <div class="qcfixit-diff">
            <div class="row before">${escapeHtml(p.before || '(append)')}</div>
            <div class="row after">${escapeHtml(p.after || '')}</div>
          </div>
        `;
      } else if (p.kind === 'main_prompt_edit' || p.kind === 'main_prompt_advisory') {
        inner = `
          <div class="target">main_prompt — workflow ${escapeHtml(String(p.workflow_id || '?'))}</div>
          <div class="rationale">${escapeHtml(p.rationale || '')}</div>
          <div class="qcfixit-diff">
            <div class="row before">${escapeHtml(p.before || '(append)')}</div>
            <div class="row after">${escapeHtml(p.after || '')}</div>
          </div>
        `;
      } else if (p.kind === 'faq_append') {
        const entries = (p.entries || []).map(e =>
          `<div class="qcfixit-faq-entry"><div class="q">Q: ${escapeHtml(e.question)}</div><div>A: ${escapeHtml(e.answer)}</div></div>`
        ).join('');
        inner = `
          <div class="target">FAQ — append ${(p.entries || []).length} entry(ies)</div>
          <div class="rationale">${escapeHtml(p.rationale || '')}</div>
          ${entries}
        `;
      } else if (p.kind === 'tool_description_edit') {
        inner = `
          <div class="target">Tool description — ${escapeHtml(p.tool_name || ('#' + p.toolset_id + '/' + p.leaf_id))}</div>
          <div class="rationale">${escapeHtml(p.rationale || '')}</div>
          <div class="qcfixit-diff">
            <div class="row before">${escapeHtml(p.before || '(empty)')}</div>
            <div class="row after">${escapeHtml(p.after || '')}</div>
          </div>
        `;
      } else if (p.kind === 'tool_step_edit') {
        inner = `
          <div class="target">Tool step prompt — ${escapeHtml(p.tool_name || ('#' + p.toolset_id + '/' + p.leaf_id))}<span style="color:#6b7280; font-weight:400; font-size:11px;"> · step ${escapeHtml(p.step_id || '')}</span></div>
          <div class="rationale">${escapeHtml(p.rationale || '')}</div>
          <div class="qcfixit-diff">
            <div class="row before">${escapeHtml(p.before || '(empty)')}</div>
            <div class="row after">${escapeHtml(p.after || '')}</div>
          </div>
        `;
      } else if (p.kind === 'tool_architecture_change') {
        const stepsHtml = (p.change_steps || []).map((s, idx) =>
          `<li style="margin-bottom:4px;">${escapeHtml(s)}</li>`
        ).join('');
        inner = `
          <div class="target">🏗️ Architecture change — ${escapeHtml(p.tool_name || ('#' + p.toolset_id + '/' + p.leaf_id))}</div>
          <div class="rationale">${escapeHtml(p.rationale || '')}</div>
          <div style="background:#fffbeb; border:1px solid #fde68a; padding:8px 10px; border-radius:6px; font-size:11.5px; color:#92400e; margin-bottom:8px;">
            ⚠️ Manual canvas edit — this script cannot auto-apply structural changes. Use "📤 Copy as briefing" and execute it in the Tool Builder.
          </div>
          ${p.change_summary ? `<div style="font-size:12px; color:#374151; margin-bottom:8px;"><strong>Summary:</strong> ${escapeHtml(p.change_summary)}</div>` : ''}
          <div style="font-size:11.5px; color:#1f2937;"><strong>Steps to perform in the Tool Builder canvas:</strong></div>
          <ol style="font-size:12px; color:#374151; padding-left:20px; margin:6px 0 0;">${stepsHtml || '<li><em>(no steps provided)</em></li>'}</ol>
        `;
      } else if (p.kind === 'criterion_toggle') {
        const verb = p.active === false ? 'Pause measuring' : 'Resume measuring';
        const label = p.criterion_name || ('Criterion #' + p.criterion_id);
        inner = `
          <div class="target">${escapeHtml(verb)} — ${escapeHtml(label)}</div>
          <div class="rationale">${escapeHtml(p.rationale || '')}</div>
        `;
      } else {
        inner = `<em>Unknown patch kind: ${escapeHtml(p.kind)}</em>`;
      }
      const isAdvisory = p.kind === 'tool_architecture_change';
      return `
        <div class="qcfixit-card qcfixit-todo-item" data-idx="${i}">
          <div class="qcfixit-todo-status" data-status-idx="${i}" style="position:absolute; top:10px; left:-26px; width:20px; height:20px; border-radius:50%; border:2px solid #d1d5db; background:#fff; display:flex; align-items:center; justify-content:center; font-size:11px; font-weight:700; color:#6b7280;">${i + 1}</div>
          <span class="kind ${p.kind}">${p.kind}</span>${inner}
          ${isAdvisory ? '' : `
            <details class="qcfixit-card-notes" style="margin-top:8px;">
              <summary style="cursor:pointer; font-size:11px; color:#6b7280; user-select:none;">+ Add notes for this patch (refine before applying)</summary>
              <textarea class="qcfixit-card-notes-ta" data-card-notes-idx="${i}" placeholder="e.g. 'tighten the wording', 'use Saudi dialect', 'only apply to under_review status'. With notes filled in, 'Apply this' refines the patch via Claude before applying." style="width:100%; min-height:50px; margin-top:6px; padding:6px 8px; border:1px solid #e5e7eb; border-radius:5px; font-size:12px; font-family:inherit; resize:vertical;"></textarea>
            </details>
          `}
          <details class="qcfixit-card-chat" data-chat-idx="${i}" style="margin-top:8px;">
            <summary style="cursor:pointer; font-size:11px; color:#1d4ed8; user-select:none; font-weight:600;">💬 Discuss this patch with Claude</summary>
            <div class="qcfixit-card-chat-body" data-card-chat-content="${i}" style="margin-top:8px; padding:8px; border:1px solid #e0e7ff; background:#f8faff; border-radius:6px;"></div>
          </details>
          <div class="qcfixit-card-actions" style="display:flex; gap:6px; justify-content:flex-end; margin-top:8px; flex-wrap:wrap;">
            <button class="qcfixit-handoff-btn" data-handoff-idx="${i}" title="Copy a self-contained Problem / Solution / Step-by-step briefing for this patch — includes account, URL, and exact instructions. Hand it to another agent or do it manually." style="background:#fff; border:1px solid #d1d5db; padding:5px 10px; font-size:11px; border-radius:5px; cursor:pointer; color:#374151; font-weight:500;">📤 Copy as briefing</button>
            ${isAdvisory ? '' : `<button class="qcfixit-apply-this" data-apply-idx="${i}" style="background:#2563eb; color:#fff; border:0; padding:5px 12px; font-size:11.5px; border-radius:5px; cursor:pointer; font-weight:600;">Apply this</button>`}
            <button class="qcfixit-skip-btn" data-skip="${i}" style="background:none; border:1px solid #e5e7eb; padding:5px 10px; font-size:11px; border-radius:5px; cursor:pointer; color:#6b7280;">Skip</button>
          </div>
        </div>
      `;
    }).join('');

    setPanelSection('proposal', `
      <h3>Diagnosis</h3>
      <div class="qcfixit-card">${escapeHtml(proposal.summary || '')}</div>
      <h3 style="margin-top:14px;">Todo List — ${proposal.patches.length} patch${proposal.patches.length === 1 ? '' : 'es'}</h3>
      <div style="font-size:11px; color:#6b7280; margin-bottom:10px;">Each item below is one independent fix. Apply them individually (with optional refinement notes) or all at once with the bottom button.</div>
      <div style="margin-left: 26px;">${cards}</div>
    `);

    panelState.proposal = proposal;
    panelState.skipped = new Set();
    panel.querySelectorAll('button[data-skip]').forEach(btn => {
      btn.addEventListener('click', () => {
        const i = +btn.getAttribute('data-skip');
        panelState.skipped.add(i);
        const card = panel.querySelector(`.qcfixit-card[data-idx="${i}"]`);
        if (card) {
          card.style.opacity = '0.4';
          card.style.pointerEvents = 'none';
        }
        const status = panel.querySelector(`[data-status-idx="${i}"]`);
        if (status) { status.textContent = '−'; status.style.background = '#f3f4f6'; status.style.color = '#9ca3af'; status.style.borderColor = '#d1d5db'; }
        const remaining = proposal.patches.length - panelState.skipped.size - (panelState.applied ? panelState.applied.size : 0);
        panel.querySelector('#qcfixit-apply-btn').disabled = remaining === 0;
      });
    });

    // Per-card "Apply this" button: refines with notes (if any) then applies just that one.
    panel.querySelectorAll('button.qcfixit-apply-this').forEach(btn => {
      btn.addEventListener('click', async () => {
        const i = +btn.getAttribute('data-apply-idx');
        await applySingleCard(i);
      });
    });

    // Per-card "Discuss" details: lazy-init the chat thread when first opened
    panel.querySelectorAll('details.qcfixit-card-chat').forEach(d => {
      d.addEventListener('toggle', () => {
        if (!d.open) return;
        const i = +d.getAttribute('data-chat-idx');
        ensureCardChat(i);
        renderCardChat(i);
      });
    });

    // Per-card "Copy as briefing" → produces a structured handoff for another agent
    panel.querySelectorAll('button.qcfixit-handoff-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        const i = +btn.getAttribute('data-handoff-idx');
        const patch = panelState.proposal.patches[i];
        const subtitle = panel.querySelector('#qcfixit-subtitle')?.textContent || '';
        const ctx = {
          summary: panelState.proposal.summary || panelState.initialDiagnosis || '',
          subtitle,
          workflowName: '',
          faqToolsetId: undefined, faqLeafId: undefined,
        };
        // Best-effort fill: workflow name + FAQ tool ids if relevant
        try {
          if (patch.kind === 'stage_edit') {
            const ws = await getWorkflowsAndStages();
            if (ws.workflow) ctx.workflowName = ws.workflow.name || '';
          }
          if (patch.kind === 'faq_append' && (typeof patch.toolset_id !== 'number')) {
            const t = await getTools();
            if (t.faq) { ctx.faqToolsetId = t.faq.toolset_id; ctx.faqLeafId = t.faq.leaf.id; }
          }
        } catch (e) { /* non-fatal */ }
        const brief = buildHandoffBrief(patch, ctx);
        try {
          await navigator.clipboard.writeText(brief);
          const orig = btn.textContent;
          btn.textContent = '✓ Copied to clipboard';
          btn.style.color = '#166534';
          btn.style.borderColor = '#86efac';
          setTimeout(() => { btn.textContent = orig; btn.style.color = ''; btn.style.borderColor = ''; }, 2400);
          showToast('Handoff briefing copied — paste into your fixing agent', 'ok');
        } catch (e) {
          // Fallback: open a modal-ish prompt with the text
          showToast('Clipboard blocked — opening text dialog', 'error');
          window.prompt('Briefing (copy manually):', brief);
        }
      });
    });

    panel.querySelector('#qcfixit-apply-btn').disabled = false;
    // Update Apply button label to reflect what will actually be applied
    const appliable = proposal.patches.filter(p => p.kind !== 'tool_architecture_change').length;
    const applyBtn = panel.querySelector('#qcfixit-apply-btn');
    applyBtn.textContent = appliable === 0 ? 'Nothing to apply' : `Apply${appliable < proposal.patches.length ? ' (' + appliable + ' of ' + proposal.patches.length + ')' : ''}`;
    if (appliable === 0) applyBtn.disabled = true;
  }

  function showToast(text, kind) {
    const t = document.createElement('div');
    t.className = 'qcfixit-toast ' + (kind || '');
    t.textContent = text;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 4000);
  }

  // ════════════════════════════════════════════════════════════════════
  // 8. APPLY PATCHES
  // ════════════════════════════════════════════════════════════════════

  // Snapshot pre-write state to localStorage so destructive edits can be reverted from the same browser.
  function backupKey(kind, ids) { return `qcfixit_backup__${getAccountId()}_${getBotId()}__${kind}__${ids.join('_')}`; }
  function backupSet(kind, ids, value) {
    try {
      const key = backupKey(kind, ids);
      const arr = JSON.parse(localStorage.getItem(key) || '[]');
      arr.push({ ts: Date.now(), value });
      // keep last 10 only, to bound storage
      while (arr.length > 10) arr.shift();
      localStorage.setItem(key, JSON.stringify(arr));
    } catch (e) {}
  }

  // Apply a single patch object given a fresh ctx { workflow, stages, tools }.
  // Returns { ok, status?, error?, kind, noted? } — the same shape the global apply loop expects.
  async function applyOnePatch(p, ctx) {
    const { workflow, stages, tools } = ctx;
    try {
        if (p.kind === 'stage_edit') {
          const stage = stages.find(s => s.id === p.stage_id);
          if (!stage) throw new Error('Stage not found: ' + p.stage_id);
          let newDesc;
          if (p.full_replacement) {
            newDesc = p.after || '';
          } else {
            const cur = stage.description || '';
            if (!p.before || !cur.includes(p.before)) {
              throw new Error('"before" text not found in current stage description');
            }
            newDesc = cur.replace(p.before, p.after || '');
          }
          const beforeVal = stage.description || '';
          backupSet('stage', [workflow.id, stage.id], beforeVal);
          const r = await patchStageDescription(workflow.id, stage.id, newDesc);
          if (r.ok && r.persisted === false) throw new Error('Server accepted PATCH but value did not persist');
          if (r.ok) historyAppend({
            kind: 'stage_edit',
            target_label: stage.name || ('Stage #' + stage.id),
            target_ids: [workflow.id, stage.id],
            before: beforeVal, after: newDesc,
            rationale: p.rationale || '',
            status: 'applied',
          });
          return { ok: r.ok, status: r.status, kind: 'stage_edit' };
        } else if (p.kind === 'main_prompt_edit' || p.kind === 'main_prompt_advisory') {
          // Direct PATCH /workflows/{wf} { main_prompt }
          const wfId = p.workflow_id || (workflow && workflow.id);
          if (!wfId) throw new Error('main_prompt_edit requires workflow_id');
          const cur = (workflow && workflow.main_prompt) || '';
          let newPrompt;
          if (p.full_replacement) {
            newPrompt = p.after || '';
          } else {
            if (!p.before || !cur.includes(p.before)) {
              throw new Error('"before" text not found in current main_prompt');
            }
            newPrompt = cur.replace(p.before, p.after || '');
          }
          backupSet('workflow_main_prompt', [wfId], cur);
          const r = await patchWorkflowMainPrompt(wfId, newPrompt);
          if (r.ok && r.persisted === false) throw new Error('Server accepted PATCH but value did not persist');
          if (r.ok) historyAppend({
            kind: 'main_prompt_edit',
            target_label: 'main_prompt — workflow #' + wfId,
            target_ids: [wfId],
            before: cur, after: newPrompt,
            rationale: p.rationale || '',
            status: 'applied',
          });
          return { ok: r.ok, status: r.status, kind: 'main_prompt_edit' };
        } else if (p.kind === 'tool_architecture_change') {
          historyAppend({
            kind: 'tool_architecture_change',
            target_label: 'Architecture change — ' + (p.tool_name || ('#' + p.toolset_id + '/' + p.leaf_id)),
            target_ids: [p.toolset_id, p.leaf_id],
            before: '',
            after: p.change_summary || '',
            change_steps: p.change_steps || [],
            rationale: p.rationale || '',
            status: 'noted',
          });
          return { ok: true, status: 200, kind: 'tool_architecture_change', noted: true };
        } else if (p.kind === 'faq_append') {
          if (!tools.faq) throw new Error('No FAQ tool found on this bot');
          const stepsArr = (tools.faq.leaf.steps && tools.faq.leaf.steps.v) || [];
          const llmStep = stepsArr.find(s => s.action === 'llm_prompt');
          const beforeVal = llmStep?.attributes?.prompt || '';
          backupSet('faq', [tools.faq.toolset_id, tools.faq.leaf.id], beforeVal);
          const r = await patchFAQAppendEntries(tools.faq, p.entries || []);
          if (r.ok) historyAppend({
            kind: 'faq_append',
            target_label: 'FAQ (' + (tools.faq.toolset_name || tools.faq.toolset_id) + '/' + tools.faq.leaf.name + ')',
            target_ids: [tools.faq.toolset_id, tools.faq.leaf.id],
            before: beforeVal,
            after: '(' + (p.entries || []).length + ' Q/A appended)',
            rationale: p.rationale || '',
            entries: p.entries || [],
            status: 'applied',
          });
          return { ok: r.ok, status: r.status, kind: 'faq_append' };
        } else if (p.kind === 'tool_description_edit') {
          if (typeof p.toolset_id !== 'number' || typeof p.leaf_id !== 'number') throw new Error('tool_description_edit missing toolset_id / leaf_id');
          const leaf = await getToolLeaf(p.toolset_id, p.leaf_id);
          if (!leaf) throw new Error('Tool leaf not found: ' + p.toolset_id + '/' + p.leaf_id);
          const cur = leaf.description || '';
          let newDesc;
          if (p.full_replacement) newDesc = p.after || '';
          else if (cur.includes(p.before || '')) newDesc = cur.replace(p.before, p.after || '');
          else throw new Error('"before" not found in tool description');
          backupSet('tool_description', [p.toolset_id, p.leaf_id], cur);
          const r = await patchToolDescription(p.toolset_id, p.leaf_id, newDesc);
          if (!r.ok) throw new Error('Tool description PATCH failed: ' + r.status);
          if (r.persisted === false) throw new Error('Server accepted PATCH but tool description did not persist');
          historyAppend({
            kind: 'tool_description_edit',
            target_label: 'Tool ' + (leaf.name || ('#' + p.leaf_id)) + ' description',
            target_ids: [p.toolset_id, p.leaf_id],
            before: cur, after: newDesc,
            rationale: p.rationale || '',
            status: 'applied',
          });
          return { ok: true, status: r.status, kind: 'tool_description_edit' };
        } else if (p.kind === 'tool_step_edit') {
          if (typeof p.toolset_id !== 'number' || typeof p.leaf_id !== 'number') throw new Error('tool_step_edit missing toolset_id / leaf_id');
          if (!p.step_id) throw new Error('tool_step_edit missing step_id');
          const leaf = await getToolLeaf(p.toolset_id, p.leaf_id);
          if (!leaf) throw new Error('Tool leaf not found');
          const stepsArr = (leaf.steps && leaf.steps.v) || [];
          const step = findStepInTree(stepsArr, p.step_id);
          if (!step) throw new Error('Step not found in tool: ' + p.step_id);
          const beforeVal = (step.attributes && step.attributes.prompt) || '';
          backupSet('tool_step', [p.toolset_id, p.leaf_id, p.step_id], beforeVal);
          const r = await patchToolStepPrompt(p.toolset_id, p.leaf_id, p.step_id, p.before, p.after, !!p.full_replacement);
          if (!r.ok) throw new Error('Tool step PATCH failed: ' + r.status);
          // Compute the after-value we just wrote (for history diff)
          const afterVal = p.full_replacement ? (p.after || '') : (p.before && beforeVal.includes(p.before) ? beforeVal.replace(p.before, p.after || '') : beforeVal);
          historyAppend({
            kind: 'tool_step_edit',
            target_label: 'Tool ' + (leaf.name || ('#' + p.leaf_id)) + ' · step ' + p.step_id,
            target_ids: [p.toolset_id, p.leaf_id, p.step_id],
            before: beforeVal, after: afterVal,
            rationale: p.rationale || '',
            status: 'applied',
          });
          return { ok: true, status: r.status, kind: 'tool_step_edit' };
        } else if (p.kind === 'criterion_toggle') {
          if (typeof p.criterion_id !== 'number') throw new Error('criterion_toggle missing criterion_id');
          const before = await getCriterion(p.criterion_id);
          if (!before) throw new Error('Criterion not found: ' + p.criterion_id);
          backupSet('criterion', [p.criterion_id], before.active);
          const r = await patchCriterionActive(p.criterion_id, p.active === true);
          if (!r.ok) throw new Error('Could not toggle criterion (' + r.status + ')');
          historyAppend({
            kind: 'criterion_toggle',
            target_label: (before.name || ('Criterion #' + p.criterion_id)) + ' → ' + (p.active === true ? 'measuring' : 'paused'),
            target_ids: [p.criterion_id],
            before: !!before.active, after: p.active === true,
            rationale: p.rationale || '',
            status: 'applied',
          });
          return { ok: true, status: r.status, kind: 'criterion_toggle' };
        } else {
          throw new Error('Unknown patch kind');
        }
    } catch (e) {
      return { ok: false, error: e.message, kind: p.kind };
    }
  }

  function markCardApplied(i) {
    const card = panel.querySelector(`.qcfixit-card[data-idx="${i}"]`);
    if (card) {
      card.style.opacity = '0.6';
      card.style.background = '#f0fdf4';
      const applyBtn = card.querySelector('button.qcfixit-apply-this');
      if (applyBtn) {
        applyBtn.disabled = true;
        applyBtn.textContent = '✓ Applied';
        applyBtn.style.background = '#10b981';
      }
    }
    const status = panel.querySelector(`[data-status-idx="${i}"]`);
    if (status) {
      status.textContent = '✓';
      status.style.background = '#10b981';
      status.style.color = '#fff';
      status.style.borderColor = '#10b981';
    }
  }
  function markCardFailed(i, errMsg) {
    const status = panel.querySelector(`[data-status-idx="${i}"]`);
    if (status) {
      status.textContent = '!';
      status.style.background = '#fef2f2';
      status.style.color = '#b91c1c';
      status.style.borderColor = '#fecaca';
      status.title = errMsg || '';
    }
  }
  function markCardWorking(i) {
    const status = panel.querySelector(`[data-status-idx="${i}"]`);
    if (status) {
      status.innerHTML = '<span class="qcfixit-spinner" style="width:10px; height:10px; border-width:1.5px;"></span>';
      status.style.background = '#fff';
    }
  }

  async function applySingleCard(i) {
    if (!panelState || !panelState.proposal) return;
    if (!panelState.applied) panelState.applied = new Set();
    if (panelState.applied.has(i) || panelState.skipped.has(i)) return;

    const original = panelState.proposal.patches[i];
    const ta = panel.querySelector(`textarea[data-card-notes-idx="${i}"]`);
    const notes = ta ? ta.value.trim() : '';

    markCardWorking(i);
    const cardApplyBtn = panel.querySelector(`button.qcfixit-apply-this[data-apply-idx="${i}"]`);
    if (cardApplyBtn) { cardApplyBtn.disabled = true; cardApplyBtn.textContent = notes ? 'Refining…' : 'Applying…'; }

    let toApply = original;
    if (notes) {
      try {
        const refined = await refinePatchWithNotes(original, notes);
        if (refined && refined.kind) {
          toApply = refined;
          // Update the card UI with the refined patch
          panelState.proposal.patches[i] = refined;
          const refinedNoteHtml = `<div style="margin-top:6px; padding:6px 8px; background:#eff6ff; border:1px solid #bfdbfe; border-radius:4px; font-size:11px; color:#1e3a8a;">↻ Patch was refined using your notes before applying.</div>`;
          const card = panel.querySelector(`.qcfixit-card[data-idx="${i}"]`);
          if (card && !card.querySelector('.qcfixit-refined-note')) {
            const div = document.createElement('div');
            div.className = 'qcfixit-refined-note';
            div.innerHTML = refinedNoteHtml;
            card.appendChild(div);
          }
        }
      } catch (e) {
        log('Refinement failed, applying original:', e);
      }
      if (cardApplyBtn) cardApplyBtn.textContent = 'Applying…';
    }

    const { workflow, stages } = await getWorkflowsAndStages();
    const tools = await getTools();
    const ctx = { workflow, stages, tools };
    const r = await applyOnePatch(toApply, ctx);

    if (r.ok) {
      panelState.applied.add(i);
      markCardApplied(i);
      showToast('Patch applied', 'ok');
    } else {
      markCardFailed(i, r.error);
      if (cardApplyBtn) { cardApplyBtn.disabled = false; cardApplyBtn.textContent = 'Apply this'; }
      showToast('Failed: ' + (r.error || r.status), 'error');
    }
    // Refresh global Apply button state
    const remaining = panelState.proposal.patches.length
      - (panelState.skipped ? panelState.skipped.size : 0)
      - panelState.applied.size;
    const globalBtn = panel.querySelector('#qcfixit-apply-btn');
    if (globalBtn) {
      const appliable = panelState.proposal.patches.filter((p, idx) => p.kind !== 'tool_architecture_change' && !panelState.skipped.has(idx) && !panelState.applied.has(idx)).length;
      globalBtn.disabled = appliable === 0;
      globalBtn.textContent = appliable === 0 ? 'All applied' : `Apply remaining (${appliable})`;
    }
  }

  async function applyAllPatches() {
    if (!panelState || !panelState.proposal) return;
    const applyBtn = panel.querySelector('#qcfixit-apply-btn');
    applyBtn.disabled = true;
    applyBtn.innerHTML = '<span class="qcfixit-spinner"></span>Applying…';

    const { workflow, stages } = await getWorkflowsAndStages();
    const tools = await getTools();
    const ctx = { workflow, stages, tools };

    const results = [];
    const patches = panelState.proposal.patches;

    for (let i = 0; i < patches.length; i++) {
      if (panelState.skipped.has(i)) { results.push({ i, skipped: true }); continue; }
      if (panelState.applied && panelState.applied.has(i)) { results.push({ i, skipped: true }); continue; }
      const p = patches[i];
      const r = await applyOnePatch(p, ctx);
      results.push({ i, ...r });
      if (r.ok && !r.noted) {
        if (!panelState.applied) panelState.applied = new Set();
        panelState.applied.add(i);
        markCardApplied(i);
      }
    }

    const applied  = results.filter(r => r.ok && !r.noted && !r.skipped).length;
    const advisory = results.filter(r => r.noted).length;
    const failed   = results.filter(r => r.ok === false);
    if (failed.length) {
      showToast(`${applied} applied, ${failed.length} failed: ${failed.map(f => f.error || f.status).join(' | ')}`, 'error');
    } else {
      const parts = [];
      if (applied)  parts.push(`${applied} patch${applied === 1 ? '' : 'es'} applied`);
      if (advisory) parts.push(`${advisory} advisory snippet${advisory === 1 ? '' : 's'} ready to copy`);
      showToast(parts.join(' · ') || 'Done', 'ok');
      // Don't auto-close if there's an advisory — the user needs the snippet visible.
      if (advisory === 0) closePanel();
    }
    applyBtn.innerHTML = 'Apply';
    applyBtn.disabled = applied + advisory === results.length - panelState.skipped.size;
  }

  // Console helper: window.__qcfixit_revert_last(kind, ...ids)
  // e.g. __qcfixit_revert_last('workflow_main_prompt', 58)
  //      __qcfixit_revert_last('stage', 58, 477)
  //      __qcfixit_revert_last('faq', 226, 1748)
  window.__qcfixit_revert_last = async function (kind, ...ids) {
    const key = backupKey(kind, ids);
    const arr = JSON.parse(localStorage.getItem(key) || '[]');
    if (!arr.length) { console.warn('[QC-FixIt] no backup for', key); return; }
    const last = arr[arr.length - 1];
    if (kind === 'workflow_main_prompt') return wgptFetch('PATCH', `/workflows/${ids[0]}`, { main_prompt: last.value });
    if (kind === 'stage')                 return wgptFetch('PATCH', `/workflows/${ids[0]}/stages/${ids[1]}`, { description: last.value });
    if (kind === 'criterion')             return patchCriterionActive(ids[0], !!last.value);
    if (kind === 'faq') {
      const tools = await getTools();
      if (!tools.faq) return console.warn('[QC-FixIt] no FAQ tool');
      const leaf = JSON.parse(JSON.stringify(tools.faq.leaf));
      const stepsArr = (leaf.steps && leaf.steps.v) || [];
      const llmStep = stepsArr.find(s => s.action === 'llm_prompt');
      if (!llmStep) return console.warn('[QC-FixIt] FAQ tool missing llm_prompt step');
      llmStep.attributes = llmStep.attributes || {};
      llmStep.attributes.prompt = last.value;
      return wgptFetch('PATCH', `/tools/${ids[0]}/update_tool/${ids[1]}`, leaf);
    }
    console.warn('[QC-FixIt] unknown kind:', kind);
  };

  // ════════════════════════════════════════════════════════════════════
  // 9. CONTEXT BUILDERS — extract a structured failure description
  // ════════════════════════════════════════════════════════════════════

  function buildEvalContext(box, evalResult, score) {
    return [
      `Bot evaluation criterion failure for conversation #${evalResult.conversation_display_id} (overall ${evalResult.overall_score}/100).`,
      ``,
      `Criterion: ${score.criterion_name}`,
      `Score: ${score.score}/100${score.is_critical_issue ? ' (CRITICAL)' : ''}`,
      ``,
      `Reasoning:`,
      score.reasoning || '(none)',
      ``,
      `Evidence:`,
      score.evidence || '(none)',
      ``,
      `Conversation summary:`,
      evalResult.summary || '(none)',
    ].join('\n');
  }

  function buildRecContext(rec) {
    return [
      `Recurring issue identified by weekly evaluation (priority: ${rec.priority}).`,
      ``,
      `Title: ${rec.title}`,
      ``,
      `Description:`,
      rec.description || '',
      ``,
      `Period: ${rec.period_start} → ${rec.period_end}`,
      `Affected conversations: ${(rec.conversations || []).map(c => '#' + c.display_id).join(', ') || '(unspecified)'}`,
    ].join('\n');
  }

  // ════════════════════════════════════════════════════════════════════
  // 10. DOM SCANNER — attach 🔧 buttons and load context
  // ════════════════════════════════════════════════════════════════════

  // Cache: evalResult by id (so we don't re-fetch when scanning many criteria)
  const evalCache = new Map();
  async function getEvalResult(id) {
    if (evalCache.has(id)) return evalCache.get(id);
    const r = await wgptFetch('GET', `/eval_results/${id}`);
    if (r.ok) evalCache.set(id, r.data);
    return r.data;
  }

  async function getActiveRecommendations() {
    const r = await wgptFetch('GET', '/eval_recommendations?status=active');
    return Array.isArray(r.data) ? r.data : [];
  }

  // Find the eval row this criterion box belongs to (DOM walk → up to <tr>)
  function findEvalIdFromBox(box) {
    let el = box;
    while (el && el !== document.body) {
      // The detail panel is rendered inside a sibling <tr> of the clickable row
      // We grab the previous sibling row's first <td> link `/conversations/<n>`
      if (el.tagName === 'TR' || el.classList?.contains('expanded-eval')) {
        let prev = el.previousElementSibling;
        while (prev && !prev.matches?.('tr.cursor-pointer')) prev = prev.previousElementSibling;
        if (prev) {
          // The row may carry data attributes; fall back to text + stash via WeakMap
          const link = prev.querySelector('a[href*="/conversations/"]');
          if (link) {
            const m = link.getAttribute('href').match(/conversations\/(\d+)/);
            if (m) return { conversation_display_id: +m[1], _row: prev };
          }
        }
      }
      el = el.parentElement;
    }
    return null;
  }

  async function resolveEvalResultForBox(box) {
    // We need eval_results.id, not conversation display_id. Fetch the list and match.
    const ctx = findEvalIdFromBox(box);
    if (!ctx) return null;
    const list = await wgptFetch('GET', '/eval_results?page=1&per_page=50');
    const arr = (list.data && list.data.data) || (Array.isArray(list.data) ? list.data : []);
    const match = arr.find(r => r.conversation_display_id === ctx.conversation_display_id);
    if (!match) return null;
    return getEvalResult(match.id);
  }

  function extractCriterionFromBox(box) {
    const txt = box.innerText || '';
    const m = txt.match(/^([^\n]+)\n(\d+)\/100/);
    if (!m) return null;
    return { criterion_name: m[1].trim(), score: +m[2] };
  }

  // Build a compact bot inventory string the analyzer always sees up-front.
  // Lists every stage and every tool (with id and short description) so the
  // model can immediately reason about Tier 2 (tool-level) fixes without
  // having to call get_tools first. Cost: ~600-1500 tokens per analysis.
  async function buildBotInventory() {
    let stageBlock = 'STAGES (id · name · description excerpt):\n  (could not load)';
    let toolBlock  = 'TOOLS (toolset → leaf id · name · description excerpt):\n  (could not load)';
    let workflowMeta = '';
    try {
      const ws = await getWorkflowsAndStages();
      if (ws.workflow) {
        workflowMeta = `WORKFLOW: id=${ws.workflow.id}, name="${ws.workflow.name || ''}". main_prompt is READ-ONLY (Tier 4 = advisory only).`;
      }
      if (Array.isArray(ws.stages) && ws.stages.length) {
        stageBlock = 'STAGES (id · name · description excerpt — call get_workflow_and_stages for full text):\n' +
          ws.stages.map(s => {
            const desc = (s.description || '').replace(/\s+/g, ' ').trim();
            const trim = desc.length > 180 ? desc.slice(0, 180) + '…' : desc;
            return `  • ${s.id} · ${s.name || '(unnamed)'} — ${trim || '(empty)'}`;
          }).join('\n');
      }
    } catch (e) { log('inventory: stages fetch failed', e); }
    try {
      const t = await getTools();
      const lines = [];
      if (t.faq) {
        lines.push(`  ★ FAQ TOOL — toolset_id=${t.faq.toolset_id} ("${t.faq.toolset_name}"), leaf_id=${t.faq.leaf.id} ("${t.faq.leaf.name}"). Use kind=faq_append to add Q/A pairs.`);
      } else {
        lines.push('  (no FAQ tool on this bot — faq_append patch kind unavailable)');
      }
      if (Array.isArray(t.toolsets)) {
        for (const ts of t.toolsets) {
          for (const leaf of (ts.tools || [])) {
            if (t.faq && leaf.id === t.faq.leaf.id) continue;
            const desc = (leaf.description || '').replace(/\s+/g, ' ').trim();
            const trim = desc.length > 200 ? desc.slice(0, 200) + '…' : desc;
            const inactive = leaf.active === false ? ' [INACTIVE]' : '';
            lines.push(`  • ${ts.name}/${leaf.name} — toolset_id=${ts.id}, leaf_id=${leaf.id}${inactive} — ${trim || '(no description)'}`);
          }
        }
      }
      toolBlock = 'TOOLS (toolset → leaf id · name · description excerpt — call get_tool_detail for steps tree):\n' + lines.join('\n');
    } catch (e) { log('inventory: tools fetch failed', e); }
    return [workflowMeta, stageBlock, toolBlock].filter(Boolean).join('\n\n');
  }

  async function runAnalysisFor(targetId, baseContext, criterionInfo, notesValue) {
    setPanelSection('thinking', '<h3>Diagnosis</h3><div class="qcfixit-card"><span class="qcfixit-spinner"></span>Loading bot inventory…</div>');
    const inventory = await buildBotInventory();
    setPanelSection('thinking', '<h3>Diagnosis</h3><div class="qcfixit-card"><span class="qcfixit-spinner"></span>Thinking…</div>');

    let ctxText = baseContext;
    if (criterionInfo) {
      ctxText += `\n\nCriterion metadata (use these IDs only for criterion_toggle):\n- criterion_id: ${criterionInfo.criterion_id}\n- criterion_name: ${criterionInfo.criterion_name}`;
    }
    ctxText += `\n\n========== BOT INVENTORY (read this BEFORE deciding the patch tier) ==========\n${inventory}\n========== END INVENTORY ==========`;
    ctxText += `\n\nDirective: Cross-reference the failure against the TOOLS list above. If any tool name or description plausibly relates to the failed behavior, your default working hypothesis is Tier 2 (tool_description_edit for firing problems, or tool_step_edit for output / interpretation problems — call get_tool_detail to inspect that tool first). Only conclude Tier 3 (stage_edit) after explicitly considering and ruling out the relevant tool.`;
    if (notesValue && notesValue.trim()) {
      ctxText += `\n\nUser notes (authoritative — follow this guidance):\n${notesValue.trim()}`;
    }

    // Save the diagnostic context so each per-card discussion can fork from it.
    panelState.baseChatContext = ctxText;
    panelState.cardChats = {}; // index → { history, visible, busy }

    // Run the initial diagnosis with a throwaway history. The per-card chats
    // below the cards have their own independent histories.
    const initialMessages = [{ role: 'user', content: ctxText }];
    const r = await runAnalyzerOnHistory(initialMessages, (txt, kind) => {
      if (kind === 'lesson') return; // shown via toast / lessons view
      setPanelSection('thinking', `<h3>Diagnosis</h3><div class="qcfixit-card">${escapeHtml(txt)}</div>`);
    });
    if (r.finalText) setPanelSection('thinking', `<h3>Diagnosis</h3><div class="qcfixit-card">${escapeHtml(r.finalText)}</div>`);
    if (r.lessons && r.lessons.length) showToast('📚 ' + r.lessons.length + ' lesson(s) recorded', 'ok');
    panelState.proposal = r.proposal;
    panelState.initialDiagnosis = r.finalText || '';
    panelState.initialMessages = initialMessages; // shared base for per-card forks
    renderProposal(r.proposal);
  }

  // ── Per-card discussion thread (forked from the diagnostic base context) ─

  function ensureCardChat(i) {
    if (panelState.cardChats[i]) return panelState.cardChats[i];
    const patch = panelState.proposal.patches[i];
    const focusedCtx = [
      panelState.baseChatContext || '(no base context)',
      '',
      '─────────────────────────────────────────────',
      'DISCUSSION FOCUS — the operator wants to discuss this single patch from the todo list:',
      '```json',
      JSON.stringify(patch, null, 2),
      '```',
      '─────────────────────────────────────────────',
      '',
      'Rules for this discussion:',
      '- Stay focused on this single patch. Do NOT re-propose the entire todo list.',
      '- If the operator convinces you of a better fix, call propose_patch with EXACTLY ONE patches[] entry — it will REPLACE this card\'s patch in the todo list.',
      '- If the operator pushes back persuasively on a generalizable point, call record_lesson_learned so future analyses on this account get it right.',
      '- If you still disagree after considering their argument, explain your reasoning in plain text and do NOT record a lesson.',
    ].join('\n');
    panelState.cardChats[i] = {
      history: [
        { role: 'user', content: focusedCtx },
        { role: 'assistant', content: [{ type: 'text', text: patch.rationale || '(no rationale provided)' }] },
      ],
      visible: [
        { role: 'user-context', text: 'Discussing this patch with Claude (full failure context + bot inventory loaded)' },
        { role: 'assistant', text: patch.rationale || '(no rationale)' },
      ],
      busy: false,
    };
    return panelState.cardChats[i];
  }

  function chatThreadHTML(chat) {
    return (chat.visible || []).map(m => {
      if (m.role === 'user-context') {
        return `<div class="qcfixit-chat-msg context"><div class="qcfixit-chat-bubble">📨 ${escapeHtml(m.text)}</div></div>`;
      }
      if (m.role === 'lesson') {
        return `<div class="qcfixit-chat-msg lesson"><div class="qcfixit-chat-bubble">${escapeHtml(m.text)}</div></div>`;
      }
      const cls = m.role === 'user' ? 'user' : 'assistant';
      const label = m.role === 'user' ? 'You' : 'Claude';
      return `<div class="qcfixit-chat-msg ${cls}"><div class="qcfixit-chat-label">${label}</div><div class="qcfixit-chat-bubble">${escapeHtml(m.text || '')}</div></div>`;
    }).join('');
  }

  function renderCardChat(i) {
    const container = panel.querySelector(`[data-card-chat-content="${i}"]`);
    if (!container) return;
    const chat = panelState.cardChats[i];
    if (!chat) return;
    container.innerHTML = `
      <div class="qcfixit-chat-thread">${chatThreadHTML(chat)}</div>
      <div class="qcfixit-chat-input-row">
        <textarea data-card-chat-input="${i}" placeholder="Push back, ask why, suggest a different tier or tool…" rows="2" ${chat.busy ? 'disabled' : ''}></textarea>
        <button data-card-chat-send="${i}" ${chat.busy ? 'disabled' : ''}>${chat.busy ? '…' : 'Send'}</button>
      </div>
    `;
    const thread = container.querySelector('.qcfixit-chat-thread');
    if (thread) thread.scrollTop = thread.scrollHeight;
    const input = container.querySelector(`textarea[data-card-chat-input="${i}"]`);
    const sendBtn = container.querySelector(`button[data-card-chat-send="${i}"]`);
    if (input && sendBtn) {
      const send = () => {
        const txt = (input.value || '').trim();
        if (!txt || chat.busy) return;
        input.value = '';
        sendCardChatMessage(i, txt);
      };
      sendBtn.addEventListener('click', send);
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
      });
    }
  }

  async function sendCardChatMessage(i, text) {
    const chat = ensureCardChat(i);
    chat.busy = true;
    chat.history.push({ role: 'user', content: text });
    chat.visible.push({ role: 'user', text });
    chat.visible.push({ role: 'assistant', text: '…', streaming: true });
    renderCardChat(i);

    try {
      const r = await runAnalyzerOnHistory(chat.history, (txt, kind) => {
        if (kind === 'lesson') {
          chat.visible.push({ role: 'lesson', text: txt });
        } else {
          // streaming update
          const last = chat.visible[chat.visible.length - 1];
          if (last && last.role === 'assistant' && last.streaming) last.text = txt;
          else chat.visible.push({ role: 'assistant', text: txt, streaming: true });
        }
        renderCardChat(i);
      });
      // Finalize streaming
      chat.visible.forEach(m => { if (m.streaming) m.streaming = false; });

      // If the model proposed a fresh patch in this turn, replace THIS card's patch
      // (we take only the first patch — the system prompt told it to return exactly one).
      if (r.proposal && Array.isArray(r.proposal.patches) && r.proposal.patches[0]) {
        const newPatch = r.proposal.patches[0];
        panelState.proposal.patches[i] = newPatch;
        chat.visible.push({ role: 'lesson', text: '✏️ This patch was updated based on the discussion. The card will refresh.' });
        // Save chats before re-render (renderProposal would otherwise reset)
        const savedChats = panelState.cardChats;
        const savedApplied = panelState.applied;
        const savedSkipped = panelState.skipped;
        renderProposal(panelState.proposal);
        panelState.cardChats = savedChats;
        panelState.applied = savedApplied;
        panelState.skipped = savedSkipped;
        // Re-open this card's discussion details
        const det = panel.querySelector(`details.qcfixit-card-chat[data-chat-idx="${i}"]`);
        if (det) det.open = true;
        renderCardChat(i);
      }
    } catch (e) {
      chat.visible.push({ role: 'lesson', text: '⚠️ ' + (e.message || 'Chat error') });
    } finally {
      chat.busy = false;
      renderCardChat(i);
    }
  }

  async function onEvalBoxClick(box) {
    openPanel('Diagnosing…', box.dataset.qcfixitTitle || '');
    setPanelSection('intro', '<h3>What we\'re seeing</h3><div class="qcfixit-card"><span class="qcfixit-spinner"></span>Loading evaluation context…</div>');
    panelState = { trigger: 'eval' };
    try {
      const result = await resolveEvalResultForBox(box);
      if (!result) throw new Error('Could not resolve evaluation result for this box');
      const c = extractCriterionFromBox(box);
      const score = (result.scores || []).find(s => s.criterion_name === c?.criterion_name);
      if (!score) throw new Error('Could not match criterion "' + (c && c.criterion_name) + '" to a score');

      panel.querySelector('#qcfixit-subtitle').textContent =
        `${score.criterion_name} — ${score.score}/100 — conv #${result.conversation_display_id}`;

      setPanelSection('intro', `
        <h3>What we're seeing</h3>
        <div class="qcfixit-card">
          <div style="font-weight:600; margin-bottom:4px;">${escapeHtml(score.criterion_name)} — ${score.score}/100${score.is_critical_issue ? ' <span style="color:#b91c1c;">(critical)</span>' : ''}</div>
          <div style="margin-bottom:6px; color:#374151;"><strong>Reasoning:</strong> ${escapeHtml(score.reasoning || '')}</div>
          <div style="color:#374151;"><strong>Evidence:</strong> ${escapeHtml(score.evidence || '')}</div>
        </div>
      `);

      const targetId = `eval_criterion_${score.criterion_id}`;
      const ctxText = buildEvalContext(box, result, score);
      const criterionInfo = { criterion_id: score.criterion_id, criterion_name: score.criterion_name };

      renderNotes(targetId, (notes) => runAnalysisFor(targetId, ctxText, criterionInfo, notes));

      await runAnalysisFor(targetId, ctxText, criterionInfo, loadNotes(targetId));
    } catch (e) {
      setPanelSection('error', `<h3>Error</h3><div class="qcfixit-card" style="color:#b91c1c;">${escapeHtml(e.message)}</div>`);
      err(e);
    }
  }

  async function onRecCardClick(card, rec) {
    openPanel('Diagnosing recommendation…', rec.title);
    panelState = { trigger: 'rec' };
    setPanelSection('intro', `
      <h3>Recurring issue</h3>
      <div class="qcfixit-card">
        <div style="font-weight:600; margin-bottom:4px;">${escapeHtml(rec.title)} — ${escapeHtml(rec.priority)}</div>
        <div style="color:#374151;">${escapeHtml(rec.description || '')}</div>
      </div>
    `);
    try {
      const targetId = `rec_${rec.id}`;
      const ctxText = buildRecContext(rec);
      // Recommendations don't carry a single criterion ID — leave criterion info undefined so
      // criterion_toggle isn't proposed without explicit instruction in the user notes.
      renderNotes(targetId, (notes) => runAnalysisFor(targetId, ctxText, null, notes));
      await runAnalysisFor(targetId, ctxText, null, loadNotes(targetId));
    } catch (e) {
      setPanelSection('error', `<h3>Error</h3><div class="qcfixit-card" style="color:#b91c1c;">${escapeHtml(e.message)}</div>`);
      err(e);
    }
  }

  function attachEvalBoxButton(box) {
    if (box.dataset.qcfixitAttached) return;
    // Must contain a "NN/100" pattern to be a criterion box
    const txt = box.innerText || '';
    if (!/\d+\/100/.test(txt) || txt.length > 1500) return;
    if (box.classList.contains('qcfixit-card')) return; // skip our own panel
    box.dataset.qcfixitAttached = '1';
    box.classList.add('qcfixit-host');
    const btn = document.createElement('button');
    btn.className = 'qcfixit-btn';
    btn.title = 'Fix this with Claude';
    btn.textContent = CONFIG.BUTTON_LABEL;
    btn.addEventListener('click', (ev) => {
      ev.preventDefault(); ev.stopPropagation();
      onEvalBoxClick(box);
    });
    box.appendChild(btn);
  }

  function attachRecButton(card, rec) {
    if (card.dataset.qcfixitAttached) return;
    card.dataset.qcfixitAttached = '1';
    card.classList.add('qcfixit-host');
    const btn = document.createElement('button');
    btn.className = 'qcfixit-btn';
    btn.title = 'Fix this with Claude';
    btn.textContent = CONFIG.BUTTON_LABEL;
    btn.addEventListener('click', (ev) => {
      ev.preventDefault(); ev.stopPropagation();
      onRecCardClick(card, rec);
    });
    card.appendChild(btn);
  }

  // Scan eval boxes (across all expanded rows)
  function scanEvalBoxes() {
    const candidates = document.querySelectorAll('.rounded-lg.border.p-3');
    candidates.forEach(el => {
      // Heuristic: criterion box has class containing border-n-{color}-6 AND text "NN/100"
      if (/border-n-[a-z]+-\d+/.test(el.className)) {
        attachEvalBoxButton(el);
      }
    });
  }

  // Scan rec cards: match by visible title against the active recommendations payload
  let recCache = [];
  let recCacheTime = 0;
  async function scanRecCards() {
    if (Date.now() - recCacheTime > 30000) {
      try { recCache = await getActiveRecommendations(); recCacheTime = Date.now(); } catch (e) { return; }
    }
    if (!recCache.length) return;

    // Find candidate cards on the Recommendations tab. Heuristic: any container whose innerText
    // starts with one of the recommendation titles.
    const containers = document.querySelectorAll('.rounded-lg, [class*="card"], [class*="recommendation"]');
    containers.forEach(el => {
      if (el.dataset.qcfixitAttached) return;
      const txt = (el.innerText || '').trim();
      if (txt.length < 20 || txt.length > 4000) return;
      const match = recCache.find(r => txt.includes(r.title) && txt.includes((r.description || '').slice(0, 30)));
      if (match) attachRecButton(el, match);
    });
  }

  function scan() {
    if (!isQualityPage()) return;
    scanEvalBoxes();
    scanRecCards();
  }

  // ════════════════════════════════════════════════════════════════════
  // 11. BOOTSTRAP
  // ════════════════════════════════════════════════════════════════════

  // ── Loud version banner so you can verify Tampermonkey actually loaded this build ──
  const VERSION = '1.13.0';
  console.log(
    `%c QC-FixIt v${VERSION} %c initialized %c`,
    'background:#2563eb;color:#fff;font-weight:700;padding:2px 6px;border-radius:3px 0 0 3px;',
    'background:#10b981;color:#fff;font-weight:700;padding:2px 6px;border-radius:0 3px 3px 0;',
    ''
  );
  console.log('[QC-FixIt] Diagnostic helpers exposed on window:');
  console.log('  window.__qcfixit_diag()             → checks panel state, prints positions');
  console.log('  window.__qcfixit_force_show_apply() → forces the Apply button visible regardless of state');
  console.log('  window.__qcfixit_revert_last(kind, ...ids) → reverts last patch (legacy console helper)');

  // Diagnostic: dump panel + footer position + computed styles
  window.__qcfixit_diag = function () {
    const p = document.getElementById('qcfixit-panel');
    const a = document.querySelector('.qcfixit-actions');
    const b = document.getElementById('qcfixit-apply-btn');
    const out = {
      version: VERSION,
      panel_present: !!p, panel_open: p ? p.classList.contains('open') : false,
      panel_rect: p ? p.getBoundingClientRect().toJSON() : null,
      actions_present: !!a,
      actions_rect: a ? a.getBoundingClientRect().toJSON() : null,
      actions_computed: a ? {
        position: getComputedStyle(a).position,
        bottom: getComputedStyle(a).bottom,
        display: getComputedStyle(a).display,
        visibility: getComputedStyle(a).visibility,
        zIndex: getComputedStyle(a).zIndex,
      } : null,
      apply_btn_present: !!b,
      apply_btn_disabled: b ? b.disabled : null,
      apply_btn_rect: b ? b.getBoundingClientRect().toJSON() : null,
    };
    console.table(out);
    return out;
  };

  // Force-show the Apply button — useful for debugging "I don't see it" reports.
  window.__qcfixit_force_show_apply = function () {
    ensurePanel();
    panel.classList.add('open');
    const b = panel.querySelector('#qcfixit-apply-btn');
    b.disabled = false;
    b.style.cssText = 'background:#dc2626 !important;color:#fff !important;font-size:18px !important;font-weight:900 !important;padding:14px 20px !important;border-radius:8px !important;border:3px solid #fff !important;box-shadow:0 0 0 3px #dc2626, 0 0 24px rgba(220,38,38,0.6) !important;flex:1 !important;min-height:50px !important;cursor:pointer !important;';
    b.textContent = 'APPLY (FORCED VISIBLE)';
    console.log('[QC-FixIt] Apply button forced visible. If you still cannot see it, the panel itself is being hidden by another extension or stylesheet.');
  };

  log('initialized — listening for Quality page…');

  // Floating launcher → opens the panel directly into the history view.
  function ensureLauncher() {
    if (document.getElementById('qcfixit-launcher')) return;
    const btn = document.createElement('button');
    btn.id = 'qcfixit-launcher';
    btn.textContent = '🕒 Fix-It history';
    btn.title = 'Open change history for this bot';
    btn.addEventListener('click', () => {
      ensurePanel();
      panel.querySelector('#qcfixit-title').textContent = 'Fix-It';
      panel.querySelector('#qcfixit-subtitle').textContent = `account ${getAccountId()} · bot ${getBotId()}`;
      panel.querySelector('#qcfixit-body').innerHTML = '';
      panel.querySelector('#qcfixit-apply-btn').disabled = true;
      panel.classList.add('open');
      panelState = { trigger: 'history' };
      // Open directly into history mode
      panel.querySelector('#qcfixit-body').dataset.view = '';
      toggleHistoryView();
    });
    document.body.appendChild(btn);
  }
  function updateLauncherVisibility() {
    const btn = document.getElementById('qcfixit-launcher');
    if (!btn) return;
    btn.style.display = isQualityPage() ? 'inline-flex' : 'none';
  }
  ensureLauncher();
  setInterval(updateLauncherVisibility, 1000);

  // Seed auth by triggering a benign GET if needed
  setTimeout(async () => {
    if (!wgptAuth) {
      try { await origFetch(`${window.location.origin}/wgpt/api/v1/accounts/${getAccountId()}/limits`, { credentials: 'include' }); } catch (e) {}
    }
  }, 1500);

  const mo = new MutationObserver(() => { scan(); });
  mo.observe(document.body, { childList: true, subtree: true });

  // Periodic re-scan as a safety net (Vue sometimes mutates without bubbling subtree changes)
  setInterval(scan, 1500);

  // Initial scan
  setTimeout(scan, 500);
})();
