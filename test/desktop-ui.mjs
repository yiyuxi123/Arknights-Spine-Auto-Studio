import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { launchChrome, CdpClient, newPageSession, evalJs } from '../src/cdp.mjs';

const url = 'http://127.0.0.1:' + (process.env.ZDXR_PORT || '4879') + '/ui/';
const errors = [];
const logs = [];

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zdxr-ui-'));
const chrome = launchChrome({ width: 1280, height: 900, userDataDir });
let cdp;
async function runChecks() {
  const wsUrl = await chrome.wsUrl();
  cdp = new CdpClient(wsUrl);
  await cdp.open();
  const { sessionId } = await newPageSession(cdp, url);

  // capture console + exceptions
  cdp.on('Runtime.consoleAPICalled', (p) => {
    const text = (p.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
    logs.push('[console] ' + text);
    if (p.type === 'error') errors.push('[console.error] ' + text);
  });
  cdp.on('Runtime.exceptionThrown', (p) => {
    errors.push('[exception] ' + (p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || 'unknown'));
  });
  cdp.on('Log.entryAdded', (p) => {
    if (p.entry?.level === 'error') errors.push('[log] ' + p.entry.text);
  });
  try { await cdp.send('Log.enable', {}, sessionId); } catch {}

  const send = (m, p) => cdp.send(m, p, sessionId);
  await new Promise((r) => setTimeout(r, 2500));

  const checks = {};
  checks.title = await evalJs(send, 'document.title');
  checks.tabs = await evalJs(send, 'document.querySelectorAll(".tab-btn").length');
  checks.cards = await evalJs(send, 'document.querySelectorAll(".model-card").length');
  checks.chromeChip = await evalJs(send, 'document.getElementById("chip-chrome").textContent');
  checks.srvChip = await evalJs(send, 'document.getElementById("chip-srv").textContent');
  checks.animChips = await evalJs(send, 'document.querySelectorAll("#gen-anims .chip-anim").length');

  // settings panel
  await evalJs(send, "(() => { document.getElementById('btn-settings').click(); return true; })()");
  await new Promise((r) => setTimeout(r, 800));
  checks.settingsOpen = await evalJs(send, '!document.getElementById("settings-overlay").hidden');
  checks.cfgCurrent = await evalJs(send, 'document.getElementById("cfg-current").textContent');
  checks.cfgModel = await evalJs(send, 'document.getElementById("cfg-model").value');
  await evalJs(send, "(() => { document.getElementById('btn-settings-close').click(); return true; })()");

  // guard: run with prompt but no model -> inline error + jump to models tab
  await evalJs(send, "(() => { document.getElementById('tl-prompt').value = '\u6D4B\u8BD5\u52A8\u4F5C'; document.getElementById('btn-run').click(); return true; })()");
  await new Promise((r) => setTimeout(r, 500));
  checks.guardRun = await evalJs(send, 'document.getElementById("run-status").textContent.includes("\u9009\u62E9\u4E00\u4E2A\u6A21\u578B")');
  checks.guardTab = await evalJs(send, 'document.querySelector(".tab-btn.active").dataset.tab === "models"');

  // Resolve metadata only. Switching kind must invalidate the previous selection.
  for (const [kind, name, id, view] of [
    ['char', '弑君者', 'char_1502_crosly', '基建'],
    ['enemy', '弑君者', 'enemy_1502_crowns', '战斗'],
    ['enemy', '霜星', 'enemy_1505_frstar', '战斗'],
  ]) {
    const result = await evalJs(send, `(async () => {
      const el = id => document.getElementById(id);
      document.querySelector('input[name=kind][value=${kind}]').click();
      const input = el('f-name');
      if (input.value !== '${name}') {
        input.value = '${name}';
        input.dispatchEvent(new Event('input'));
      }
      const cleared = !el('resolve-out').textContent && !el('skin-row').offsetHeight && !el('f-view').options.length;
      el('btn-resolve').click();
      const deadline = Date.now() + 30000;
      while (el('resolve-out').textContent.startsWith('⏳') && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      return { cleared, text: el('resolve-out').textContent, skin: el('f-skin').value, view: el('f-view').value };
    })()`);
    checks[id] = result;
    if (!result.cleared || !result.text.includes(id) || result.skin !== '默认' || result.view !== view) {
      errors.push('Unexpected resolution for ' + id + ': ' + JSON.stringify(result));
    }
  }

  console.log('CHECKS:');
  for (const [k, v] of Object.entries(checks)) console.log('  ' + k + ' = ' + JSON.stringify(v));
  console.log('ERRORS (' + errors.length + '):');
  for (const e of errors.slice(0, 20)) console.log('  ' + e);
  console.log('LOGS tail:');
  for (const l of logs.slice(-8)) console.log('  ' + l);
}

try {
  await runChecks();
  if (errors.length) process.exitCode = 1;
} finally {
  cdp?.close();
  await chrome.close();
  fs.rmSync(userDataDir, { recursive: true, force: true });
}
