const WORKSPACE_STORAGE_KEY = 'review_insights_workspace_id';
const WORKSPACE_COOKIE_NAME = 'review_workspace_id';

function getOrCreateWorkspaceId() {
  let wsId = null;
  try {
    wsId = localStorage.getItem(WORKSPACE_STORAGE_KEY);
  } catch {
    wsId = null;
  }

  if (!wsId) {
    const cookieMatch = document.cookie.match(/(?:^|;\s*)review_workspace_id=([^;]+)/);
    if (cookieMatch) {
      wsId = decodeURIComponent(cookieMatch[1]);
    }
  }

  if (!wsId || !/^[a-zA-Z0-9_-]{4,80}$/.test(wsId)) {
    const rand =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID().replace(/-/g, '')
        : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
    wsId = `ws_${rand}`;
  }

  try {
    localStorage.setItem(WORKSPACE_STORAGE_KEY, wsId);
  } catch {
    // Ignore storage quota / private mode errors
  }
  document.cookie = `${WORKSPACE_COOKIE_NAME}=${encodeURIComponent(wsId)}; path=/; max-age=31536000; SameSite=Lax`;
  return wsId;
}

const WORKSPACE_ID = getOrCreateWorkspaceId();

const state = {
  apps: [],
  selectedAppId: null,
  runs: [],
  selectedRunId: null,
  currentRunDetails: null,
  weeklyHistory: [],
  isRunning: false,
};

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showNotice(message, type = 'success') {
  const el = $('noticeBanner');
  el.className = `notice-banner notice-${type}`;
  el.textContent = message;
  el.classList.remove('hidden');
}

function hideNotice() {
  $('noticeBanner').classList.add('hidden');
}

const ANALYSIS_STEPS = [
  { label: 'Fetching public reviews across your 8–12 week window (avoiding duplicates)...', delayMs: 0 },
  { label: 'Cleaning review text & scrubbing all PII...', delayMs: 4200 },
  { label: 'Classifying themes (max 5), sentiment & P0 / P1 / P2 priorities with AI...', delayMs: 7800 },
  { label: 'Generating 5-sheet Excel dashboard & 1-page Weekly Product Pulse PDF...', delayMs: 14500 },
  { label: 'Creating a fresh Gmail draft with Excel & PDF attachments...', delayMs: 19500 },
];

let progressTimers = [];
let elapsedInterval = null;

function clearProgressTimers() {
  progressTimers.forEach((t) => clearTimeout(t));
  progressTimers = [];
  if (elapsedInterval) {
    clearInterval(elapsedInterval);
    elapsedInterval = null;
  }
}

function renderProgressSteps(activeIndex, allDone = false) {
  const slot = $('progressStepSlot');
  const counter = $('progressCounter');
  const bar = $('progressBarFill');
  const total = ANALYSIS_STEPS.length;

  const pct = allDone ? 100 : Math.round(((activeIndex + 1) / total) * 92);
  bar.style.width = `${pct}%`;
  counter.textContent = allDone ? 'Done ✓' : `Step ${activeIndex + 1} of ${total}`;

  const nextHtml = allDone
    ? `<div class="progress-step-toast done"><span class="step-bullet">✓</span><span>All 5 steps complete — loading your dashboard!</span></div>`
    : `<div class="progress-step-toast"><span class="step-bullet"></span><span>${escapeHtml(ANALYSIS_STEPS[activeIndex].label)}</span></div>`;

  const existing = slot.firstElementChild;
  if (existing) {
    existing.classList.add('fading-out');
    const swapTimer = setTimeout(() => {
      slot.innerHTML = nextHtml;
    }, 240);
    progressTimers.push(swapTimer);
  } else {
    slot.innerHTML = nextHtml;
  }
}

