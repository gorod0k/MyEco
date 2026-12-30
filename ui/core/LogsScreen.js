export function createLogsScreen(api) {
  let activeBox = null;
  let unsubNative = null;

  const isNoisyLine = (line) => line.includes('was preloaded using link preload') || line.includes('__MYECO_WA_SAVE_STATUSES__');

  async function mount(container) {
    const page = document.createElement('div');
    page.className = 'screen-page';

    const header = document.createElement('div');
    header.className = 'screen-title-bar';
    header.textContent = 'Логи';
    page.appendChild(header);

    const actions = document.createElement('div');
    actions.className = 'controls-group';
    actions.innerHTML = `
      <button class="btn sm" id="log-copy">Копировать</button>
      <button class="btn sm" id="log-clear">Очистить</button>
      <button class="btn sm" id="log-reload">Обновить UI</button>
      <button class="btn sm" id="log-native">Нативная панель</button>
    `;
    page.appendChild(actions);

    const box = document.createElement('div');
    box.className = 'logs-box';
    activeBox = box;
    page.appendChild(box);
    container.appendChild(page);

    const res = await api.native.call('system.getLogs');
    const lines = (res.logs || []).filter((l) => !isNoisyLine(l));
    box.textContent = lines.join('\n') || 'Логов пока нет';
    box.scrollTop = box.scrollHeight;

    const onNativeLog = (ev) => {
      const line = ev.detail?.line;
      if (!activeBox || !line || isNoisyLine(line)) return;
      activeBox.textContent += (activeBox.textContent ? '\n' : '') + line;
      activeBox.scrollTop = activeBox.scrollHeight;
    };
    window.addEventListener('native:log', onNativeLog);
    unsubNative = () => window.removeEventListener('native:log', onNativeLog);

    actions.querySelector('#log-copy').onclick = async () => {
      try {
        await navigator.clipboard.writeText(box.textContent);
        api.native.call('system.toast', { text: 'Логи скопированы' });
      } catch (_) {
        api.native.call('system.toast', { text: 'Используйте выделение текста' });
      }
    };

    actions.querySelector('#log-clear').onclick = async () => {
      await api.native.call('system.clearLogs');
      box.textContent = '';
    };

    actions.querySelector('#log-reload').onclick = () => api.native.call('system.reload');
    actions.querySelector('#log-native').onclick = () => api.native.call('system.showDebug');
  }

  function unmount() {
    activeBox = null;
    unsubNative?.();
    unsubNative = null;
  }

  return { mount, unmount };
}
