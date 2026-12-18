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

    // Параграф ядра MyEco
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
      <div class="field-label">Доп. конфиг (roots, databases, plugins JSON)</div>
      <textarea class="input" id="cfg-extra" rows="7" style="font-family:monospace;font-size:12px"></textarea>
      <div class="controls-group" style="margin-top:4px">
        <button class="btn primary" id="cfg-save">Сохранить и перезагрузить</button>
      </div>
    `;
    coreSec.querySelector('#cfg-extra').value = JSON.stringify(cfg.extra || {}, null, 2);

    coreSec.querySelector('#cfg-save').onclick = async () => {
      try {
        const extraObj = JSON.parse(coreSec.querySelector('#cfg-extra').value || '{}');
        await api.native.call('config.save', {
          uiPath: coreSec.querySelector('#cfg-ui').value.trim(),
          pluginsPath: coreSec.querySelector('#cfg-plugins').value.trim(),
          entryFile: coreSec.querySelector('#cfg-entry').value.trim() || 'index.html',
          extra: extraObj
        });
        await api.native.call('system.toast', { text: 'Конфиг сохранен' });
        await api.native.call('system.reload');
      } catch (err) {
        api.native.call('system.toast', { text: 'Ошибка: ' + err.message });
      }
    };
    page.appendChild(coreSec);

    // Параграфы плагинов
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
