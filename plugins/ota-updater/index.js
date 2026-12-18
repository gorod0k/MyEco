const DEFAULTS = {
  repo: '',       // формат: username/MyEco
  branch: 'main',
  token: '',      // пусто для публичного репо, PAT для приватного
  syncUi: true,
  syncPlugins: true
};

function arrayBufferToBase64(buf) {
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export async function init(api) {
  let cfg = await api.settings.loadPluginConfig('ota-updater', DEFAULTS);
  let closeModalFn = null;

  const statePath = `${api.config.pluginsPath}/ota-updater/state.json`;

  async function loadState() {
    try {
      const ex = await api.native.call('fs.exists', { path: statePath });
      if (ex.exists) {
        const res = await api.native.call('fs.readText', { path: statePath });
        return JSON.parse(res.text || '{}');
      }
    } catch (_) {}
    return { commit: '', files: {} };
  }

  async function saveState(state) {
    await api.native.call('fs.writeText', {
      path: statePath,
      text: JSON.stringify(state, null, 2)
    });
  }

  function apiHeaders(token) {
    const h = { Accept: 'application/vnd.github+json' };
    if (token) h.Authorization = `Bearer ${token}`;
    return h;
  }

  async function fetchJson(url, token) {
    const resp = await fetch(url, { headers: apiHeaders(token), cache: 'no-store' });
    if (!resp.ok) {
      const txt = await resp.text().catch(() => '');
      throw new Error(`GitHub API ${resp.status}: ${txt.slice(0, 140)}`);
    }
    return resp.json();
  }

  function mapDestPath(repoPath) {
    if (repoPath.startsWith('ui/')) {
      return `${api.config.uiPath}/${repoPath.slice(3)}`;
    }
    if (repoPath.startsWith('plugins/')) {
      return `${api.config.pluginsPath}/${repoPath.slice(8)}`;
    }
    return null;
  }

  function isProtectedLocalFile(repoPath) {
    if (/^plugins\/[^/]+\/(settings|state)\.json$/i.test(repoPath)) return true;
    const name = repoPath.split('/').pop();
    return name === '.DS_Store' || name === 'Thumbs.db';
  }

  async function downloadBlobBase64(repo, commitSha, entry, token) {
    if (!token) {
      const encoded = entry.path.split('/').map(encodeURIComponent).join('/');
      const rawUrl = `https://raw.githubusercontent.com/${repo}/${commitSha}/${encoded}`;
      const resp = await fetch(rawUrl, { cache: 'no-store' });
      if (!resp.ok) throw new Error(`RAW ${resp.status}: ${entry.path}`);
      const buf = await resp.arrayBuffer();
      return arrayBufferToBase64(buf);
    }
    const blob = await fetchJson(
      `https://api.github.com/repos/${repo}/git/blobs/${entry.sha}`,
      token
    );
    return blob.content;
  }

  async function runOtaModal(forceFull = false) {
    if (!cfg.repo || !cfg.repo.includes('/')) {
      api.native.call('system.toast', { text: 'Укажите репозиторий (owner/repo) в Настройках' });
      api.screens.activate('settings', true);
      return;
    }

    closeModalFn?.();

    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const card = document.createElement('div');
    card.className = 'modal-card';
    card.innerHTML = `
      <div class="modal-header">
        <span>OTA-обновление (${cfg.branch || 'main'})</span>
        <button class="btn sm" id="ota-close">✕</button>
      </div>
      <div class="modal-body">
        <div id="ota-status" style="font-size:13px">Подключение к GitHub...</div>
        <div style="height:6px;background:var(--bg);border-radius:4px;overflow:hidden;border:1px solid var(--border)">
          <div id="ota-bar" style="height:100%;width:0%;background:var(--accent);transition:width 0.15s"></div>
        </div>
        <div id="ota-log" class="logs-box" style="max-height:200px"></div>
        <div class="controls-group" id="ota-actions" style="display:none;margin-top:4px">
          <button class="btn primary btn-save-center" id="ota-reload">Перезагрузить UI</button>
        </div>
      </div>
    `;
    backdrop.appendChild(card);
    document.body.appendChild(backdrop);

    let aborted = false;
    const close = () => {
      aborted = true;
      backdrop.remove();
      closeModalFn = null;
    };
    closeModalFn = close;
    card.querySelector('#ota-close').onclick = close;

    const statusEl = card.querySelector('#ota-status');
    const barEl = card.querySelector('#ota-bar');
    const logEl = card.querySelector('#ota-log');
    const actionsEl = card.querySelector('#ota-actions');
    const addLog = (line) => {
      logEl.textContent += (logEl.textContent ? '\n' : '') + line;
      logEl.scrollTop = logEl.scrollHeight;
    };

    try {
      const repo = cfg.repo.trim();
      const branch = (cfg.branch || 'main').trim();
      const token = (cfg.token || '').trim();

      statusEl.textContent = `Проверка ветки ${branch}...`;
      const commitInfo = await fetchJson(
        `https://api.github.com/repos/${repo}/commits/${encodeURIComponent(branch)}`,
        token
      );
      const commitSha = commitInfo.sha;
      const shortSha = commitSha.slice(0, 7);
      const commitMsg = (commitInfo.commit?.message || '').split('\n')[0];
      addLog(`Коммит: ${shortSha} — ${commitMsg}`);

      statusEl.textContent = 'Чтение дерева файлов...';
      const treeRes = await fetchJson(
        `https://api.github.com/repos/${repo}/git/trees/${commitSha}?recursive=1`,
        token
      );

      const state = forceFull ? { commit: '', files: {} } : await loadState();
      const prevFiles = state.files || {};

      const targetBlobs = (treeRes.tree || []).filter((e) => {
        if (e.type !== 'blob') return false;
        if (isProtectedLocalFile(e.path)) return false;
        if (cfg.syncUi && e.path.startsWith('ui/')) return true;
        if (cfg.syncPlugins && e.path.startsWith('plugins/')) return true;
        return false;
      });

      const toUpdate = [];
      for (const entry of targetBlobs) {
        const dest = mapDestPath(entry.path);
        if (!dest) continue;
        let need = forceFull || prevFiles[entry.path] !== entry.sha;
        if (!need) {
          const ex = await api.native.call('fs.exists', { path: dest });
          if (!ex.exists) need = true;
        }
        if (need) toUpdate.push({ entry, dest });
      }

      if (toUpdate.length === 0) {
        barEl.style.width = '100%';
        statusEl.textContent = `У вас актуальная версия (${shortSha})`;
        addLog('Измененных файлов в ui/ и plugins/ нет.');
        await saveState({ commit: commitSha, files: prevFiles });
        return;
      }

      statusEl.textContent = `Обновление файлов: 0 / ${toUpdate.length}`;
      const nextFiles = { ...prevFiles };
      let done = 0;

      for (const { entry, dest } of toUpdate) {
        if (aborted) return;
        const b64 = await downloadBlobBase64(repo, commitSha, entry, token);
        await api.native.call('fs.writeBase64', { path: dest, base64: b64 });
        nextFiles[entry.path] = entry.sha;
        done++;
        barEl.style.width = `${Math.round((done / toUpdate.length) * 100)}%`;
        statusEl.textContent = `Обновление файлов: ${done} / ${toUpdate.length}`;
        addLog(`✓ ${entry.path}`);
      }

      await saveState({ commit: commitSha, files: nextFiles });
      statusEl.textContent = `Готово! Обновлено файлов: ${done} (${shortSha})`;
      actionsEl.style.display = 'flex';
      card.querySelector('#ota-reload').onclick = () => api.native.call('system.reload');
    } catch (err) {
      statusEl.textContent = 'Ошибка обновления';
      statusEl.style.color = '#ff7b72';
      addLog(`ERR: ${err.message}`);
    }
  }

  api.settings.registerSection({
    id: 'ota-updater',
    title: 'Плагин OTA-обновление',
    order: 30,
    render: (el) => {
      el.innerHTML = `
        <div class="field-label">GitHub репозиторий (owner/repo)</div>
        <input class="input" id="ota-repo" placeholder="username/MyEco" value="${esc(cfg.repo)}">
        <div class="field-label">Ветка</div>
        <input class="input" id="ota-branch" value="${esc(cfg.branch || 'main')}">
        <div class="field-label">GitHub Token (только для приватного репо)</div>
        <input class="input" id="ota-token" type="password" placeholder="ghp_..." value="${esc(cfg.token)}">
        <label style="display:flex;align-items:center;gap:8px;font-size:13px;margin-top:4px">
          <input type="checkbox" id="ota-ui" ${cfg.syncUi ? 'checked' : ''}>
          Обновлять папку ui/
        </label>
        <label style="display:flex;align-items:center;gap:8px;font-size:13px">
          <input type="checkbox" id="ota-plugins" ${cfg.syncPlugins ? 'checked' : ''}>
          Обновлять папку plugins/ (кроме settings.json)
        </label>
        <button class="btn primary btn-save-center" id="ota-save">Сохранить настройки OTA</button>
        <div class="controls-group" style="margin-top:4px">
          <button class="btn sm" style="flex:1;justify-content:center" id="ota-run">Обновить изменённые</button>
          <button class="btn sm" style="flex:1;justify-content:center" id="ota-force">Скачать всё заново</button>
        </div>
      `;

      const readForm = () => ({
        repo: el.querySelector('#ota-repo').value.trim(),
        branch: el.querySelector('#ota-branch').value.trim() || 'main',
        token: el.querySelector('#ota-token').value.trim(),
        syncUi: el.querySelector('#ota-ui').checked,
        syncPlugins: el.querySelector('#ota-plugins').checked
      });

      el.querySelector('#ota-save').onclick = async () => {
        cfg = readForm();
        await api.settings.savePluginConfig('ota-updater', cfg);
        api.native.call('system.toast', { text: 'Настройки OTA сохранены' });
      };

      el.querySelector('#ota-run').onclick = async () => {
        cfg = readForm();
        await api.settings.savePluginConfig('ota-updater', cfg);
        runOtaModal(false);
      };

      el.querySelector('#ota-force').onclick = async () => {
        cfg = readForm();
        await api.settings.savePluginConfig('ota-updater', cfg);
        runOtaModal(true);
      };
    }
  });

  api.screens.registerMenuAction({
    title: 'OTA-обновление',
    icon: '☁️',
    onClick: () => runOtaModal(false)
  });

  api.events.on('system:back', (ctx) => {
    if (!ctx.handled && closeModalFn) {
      closeModalFn();
      ctx.handled = true;
    }
  });
}

function esc(v) {
  return String(v || '').replace(/"/g, '&quot;');
}
