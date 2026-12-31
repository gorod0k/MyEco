export const order = 9;

const DEFAULTS = {
  tempDir: '/sdcard/MyEco/tmp/share_inbox'
};

function esc(v) {
  return String(v || '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

export async function init(api) {
  let cfg = await api.settings.loadPluginConfig('share_receiver', DEFAULTS);
  cfg.tempDir = (cfg.tempDir || DEFAULTS.tempDir).replace(/\/+$/, '');

  await api.native.call('share.setTempDir', { path: cfg.tempDir }).catch(() => {});

  api.settings.registerSection({
    id: 'share_receiver',
    title: 'Плагин Share Receiver',
    order: 29,
    render: (el) => {
      el.innerHTML = `
        <div class="field-label">Папка временного буфера (для закрытых content:// URI)</div>
        <input class="input" id="sr-temp-dir" value="${esc(cfg.tempDir)}">
        <button class="btn primary btn-save-center" id="sr-save">Сохранить настройки Share</button>
      `;
      el.querySelector('#sr-save').onclick = async () => {
        const nextDir = el.querySelector('#sr-temp-dir').value.trim().replace(/\/+$/, '') || DEFAULTS.tempDir;
        const next = { tempDir: nextDir };
        await api.settings.savePluginConfig('share_receiver', next);
        cfg = next;
        await api.native.call('share.setTempDir', { path: cfg.tempDir });
        await api.native.call('system.toast', { text: 'Настройки Share сохранены' });
      };
    }
  });

  async function deletePaths(paths) {
    for (const p of paths) {
      try {
        await api.native.call('fs.delete', { path: p, recursive: false });
      } catch (_) {}
    }
  }

  function restorePrevTab(prevTab) {
    if (prevTab && prevTab !== 'core') {
      api.native.call('webview.show', { id: prevTab }).catch(() => {});
    }
  }

  async function handleSharePayload(payload) {
    if (!payload || payload.empty) return;
    const items = Array.isArray(payload.items) ? payload.items : [];
    const text = String(payload.text || '').trim();
    const prevTab = payload.prevTab || 'core';

    if (items.length === 0) {
      if (text) {
        console.log('[SHARE_TEXT_STUB]', text.slice(0, 120));
        await api.native.call('system.toast', { text: 'Приём текста/ссылок будет добавлен позже' });
      }
      restorePrevTab(prevTab);
      return;
    }

    if (!api.vault?.openVaultForm) {
      await api.native.call('system.toast', { text: 'Плагин To Vault не загружен' });
      restorePrevTab(prevTab);
      return;
    }

    const sourceInfoMap = new Map();
    const tempCopyPaths = new Set();
    const paths = [];

    for (const it of items) {
      if (!it?.path) continue;
      paths.push(it.path);
      sourceInfoMap.set(it.path, {
        isOriginal: Boolean(it.isOriginal),
        sourceType: it.sourceType || 'copy'
      });
      if (!it.isOriginal) tempCopyPaths.add(it.path);
    }

    if (paths.length === 0) {
      restorePrevTab(prevTab);
      return;
    }

    await api.native.call('webview.show', { id: 'core' });

    await api.vault.openVaultForm(paths, {
      sourceInfoMap,
      onCancel: async () => {
        await deletePaths(Array.from(tempCopyPaths));
        restorePrevTab(prevTab);
      },
      onSubmitted: async (entries) => {
        // Удаляем временные копии только для тех файлов, которые пользователь пропустил вручную
        const skippedTemps = (entries || [])
          .filter((e) => e.skipSelected && tempCopyPaths.has(e.srcPath))
          .map((e) => e.srcPath);
        if (skippedTemps.length > 0) {
          await deletePaths(skippedTemps);
        }
        restorePrevTab(prevTab);
      }
    });
  }

  let pendingColdShare = null;
  try {
    const p = await api.native.call('share.consumePending');
    if (p && !p.empty) {
      pendingColdShare = p;
      api.skipInitialTabSwitch = true;
    }
  } catch (_) {}

  api.events.on('core:ready', () => {
    if (pendingColdShare) {
      const p = pendingColdShare;
      pendingColdShare = null;
      handleSharePayload(p);
    }
  });

  window.addEventListener('system:share-received', (ev) => {
    handleSharePayload(ev.detail);
  });
}
