import { CONFIG, HIGHLIGHTS_CONF } from './config.js';
import { NotesApi, DRAFT_ID } from './api.js';

// Санация HTML — оставляем только разрешенные теги, всё остальное → текст
export function sanitize(html)
{
    const tmp = document.createElement('div');
    tmp.innerHTML = html;
    tmp.querySelectorAll('*').forEach(el => {
        if (!CONFIG.ALLOWED_TAGS.includes(el.tagName)) el.replaceWith(...el.childNodes);
    });
    return tmp.innerHTML;
}

// Markdown → HTML (вызывается ТОЛЬКО при импорте .md-файлов)
export function mdToHtml (md)
{
    // marked по умолчанию создаёт <p>. Заменяем на <div> для совместимости с contentEditable
    let html = marked.parse(md, { breaks: true, gfm: true });
    html = html.replace(/<p\b[^>]*>/gi, '<div>').replace(/<\/p>/gi, '</div>');
    return html	//return sanitize(html); // ваша санация
}

//••••••••••••••••••••••••••••••••••••••••••••••••••••••••

// ОГЛАВЛЕНИЕ: читает DOM напрямую, без конвертации и парсинга
export function updateTOC()
{
    const editor = document.getElementById('note-content');
    const toc = document.getElementById('toc-list');
    if (!toc) return;
    toc.innerHTML = '';

    let idx = 0;
    editor.querySelectorAll('h1, h2, h3').forEach(h => {
        if (!h.id) h.id = `h-${idx++}`; // временный ID для скролла
        const item = document.createElement('div');
        item.className = `toc-item toc-${h.tagName.toLowerCase()}`;
        item.textContent = h.textContent;
        item.onclick = () => {
            document.getElementById('right-sidebar')?.close();
			document.getElementById('left-sidebar')?.close();
            h.scrollIntoView({ behavior: 'smooth', block: 'center' });
        };
        toc.appendChild(item);
    });
}

