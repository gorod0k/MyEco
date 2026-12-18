export const order = 20;
export async function init(api) {
  let closeActiveModal = null;

  api.slots.register('viewer:overlay-top', ({ file }) => {
    const btn = document.createElement('button');
    btn.className = 'btn sm';
    btn.textContent = 'ⓘ';
    btn.onclick = () => showExifModal(file);
    return btn;
  }, 5);

  async function showExifModal(file) {
    let info;
    try {
      info = await api.native.call('media.getExif', { path: file.path });
    } catch (err) {
      api.native.call('system.toast', { text: 'Ошибка EXIF: ' + err.message });
      return;
    }

    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';

    const rows = [
      ['Имя', file.name],
      ['Путь', file.path],
      ['Размер', `${api.format.formatSize(info.size)} (${info.size} Б)`],
      ['Разрешение', info.width && info.height ? `${info.width} × ${info.height}` : '—'],
      ['Изменен', api.format.formatDate(info.mtime)],
      ['Дата съемки', info.dateTime || '—'],
      ['Устройство', [info.make, info.model].filter(Boolean).join(' ') || '—'],
      ['Параметры', [
        info.fNumber ? `f/${info.fNumber}` : '',
        info.exposureTime ? `${info.exposureTime}s` : '',
        info.iso ? `ISO ${info.iso}` : '',
        info.focalLength ? `${info.focalLength}mm` : ''
      ].filter(Boolean).join(' · ') || '—']
    ];

    const card = document.createElement('div');
    card.className = 'modal-card';
    card.innerHTML = `
      <div class="modal-header">
        <span>Информация о файле</span>
        <button class="btn sm" id="meta-close">✕</button>
      </div>
      <div class="modal-body">
        <table class="meta-table">
          ${rows.map(([k, v]) => `<tr><td>${k}</td><td>${String(v).replace(/</g, '&lt;')}</td></tr>`).join('')}
        </table>
        <div class="controls-group" style="margin-top:6px">
          <button class="btn sm" id="meta-share">Поделиться</button>
          <button class="btn sm" id="meta-open">Открыть внешним...</button>
        </div>
      </div>
    `;

    backdrop.appendChild(card);
    document.body.appendChild(backdrop);

    const close = () => {
      backdrop.remove();
      closeActiveModal = null;
    };
    closeActiveModal = close;

    card.querySelector('#meta-close').onclick = close;
    backdrop.onclick = (e) => { if (e.target === backdrop) close(); };
    card.querySelector('#meta-share').onclick = () => api.native.call('system.share', { paths: [file.path] });
    card.querySelector('#meta-open').onclick = () => api.native.call('system.openExternal', { path: file.path });
  }

  api.events.on('system:back', (ctx) => {
    if (!ctx.handled && closeActiveModal) {
      closeActiveModal();
      ctx.handled = true;
    }
  });
}
