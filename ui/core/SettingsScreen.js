export function createSettingsScreen(api) {
  const sections = [];

  function registerSection({ id, title, order = 50, render }) {
    sections.push({ id, title, order, render });
    sections.sort((a, b) => a.order - b.order);
  }

  async function mount(container) {
    const page = document.createElement('div');
    page.className = 'screen-page';

    const header = document.createElement('div');
    header.className = 'screen-title-bar';
    header.textContent = 'Настройки';
    page.appendChild(header);

    const coreSec = document.createElement('section');
    coreSec.className = 'settings-section';
    const cfg = await api.native.call('config.get');
    coreSec.innerHTML = `
      <div class="settings-section-title">Ядро MyEco</div>
      <div class="field-label">Путь к папке UI</div>
      <input class="input" id="cfg-ui" value="${escAttr(cfg.uiPath)}">
      <div class="field-label">Путь к папке плагинов</div>
      <input class="input" id="cfg-plugins" value="${escAttr(cfg.pluginsPath)}">
      <div class="field-label">Стартовый файл UI</div>
      <input class="input" id="cfg-entry" value="${escAttr(cfg.entryFile || 'index.html')}">
      <div class="field-label">Масштаб всех шрифтов (%)</div>
      <input class="input" id="cfg-zoom" type="number" min="50" max="200" step="5" value="${Number(cfg.fontZoom) || 100}">
      <button class="btn primary btn-save-center" id="cfg-save">Сохранить и перезагрузить</button>
    `;

    coreSec.querySelector('#cfg-save').onclick = async () => {
      try {
        const zoom = Math.min(200, Math.max(50, Number(coreSec.querySelector('#cfg-zoom').value) || 100));
        await api.native.call('config.save', {
          uiPath: coreSec.querySelector('#cfg-ui').value.trim(),
          pluginsPath: coreSec.querySelector('#cfg-plugins').value.trim(),
          entryFile: coreSec.querySelector('#cfg-entry').value.trim() || 'index.html',
          fontZoom: zoom,
          extra: cfg.extra || {}
        });
        await api.native.call('system.toast', { text: 'Конфиг ядра сохранен' });
        await api.native.call('system.reload');
      } catch (err) {
        api.native.call('system.toast', { text: 'Ошибка: ' + err.message });
      }
    };
    page.appendChild(coreSec);

    for (const sec of sections) {
      const box = document.createElement('section');
      box.className = 'settings-section';
      const titleEl = document.createElement('div');
      titleEl.className = 'settings-section-title';
      titleEl.textContent = sec.title;
      const bodyEl = document.createElement('div');
      bodyEl.style.display = 'flex';
      bodyEl.style.flexDirection = 'column';
      bodyEl.style.gap = '8px';

      box.append(titleEl, bodyEl);
      page.appendChild(box);
      try {
        await sec.render(bodyEl);
      } catch (err) {
        bodyEl.textContent = 'Ошибка рендера настроек: ' + err.message;
      }
    }

    container.appendChild(page);
  }

  return { registerSection, mount };
}

function escAttr(v) {
  return String(v || '').replace(/"/g, '&quot;');
}