//═════════════════════════════
//════════ Select Mode ════════
//═════════════════════════════
export const lineSelect = {
	
    enabled: false,
    selected: new Set(),

    enable (on) { this.enabled = on; if (!on) this.clear() },
	
	enable (on)
	{
        this.enabled = on; 
        if (!on) this.clear();
        else this.normalizeBlocks(); // Оборачиваем голый текст при включении
    },
	
	normalizeBlocks()
	{
        const editor = document.getElementById('note-content');
        if (!editor) return;
        
        // Теги, которые УЖЕ являются блоками и не требуют обертки
        const blockTags = new Set(['DIV', 'P', 'H1', 'H2', 'H3', 'LI', 'BLOCKQUOTE', 'PRE', 'UL', 'OL']);
        let wrapper = null;
        
        // Array.from фиксирует текущие узлы, чтобы цикл не сломался при их перемещении
        Array.from(editor.childNodes).forEach(node => {
            if (node.nodeType === 1 && blockTags.has(node.tagName.toUpperCase()))
                wrapper = null; // Встретили готовый блок — сбрасываем текущую обертку
			else if (node.nodeName === 'BR')
			{
                // Если это <br>, кладем его в обертку и ЗАКРЫВАЕМ её (чтобы следующая строка была в новом div)
                if (!wrapper) {
                    wrapper = document.createElement('div');
                    editor.insertBefore(wrapper, node);
                }
                wrapper.appendChild(node);
                wrapper = null; 
            }
			else
			{
                // Игнорируем пустые текстовые узлы (пробелы/переносы кода) между блоками
                if (node.nodeType === 3 && node.textContent.trim() === '' && !wrapper) return;
                if (!wrapper)
				{
                    wrapper = document.createElement('div');
                    editor.insertBefore(wrapper, node);
                }
                wrapper.appendChild(node);
            }
        });
    },
	
	lastToggled: null, // Память для долгого тапа (точка А)
    // forceState = true (выделить), false (снять), null (переключить)
    toggleLine (line, forceState = null) {
        if (!line?.classList) return;
        const state = forceState !== null ? forceState : !this.selected.has(line);
        if (state)
		{
            this.selected.add(line);
            line.classList.add('line-selected');
        }
		else
		{
            this.selected.delete(line);
            line.classList.remove('line-selected');
        }
        this.lastToggled = line; // Запоминаем эту строку как "Точку А"
    },
    // Метод выделения диапазона "От А до Б"
    selectRange (targetLine)
	{
        if (!this.lastToggled || !this.isLine(targetLine)) return;
        const editor = document.getElementById('note-content');
        // Собираем все строки в редакторе по порядку сверху вниз
        const allLines = Array.from(editor.querySelectorAll('div, p, h1, h2, h3, li, blockquote')).filter(el => this.isLine(el));
        const idx1 = allLines.indexOf(this.lastToggled);
        const idx2 = allLines.indexOf(targetLine);
        if (idx1 === -1 || idx2 === -1) return;
        const start = Math.min(idx1, idx2);
        const end = Math.max(idx1, idx2);
        // Выделяем всё, что между ними
        for (let i = start; i <= end; i++)
		{
            this.selected.add(allLines[i]);
            allLines[i].classList.add('line-selected');
        }
        this.lastToggled = targetLine; // Сдвигаем "Точку А"
    },

	clear()
	{
        this.selected.forEach(line => line?.classList?.remove('line-selected'));
        this.selected.clear();
        try { window.getSelection().removeAllRanges(); } catch(e) {}	// Сбрасываем старый текстовый курсор
    },

	getText ()	// получить текст выделенных строк
	{
		if (this.selected.size === 0) return '';
		// Сортируем строки по порядку в DOM:
		const lines = Array.from(this.selected).sort((a, b) =>
			a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
		);
		// Собираем текст, убирая лишние переносы от браузера
		return lines.map(l => {
			let text = l.innerText || l.textContent || '';
			// Если браузер вернул \n для <br> или добавил его в конец блока — срезаем
			return text.replace(/\n$/, ''); 
		}).join('\n').trim();
    },

    removeSelected() {
        this.selected.forEach(line => line?.remove?.());
        this.clear();
    },

    isLine (el)
  	{
  		const editor = document.getElementById('note-content');
  		return el && el !== editor && el.closest?.('div, p, h1, h2, h3, li')
  	},

    // UI-хелперы
    updateButton (active)
	{
		// Подсвечиваем саму кнопку select
        document.querySelector('[data-cmd="select"]')?.classList.toggle('active', active);
		// Вешаем класс-маркер на весь тулбар
        document.getElementById('md-toolbar')?.classList.toggle('select-mode-active', active);
    },

    updateEditor (editor, active)
	{
        if (!editor) return;
        editor.classList.toggle('line-select-mode', active);
		// ВАЖНО: в режиме выделения Отключаем редактирование, чтобы на мобилках не вылезала клавиатура!
		editor.contentEditable = active ? 'false' : 'true';
    }

};//end-of:lineSelect