function setRunning(running, title) {
  state.isRunning = running;
  $('btnRerun').disabled = running;
  $('btnOpenAddModal').disabled = running;
  clearProgressTimers();

  if (running) {
    $('noRunsState').classList.add('hidden');
    $('progressTitle').textContent = title || 'Analyzing your app reviews...';
    const startedAt = Date.now();
    $('progressElapsed').textContent = 'Running in background • 0s elapsed';
    elapsedInterval = setInterval(() => {
      const secs = Math.floor((Date.now() - startedAt) / 1000);
      $('progressElapsed').textContent = `Running in background • ${secs}s elapsed`;
    }, 1000);

    $('progressStepSlot').innerHTML = '';
    renderProgressSteps(0, false);
    $('progressBanner').classList.remove('hidden');
    $('progressBanner').scrollIntoView({ behavior: 'smooth', block: 'nearest' });

    ANALYSIS_STEPS.forEach((step, idx) => {
      if (idx === 0) return;
      const timer = setTimeout(() => {
        if (!state.isRunning) return;
        renderProgressSteps(idx, false);
      }, step.delayMs);
      progressTimers.push(timer);
    });
  } else {
    $('progressBanner').classList.add('hidden');
  }
}

async function apiJson(url, options = {}) {
  const res = await fetch(url, {
    headers: {
      'Content-Type': 'application/json',
      'X-Workspace-Id': WORKSPACE_ID,
      ...(options.headers || {}),
    },
    ...options,
  });
  const text = await res.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { error: text };
  }
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

// ============================================================================
// Apps Sidebar & Selection
// ============================================================================
async function loadApps(preferredAppId = null) {
  const data = await apiJson('/api/apps');
  state.apps = data.apps || [];
  renderAppsList();

  if (state.apps.length === 0) {
    state.selectedAppId = null;
    $('emptyState').classList.remove('hidden');
    $('dashboardView').classList.add('hidden');
    return;
  }

  $('emptyState').classList.add('hidden');
  $('dashboardView').classList.remove('hidden');

  const targetId =
    preferredAppId ||
    (state.apps.some((a) => a.id === state.selectedAppId) ? state.selectedAppId : state.apps[0].id);

  await selectApp(targetId);
}

function renderAppsList() {
  const container = $('appsList');
  if (state.apps.length === 0) {
    container.innerHTML = '<div class="empty-mini">No apps saved yet. Click "+ Add New App" above.</div>';
    return;
  }

  container.innerHTML = state.apps
    .map((app) => {
      const activeClass = app.id === state.selectedAppId ? 'active' : '';
      const stores = app.app_store_id ? 'Play + iOS' : 'Play Store';
      return `
        <div class="app-item ${activeClass}" data-app-id="${app.id}">
          <div class="app-item-name">${escapeHtml(app.name)}</div>
          <div class="app-item-sub">
            <span>${stores}</span>
            <span>${app.total_runs || 0} run${app.total_runs === 1 ? '' : 's'}</span>
          </div>
        </div>
      `;
    })
    .join('');

  container.querySelectorAll('.app-item').forEach((node) => {
    node.addEventListener('click', () => {
      const id = Number(node.dataset.appId);
      if (id !== state.selectedAppId) {
        hideNotice();
        selectApp(id);
      }
    });
  });
}

async function selectApp(appId) {
  state.selectedAppId = appId;
  renderAppsList();

  const app = state.apps.find((a) => a.id === appId);
  if (!app) return;

  $('selectedAppName').textContent = app.name;
  $('storeBadges').innerHTML =
    `<span class="badge badge-play">Google Play</span>` +
    (app.app_store_id ? `<span class="badge badge-ios">Apple App Store</span>` : '');

  const metaParts = [
    `Window: Last ${app.weeks_lookback} weeks`,
    `Package: ${app.play_package_name}`,
  ];
  if (app.recipient_email) metaParts.push(`Draft To: ${app.recipient_email}`);
  $('selectedAppMeta').textContent = metaParts.join('  •  ');

  const [runsData, weeklyData] = await Promise.all([
    apiJson(`/api/apps/${appId}/analysis-runs`),
    apiJson(`/api/apps/${appId}/weekly-comparison`),
  ]);

  state.runs = runsData.runs || [];
  state.weeklyHistory = weeklyData.history || [];

  if (state.runs.length === 0) {
    state.selectedRunId = null;
    state.currentRunDetails = null;
    $('runBar').classList.add('hidden');
    $('runContent').classList.add('hidden');
    if (!state.isRunning) {
      $('noRunsState').classList.remove('hidden');
    }
    return;
  }

  $('noRunsState').classList.add('hidden');
  $('runBar').classList.remove('hidden');
  $('runContent').classList.remove('hidden');

  const select = $('runSelect');
  select.innerHTML = state.runs
    .map((r) => {
      const dt = String(r.created_at || '').slice(0, 16).replace('T', ' ');
      return `<option value="${r.id}">${escapeHtml(r.run_label)} (${dt} UTC)</option>`;
    })
    .join('');

  await loadRunDetails(state.runs[0].id);
}

