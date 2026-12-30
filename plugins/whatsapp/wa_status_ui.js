(function () {
  if (window.__myEcoStatusUiLoaded) return;
  window.__myEcoStatusUiLoaded = true;

  var BTN_ID = 'myeco-wa-status-btn';
  var MODAL_ID = 'myeco-wa-status-modal';

  function statusDownloadSvg() {
    return '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
      '<circle cx="12" cy="12" r="9" stroke-dasharray="14 4"/>' +
      '<path d="M12 8v8"/>' +
      '<polyline points="8.5 12.5 12 16 15.5 12.5"/>' +
      '</svg>';
  }

  function findNavContainer() {
    var statusEl = document.querySelector(
      'header [data-icon*="status"], header button[aria-label*="Статус"], header button[aria-label*="Status"], header button[aria-label*="Чаты"], header button[aria-label*="Chats"]'
    );
    if (!statusEl) return null;
    var p = statusEl.parentElement;
    while (p && p !== document.body) {
      if (p.tagName === 'DIV' && p.querySelectorAll('button').length >= 3) {
        return { container: p, sampleBtn: statusEl.closest('button') || statusEl };
      }
      p = p.parentElement;
    }
    return null;
  }

  function ensureButton() {
    if (document.getElementById(BTN_ID)) return;
    if (!document.body) return;

    var nav = findNavContainer();
    if (nav && nav.container) {
      var wrap = document.createElement('div');
      wrap.style.cssText = 'display:flex;align-items:center;justify-content:center;padding:4px 0;';

      var btn = document.createElement('button');
      btn.id = BTN_ID;
      btn.type = 'button';
      btn.title = 'Сохранить статусы (MyEco)';
      btn.setAttribute('aria-label', 'Сохранить статусы MyEco');
      btn.innerHTML = statusDownloadSvg();
      btn.style.cssText = 'width:40px;height:40px;border-radius:50%;border:none;background:transparent;color:#aebac1;display:flex;align-items:center;justify-content:center;cursor:pointer;';
      btn.onclick = function (e) {
        e.preventDefault();
        e.stopPropagation();
        openStatusPicker();
      };

      wrap.appendChild(btn);
      nav.container.appendChild(wrap);
      return;
    }

    // Фоллбэк только если залогинены (WPP готов), но панель <header> не нашлась
    if (window.WPP && window.WPP.isReady && document.querySelector('#pane-side, #side')) {
      var fb = document.createElement('button');
      fb.id = BTN_ID;
      fb.type = 'button';
      fb.title = 'Сохранить статусы (MyEco)';
      fb.innerHTML = statusDownloadSvg();
      fb.style.cssText = 'position:fixed;left:10px;bottom:70px;z-index:99999;width:42px;height:42px;border-radius:50%;border:1px solid #2a303d;background:#171a21;color:#e6edf3;display:flex;align-items:center;justify-content:center;box-shadow:0 4px 12px rgba(0,0,0,0.5);cursor:pointer;';
      fb.onclick = function () { openStatusPicker(); };
      document.body.appendChild(fb);
    }
  }

  function formatTime(ts) {
    if (!ts) return '';
    var d = new Date(ts * 1000);
    var p = function (n) { return String(n).padStart(2, '0'); };
    return p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function formatBytes(b) {
    if (!b || b <= 0) return '';
    if (b >= 1048576) return (b / 1048576).toFixed(1) + ' МБ';
    if (b >= 1024) return Math.round(b / 1024) + ' КБ';
    return b + ' Б';
  }

  async function collectStatuses() {
    if (!window.WPP || !window.WPP.isReady) {
      throw new Error('WPP ещё загружается, подождите пару секунд');
    }

    var myWid = '';
    try {
      var me = window.WPP.user && window.WPP.user.getMeUser ? window.WPP.user.getMeUser() : null;
      if (me && me._serialized) myWid = me._serialized;
      else if (window.WPP.conn && window.WPP.conn.getMyUserId) {
        var mu = window.WPP.conn.getMyUserId();
        myWid = (mu && mu._serialized) ? mu._serialized : String(mu || '');
      }
    } catch (_) {}

    var store = window.WPP.whatsapp && window.WPP.whatsapp.StatusV3Store;
    if (!store || !store.getModelsArray) {
      throw new Error('StatusV3Store недоступен');
    }

    var feeds = store.getModelsArray() || [];
    var items = [];

    for (var i = 0; i < feeds.length; i++) {
      var f = feeds[i];
      if (!f) continue;
      var wid = (f.id && f.id._serialized) ? f.id._serialized : String(f.id || '');
      if (!wid || wid === myWid || f.isMyStatus) continue;

      var msgs = [];
      try {
        if (f.msgs && typeof f.msgs.getModelsArray === 'function') {
          msgs = f.msgs.getModelsArray();
        } else if (Array.isArray(f.msgs)) {
          msgs = f.msgs;
        }
        if ((!msgs || msgs.length === 0) && window.WPP.status && window.WPP.status.get) {
          var got = await window.WPP.status.get(wid).catch(function () { return null; });
          if (got && got.msgs && typeof got.msgs.getModelsArray === 'function') {
            msgs = got.msgs.getModelsArray();
          }
        }
      } catch (_) {}

      var mediaMsgs = [];
      for (var j = 0; j < (msgs || []).length; j++) {
        var m = msgs[j];
        if (!m) continue;
        var tp = String(m.type || '');
        if (tp === 'image' || tp === 'video') {
          mediaMsgs.push(m);
        }
      }
      if (mediaMsgs.length === 0) continue;

      var phone = wid.endsWith('@c.us') ? wid.split('@')[0] : '';
      var displayName = '';
      try {
        if (f.contact) {
          displayName = f.contact.name || f.contact.verifiedName || f.contact.shortName || f.contact.pushname || '';
        }
        if ((wid.endsWith('@lid') || wid.endsWith('@c.us')) && window.WPP.contact && window.WPP.contact.getPnLidEntry) {
          var entry = await window.WPP.contact.getPnLidEntry(wid).catch(function () { return null; });
          if (entry) {
            if (!phone && entry.phoneNumber && entry.phoneNumber.id) {
              phone = String(entry.phoneNumber.id);
            }
            if (!displayName && entry.contact) {
              displayName = entry.contact.name || entry.contact.verifiedName || entry.contact.shortName || entry.contact.pushname || '';
            }
          }
        }
      } catch (_) {}

      phone = String(phone || '').replace(/\D/g, '');
      var fallbackId = wid.split('@')[0];
      var authorLabel = displayName
        ? (phone ? displayName + ' (+' + phone + ')' : displayName)
        : (phone ? '+' + phone : fallbackId);

      for (var k = 0; k < mediaMsgs.length; k++) {
        var mm = mediaMsgs[k];
        var mid = (mm.id && mm.id._serialized) ? mm.id._serialized : String(mm.id || '');
        if (!mid) continue;
        var bodyThumb = (typeof mm.body === 'string' && mm.body.length > 30 && mm.body.indexOf(' ') === -1)
          ? ('data:image/jpeg;base64,' + mm.body)
          : '';
        items.push({
          id: mid,
          wid: wid,
          phone: phone,
          fallbackId: fallbackId,
          authorLabel: authorLabel,
          type: String(mm.type),
          mime: mm.mimetype || (mm.type === 'video' ? 'video/mp4' : 'image/jpeg'),
          t: Number(mm.t) || 0,
          size: Number(mm.size) || 0,
          caption: typeof mm.caption === 'string' ? mm.caption : '',
          thumb: bodyThumb
        });
      }
    }

    items.sort(function (a, b) { return b.t - a.t; });
    return items;
  }

  async function openStatusPicker() {
    var existing = document.getElementById(MODAL_ID);
    if (existing) existing.remove();

    var backdrop = document.createElement('div');
    backdrop.id = MODAL_ID;
    backdrop.style.cssText = 'position:fixed;inset:0;z-index:999999;background:rgba(0,0,0,0.78);display:flex;align-items:center;justify-content:center;padding:12px;font-family:system-ui,-apple-system,sans-serif;color:#e6edf3;';

    var card = document.createElement('div');
    card.style.cssText = 'width:100%;max-width:480px;max-height:86vh;background:#171a21;border:1px solid #2a303d;border-radius:12px;display:flex;flex-direction:column;overflow:hidden;';

    var header = document.createElement('div');
    header.style.cssText = 'padding:12px 14px;border-bottom:1px solid #2a303d;display:flex;align-items:center;justify-content:space-between;gap:8px;font-weight:700;font-size:15px;';
    header.innerHTML = '<span>Статусы WhatsApp</span>';

    var hdrBtns = document.createElement('div');
    hdrBtns.style.cssText = 'display:flex;gap:6px;align-items:center;';
    var selAllBtn = document.createElement('button');
    selAllBtn.textContent = 'Все';
    selAllBtn.style.cssText = 'background:#20242e;border:1px solid #2a303d;color:#e6edf3;padding:4px 9px;border-radius:6px;font-size:12px;cursor:pointer;';
    var closeBtn = document.createElement('button');
    closeBtn.textContent = '✕';
    closeBtn.style.cssText = 'background:#20242e;border:1px solid #2a303d;color:#e6edf3;padding:4px 9px;border-radius:6px;font-size:12px;cursor:pointer;';
    closeBtn.onclick = function () { backdrop.remove(); };
    hdrBtns.appendChild(selAllBtn);
    hdrBtns.appendChild(closeBtn);
    header.appendChild(hdrBtns);

    var body = document.createElement('div');
    body.style.cssText = 'flex:1;overflow-y:auto;padding:10px;display:flex;flex-direction:column;gap:8px;';
    body.innerHTML = '<div style="text-align:center;padding:30px;color:#8b949e;font-size:13px;">Загрузка статусов...</div>';

    var footer = document.createElement('div');
    footer.style.cssText = 'padding:10px 12px;border-top:1px solid #2a303d;display:flex;flex-direction:column;gap:6px;';
    var progEl = document.createElement('div');
    progEl.id = 'myeco-st-progress';
    progEl.style.cssText = 'font-size:12px;color:#93c5fd;text-align:center;display:none;';
    var saveBtn = document.createElement('button');
    saveBtn.id = 'myeco-st-save-btn';
    saveBtn.textContent = 'Сохранить выбранные (0)';
    saveBtn.disabled = true;
    saveBtn.style.cssText = 'width:100%;padding:10px;border-radius:8px;border:none;background:#3b82f6;color:#fff;font-weight:600;font-size:14px;cursor:pointer;opacity:0.45;';
    footer.appendChild(progEl);
    footer.appendChild(saveBtn);

    card.appendChild(header);
    card.appendChild(body);
    card.appendChild(footer);
    backdrop.appendChild(card);
    backdrop.onclick = function (e) { if (e.target === backdrop) backdrop.remove(); };
    document.body.appendChild(backdrop);

    var items = [];
    var selected = new Set();

    function syncSaveBtn() {
      saveBtn.textContent = 'Сохранить выбранные (' + selected.size + ')';
      saveBtn.disabled = selected.size === 0;
      saveBtn.style.opacity = selected.size === 0 ? '0.45' : '1';
      var allSel = items.length > 0 && selected.size === items.length;
      selAllBtn.textContent = allSel ? 'Снять' : 'Все';
    }

    selAllBtn.onclick = function () {
      if (items.length === 0) return;
      if (selected.size === items.length) selected.clear();
      else items.forEach(function (it) { selected.add(it.id); });
      body.querySelectorAll('input[type="checkbox"]').forEach(function (cb) {
        cb.checked = selected.has(cb.dataset.id);
      });
      syncSaveBtn();
    };

    saveBtn.onclick = function () {
      if (selected.size === 0) return;
      var queue = items.filter(function (it) { return selected.has(it.id); }).map(function (it) {
        return {
          msgId: it.id,
          phone: it.phone,
          fallbackId: it.fallbackId,
          mime: it.mime,
          type: it.type
        };
      });
      window.__myEcoStatusSaveQueue = queue;
      saveBtn.disabled = true;
      saveBtn.style.opacity = '0.45';
      progEl.style.display = 'block';
      progEl.textContent = 'Подготовка сохранения...';
      console.log('__MYECO_WA_SAVE_STATUSES__');
    };

    try {
      items = await collectStatuses();
      if (items.length === 0) {
        body.innerHTML = '<div style="text-align:center;padding:30px;color:#8b949e;font-size:13px;">Активных фото/видео статусов не найдено</div>';
        return;
      }

      body.innerHTML = '';
      items.forEach(function (it) {
        var row = document.createElement('label');
        row.style.cssText = 'display:flex;align-items:center;gap:10px;padding:8px;border:1px solid #2a303d;border-radius:8px;background:#0f1115;cursor:pointer;';

        var cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.dataset.id = it.id;
        cb.style.cssText = 'width:18px;height:18px;flex-shrink:0;accent-color:#3b82f6;';
        cb.onchange = function () {
          if (cb.checked) selected.add(it.id);
          else selected.delete(it.id);
          syncSaveBtn();
        };

        var thumbBox = document.createElement('div');
        thumbBox.style.cssText = 'width:52px;height:52px;border-radius:6px;overflow:hidden;background:#20242e;flex-shrink:0;display:flex;align-items:center;justify-content:center;position:relative;';
        if (it.thumb) {
          var img = document.createElement('img');
          img.src = it.thumb;
          img.style.cssText = 'width:100%;height:100%;object-fit:cover;display:block;';
          thumbBox.appendChild(img);
        } else {
          thumbBox.textContent = it.type === 'video' ? '��' : '��️';
        }
        if (it.type === 'video') {
          var badge = document.createElement('span');
          badge.textContent = '▶';
          badge.style.cssText = 'position:absolute;bottom:2px;right:3px;font-size:10px;background:rgba(0,0,0,0.75);color:#fff;padding:1px 4px;border-radius:4px;';
          thumbBox.appendChild(badge);
        }

        var info = document.createElement('div');
        info.style.cssText = 'min-width:0;flex:1;display:flex;flex-direction:column;gap:3px;';
        var topLine = document.createElement('div');
        topLine.style.cssText = 'font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
        topLine.textContent = it.authorLabel;

        var metaLine = document.createElement('div');
        metaLine.style.cssText = 'font-size:11px;color:#8b949e;';
        metaLine.textContent = (it.type === 'video' ? 'Видео' : 'Фото') +
          (it.size ? ' · ' + formatBytes(it.size) : '') +
          (it.t ? ' · ' + formatTime(it.t) : '');

        info.appendChild(topLine);
        info.appendChild(metaLine);
        if (it.caption) {
          var capLine = document.createElement('div');
          capLine.style.cssText = 'font-size:11px;color:#cbd5e1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
          capLine.textContent = it.caption;
          info.appendChild(capLine);
        }

        row.appendChild(cb);
        row.appendChild(thumbBox);
        row.appendChild(info);
        body.appendChild(row);
      });
    } catch (err) {
      body.innerHTML = '<div style="text-align:center;padding:24px;color:#ff7b72;font-size:13px;">Ошибка: ' + (err.message || err) + '</div>';
    }
  }

  var obs = new MutationObserver(function () { ensureButton(); });
  if (document.body) obs.observe(document.body, { childList: true, subtree: true });
  setInterval(ensureButton, 2000);
  ensureButton();
})();
