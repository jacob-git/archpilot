import * as vscode from 'vscode';
import crypto from 'node:crypto';
import { INSPECTOR_STYLES } from './reportViewStyles.js';

export type Tone = 'default' | 'ok' | 'warn' | 'error' | 'info';

export interface InspectorAction {
  id: string;
  label: string;
  primary?: boolean;
  payload?: string;
}

export interface InspectorMetric {
  label: string;
  value: string;
  tone?: Tone;
}

export interface InspectorRow {
  title: string;
  badge?: { text: string; tone: Tone };
  meta?: string;
  detail?: string;
  percent?: number;
  actions?: InspectorAction[];
}

export interface InspectorSection {
  title: string;
  subtitle?: string;
  rows: InspectorRow[];
}

export interface InspectorSparkline {
  label: string;
  value: string;
  delta?: string;
  tone?: Tone;
  points: number[];
  labels?: string[];
}

export interface InspectorViewModel {
  viewId: string;
  tabTitle: string;
  heading: string;
  subheading?: string;
  metrics: InspectorMetric[];
  charts?: InspectorSparkline[];
  headerActions?: InspectorAction[];
  sections: InspectorSection[];
  emptyMessage?: string;
}

export type InspectorActionHandler = (
  actionId: string,
  payload?: string
) => Promise<InspectorViewModel | void> | InspectorViewModel | void;

interface TabSummary {
  viewId: string;
  tabTitle: string;
}

interface StoredTab {
  model: InspectorViewModel;
  handler: InspectorActionHandler;
}

const MAX_RECENT_TABS = 10;
let sharedPanel: vscode.WebviewPanel | undefined;
let activeViewId: string | undefined;
const recentTabs = new Map<string, StoredTab>();

export function inspectorModelToMarkdown(model: InspectorViewModel): string {
  const lines: string[] = [`# ${model.heading}`];
  if (model.subheading) {
    lines.push(`_${model.subheading}_`);
  }
  if (model.metrics.length > 0) {
    lines.push('');
    lines.push('| ' + model.metrics.map((m) => m.label).join(' | ') + ' |');
    lines.push('| ' + model.metrics.map(() => '---').join(' | ') + ' |');
    lines.push('| ' + model.metrics.map((m) => m.value).join(' | ') + ' |');
  }
  const nonEmptySections = model.sections.filter((s) => s.rows.length > 0);
  if (nonEmptySections.length === 0) {
    lines.push('', model.emptyMessage || 'No items to display.');
    return lines.join('\n');
  }
  for (const sec of nonEmptySections) {
    lines.push('', `## ${sec.title}${sec.subtitle ? ` — ${sec.subtitle}` : ''}`);
    for (const r of sec.rows) {
      const badge = r.badge ? `**[${r.badge.text}]** ` : '';
      const meta = r.meta ? ` (${r.meta})` : '';
      lines.push(`- ${badge}\`${r.title}\`${meta}${r.detail ? ` — ${r.detail}` : ''}`);
    }
  }
  return lines.join('\n');
}

function getTabSummaries(): TabSummary[] {
  return [...recentTabs.values()].map((t) => ({
    viewId: t.model.viewId,
    tabTitle: t.model.tabTitle,
  }));
}

function postState(panel: vscode.WebviewPanel, model: InspectorViewModel): void {
  panel.title = model.tabTitle;
  void panel.webview.postMessage({
    type: 'update',
    model,
    tabs: getTabSummaries(),
    activeViewId: model.viewId,
  });
}