// ============================================================================
// Load & Render Analysis Run
// ============================================================================
async function loadRunDetails(runId) {
  state.selectedRunId = runId;
  $('runSelect').value = String(runId);

  const details = await apiJson(`/api/analysis-runs/${runId}`);
  state.currentRunDetails = details;
  renderRun(details);
}

function renderRun(details) {
  const { run, themes, issues, classifiedReviews } = details;

  // Downloads & Gmail badge
  $('btnDownloadExcel').href = `/api/analysis-runs/${run.id}/download/excel`;
  $('btnDownloadPdf').href = `/api/analysis-runs/${run.id}/download/pdf`;

  const gmailBadge = $('gmailBadge');
  if (run.gmail_draft_id) {
    gmailBadge.className = 'gmail-badge gmail-ok';
    gmailBadge.textContent = `✓ Gmail Draft Saved`;
    gmailBadge.title = `Draft ID: ${run.gmail_draft_id}`;
  } else {
    gmailBadge.className = 'gmail-badge gmail-none';
    gmailBadge.textContent = 'Gmail Draft not created for this run';
    gmailBadge.title = '';
  }

  // KPIs
  const p0 = issues.filter((i) => i.priority === 'P0').length;
  const p1 = issues.filter((i) => i.priority === 'P1').length;
  const p2 = issues.filter((i) => i.priority === 'P2').length;

  $('kpiTotal').textContent = run.total_reviews_analyzed;
  $('kpiNew').textContent = `+${run.new_reviews_added} new this run`;
  $('kpiRating').textContent = `${run.avg_rating} / 5.0`;
  const dates = (classifiedReviews || []).map((r) => String(r.review_date || '').slice(0, 10)).filter(Boolean).sort();
  const actualSpan = dates.length > 0 ? `${dates[0]} → ${dates[dates.length - 1]}` : `${String(run.window_start).slice(0, 10)} → ${String(run.window_end).slice(0, 10)}`;
  $('kpiWindow').textContent = `Reviews span: ${actualSpan}`;
  $('kpiSentiment').textContent = `${run.positive_pct}% Pos / ${run.negative_pct}% Neg`;
  $('barPos').style.width = `${run.positive_pct || 0}%`;
  $('barNeu').style.width = `${run.neutral_pct || 0}%`;
  $('barNeg').style.width = `${run.negative_pct || 0}%`;
  $('kpiIssues').textContent = `${p0} P0 • ${p1} P1 • ${p2} P2`;
  $('kpiThemes').textContent = `${themes.length} theme${themes.length === 1 ? '' : 's'} (max 5)`;

  // Weekly Product Pulse
  const pulse = run.pulse_json || {};
  $('pulseHeadline').textContent = pulse.headline || 'Weekly Product Pulse';
  $('pulseWordCount').textContent = `${pulse.word_count || 0} / 250 words`;
  $('pulseBody').textContent = run.pulse_text || '';

  const topThemes = (pulse.top_themes && pulse.top_themes.length ? pulse.top_themes : themes.slice(0, 3)).slice(0, 3);
  $('pulseThemes').innerHTML = topThemes
    .map((t) => `<li><strong>${escapeHtml(t.theme_name)}:</strong> ${escapeHtml(t.insight || t.description || '')}</li>`)
    .join('');

  const quotes = (pulse.user_quotes || []).slice(0, 3);
  $('pulseQuotes').innerHTML = quotes
    .map(
      (q) => `
      <div class="quote-box">
        "${escapeHtml(q.quote)}"
        <div class="quote-meta">${escapeHtml(q.theme_name || 'General')} • ${q.rating || '-'}/5 • Anonymous</div>
      </div>`
    )
    .join('');

  const recs = (pulse.recommendations || []).slice(0, 3);
  $('pulseRecs').innerHTML = recs
    .map((r) => {
      const prio = ['P0', 'P1', 'P2'].includes(r.priority) ? r.priority : 'P1';
      return `<li><span class="badge badge-${prio.toLowerCase()}">${prio}</span><span>${escapeHtml(r.action)}</span></li>`;
    })
    .join('');

  // Tab 1: Priority Tracker
  $('issuesTableBody').innerHTML =
    issues.length === 0
      ? '<tr><td colspan="9">No recurring issues recorded for this run.</td></tr>'
      : issues
          .map(
            (i) => `
          <tr>
            <td><span class="badge badge-${i.priority.toLowerCase()}">${i.priority}</span></td>
            <td><strong>${escapeHtml(i.issue_title)}</strong><div style="font-size:12px;color:#64748b;margin-top:3px;">${escapeHtml(i.summary)}</div></td>
            <td>${escapeHtml(i.theme_name)}</td>
            <td>${i.severity_score}/5</td>
            <td>${i.frequency_count}</td>
            <td>${i.user_impact_score}/5</td>
            <td>${i.business_impact_score}/5</td>
            <td><strong>${i.composite_score}</strong></td>
            <td>${escapeHtml(i.recommended_action || '-')}</td>
          </tr>`
          )
          .join('');

  // Tab 2: Theme Analysis
  $('themesGrid').innerHTML = themes
    .map(
      (t) => `
      <div class="theme-card">
        <div class="theme-card-top">
          <h4>${escapeHtml(t.theme_name)}</h4>
          <span class="badge badge-p2">${t.share_pct}% share</span>
        </div>
        <p class="theme-desc">${escapeHtml(t.description || '')}</p>
        <div class="theme-stats">
          <span><strong>${t.review_count}</strong> reviews</span>
          <span>Avg <strong>${t.avg_rating}★</strong></span>
          <span class="badge badge-pos">+${t.positive_count}</span>
          <span class="badge badge-neu">~${t.neutral_count}</span>
          <span class="badge badge-neg">-${t.negative_count}</span>
        </div>
      </div>`
    )
    .join('');

  // Tab 3: Weekly Comparison
  $('weeklyTableBody').innerHTML = state.weeklyHistory
    .slice()
    .reverse()
    .map((h) => {
      const deltaCell = (val, invertGood = false) => {
        if (val === null || val === undefined) return '<span class="delta-flat">Baseline</span>';
        if (val === 0) return '<span class="delta-flat">0.0</span>';
        const sign = val > 0 ? '+' : '';
        const isGood = invertGood ? val < 0 : val > 0;
        return `<span class="${isGood ? 'delta-up' : 'delta-down'}">${sign}${val}</span>`;
      };
      const isCurrent = h.id === run.id ? 'style="background:#eff6ff;"' : '';
      return `
        <tr ${isCurrent}>
          <td><strong>${escapeHtml(h.run_label)}</strong></td>
          <td>${String(h.created_at || '').slice(0, 10)}</td>
          <td>${h.total_reviews_analyzed}</td>
          <td>+${h.new_reviews_added}</td>
          <td><strong>${h.avg_rating}★</strong></td>
          <td>${deltaCell(h.rating_delta, false)}</td>
          <td>${h.positive_pct}%</td>
          <td>${h.negative_pct}%</td>
          <td>${h.p0_count ?? 0}</td>
          <td>${escapeHtml(h.top_theme || '-')}</td>
        </tr>`;
    })
    .join('');

  // Tab 4: Anonymized Reviews
  renderReviewsTable(classifiedReviews || []);
}