//═════════════════════════════
//════════ NOTE ════════
//═════════════════════════════
export const Note = {
    // 🔒 Ленивый доступ к DOM (не требует init, не ломает модульность)
    get _title_el() { return document.getElementById('note-title') },
    get _content_el() { return document.getElementById('note-content') },

    // контент
    get title() { return this._title_el.value.trim() },
    get text() { return this._content_el.innerText.trim() },
    get html() { return this._content_el.innerHTML },
	
    // Внутреннее состояние:
    // 🔒 Приватное состояние (не выносить наружу!)
    _isDirty: false,
    _isSaving: false,
    _saveTimeout: null,
    // Публичные геттеры состояния
    get isDirty() { return this._isDirty },
    get isSaving() { return this._isSaving },

    // ─── Управление статусом ───────────────────────────────────
    setDirty(val) { this._isDirty = val; NotesApi.updateStatus(val ? 'dirty' : 'saved'); },

    // ─── Debounce-планировщик сохранения ───────────────────────
    scheduleSave()
	{
        clearTimeout(this._saveTimeout);
        // if (!this._isSaving)	БЕЗ проверки _isSaving (важно!)
		this.setDirty(true);
		// Всегда устанавливаем таймер, даже если _isSaving = true
        // Когда текущее сохранение завершится, таймер сработает
		this._saveTimeout = setTimeout(() => this.save(), CONFIG.SAVE_DEBOUNCE_MS);
    },

    // ─── Основное сохранение (ТЯЖЁЛАЯ конвертация ТОЛЬКО здесь) ─
    async save (force = false)
    {
		// защита от паралелльных сохранений:
        if (this._isSaving)
		{
			// Защита от спама при создании НОВОЙ заметки:
            // Если запись НОВАЯ (еще нет ID), мы ЖЕСТКО блокируем параллельные 
            // сохранения даже при force=true, иначе сервер получит N команд INSERT
            if (AppState.mode === 'editor' && NotesApi.getCurrentId() === DRAFT_ID) return;
            if (!force) { this._saveQueued = true; return; }
        }

		const idAtStart = NotesApi.getCurrentId(); // Захватываем ID ДО сохранения
        clearTimeout(this._saveTimeout);
        this._isSaving = true;

        try {
            if (AppState.mode === 'editor')
            {
                // Пустую заметку не сохраняем
                if (!this.title && !this.text)
					return NotesApi.resetDraft();
                await NotesApi.sync(this.title, this.html, force);
			}
			// Обновляем состояние только если мы всё ещё в той же заметке
			if (NotesApi.getCurrentId() === idAtStart)
			{
				this.setDirty(false);
				// зелёная пульсация + короткий вибро:
                window.showSaveFeedback(true);
			}
        } catch (e) {
            console.error('Save failed:', e);
			if (NotesApi.getCurrentId() === idAtStart)	// При ошибке тоже проверяем ID
			{
				this.setDirty(true); // при ошибке остаёмся в "грязном" состоянии
				// Красная вспышка рамки при ЛЮБОЙ ошибке сохранения:
                window.showSaveFeedback(false);
			}
			throw e; // <--- ОБЯЗАТЕЛЬНО ПРОБРОСИТЬ ОШИБКУ ВВЕРХ, чтобы saveCurrent() ее поймал
        } finally { this._isSaving = false }
    },
	
	// ─── СИНХРОННАЯ проверка: можно ли уйти? ───────────────
    canLeave()
	{
        // Пустой черновик — сбрасываем без сохранения
        if (NotesApi.getCurrentId() === DRAFT_ID && !this.title && !this.text)
		{
            NotesApi.resetDraft();
            window.Actions.resetEditor();
            this.setDirty(false);
            return true;
        }
        
        if (!this.title)	// если нет названия — подсветить и ждать ввода:
		{
            this._title_el.focus();
            this._title_el.style.outline = '2px solid red';
            this._title_el.addEventListener('input', () => this._title_el.style.outline = '', { once: true });
            return false;	//	блокировка жеста
        }
        
        return true;
    },
	
	// ─── ФОНОВОЕ сохранение (fire-and-forget) ───────────────
    saveInBackground()
	{
        if (this._isSaving) return; // Не запускаем параллельные сохранения
        this.save(true).catch(e => {
            console.error('`saveInBackground` failed:', e);
            this.setDirty(true); // Оставляем в "грязном" состоянии
        });
    },

    // ─── Обработчик beforeunload (блокировка закрытия) ─────────
    onBeforeUnload(e)
	{
        if (this._isDirty || this._isSaving)
		{
            e.preventDefault();
            e.returnValue = 'Есть несохраненные изменения. Вы уверены?';
        }
    },

};//end-of:Note

