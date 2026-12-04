export const INSPECTOR_STYLES = `
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 0 24px 36px;
    background: var(--vscode-editor-background);
    color: var(--vscode-editor-foreground);
    font-family: var(--vscode-font-family);
    font-size: 13px;
    line-height: 1.5;
  }
  .tab-bar {
    display: flex;
    align-items: center;
    gap: 4px;
    overflow-x: auto;
    padding: 10px 0 8px;
    margin-bottom: 12px;
    border-bottom: 1px solid var(--vscode-panel-border);
  }
  .tab-bar.hidden { display: none; }
  .tab-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 10px;
    border-radius: 6px;
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
    border: 1px solid transparent;
    background: transparent;
    color: var(--vscode-descriptionForeground);
  }
  .tab-pill:hover {
    background: var(--vscode-sideBar-background);
    color: var(--vscode-editor-foreground);
  }
  .tab-pill.active {
    background: var(--vscode-sideBar-background);
    border-color: var(--vscode-panel-border);
    color: var(--vscode-editor-foreground);
    font-weight: 600;
  }
  .tab-close {
    font-size: 13px;
    line-height: 1;
    opacity: 0.65;
    padding: 0 2px;
    border-radius: 3px;
  }
  .tab-close:hover { opacity: 1; background: rgba(128,128,128,0.25); }
  .header {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    padding: 14px 0 16px;
    border-bottom: 1px solid var(--vscode-panel-border);
  }
  .heading { margin: 0; font-size: 18px; font-weight: 700; }
  .subheading { margin: 4px 0 0; color: var(--vscode-descriptionForeground); font-size: 12.5px; }
  .actions { display: flex; flex-wrap: wrap; gap: 8px; }
  button {
    cursor: pointer;
    border-radius: 5px;
    padding: 6px 12px;
    font-size: 12px;
    font-weight: 600;
    border: 1px solid var(--vscode-panel-border);
    background: var(--vscode-button-secondaryBackground, rgba(128,128,128,0.16));
    color: var(--vscode-button-secondaryForeground, var(--vscode-editor-foreground));
  }
  button:hover { opacity: 0.9; }
  button.primary {
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
    border-color: transparent;
  }
  button.row-btn {
    padding: 3px 9px;
    font-size: 11.5px;
    font-weight: 500;
  }
  .metrics {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
    gap: 10px;
    margin: 16px 0 16px;
  }
  .metric-card {
    background: var(--vscode-sideBar-background);
    border: 1px solid var(--vscode-panel-border);
    border-radius: 8px;
    padding: 10px 14px;
  }
  .metric-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--vscode-descriptionForeground); }
  .metric-value { font-size: 18px; font-weight: 700; margin-top: 2px; }
  .tone-ok { color: #34d399; }
  .tone-warn { color: #fbbf24; }
  .tone-error { color: #f87171; }
  .tone-info { color: #38bdf8; }
  .charts {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
    gap: 12px;
    margin: 0 0 18px;
  }
  .chart-card {
    background: var(--vscode-sideBar-background);
    border: 1px solid var(--vscode-panel-border);
    border-radius: 8px;
    padding: 12px 14px;
  }
  .chart-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 8px;
  }
  .chart-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: var(--vscode-descriptionForeground); }
  .chart-val { font-size: 16px; font-weight: 700; }
  .chart-delta { font-size: 11.5px; font-weight: 600; margin-left: 6px; }
  .chart-svg { width: 100%; height: 52px; display: block; overflow: visible; }
  .chart-foot {
    display: flex;
    justify-content: space-between;
    font-size: 10.5px;
    color: var(--vscode-descriptionForeground);
    margin-top: 4px;
  }
  .toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin: 4px 0 16px;
  }
  .search-input {
    flex: 1;
    min-width: 200px;
    max-width: 420px;
    padding: 6px 10px;
    border-radius: 5px;
    border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
    background: var(--vscode-input-background, var(--vscode-sideBar-background));
    color: var(--vscode-input-foreground, var(--vscode-editor-foreground));
    font-family: var(--vscode-font-family);
    font-size: 12.5px;
    outline: none;
  }
  .search-input:focus {
    border-color: var(--vscode-focusBorder, #38bdf8);
  }
  .filter-pills {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .pill {
    padding: 4px 10px;
    border-radius: 999px;
    font-size: 11.5px;
    font-weight: 600;
    background: transparent;
    border: 1px solid var(--vscode-panel-border);
    color: var(--vscode-descriptionForeground);
  }
  .pill.active {
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
    border-color: transparent;
  }
  .section { margin-top: 18px; }
  .section-head { display: flex; align-items: baseline; justify-content: space-between; margin-bottom: 8px; }
  .section-title { margin: 0; font-size: 14px; font-weight: 700; }
  .section-sub { font-size: 12px; color: var(--vscode-descriptionForeground); }
  .row-list {
    border: 1px solid var(--vscode-panel-border);
    border-radius: 8px;
    overflow: hidden;
  }
  .row {
    padding: 10px 14px;
    background: var(--vscode-sideBar-background);
    border-bottom: 1px solid var(--vscode-panel-border);
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
  }
  .row:last-child { border-bottom: none; }
  .row-main { flex: 1; min-width: 0; }
  .row-top { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .row-title { font-weight: 600; word-break: break-word; font-family: var(--vscode-editor-font-family); font-size: 12.5px; }
  .row-meta { font-size: 12px; color: var(--vscode-descriptionForeground); }
  .row-detail { font-size: 12px; color: var(--vscode-descriptionForeground); margin-top: 3px; word-break: break-word; }
  .badge {
    font-size: 10.5px;
    font-weight: 700;
    padding: 1px 7px;
    border-radius: 999px;
    border: 1px solid currentColor;
    text-transform: uppercase;
  }
  .bar-bg {
    height: 5px;
    border-radius: 3px;
    background: var(--vscode-panel-border);
    margin-top: 6px;
    overflow: hidden;
    max-width: 380px;
  }
  .bar-fill { height: 100%; background: #38bdf8; border-radius: 3px; }
  .row-actions { display: flex; flex-wrap: wrap; gap: 6px; flex-shrink: 0; }
  .empty {
    padding: 24px;
    text-align: center;
    border: 1px dashed var(--vscode-panel-border);
    border-radius: 8px;
    color: var(--vscode-descriptionForeground);
  }
`;
