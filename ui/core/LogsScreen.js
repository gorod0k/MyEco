export function createLogsScreen(api) {
  const jsLogs = [];
  let activeBox = null;
  let unsubNative = null;

  const origLog = console.log.bind(console);
  const origWarn = console.warn.bind(console);
  const origErr = console.error.bind(console);

  function pushJsLog(lvl, args) {
    const ts = new Date().toTimeString().slice(0, 8);
    const msg = args.map((a) => {
      if (a instanceof Error) return a.stack || a.message;
      if (typeof a === 'object') {
        try { return JSON.stringify(a); } catch (_) { return String(a); }
      }
      return String(a);
    }).join(' ');
    const line = `[${ts}][JS_${lvl}] ${msg}`;
    jsLogs.push(line);
    if (jsLogs.length > 200) jsLogs.shift();
    if (activeBox) {
      activeBox.textContent += (activeBox.textContent ? '\n' : '') + line;
      activeBox.scrollTop = activeBox.scrollHeight;
    }
  }

  console.log = (...a) => { origLog(...a); pushJsLog('INFO', a); };
  console.warn = (...a) => { origWarn(...a); pushJsLog('WARN', a); };
  console.error = (...a) => { origErr(...a); pushJsLog('ERR', a); };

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
      <button class="btn sm" id="log-av1">AV1 энкодеры</button>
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
    const combined = [...(res.logs || []), ...jsLogs];
    box.textContent = combined.join('\n') || 'Логов пока нет';
    box.scrollTop = box.scrollHeight;

    const onNativeLog = (ev) => {
      if (!activeBox || !ev.detail?.line) return;
      activeBox.textContent += (activeBox.textContent ? '\n' : '') + ev.detail.line;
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
      jsLogs.length = 0;
      await api.native.call('system.clearLogs');
      box.textContent = '';
    };

    actions.querySelector('#log-reload').onclick = () => api.native.call('system.reload');
    actions.querySelector('#log-native').onclick = () => api.native.call('system.showDebug');

    actions.querySelector('#log-av1').onclick = async () => {
      const btn = actions.querySelector('#log-av1');
      btn.disabled = true;
      try {
        const res = await api.native.call('media.getAv1Encoders');
        const text = res.report || JSON.stringify(res, null, 2);
        pushJsLog('AV1', ['\n' + text]);
      } catch (err) {
        pushJsLog('ERR', ['Ошибка диагностики AV1:', err.message || String(err)]);
      } finally {
        btn.disabled = false;
      }
    };
  }

  function unmount() {
    activeBox = null;
    unsubNative?.();
    unsubNative = null;
  }

  return { mount, unmount };
}