export function Highlights()
{
    if (!CSS.highlights) return;	// поддерживает ли браузер Highlight API

    const editor = document.getElementById('note-content');
    if (!editor) return;

    CSS.highlights.clear();	// Очищаем старые подсветки

    const hashRanges = [], urlRanges = [], markerRanges = { orange:[], purple:[], green:[], gray:[], red:[], blue:[] };
	const commentRanges = []; // Массив для комментариев
	
	// Экранируем маркер из конфига, чтобы спецсимволы не сломали регулярку
    const escapedMarker = HIGHLIGHTS_CONF.COMMENT_MARKER.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&');
    // Регулярка: Ищем (начало строки ИЛИ пробел) + (МАРКЕР) + (забегание вперед на пробел)
    const commentRegEx = new RegExp(`(?:^|\\s)(${escapedMarker})(?=\\s)`);
    const processedBlocksForComments = new Set(); // Защита от нескольких маркеров в одной строке
    
    //	1. ИЩЕМ ХЭШТЕГИ И ССЫЛКИ: только текстовые узлы (игнорируем теги HTML)
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
	// Регулярка: ищет #, перед которым стоит начало строки или пробел (Lookbehind)
	const hashRegEx = new RegExp(HIGHLIGHTS_CONF.HASHTAG_REGEX, 'g');
	// Регулярка: http(s):// и далее непробельные символы
    const urlRegEx = /https?:\/\/\S+/g;
	// Пунктуация, которая часто цепляется к URL в конце фразы и не относится к ссылке
    const trailingPunct = /[.,!?;:)\]"'»]+$/;
	
    let node;
    while ((node = walker.nextNode()))
	{
		const block = node.parentElement.closest('div, p, li');
        // ИСКЛЮЧЕНИЕ: пропускаем текст, если он внутри <pre> или <code>
        if (!block || block.closest('pre, code')) continue;
        const text = node.nodeValue;
		let match;
        while ((match = hashRegEx.exec(text)) !== null)
		{
            const range = new Range();
			// Устанавливаем границы подсветки: от начала # до конца слова:
            range.setStart(node, match.index);
            range.setEnd(node, match.index + match[0].length);
            hashRanges.push(range);
        }
		//	URLs:
		while ((match = urlRegEx.exec(text)) !== null)
        {
            let url = match[0], end = match.index + url.length;
            // Отрезаем случайно захваченную пунктуацию в конце ссылки
            const cut = url.match(trailingPunct);
            if (cut) end -= cut[0].length;
            if (end <= match.index) continue;
            const range = new Range();
            range.setStart(node, match.index);
            range.setEnd(node, end);
            urlRanges.push(range);
        }
		// комментарии:
        if (!processedBlocksForComments.has(block))
		{
            const commentMatch = commentRegEx.exec(text);
            if (commentMatch)
			{
                const range = new Range();
                // Точный старт: игнорируем ведущий пробел (если он есть), встаем прямо на маркер
                const startOffset = commentMatch.index + commentMatch[0].indexOf(commentMatch[1]);
                range.setStart(node, startOffset);
                // Конец: смело указываем на самый конец родительского блока
                range.setEnd(block, block.childNodes.length);
				commentRanges.push(range);
                processedBlocksForComments.add(block); // Помечаем строку как обработанную
            }
        }
    }

    //	2. ИЩЕМ СТРОКИ С МАРКЕРАМИ
    // Берем все блочные элементы (которые формируют строки в редакторе)
    const blocks = editor.querySelectorAll('div, p, li');
    blocks.forEach(block => {
        // ИСКЛЮЧЕНИЕ: пропускаем блоки внутри <pre> или <code>
        if (block.closest('pre, code')) return;
        // Получаем чистый текст блока
        const text = block.textContent;
		const match = HIGHLIGHTS_CONF.LINE_MARKER.exec(text);	// маркеры: ! ~ ~~ (+) + ? (-) >
		if (match)
		{
            const marker = match[1];
            const range = new Range();
            range.selectNodeContents(block);
            // Раскидываем по массивам в зависимости от символа
            if (marker === '~' || marker === '~~') markerRanges.purple.push(range);
            else if (marker === '!') markerRanges.orange.push(range);
			else if (marker === '?') markerRanges.gray.push(range);
            else if (marker === '+' || marker === '(+)') markerRanges.green.push(range);
            else if (marker === '(-)') markerRanges.red.push(range);
			else if (marker === '>') markerRanges.blue.push(range);
        }
    });

    // 3. ПРИМЕНЯЕМ ПОДСВЕТКИ К БРАУЗЕРУ:
	if (hashRanges.length > 0)	// tags
    {
        const highlight = new Highlight(...hashRanges);
        highlight.priority = 3; // Высший приоритет
        CSS.highlights.set('hashtag', highlight);
    }
    if (commentRanges.length > 0)	// слой комментариев
	{
        const hl = new Highlight(...commentRanges);
        hl.priority = 2; // Средний приоритет (перекроет цветную строку, но уступит хэштегу)
        CSS.highlights.set('comment', hl);
    }
	if (urlRanges.length > 0)	// urls
    {
        const highlight = new Highlight(...urlRanges);
        highlight.priority = 1;
        CSS.highlights.set('url', highlight);
    }
	const applyLineColor = (name, ranges) => {
        if (ranges.length === 0) return;
        const highlight = new Highlight(...ranges);
        highlight.priority = 0; // Уступаем приоритет хэштегам и ссылкам
        CSS.highlights.set(name, highlight);
    };
	applyLineColor('line-purple', markerRanges.purple);
	applyLineColor('line-orange', markerRanges.orange);
    applyLineColor('line-green', markerRanges.green);
    applyLineColor('line-gray', markerRanges.gray);
    applyLineColor('line-red', markerRanges.red);
    applyLineColor('line-blue', markerRanges.blue);
}