function renderReviewsTable(allReviews) {
  const query = $('reviewSearch').value.trim().toLowerCase();
  const store = $('reviewStoreFilter').value;
  const sentiment = $('reviewSentimentFilter').value;

  const filtered = allReviews.filter((r) => {
    if (store !== 'all' && r.store !== store) return false;
    if (sentiment !== 'all' && r.sentiment !== sentiment) return false;
    if (query) {
      const hay = `${r.title_clean || ''} ${r.body_clean || ''} ${r.theme_name || ''}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  $('reviewsTableBody').innerHTML =
    filtered.length === 0
      ? '<tr><td colspan="6">No matching anonymized reviews.</td></tr>'
      : filtered
          .map((r) => {
            const sentClass = r.sentiment === 'Positive' ? 'pos' : r.sentiment === 'Neutral' ? 'neu' : 'neg';
            const storeLabel = r.store === 'apple_app_store' ? 'Apple iOS' : 'Google Play';
            return `
            <tr>
              <td style="white-space:nowrap;">${String(r.review_date || '').slice(0, 10)}</td>
              <td style="white-space:nowrap;">${storeLabel}</td>
              <td><strong>${r.rating}★</strong></td>
              <td>${escapeHtml(r.theme_name)}</td>
              <td><span class="badge badge-${sentClass}">${r.sentiment}</span></td>
              <td>${r.title_clean ? `<strong>${escapeHtml(r.title_clean)}:</strong> ` : ''}${escapeHtml(r.body_clean)}</td>
            </tr>`;
          })
          .join('');
}

// ============================================================================
// One-Click Re-run Analysis
// ============================================================================
async function triggerRerun(appId, alreadyStarted = false) {
  if (state.isRunning && !alreadyStarted) return;
  hideNotice();
  const app = state.apps.find((a) => a.id === appId);
  if (!alreadyStarted) {
    setRunning(true, `Analyzing ${app ? app.name : 'your app'}...`);
  }

  try {
    const result = await apiJson(`/api/apps/${appId}/rerun`, {
      method: 'POST',
      body: JSON.stringify({ maxReviewsPerStore: 250 }),
    });

    // Show all 5 steps checked off cleanly for a brief moment before displaying results
    clearProgressTimers();
    renderProgressSteps(ANALYSIS_STEPS.length - 1, true);
    $('progressTitle').textContent = 'Analysis complete!';
    await new Promise((resolve) => setTimeout(resolve, 650));

    await loadApps(appId);
    if (result.runId) {
      await loadRunDetails(result.runId);
    }

    if (result.status === 'skipped') {
      showNotice(result.reason || 'No reviews found in the selected lookback window.', 'warn');
    } else if (result.gmailDraftId) {
      showNotice(
        'Analysis complete! Fresh Excel + PDF reports are ready and a new Gmail Draft was saved.',
        'success'
      );
    } else if (result.notice) {
      showNotice(result.notice, 'warn');
    } else {
      showNotice('Analysis complete! Fresh Excel + PDF reports are ready.', 'success');
    }
  } catch (err) {
    showNotice(`Analysis failed: ${err.message}`, 'error');
    if (state.runs.length === 0) {
      $('noRunsState').classList.remove('hidden');
    }
  } finally {
    setRunning(false);
  }
}

// ============================================================================
// Add / Edit App Modal
// ============================================================================
function openModal(mode, app = null) {
  $('formError').classList.add('hidden');
  if (mode === 'edit' && app) {
    $('modalTitle').textContent = `App Settings — ${app.name}`;
    $('formAppId').value = String(app.id);
    $('playStoreUrl').value = app.play_store_url;
    $('playStoreUrl').disabled = true;
    $('appStoreUrl').value = app.app_store_url || '';
    $('appName').value = app.name || '';
    $('weeksLookback').value = String(app.weeks_lookback || 10);
    $('recipientEmail').value = app.recipient_email || '';
    $('runNowWrap').classList.add('hidden');
    $('btnSubmitApp').textContent = 'Save Changes';
  } else {
    $('modalTitle').textContent = 'Add New App';
    $('formAppId').value = '';
    $('playStoreUrl').value = '';
    $('playStoreUrl').disabled = false;
    $('appStoreUrl').value = '';
    $('appName').value = '';
    $('weeksLookback').value = '10';
    $('recipientEmail').value = '';
    $('runImmediately').checked = true;
    $('runNowWrap').classList.remove('hidden');
    $('btnSubmitApp').textContent = 'Save & Analyze';
  }
  $('appModal').classList.remove('hidden');
}

function closeModal() {
  $('appModal').classList.add('hidden');
}

async function handleAppSubmit(e) {
  e.preventDefault();
  const errEl = $('formError');
  errEl.classList.add('hidden');

  const editId = $('formAppId').value;
  const payload = {
    name: $('appName').value.trim() || undefined,
    playStoreUrl: $('playStoreUrl').value.trim(),
    appStoreUrl: $('appStoreUrl').value.trim() || '',
    weeksLookback: Number($('weeksLookback').value),
    recipientEmail: $('recipientEmail').value.trim() || '',
  };

  try {
    if (editId) {
      await apiJson(`/api/apps/${editId}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      closeModal();
      await loadApps(Number(editId));
      showNotice('App settings updated.', 'success');
    } else {
      const runNow = $('runImmediately').checked;
      const created = await apiJson('/api/apps', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      closeModal();
      const newId = created.app.id;
      if (runNow) {
        $('emptyState').classList.add('hidden');
        $('dashboardView').classList.remove('hidden');
        setRunning(true, `Analyzing ${created.app.name}...`);
        await loadApps(newId);
        await triggerRerun(newId, true);
      } else {
        await loadApps(newId);
        showNotice(`Saved "${created.app.name}". Click "Re-run Analysis" anytime to generate reports.`, 'success');
      }
    }
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
}

async function handleDeleteApp() {
  const app = state.apps.find((a) => a.id === state.selectedAppId);
  if (!app) return;
  if (!window.confirm(`Delete "${app.name}" and all its stored reviews and historical reports?`)) return;

  try {
    await apiJson(`/api/apps/${app.id}`, { method: 'DELETE' });
    hideNotice();
    await loadApps();
  } catch (err) {
    showNotice(`Failed to delete app: ${err.message}`, 'error');
  }
}

// ============================================================================
// Wire Events & Boot
// ============================================================================
document.addEventListener('DOMContentLoaded', () => {
  $('btnOpenAddModal').addEventListener('click', () => openModal('add'));
  $('btnEmptyAdd').addEventListener('click', () => openModal('add'));
  $('btnCloseModal').addEventListener('click', closeModal);
  $('btnCancelModal').addEventListener('click', closeModal);
  $('appForm').addEventListener('submit', handleAppSubmit);

  $('btnEditApp').addEventListener('click', () => {
    const app = state.apps.find((a) => a.id === state.selectedAppId);
    if (app) openModal('edit', app);
  });
  $('btnDeleteApp').addEventListener('click', handleDeleteApp);
  $('btnRerun').addEventListener('click', () => {
    if (state.selectedAppId) triggerRerun(state.selectedAppId);
  });

  $('runSelect').addEventListener('change', (e) => {
    const runId = Number(e.target.value);
    if (runId) loadRunDetails(runId);
  });

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.add('hidden'));
      btn.classList.add('active');
      $(`tab-${btn.dataset.tab}`).classList.remove('hidden');
    });
  });

  ['reviewSearch', 'reviewStoreFilter', 'reviewSentimentFilter'].forEach((id) => {
    $(id).addEventListener('input', () => {
      renderReviewsTable(state.currentRunDetails?.classifiedReviews || []);
    });
  });

  loadApps().catch((err) => showNotice(`Could not load apps: ${err.message}`, 'error'));
});