function buildHtml(nonce: string, initialModel: InspectorViewModel, initialTabs: TabSummary[]): string {
  const safeJson = JSON.stringify({
    model: initialModel,
    tabs: initialTabs,
    activeViewId: initialModel.viewId,
  }).replace(/</g, '\\u003c');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<style>${INSPECTOR_STYLES}</style>
</head>
<body>
<div id="tabs" class="tab-bar hidden"></div>
<div id="chrome"></div>
<div id="toolbar-slot"></div>
<div id="sections"></div>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const init = ${safeJson};
  let currentModel = init.model;
  let currentTabs = init.tabs || [];
  let currentActiveViewId = init.activeViewId;
  let searchQuery = '';
  let activeTone = 'all';

  function toneClass(tone) {
    if (!tone || tone === 'default') return '';
    return 'tone-' + tone;
  }

  function makeBtn(action, isRow) {
    const btn = document.createElement('button');
    btn.textContent = action.label;
    if (action.primary) btn.classList.add('primary');
    if (isRow) btn.classList.add('row-btn');
    btn.addEventListener('click', () => {
      vscode.postMessage({ type: 'action', id: action.id, payload: action.payload });
    });
    return btn;
  }

  function renderTabs() {
    const bar = document.getElementById('tabs');
    bar.replaceChildren();
    if (!currentTabs || currentTabs.length <= 1) {
      bar.classList.add('hidden');
      return;
    }
    bar.classList.remove('hidden');
    for (const tab of currentTabs) {
      const pill = document.createElement('div');
      pill.className = 'tab-pill' + (tab.viewId === currentActiveViewId ? ' active' : '');
      const lbl = document.createElement('span');
      lbl.textContent = tab.tabTitle;
      pill.appendChild(lbl);

      const close = document.createElement('span');
      close.className = 'tab-close';
      close.textContent = '×';
      close.title = 'Close tab';
      close.addEventListener('click', (e) => {
        e.stopPropagation();
        vscode.postMessage({ type: 'closeTab', viewId: tab.viewId });
      });
      pill.appendChild(close);

      pill.addEventListener('click', () => {
        if (tab.viewId !== currentActiveViewId) {
          vscode.postMessage({ type: 'switchTab', viewId: tab.viewId });
        }
      });
      bar.appendChild(pill);
    }
  }

  function renderChrome() {
    const chrome = document.getElementById('chrome');
    chrome.replaceChildren();

    const header = document.createElement('div');
    header.className = 'header';
    const titleWrap = document.createElement('div');
    const h1 = document.createElement('h1');
    h1.className = 'heading';
    h1.textContent = currentModel.heading;
    titleWrap.appendChild(h1);
    if (currentModel.subheading) {
      const sub = document.createElement('p');
      sub.className = 'subheading';
      sub.textContent = currentModel.subheading;
      titleWrap.appendChild(sub);
    }
    header.appendChild(titleWrap);

    const actWrap = document.createElement('div');
    actWrap.className = 'actions';
    for (const a of (currentModel.headerActions || [])) {
      actWrap.appendChild(makeBtn(a, false));
    }
    const copyMdBtn = document.createElement('button');
    copyMdBtn.textContent = 'Copy Markdown';
    copyMdBtn.addEventListener('click', () => {
      vscode.postMessage({ type: 'copyMarkdown' });
      copyMdBtn.textContent = 'Copied!';
      setTimeout(() => { copyMdBtn.textContent = 'Copy Markdown'; }, 1400);
    });
    actWrap.appendChild(copyMdBtn);
    header.appendChild(actWrap);
    chrome.appendChild(header);

    if (currentModel.metrics && currentModel.metrics.length > 0) {
      const grid = document.createElement('div');
      grid.className = 'metrics';
      for (const m of currentModel.metrics) {
        const card = document.createElement('div');
        card.className = 'metric-card';
        const lbl = document.createElement('div');
        lbl.className = 'metric-label';
        lbl.textContent = m.label;
        const val = document.createElement('div');
        val.className = 'metric-value ' + toneClass(m.tone);
        val.textContent = m.value;
        card.appendChild(lbl);
        card.appendChild(val);
        grid.appendChild(card);
      }
      chrome.appendChild(grid);
    }

    if (currentModel.charts && currentModel.charts.length > 0) {
      const chartGrid = document.createElement('div');
      chartGrid.className = 'charts';
      const strokeByTone = {
        ok: '#34d399',
        warn: '#fbbf24',
        error: '#f87171',
        info: '#38bdf8',
        default: '#38bdf8',
      };
      for (const ch of currentModel.charts) {
        const card = document.createElement('div');
        card.className = 'chart-card';

        const head = document.createElement('div');
        head.className = 'chart-head';
        const lbl = document.createElement('span');
        lbl.className = 'chart-label';
        lbl.textContent = ch.label;
        const right = document.createElement('span');
        const val = document.createElement('span');
        val.className = 'chart-val ' + toneClass(ch.tone);
        val.textContent = ch.value;
        right.appendChild(val);
        if (ch.delta) {
          const d = document.createElement('span');
          d.className = 'chart-delta ' + toneClass(ch.tone);
          d.textContent = ch.delta;
          right.appendChild(d);
        }
        head.appendChild(lbl);
        head.appendChild(right);
        card.appendChild(head);

        const pts = (ch.points && ch.points.length > 0) ? ch.points : [0];
        const min = Math.min(...pts);
        const max = Math.max(...pts);
        const span = max - min || 1;
        const w = 220;
        const h = 48;
        const pad = 4;
        const coords = pts.map((v, idx) => {
          const x = pts.length === 1 ? w / 2 : pad + (idx / (pts.length - 1)) * (w - pad * 2);
          const y = h - pad - ((v - min) / span) * (h - pad * 2);
          return [Number(x.toFixed(1)), Number(y.toFixed(1))];
        });

        const color = strokeByTone[ch.tone || 'default'] || '#38bdf8';
        const svgEl = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svgEl.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
        svgEl.setAttribute('class', 'chart-svg');

        if (coords.length > 1) {
          const polyPts = coords.map((c) => c[0] + ',' + c[1]).join(' ');
          const areaPts = coords[0][0] + ',' + h + ' ' + polyPts + ' ' + coords[coords.length - 1][0] + ',' + h;
          const area = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
          area.setAttribute('points', areaPts);
          area.setAttribute('fill', color);
          area.setAttribute('fill-opacity', '0.14');
          svgEl.appendChild(area);

          const line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
          line.setAttribute('points', polyPts);
          line.setAttribute('fill', 'none');
          line.setAttribute('stroke', color);
          line.setAttribute('stroke-width', '2');
          line.setAttribute('stroke-linejoin', 'round');
          line.setAttribute('stroke-linecap', 'round');
          svgEl.appendChild(line);
        }

        const lastPt = coords[coords.length - 1];
        const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        dot.setAttribute('cx', String(lastPt[0]));
        dot.setAttribute('cy', String(lastPt[1]));
        dot.setAttribute('r', '3.5');
        dot.setAttribute('fill', color);
        svgEl.appendChild(dot);
        card.appendChild(svgEl);

        const foot = document.createElement('div');
        foot.className = 'chart-foot';
        const leftLbl = document.createElement('span');
        leftLbl.textContent = (ch.labels && ch.labels[0]) ? ch.labels[0] : 'Min: ' + min;
        const rightLbl = document.createElement('span');
        rightLbl.textContent = (ch.labels && ch.labels.length > 1) ? ch.labels[ch.labels.length - 1] : 'Max: ' + max;
        foot.appendChild(leftLbl);
        foot.appendChild(rightLbl);
        card.appendChild(foot);

        chartGrid.appendChild(card);
      }
      chrome.appendChild(chartGrid);
    }
  }

  function countTones() {
    const counts = { all: 0, error: 0, warn: 0, info: 0, ok: 0 };
    for (const sec of (currentModel.sections || [])) {
      for (const r of (sec.rows || [])) {
        counts.all += 1;
        const tone = r.badge && r.badge.tone ? r.badge.tone : 'default';
        if (tone in counts) counts[tone] += 1;
      }
    }
    return counts;
  }

  function renderToolbar() {
    const slot = document.getElementById('toolbar-slot');
    slot.replaceChildren();
    const counts = countTones();
    if (counts.all === 0) return;

    const bar = document.createElement('div');
    bar.className = 'toolbar';

    const input = document.createElement('input');
    input.type = 'search';
    input.className = 'search-input';
    input.placeholder = 'Filter by file, package, badge, or detail...';
    input.value = searchQuery;
    input.addEventListener('input', (e) => {
      searchQuery = e.target.value;
      renderSections();
    });
    bar.appendChild(input);

    const pills = document.createElement('div');
    pills.className = 'filter-pills';
    const defs = [
      { id: 'all', label: 'All' },
      { id: 'error', label: 'Error' },
      { id: 'warn', label: 'Warning' },
      { id: 'info', label: 'Info' },
      { id: 'ok', label: 'OK' },
    ];
    const presentTones = defs.filter((d) => d.id === 'all' || counts[d.id] > 0);
    if (presentTones.length > 2) {
      for (const d of presentTones) {
        const p = document.createElement('button');
        p.className = 'pill' + (activeTone === d.id ? ' active' : '');
        p.textContent = d.label + ' (' + counts[d.id] + ')';
        p.addEventListener('click', () => {
          activeTone = d.id;
          renderToolbar();
          renderSections();
        });
        pills.appendChild(p);
      }
      bar.appendChild(pills);
    }

    slot.appendChild(bar);
  }

  function matchesRow(r) {
    if (activeTone !== 'all') {
      const tone = r.badge && r.badge.tone ? r.badge.tone : 'default';
      if (tone !== activeTone) return false;
    }
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      const hay = [
        r.title || '',
        r.meta || '',
        r.detail || '',
        r.badge ? r.badge.text : '',
      ].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }

  function renderSections() {
    const container = document.getElementById('sections');
    container.replaceChildren();

    const totalRows = (currentModel.sections || []).reduce((sum, s) => sum + s.rows.length, 0);
    if (totalRows === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = currentModel.emptyMessage || 'No items to display.';
      container.appendChild(empty);
      return;
    }

    let shownCount = 0;
    for (const sec of currentModel.sections) {
      const filteredRows = (sec.rows || []).filter(matchesRow);
      if (filteredRows.length === 0) continue;
      shownCount += filteredRows.length;

      const wrap = document.createElement('div');
      wrap.className = 'section';

      const head = document.createElement('div');
      head.className = 'section-head';
      const h2 = document.createElement('h2');
      h2.className = 'section-title';
      h2.textContent =
        filteredRows.length === sec.rows.length
          ? sec.title
          : sec.title + ' — ' + filteredRows.length + ' shown';
      head.appendChild(h2);
      if (sec.subtitle) {
        const sub = document.createElement('span');
        sub.className = 'section-sub';
        sub.textContent = sec.subtitle;
        head.appendChild(sub);
      }
      wrap.appendChild(head);

      const list = document.createElement('div');
      list.className = 'row-list';
      for (const r of filteredRows) {
        const row = document.createElement('div');
        row.className = 'row';

        const main = document.createElement('div');
        main.className = 'row-main';
        const top = document.createElement('div');
        top.className = 'row-top';

        if (r.badge) {
          const b = document.createElement('span');
          b.className = 'badge ' + toneClass(r.badge.tone);
          b.textContent = r.badge.text;
          top.appendChild(b);
        }

        const t = document.createElement('span');
        t.className = 'row-title';
        t.textContent = r.title;
        top.appendChild(t);

        if (r.meta) {
          const meta = document.createElement('span');
          meta.className = 'row-meta';
          meta.textContent = r.meta;
          top.appendChild(meta);
        }
        main.appendChild(top);

        if (r.detail) {
          const d = document.createElement('div');
          d.className = 'row-detail';
          d.textContent = r.detail;
          main.appendChild(d);
        }

        if (typeof r.percent === 'number') {
          const bg = document.createElement('div');
          bg.className = 'bar-bg';
          const fill = document.createElement('div');
          fill.className = 'bar-fill';
          fill.style.width = Math.max(2, Math.min(100, r.percent)) + '%';
          if (r.percent >= 40) fill.style.background = '#f59e0b';
          bg.appendChild(fill);
          main.appendChild(bg);
        }

        row.appendChild(main);

        if (r.actions && r.actions.length > 0) {
          const act = document.createElement('div');
          act.className = 'row-actions';
          for (const a of r.actions) act.appendChild(makeBtn(a, true));
          row.appendChild(act);
        }

        list.appendChild(row);
      }
      wrap.appendChild(list);
      container.appendChild(wrap);
    }

    if (shownCount === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = 'No rows match the current search or severity filter.';
      container.appendChild(empty);
    }
  }

  function renderAll(resetFilters) {
    if (resetFilters) {
      searchQuery = '';
      activeTone = 'all';
    }
    renderTabs();
    renderChrome();
    renderToolbar();
    renderSections();
  }

  window.addEventListener('message', (event) => {
    if (event.data && event.data.type === 'update' && event.data.model) {
      const switchedView = event.data.activeViewId !== currentActiveViewId;
      currentModel = event.data.model;
      currentTabs = event.data.tabs || currentTabs;
      currentActiveViewId = event.data.activeViewId || currentModel.viewId;
      renderAll(switchedView);
    }
  });

  renderAll(true);
</script>
</body>
</html>`;
}

export function openInspectorPanel(
  model: InspectorViewModel,
  onAction: InspectorActionHandler
): vscode.WebviewPanel {
  recentTabs.set(model.viewId, { model, handler: onAction });
  while (recentTabs.size > MAX_RECENT_TABS) {
    const oldestKey = recentTabs.keys().next().value;
    if (oldestKey && oldestKey !== model.viewId) {
      recentTabs.delete(oldestKey);
    } else {
      break;
    }
  }
  activeViewId = model.viewId;

  if (sharedPanel) {
    sharedPanel.reveal(vscode.ViewColumn.Beside, false);
    postState(sharedPanel, model);
    return sharedPanel;
  }

  const column = vscode.window.activeTextEditor ? vscode.ViewColumn.Beside : vscode.ViewColumn.One;
  const panel = vscode.window.createWebviewPanel(
    'archpilot.inspector',
    model.tabTitle,
    column,
    { enableScripts: true, retainContextWhenHidden: true }
  );
  sharedPanel = panel;

  const nonce = crypto.randomBytes(16).toString('hex');
  panel.webview.html = buildHtml(nonce, model, getTabSummaries());

  panel.webview.onDidReceiveMessage(
    async (msg: { type?: string; id?: string; payload?: string; viewId?: string }) => {
      if (msg.type === 'switchTab' && msg.viewId) {
        const target = recentTabs.get(msg.viewId);
        if (target) {
          activeViewId = msg.viewId;
          postState(panel, target.model);
        }
        return;
      }

      if (msg.type === 'closeTab' && msg.viewId) {
        recentTabs.delete(msg.viewId);
        if (recentTabs.size === 0) {
          panel.dispose();
          return;
        }
        if (activeViewId === msg.viewId) {
          const next = [...recentTabs.values()][recentTabs.size - 1];
          activeViewId = next.model.viewId;
          postState(panel, next.model);
        } else if (activeViewId) {
          const cur = recentTabs.get(activeViewId);
          if (cur) postState(panel, cur.model);
        }
        return;
      }

      if (msg.type === 'copyMarkdown' && activeViewId) {
        const cur = recentTabs.get(activeViewId);
        if (cur) {
          await vscode.env.clipboard.writeText(inspectorModelToMarkdown(cur.model));
          void vscode.window.showInformationMessage(`Copied "${cur.model.heading}" as Markdown.`);
        }
        return;
      }

      if (msg.type === 'action' && msg.id && activeViewId) {
        const cur = recentTabs.get(activeViewId);
        if (!cur) return;
        const nextModel = await cur.handler(msg.id, msg.payload);
        if (nextModel) {
          cur.model = nextModel;
          recentTabs.set(nextModel.viewId, cur);
          activeViewId = nextModel.viewId;
          postState(panel, nextModel);
        }
      }
    }
  );

  panel.onDidDispose(() => {
    sharedPanel = undefined;
    activeViewId = undefined;
    recentTabs.clear();
  });

  return panel;
}
