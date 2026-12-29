export const order = 45;

const PHOTO_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp']);
const MAX_BOT_FILE_BYTES = 50 * 1024 * 1024;

const DEFAULTS = {
  botToken: '',
  chatId: '',
  inboxDir: '/sdcard/MyEco/tg_inbox',
  sendAsDocument: true
};

function TG_SVG() {
  return `<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" style="display:block"><path d="M9.78 18.65l.28-4.23 7.68-6.92c.34-.31-.07-.46-.52-.19L7.74 13.3 3.64 12c-.88-.25-.89-.86.2-1.3l15.97-6.16c.73-.33 1.43.18 1.15 1.3l-2.72 12.81c-.19.91-.74 1.13-1.5.71L12.6 16.3l-1.99 1.93c-.23.23-.42.42-.83.42z"/></svg>`;
}

function getExt(name) {
  const idx = name.lastIndexOf('.');
  return idx > 0 ? name.slice(idx + 1).toLowerCase() : '';
}

function esc(v) {
  return String(v || '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

export async function init(api) {
  let cfg = await api.settings.loadPluginConfig('telegram', DEFAULTS);

  // Лента и offset хранятся только в памяти до закрытия приложения
  const feed = [];
  let lastUpdateId = 0;
  let pollTimer = null;
  let isPolling = false;
  let activeScreenHost = null;
  let closeSendModalFn = null;

  async function tgCall(method, { jsonBody, multipart } = {}, tokenOverride = null) {
    const token = (tokenOverride ?? cfg.botToken ?? '').trim();
    if (!token) throw new Error('Не указан botToken в Настройках → Telegram');
    const url = `https://api.telegram.org/bot${token}/${method}`;
    const res = await api.native.call('http.request', {
      url,
      method: (jsonBody || multipart) ? 'POST' : 'GET',
      ...(jsonBody ? { jsonBody } : {}),
      ...(multipart ? { multipart } : {})
    });
    let parsed = null;
    try { parsed = JSON.parse(res.body || '{}'); } catch (_) {}
    if (!res.ok || !parsed?.ok) {
      throw new Error(parsed?.description || `Telegram HTTP ${res.status}`);
    }
    return parsed.result;
  }

  async function uniqueDest(dir, fileName) {
    const cleanDir = dir.replace(/\/+$/, '');
    const idx = fileName.lastIndexOf('.');
    const stem = idx > 0 ? fileName.slice(0, idx) : fileName;
    const ext = idx > 0 ? fileName.slice(idx + 1) : '';
    let i = 0;
    while (true) {
      const name = i === 0 ? fileName : (ext ? `${stem}_${i}.${ext}` : `${stem}_${i}`);
      const full = `${cleanDir}/${name}`;
      const ex = await api.native.call('fs.exists', { path: full });
      if (!ex.exists) return { name, path: full };
      i++;
    }
  }

  function extractIncomingItem(upd) {
    const msg = upd.message || upd.channel_post;
    if (!msg) return null;
    if (cfg.chatId && String(msg.chat?.id) !== String(cfg.chatId).trim()) return null;

    let file = null;
    if (msg.document) {
      file = {
        fileId: msg.document.file_id,
        name: msg.document.file_name || `doc_${msg.message_id}`,
        size: msg.document.file_size || 0
      };
    } else if (Array.isArray(msg.photo) && msg.photo.length > 0) {
      const best = msg.photo[msg.photo.length - 1];
      file = {
        fileId: best.file_id,
        name: `tg_photo_${msg.message_id}.jpg`,
        size: best.file_size || 0
      };
    } else if (msg.video) {
      file = {
        fileId: msg.video.file_id,
        name: msg.video.file_name || `tg_video_${msg.message_id}.mp4`,
        size: msg.video.file_size || 0
      };
    } else if (msg.audio) {
      file = {
        fileId: msg.audio.file_id,
        name: msg.audio.file_name || `tg_audio_${msg.message_id}.mp3`,
        size: msg.audio.file_size || 0
      };
    } else if (msg.voice) {
      file = {
        fileId: msg.voice.file_id,
        name: `tg_voice_${msg.message_id}.ogg`,
        size: msg.voice.file_size || 0
      };
    }

    const text = msg.text || msg.caption || '';
    if (!text && !file) return null;

    return {
      key: `in_${upd.update_id}`,
      dir: 'in',
      sender: msg.from?.first_name || msg.chat?.title || 'Telegram',
      ts: (msg.date || Math.floor(Date.now() / 1000)) * 1000,
      text,
      file,
      downloadedName: null,
      downloading: false
    };
  }

  function updatePollingUi() {
    if (!activeScreenHost) return;
    const btn = activeScreenHost.querySelector('#tg-refresh');
    if (btn) {
      btn.disabled = isPolling;
      btn.innerHTML = isPolling
        ? `<span class="tg-spinner"></span> <span>Загрузка...</span>`
        : `<span>↻ Проверить</span>`;
    }
    if (feed.length === 0) renderFeed();
  }

  async function copyToClipboard(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch (_) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;opacity:0;left:-9999px';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    api.native.call('system.toast', { text: 'Скопировано' });
  }

  function attachLongPressCopy(card, textToCopy) {
    if (!textToCopy) return;
    let timer = null;
    let startX = 0;
    let startY = 0;
    let moved = false;

    const clear = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };

    card.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1 || e.target.closest('button, a, input')) return;
      const t = e.touches[0];
      startX = t.clientX;
      startY = t.clientY;
      moved = false;
      clear();
      timer = setTimeout(() => {
        timer = null;
        if (moved) return;
        try { navigator.vibrate?.(20); } catch (_) {}
        const prevBg = card.style.background;
        card.style.background = 'rgba(59, 130, 246, 0.32)';
        setTimeout(() => { card.style.background = prevBg; }, 220);
        copyToClipboard(textToCopy);
      }, 420);
    }, { passive: true });

    card.addEventListener('touchmove', (e) => {
      if (moved || e.touches.length !== 1) {
        clear();
        return;
      }
      const t = e.touches[0];
      if (Math.hypot(t.clientX - startX, t.clientY - startY) > 10) {
        moved = true;
        clear();
      }
    }, { passive: true });

    card.addEventListener('touchend', clear, { passive: true });
    card.addEventListener('touchcancel', clear, { passive: true });
    card.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  async function pollUpdates(silent = true) {
    if (isPolling || !cfg.botToken || !cfg.chatId) return;
    isPolling = true;
    updatePollingUi();
    try {
      const q = lastUpdateId > 0 ? `?offset=${lastUpdateId + 1}&timeout=0` : '?timeout=0';
      const updates = await tgCall(`getUpdates${q}`);
      let added = false;
      for (const upd of updates || []) {
        if (upd.update_id > lastUpdateId) lastUpdateId = upd.update_id;
        const entry = extractIncomingItem(upd);
        if (entry && !feed.some((x) => x.key === entry.key)) {
          feed.push(entry);
          added = true;
        }
      }
      if (added) renderFeed();
    } catch (err) {
      if (!silent) api.native.call('system.toast', { text: 'TG: ' + err.message });
    } finally {
      isPolling = false;
      updatePollingUi();
    }
  }

  async function downloadAttachment(item) {
    if (!item.file || item.downloading || item.downloadedName) return;
    item.downloading = true;
    renderFeed();
    try {
      const fileInfo = await tgCall(`getFile?file_id=${encodeURIComponent(item.file.fileId)}`);
      if (!fileInfo.file_path) throw new Error('Telegram не вернул file_path');
      const token = cfg.botToken.trim();
      const fileUrl = `https://api.telegram.org/file/bot${token}/${fileInfo.file_path}`;
      const inbox = (cfg.inboxDir || DEFAULTS.inboxDir).replace(/\/+$/, '');
      await api.native.call('fs.mkdir', { path: inbox });
      const target = await uniqueDest(inbox, item.file.name);
      await api.native.call('http.download', { url: fileUrl, destPath: target.path });
      await api.native.call('fs.mediaScan', { paths: [target.path] });
      item.downloadedName = target.name;
      api.native.call('system.toast', { text: `Сохранено: ${target.name}` });
    } catch (err) {
      api.native.call('system.toast', { text: 'Ошибка скачивания: ' + err.message });
    } finally {
      item.downloading = false;
      renderFeed();
    }
  }

  async function sendTextMessage(text) {
    const clean = text.trim();
    if (!clean) return;
    if (!cfg.botToken || !cfg.chatId) {
      api.native.call('system.toast', { text: 'Укажите botToken и chatId в Настройках' });
      return;
    }
    const res = await tgCall('sendMessage', {
      jsonBody: { chat_id: cfg.chatId.trim(), text: clean }
    });
    feed.push({
      key: `out_${Date.now()}_${Math.random()}`,
      dir: 'out',
      sender: 'Я',
      ts: (res.date || Math.floor(Date.now() / 1000)) * 1000,
      text: clean,
      file: null
    });
    renderFeed();
  }

  async function sendFilesToTg(paths, caption, asDocument, onProgress) {
    if (!cfg.botToken || !cfg.chatId) {
      throw new Error('Укажите botToken и chatId в Настройках → Telegram');
    }
    let sent = 0;
    for (let i = 0; i < paths.length; i++) {
      const p = paths[i];
      const name = p.split('/').pop() || p;
      onProgress?.(`${i + 1} / ${paths.length} · ${name}`);

      const st = await api.native.call('fs.stat', { path: p });
      if (!st.exists || st.isDir) continue;
      if (st.size > MAX_BOT_FILE_BYTES) {
        api.native.call('system.toast', { text: `Пропущен (>50 МБ): ${name}` });
        continue;
      }

      const isPhoto = PHOTO_EXTS.has(getExt(name));
      const usePhoto = !asDocument && isPhoto;
      const method = usePhoto ? 'sendPhoto' : 'sendDocument';
      const field = usePhoto ? 'photo' : 'document';

      const fields = { chat_id: cfg.chatId.trim() };
      if (i === 0 && caption.trim()) {
        fields.caption = caption.trim().slice(0, 1024);
      }

      const res = await tgCall(method, {
        multipart: {
          fields,
          files: [{ field, path: p, fileName: name }]
        }
      });

      feed.push({
        key: `out_${Date.now()}_${i}`,
        dir: 'out',
        sender: 'Я',
        ts: (res.date || Math.floor(Date.now() / 1000)) * 1000,
        text: i === 0 && caption.trim() ? caption.trim() : '',
        file: { name, size: st.size },
        downloadedName: 'отправлено'
      });
      sent++;
    }
    renderFeed();
    return sent;
  }

  function renderFeed() {
    if (!activeScreenHost) return;
    const listEl = activeScreenHost.querySelector('#tg-feed');
    if (!listEl) return;

    if (!cfg.botToken || !cfg.chatId) {
      listEl.innerHTML = `<div class="empty-state">Укажите <b>botToken</b> и <b>chatId</b> в Настройках → Плагин Telegram</div>`;
      return;
    }
    if (feed.length === 0) {
      if (isPolling) {
        listEl.innerHTML = `<div class="empty-state" style="display:flex;flex-direction:column;align-items:center;gap:10px"><span class="tg-spinner lg"></span><span>Загрузка сообщений...</span></div>`;
      } else {
        listEl.innerHTML = `<div class="empty-state">Сообщений пока нет. Нажмите «↻ Проверить» или напишите ниже.</div>`;
      }
      return;
    }

    listEl.innerHTML = '';
    feed.forEach((item) => {
      const card = document.createElement('div');
      const isOut = item.dir === 'out';
      card.style.cssText = `
        background: ${isOut ? 'rgba(59, 130, 246, 0.14)' : 'var(--surface)'};
        border: 1px solid ${isOut ? 'rgba(59, 130, 246, 0.4)' : 'var(--border)'};
        border-radius: 10px;
        padding: 9px 11px;
        display: flex;
        flex-direction: column;
        gap: 6px;
        align-self: ${isOut ? 'flex-end' : 'flex-start'};
        max-width: 92%;
        min-width: 55%;
        user-select: none;
        -webkit-user-select: none;
        -webkit-touch-callout: none;
      `;

      const timeStr = api.format.formatDate(item.ts);
      const top = document.createElement('div');
      top.style.cssText = 'display:flex;justify-content:space-between;gap:10px;font-size:11px;color:var(--muted)';
      top.innerHTML = `<span><b>${esc(item.sender)}</b></span><span>${esc(timeStr)}</span>`;
      card.appendChild(top);

      if (item.text) {
        const txt = document.createElement('div');
        txt.style.cssText = 'font-size:14px;white-space:pre-wrap;word-break:break-word;line-height:1.35';
        txt.textContent = item.text;
        card.appendChild(txt);
      }

      if (item.file) {
        const fRow = document.createElement('div');
        fRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;background:var(--bg);padding:6px 8px;border-radius:6px;border:1px solid var(--border)';
        const fInfo = document.createElement('div');
        fInfo.style.cssText = 'font-size:12px;min-width:0;word-break:break-all';
        const sz = item.file.size ? ` (${api.format.formatSize(item.file.size)})` : '';
        fInfo.textContent = `📎 ${item.file.name}${sz}`;
        fRow.appendChild(fInfo);

        if (item.dir === 'in') {
          const dlBtn = document.createElement('button');
          dlBtn.className = 'btn sm' + (item.downloadedName ? ' active' : ' primary');
          dlBtn.style.flexShrink = '0';
          dlBtn.disabled = item.downloading || Boolean(item.downloadedName);
          dlBtn.textContent = item.downloadedName
            ? '✓ Скачано'
            : (item.downloading ? '...' : 'Скачать');
          dlBtn.onclick = () => downloadAttachment(item);
          fRow.appendChild(dlBtn);
        }
        card.appendChild(fRow);
      }

      attachLongPressCopy(card, item.text || item.file?.name || '');
      listEl.appendChild(card);
    });
    listEl.scrollTop = listEl.scrollHeight;
  }

  function openSendModal(paths) {
    closeSendModalFn?.();
    const hasPhoto = paths.some((p) => PHOTO_EXTS.has(getExt(p)));

    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const card = document.createElement('div');
    card.className = 'modal-card';
    card.innerHTML = `
      <div class="modal-header">
        <span>Отправить в Telegram (${paths.length})</span>
        <button class="btn sm" id="tgm-close">✕</button>
      </div>
      <div class="modal-body">
        <div class="field-label">Подпись (caption, необязательно)</div>
        <textarea class="input" id="tgm-caption" rows="3" maxlength="1024" placeholder="Комментарий к файлу..."></textarea>
        ${hasPhoto ? `
          <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer">
            <input type="checkbox" id="tgm-as-doc" ${cfg.sendAsDocument !== false ? 'checked' : ''}>
            Как файл (без сжатия)
          </label>
        ` : ''}
        <div id="tgm-status" style="font-size:12px;color:var(--muted);display:none"></div>
        <button class="btn primary btn-save-center" id="tgm-send">Отправить</button>
      </div>
    `;
    backdrop.appendChild(card);
    document.body.appendChild(backdrop);

    const close = () => {
      backdrop.remove();
      closeSendModalFn = null;
    };
    closeSendModalFn = close;

    card.querySelector('#tgm-close').onclick = close;
    backdrop.onclick = (e) => { if (e.target === backdrop) close(); };

    card.querySelector('#tgm-send').onclick = async () => {
      const btn = card.querySelector('#tgm-send');
      const statusEl = card.querySelector('#tgm-status');
      const caption = card.querySelector('#tgm-caption').value;
      const docEl = card.querySelector('#tgm-as-doc');
      const asDoc = docEl ? docEl.checked : true;

      btn.disabled = true;
      statusEl.style.display = 'block';
      statusEl.textContent = 'Подготовка...';

      try {
        const sent = await sendFilesToTg(paths, caption, asDoc, (msg) => {
          statusEl.textContent = `Отправка: ${msg}`;
        });
        api.native.call('system.toast', { text: `Отправлено в Telegram: ${sent}` });
        close();
        api.browser?.clearSelection();
      } catch (err) {
        statusEl.style.color = '#ff7b72';
        statusEl.textContent = 'Ошибка: ' + err.message;
        btn.disabled = false;
      }
    };
  }

  // Настройки плагина
  api.settings.registerSection({
    id: 'telegram',
    title: 'Плагин Telegram',
    order: 35,
    render: (el) => {
      el.innerHTML = `
        <div class="field-label">Bot Token (от @BotFather)</div>
        <input class="input" id="tg-token" type="password" placeholder="123456:ABC..." value="${esc(cfg.botToken)}">
        <div class="field-label">Chat ID</div>
        <div class="dir-row">
          <input class="input" id="tg-chat" placeholder="-100... или 123456789" value="${esc(cfg.chatId)}">
          <button class="btn sm" id="tg-detect" style="white-space:nowrap">Найти ID</button>
        </div>
        <div class="field-label">Папка для входящих файлов (inboxDir)</div>
        <input class="input" id="tg-inbox" value="${esc(cfg.inboxDir)}">
        <label style="display:flex;align-items:center;gap:8px;font-size:13px;margin-top:4px;cursor:pointer">
          <input type="checkbox" id="tg-as-doc" ${cfg.sendAsDocument !== false ? 'checked' : ''}>
          По умолчанию слать фото как файл (без сжатия)
        </label>
        <button class="btn primary btn-save-center" id="tg-save">Сохранить настройки Telegram</button>
      `;

      el.querySelector('#tg-detect').onclick = async () => {
        const token = el.querySelector('#tg-token').value.trim();
        if (!token) {
          api.native.call('system.toast', { text: 'Сначала введите Bot Token' });
          return;
        }
        try {
          const updates = await tgCall('getUpdates?timeout=0', {}, token);
          for (let i = updates.length - 1; i >= 0; i--) {
            const msg = updates[i].message || updates[i].channel_post || updates[i].my_chat_member;
            if (msg?.chat?.id != null) {
              el.querySelector('#tg-chat').value = String(msg.chat.id);
              const label = msg.chat.title || msg.chat.username || msg.chat.first_name || msg.chat.id;
              api.native.call('system.toast', { text: `Найден чат: ${label}` });
              return;
            }
          }
          api.native.call('system.toast', { text: 'Сообщений не найдено — напишите боту в Telegram и повторите' });
        } catch (err) {
          api.native.call('system.toast', { text: 'Ошибка: ' + err.message });
        }
      };

      el.querySelector('#tg-save').onclick = async () => {
        const next = {
          botToken: el.querySelector('#tg-token').value.trim(),
          chatId: el.querySelector('#tg-chat').value.trim(),
          inboxDir: el.querySelector('#tg-inbox').value.trim().replace(/\/+$/, '') || DEFAULTS.inboxDir,
          sendAsDocument: el.querySelector('#tg-as-doc').checked
        };
        await api.settings.savePluginConfig('telegram', next);
        cfg = next;
        api.native.call('system.toast', { text: 'Настройки Telegram сохранены' });
      };
    }
  });

  // Экран Telegram (в главном меню ⚙)
  api.screens.register({
    id: 'telegram',
    title: 'Telegram',
    icon: '✈️',
    order: 45,
    mount: (host) => {
      activeScreenHost = host;
      host.innerHTML = `
        <div style="display:flex;flex-direction:column;height:100vh;height:100svh">
          <div style="background:var(--surface);border-bottom:1px solid var(--border);padding:10px 54px 10px 12px;display:flex;align-items:center;justify-content:space-between;gap:8px">
            <div style="font-size:18px;font-weight:700">Telegram</div>
            <div class="controls-group">
              <button class="btn sm" id="tg-refresh">↻ Проверить</button>
              <button class="btn sm" id="tg-clear">Очистить</button>
            </div>
          </div>
          <div id="tg-feed" style="flex:1;overflow-y:auto;padding:10px;display:flex;flex-direction:column;gap:8px"></div>
          <div style="background:var(--surface);border-top:1px solid var(--border);padding:8px 10px;display:flex;gap:8px;align-items:flex-end">
            <textarea class="input" id="tg-msg-input" rows="1" placeholder="Сообщение в Telegram..." style="flex:1;resize:none;overflow-y:hidden;line-height:1.35"></textarea>
            <button class="btn primary" id="tg-msg-send" style="height:36px">${TG_SVG()}</button>
          </div>
        </div>
      `;

      const inputEl = host.querySelector('#tg-msg-input');
      const sendBtn = host.querySelector('#tg-msg-send');

      const autoResizeInput = () => {
        const vpH = window.visualViewport?.height || window.innerHeight || 600;
        const maxH = Math.max(110, Math.round(vpH * 0.5));
        inputEl.style.height = 'auto';
        inputEl.style.maxHeight = `${maxH}px`;
        const nextH = Math.min(inputEl.scrollHeight, maxH);
        inputEl.style.height = `${nextH}px`;
        inputEl.style.overflowY = inputEl.scrollHeight > maxH ? 'auto' : 'hidden';
      };

      inputEl.addEventListener('input', autoResizeInput);
      inputEl.addEventListener('paste', () => setTimeout(autoResizeInput, 0));
      const onVpResize = () => autoResizeInput();
      window.visualViewport?.addEventListener('resize', onVpResize);
      host._tgCleanup = () => window.visualViewport?.removeEventListener('resize', onVpResize);

      const doSend = async () => {
        const txt = inputEl.value;
        if (!txt.trim()) return;
        sendBtn.disabled = true;
        try {
          await sendTextMessage(txt);
          inputEl.value = '';
          autoResizeInput();
        } catch (err) {
          api.native.call('system.toast', { text: 'Ошибка отправки: ' + err.message });
        } finally {
          sendBtn.disabled = false;
        }
      };

      sendBtn.onclick = doSend;
      host.querySelector('#tg-refresh').onclick = () => pollUpdates(false);
      host.querySelector('#tg-clear').onclick = () => {
        feed.length = 0;
        renderFeed();
      };

      autoResizeInput();
      renderFeed();
      pollUpdates(true);
      pollTimer = setInterval(() => {
        if (!document.hidden) pollUpdates(true);
      }, 5000);
    },
    unmount: () => {
      clearInterval(pollTimer);
      pollTimer = null;
      activeScreenHost?._tgCleanup?.();
      activeScreenHost = null;
    }
  });

  // Кнопка "✈️ TG" в нижней панели Галереи
  if (api.browser) {
    api.slots.register('browser:bulk-actions', ({ paths }) => {
      if (!paths || paths.length === 0) return null;
      const btn = document.createElement('button');
      btn.className = 'btn sm';
      btn.title = 'Отправить в Telegram';
      btn.innerHTML = `${TG_SVG()} <span>TG</span>`;
      btn.onclick = () => openSendModal(paths);
      return btn;
    }, 8);
  }

  api.events.on('screen:changed', ({ to }) => {
    if (to !== 'browser') closeSendModalFn?.();
  });

  api.events.on('system:back', (ctx) => {
    if (!ctx.handled && closeSendModalFn) {
      closeSendModalFn();
      ctx.handled = true;
    }
  }, 85);
}
