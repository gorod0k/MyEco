import { NOTES_PATHS } from './config.js';
import { CONFIG, HOTKEYS } from './config.js';
import { apiFetch, apiPost, NotesApi, DRAFT_ID, TYPES, FLAGS } from './api.js';
import { mdToHtml, updateTOC, sanitize, lineSelect, Note, Highlights } from './editor.js';
import { initGestures } from './gestures.js';
import { Reminders } from './reminders.js';

// загрузка Eruda:
if (CONFIG.ENABLE_ERUDA) {
    const script = document.createElement('script');
    script.src = './libs/eruda.min.js';
    script.onload = () => {
        if (window.eruda) window.eruda.init();
        else alert("Файл Eruda не найден!");
    };
    document.head.appendChild(script);
}

function debugLog (message) { navigator.sendBeacon('api.php?action=log', new URLSearchParams({ message })) }
/* Использование: debugLog(`LOAD id=${id} "${note.title}" (${note.content.length} chars)`);
    Дистанционный лог на сервер (Beacon API):
window.onerror = (msg, url, line) => {
    navigator.sendBeacon('api.php?action=log', new URLSearchParams({
        message: `CRASH: ${msg} at ${line} in ${url}`}));
};  */


/******************************************************************************
*							T	O	D	O									  *
*******************************************************************************

    - NEED arg? Note.save(true); WE HAVE scheduleSave ...
    - Зависимость editor.js от глобального AppState: В editor.js объект Note обращается к AppState.mode.
		Поскольку AppState определен в main.js как window.AppState, это будет работать, но это "хрупкая" связь.
	
	Состояние гонки (Race Condition) при автосохранении в editor.js
Проблема: В Note.save() есть проверка if (this._isSaving && !force) return;.
Если вы напечатали букву "А" (началось сохранение, _isSaving = true), и пока идет запрос вы напечатали "Б", сработает scheduleSave, но save() сделает return. В итоге буква "Б" никогда не сохранится, если после нее больше ничего не вводить.

В обработчике paste в main.js: navigator.clipboard работает только по HTTPS (или localhost).
Если вы будете использовать это приложение по IP (например, http://192.168.1.5), вставка сломается.
Лучше всегда полагаться на событие paste (встроенное в contentEditable),
либо добавить проверку if (!navigator.clipboard) alert('Требуется HTTPS');.

	Полнотекстовый поиск
Для сотен заметок и тысяч цитат нужен FTS5:
CREATE VIRTUAL TABLE items_fts USING fts5(title, content, type, parent_id);
Поиск станет мгновенным
Издержки: +50% к размеру БД, Запись Медленнее на ~2-5× (обновление индекса при каждом save), Сложность - Нужны триггеры или ручная синхронизация

? Решение 2: DOMPurify вместо кастомной санации
Концепция:
Заменить sanitize() на библиотеку DOMPurify
Она правильно обрабатывает вложенность, атрибуты, XSS
Не ломает DOM-структуру
Преимущества:
✅ Безопасность (XSS-защита)
✅ Сохраняет вложенность
✅ Стандартное решение

******************************************************************************/

//── глобальное состояние приложения ───
window.AppState = {
    mode: 'editor', // 'editor' | 'source'
	currentNoteId: DRAFT_ID,	// ID текущей заметки
    categoryId: null,
    categoryName: '',
};

const $title = document.getElementById('note-title');
const $content = document.getElementById('note-content');
const $source = document.getElementById('note-source');
const $breadcrumb = document.getElementById('note-breadcrumb');
const $toolbar = document.getElementById('md-toolbar');
const $leftSidebar = document.getElementById('left-sidebar');
const $rightSidebar = document.getElementById('right-sidebar');
const $saveStatus = document.getElementById('save-status');

// fix, чтобы клавиатура не закрывала вводимый внизу заметки текст:
function scrollCaretIntoView()
{
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    const range = sel.getRangeAt(0).cloneRange();
    range.collapse(true);
    const rect = range.getClientRects()[0] || range.getBoundingClientRect();
    if (!rect || (!rect.top && !rect.bottom)) return;

    const vpHeight = window.visualViewport ? window.visualViewport.height : window.innerHeight;
    const margin = 20;

    if (rect.bottom > vpHeight - margin)
        $content.scrollTop += rect.bottom - vpHeight + margin;
    else if (rect.top < margin)
        $content.scrollTop -= margin - rect.top;
}
$content.addEventListener('input', scrollCaretIntoView);
$content.addEventListener('keyup', (e) => {
    if (['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Enter'].includes(e.key)) scrollCaretIntoView();
});

//	──	Единая точка переключения режимов	──
window.setMode = function setMode (mode, { categoryId = null, categoryName = '' } = {})
{
	// Обновить состояние:
    Object.assign(AppState, { mode, categoryId, categoryName });
    
	//	DOM — общее
    // Ставим дата-атрибут для CSS
    document.body.setAttribute('data-mode', mode);
	document.body.classList.toggle('editor-active', mode === 'editor' || mode === 'source');
    // В режиме импорта запрещаем редактирование контента и заголовка:
	$content.contentEditable = (['import', 'dashboard', 'reminders'].includes(mode)) ? 'false' : 'true';
    $title.readOnly = mode === 'import';	// блокирует редактирование заголовка
    
    // Breadcrumbs
    $breadcrumb.style.display = 'block';
	if (mode === 'import') $breadcrumb.textContent = 'Импорт файлов';
	else if (mode === 'dashboard') $breadcrumb.textContent = 'Избранное';
	else if (mode === 'reminders') $breadcrumb.textContent = 'Напоминания'; // <--- НОВОЕ
	else $breadcrumb.textContent = AppState.categoryName;
			
	// Снимаем подсветку с кнопки </>, если вышли из режима исходного кода
    if (mode !== 'source') document.querySelector('button[data-cmd="source"]')?.classList.remove('active');
    
	if (mode !== 'editor' && mode !== 'import' && mode !== 'source') NotesApi.updateStatus('saved');
    if (mode === 'editor' || mode === 'source') localStorage.removeItem('lastCategoryId');
}

//─────────────────────────────────────────────────────────
// ─── ВСПОМОГАТЕЛЬНАЯ ФУНКЦИЯ ВИЗУАЛЬНОГО ОТКЛИКА ─────────
// зелёная пульсация + короткий вибро:
window.showSaveFeedback = function showSaveFeedback (success)
{
    const body = document.body;
    // Сбрасываем предыдущее состояние
    body.classList.remove('save-success', 'save-error', 'dismissing');
    void body.offsetWidth; // форсируем reflow для перезапуска анимации
    if (success)
	{
        body.classList.add('save-success');
		// короткий вибро-тап:
		if (navigator.userActivation?.isActive) navigator.vibrate?.(20);
        // Звук успеха — только при ручном сохранении (не автосохранение)
        // AudioFeedback.playSuccess(); // опционально: раскомментировать
        // Автоматически снимаем класс после анимации
        setTimeout(() => body.classList.remove('save-success'), 1000);
    }
	else
	{
        body.classList.add('save-error');
        if (navigator.userActivation?.isActive) navigator.vibrate?.([100, 50, 100]); // двойной тревожный вибро
        // AudioFeedback.playError();
    }
}
// обработчик закрытия ошибки по тапу
document.body.addEventListener('click', () => {
    if (document.body.classList.contains('save-error'))
	{
        document.body.classList.add('dismissing');
        setTimeout(() => {
            document.body.classList.remove('save-error', 'dismissing');
        }, 200);
    }
}, { passive: true });

//•••••••••••••••••••••• ЖЕСТЫ ••••••••••••••••••••••
initGestures(
{
    leftPanel: $leftSidebar,
    rightPanel: $rightSidebar,
	// Делегируем логику методу preparePanel:
    onBeforeLeft: () => Actions.preparePanel('left'),
    onBeforeRight: () => Actions.preparePanel('right'),
	
    // коллбэк: Обработка двойного тапа по строке
    onSelectLine: (target) => {
        // Проверяем, что мы находимся в редакторе (не в сыром коде и не в меню)
        if (AppState.mode !== 'editor') return;
        // Ищем блочный элемент строки, начиная с того места, куда тапнули
        const line = target.closest('#note-content div, #note-content p, #note-content h1, #note-content h2, #note-content h3, #note-content li, #note-content blockquote');
        // Если это не строка редактора — игнорируем
        if (!line) return;
		
		// if (!line || !lineSelect.isLine(line)) return;
        // Если режим выделения еще не включен - включаем его через toolbar action
        // if (!lineSelect.enabled) toolbarActions.select();
        // Выделяем саму строку
        // lineSelect.toggleLine(line);
		
		// Нативное выделение строки:
        const sel = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(line);
        sel.removeAllRanges();
        sel.addRange(range);
		
        // Опционально: виброотклик:
        if (navigator.userActivation?.isActive) navigator.vibrate?.(20);
    },
});

//─────────────────────────────────────────────────────────
//•••••••••••••••••••••	ГОРЯЧИЕ КЛАВИШИ	•••••••••••••••••••
//─────────────────────────────────────────────────────────

// Проверка: находится ли фокус в поле ввода (не мешает печати)
function isTyping(e)
{
    const el = e.target;
    if (!el) return false;
    const tag = el.tagName;
    if (tag === 'TEXTAREA' || tag === 'INPUT') return true;
    if (el.isContentEditable && e.key !== 'Escape') return true;
    return false;
}

// Формирование ключа сочетания: "ctrl+s", "alt+arrowleft"
function buildKey (e)
{
    const parts = [];
    if (e.ctrlKey || e.metaKey) parts.push('ctrl');
    if (e.altKey)                parts.push('alt');
    if (e.shiftKey)              parts.push('shift');
    
    // Используем e.code для букв → не зависит от раскладки
    const key = e.code.startsWith('Key') 
        ? e.code.slice(3).toLowerCase()   // KeyS → 's'
        : e.key.toLowerCase();            // Escape, ArrowLeft — берём key
    
    parts.push(key);
    return parts.join('+');
}

// --- ЛОГИКА НАВИГАЦИИ СПИСКОВ С КЛАВИАТУРЫ ---
function handleListNav (key)
{
    // Навигация теперь работает только для открытой левой панели
    if (!$leftSidebar.open) return;
	// Ищем только ВИДИМЫЕ элементы панели
    // (отфильтровываем скрытые заметки в закрытых папках через offsetParent)
    const items = Array.from(document.querySelectorAll('#items-list .nav-item'))
        .filter(el => el.offsetParent !== null); 
    if (!items.length) return;
    let currentIndex = items.findIndex(el => el.classList.contains('kb-focus'));
    if (key === 'Enter')
	{
        if (currentIndex !== -1)
		{
            const el = items[currentIndex];
            el.classList.remove('kb-focus'); // снимаем выделение после перехода
            // В левой панели висит pointerup:
            el.dispatchEvent(new Event('pointerup', { bubbles: true }));
        }
        return;
    }
    if (currentIndex !== -1) items[currentIndex].classList.remove('kb-focus');
    // Движение вверх/вниз с ограничением по краям
    if (key === 'ArrowDown')
        currentIndex = currentIndex < items.length - 1 ? currentIndex + 1 : 0;
    else
		if (key === 'ArrowUp')
			currentIndex = currentIndex > 0 ? currentIndex - 1 : items.length - 1;
    if (currentIndex === -1) currentIndex = 0; // Если ничего не выбрано — берем первый элемент
    const target = items[currentIndex];
    target.classList.add('kb-focus');
    target.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); // Подкручиваем скролл
}

// Глобальный обработчик
document.addEventListener('keydown', (e) => {
	// ---- Перехват навигации для списков ----
    if (!isTyping(e) && (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'Enter'))
	{
        if ($leftSidebar.open)	// Навигация работает, если открыта боковая панель
		{
            e.preventDefault();
            handleListNav(e.key);
            return;
        }
    }
	
    const key = buildKey(e);
    const hotkey = HOTKEYS[key];
    if (!hotkey) return;
    // Ctrl+S и Escape работают даже при печати
    const alwaysActive = key === 'ctrl+s' || key === 'escape' || key === 'alt+delete';
    if (isTyping(e) && !alwaysActive) return;
	e.preventDefault(); // Глобальный preventDefault для хоткеев
    switch (hotkey.action)
	{
        case 'save':        Actions.saveCurrent(); break;
        case 'newNote':     Actions.newNote();	break;
        case 'toggleLeft':  Actions.togglePanel('left'); break;
        case 'toggleRight': Actions.togglePanel('right'); break;
        case 'escape':      Actions.handleEscape();		break;
		case 'delete':  	Actions.deleteCurrent();	break;
    }
});

//••••••••••••••••••••••••••••••••••••••••••••••••••••••••

// --- ГЛОБАЛЬНЫЕ (для onclick/oninput в HTML) ---
window.updateTOC = updateTOC;

async function updateSidebar()	// render Sidebar
{	
    try {
        const data = await NotesApi.loadList(); // Взяли данные из API
        const container = document.getElementById('items-list');
        if (!container) throw new Error("ERR: updateSidebar - no container 'items-list'!");
        // Разделяем элементы, считаем цитаты и группируем заметки за ОДИН проход:
        const { groups, notesByGroup } = data.reduce((acc, item) => {
            if (item.type === TYPES.GROUP) acc.groups.push(item);
            else if (item.type === TYPES.NOTE && item.parent_id)
                (acc.notesByGroup[item.parent_id] ||= []).push(item);
            return acc;
        }, { groups: [], notesByGroup: {} });
		
        // Сортировка по алфавиту:
        groups.sort((a, b) => a.title.localeCompare(b.title));
        Object.values(notesByGroup).forEach(arr => arr.sort((a, b) => a.title.localeCompare(b.title)));

        container.innerHTML = groups.map(group => {
            const children = notesByGroup[group.id] || [];
			// Проверяем, является ли текущая папка INBOX (без учета регистра)
            const isInbox = group.title.trim().toUpperCase() === '[INBOX]';
            // Если не INBOX, по умолчанию вешаем класс 'hidden'
            const hiddenClass = isInbox ? '' : ' hidden';
            return `
            <div class="category-block" data-group-id="${group.id}">
                <div id="nav-item-${group.id}" class="nav-item ${TYPES.GROUP}" data-id="${group.id}">
                    <span class="group-title"> ${group.title} </span>
                    <span class="group-badge"> [<b>${children.length}</b>] </span>
                    <button class="btn-add-note" data-section-id="${group.id}" data-section-title="${group.title}">➕</button>
                </div>
                <div class="category-children${hiddenClass}">
                    ${children.map(note => `
                        <div id="nav-item-${note.id}" class="nav-item note" data-id="${note.id}">
                            <span> ${note.title} </span>
                        </div>
                    `).join('')}
                </div>
            </div>`;
        }).join('') || '<p> Пусто </p>';
    } catch (e) {
        console.error('❌ updateSidebar failed:', e);
        const c = document.getElementById('items-list');
        if (c) c.innerHTML = '<p class="error"> Ошибка </p>';
    }
}

//••••••••••••••••••••••••••••••••••••••••••••••••••••••••
// логика переключения вкладок правой панели:
function switchRightTab (tabName)
{
    const isToc = tabName === 'toc';
    document.getElementById('btn-tab-toc').classList.toggle('active', isToc);
    document.getElementById('btn-tab-search').classList.toggle('active', !isToc);
    document.getElementById('tab-toc-content').classList.toggle('active', isToc);
    document.getElementById('tab-search-content').classList.toggle('active', !isToc);
	document.getElementById('btn-close-right').addEventListener('click', () => $rightSidebar.close());
}

document.getElementById('btn-tab-toc').addEventListener('click', () => switchRightTab('toc'));
document.getElementById('btn-tab-search').addEventListener('click', () => switchRightTab('search'));
//••••••••••••••••••••••••••••••••••••••••••••••••••••••••
//						П О И С К
//••••••••••••••••••••••••••••••••••••••••••••••••••••••••
// --- МОДУЛЬ НАВИГАЦИИ ПО ПОИСКУ ВНУТРИ ЗАМЕТКИ ---
const InNoteSearch = {
    $bar: document.getElementById('in-note-search-bar'),
    $text: document.getElementById('in-note-search-text'),
    $counter: document.getElementById('in-note-search-counter'),
    matches: [],
    currentIndex: -1,

    init (query)
	{
        this.clear(); // Сброс
        if (!query || query.length < 2 || !CSS.highlights) return;

        const editor = document.getElementById('note-content');
        // Экранируем спецсимволы и создаем регулярку
        const safeQuery = query.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
        const regex = new RegExp(safeQuery, 'gi');
        const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT, null, false);
        let node;
        while ((node = walker.nextNode()))
		{
            let match;
            while ((match = regex.exec(node.nodeValue)) !== null)
			{
                const range = new Range();
                range.setStart(node, match.index);
                range.setEnd(node, match.index + match[0].length);
                this.matches.push(range);
            }
        }

        if (this.matches.length === 0) return;

        // Применяем желтую подсветку ко всем совпадениям (Высокий приоритет 10)
        const matchHighlight = new Highlight(...this.matches);
        matchHighlight.priority = 10; 
        CSS.highlights.set('search-match', matchHighlight);

        // Показываем панель
        this.$text.textContent = `Поиск: "${query}"`;
        this.$bar.classList.remove('hidden');
        this.goTo(0);
    },

    goTo (index)
	{
        if (this.matches.length === 0) return;
        
        // Закольцовываем индекс (после последнего идем к первому)
        if (index < 0) index = this.matches.length - 1;
        if (index >= this.matches.length) index = 0;
        
        this.currentIndex = index;
        this.$counter.textContent = `${index + 1} / ${this.matches.length}`;

        // Подсвечиваем активный оранжевым (Наивысший приоритет 11)
        const activeRange = this.matches[index];
        const activeHighlight = new Highlight(activeRange);
        activeHighlight.priority = 11; 
        CSS.highlights.set('search-active', activeHighlight);

        // Математический плавный скролл к слову по центру экрана (без изменения HTML)
        const rect = activeRange.getBoundingClientRect();
        const editor = document.getElementById('note-content');
        const editorRect = editor.getBoundingClientRect();
        editor.scrollBy({
            top: rect.top - editorRect.top - (editorRect.height / 2),
            behavior: 'smooth'
        });
    },

    clear()
	{
        this.matches = [];
        this.currentIndex = -1;
        this.$bar.classList.add('hidden');
        if (CSS.highlights)
		{
            CSS.highlights.delete('search-match');
            CSS.highlights.delete('search-active');
        }
    }
};
// Привязка кнопок
document.getElementById('in-note-search-next').addEventListener('click', () => InNoteSearch.goTo(InNoteSearch.currentIndex + 1));
document.getElementById('in-note-search-prev').addEventListener('click', () => InNoteSearch.goTo(InNoteSearch.currentIndex - 1));
document.getElementById('in-note-search-close').addEventListener('click', () => InNoteSearch.clear());

//*****************************************************************************

// --- МОДУЛЬ ПОВТОРЕНИЯ СТАРЫХ ЗАМЕТОК ---
const DailyReview = {
    render()
	{
        const container = document.getElementById('daily-review-container');
        if (!container || AppState.mode !== 'dashboard') return;

        // 1. Проверяем localStorage: если сегодня уже смотрели, ничего не выводим
        const today = new Date().toISOString().split('T')[0];
        if (localStorage.getItem('daily_review_seen') === today)
		{
            container.innerHTML = '';
            return;
        }

        // 2. Ищем ID Архива (чтобы исключить его)
        const archiveCategory = NotesApi.items.find(i => i.type === TYPES.GROUP && i.title.trim().toUpperCase() === 'АРХИВ');
        const archiveId = archiveCategory ? archiveCategory.id : null;
        // 3. Отбираем заметки и сортируем от старых к новым
        const notes = NotesApi.items
            .filter(n => n.type === TYPES.NOTE && n.parent_id !== archiveId && n.content)
            .sort((a, b) => {
                const timeA = a.updated_at || a.id || 0;
                const timeB = b.updated_at || b.id || 0;
                return timeA - timeB; // По возрастанию (самые старые первые)
            });

        // 4. Ищем первый попавшийся абзац подходящей длины
        let reviewData = null;
        for (const note of notes)
		{
            const tmp = document.createElement('div');
            tmp.innerHTML = note.content;
            
            const blocks = Array.from(tmp.querySelectorAll('div, p, li'))
                .map(el => el.textContent.trim())
                .filter(txt => txt.length >= CONFIG.REVIEW_MIN_LENGTH);

            if (blocks.length > 0)
			{
                const randomBlock = blocks[Math.floor(Math.random() * blocks.length)];
                reviewData = { note, snippet: randomBlock };
                break; // Нашли — останавливаем поиск
            }
        }

        if (!reviewData) return;

        // 5. Отрисовываем карточку
        const catName = NotesApi.getCategoryName(reviewData.note.parent_id) || 'Без раздела';
		// Обрезаем текст для превью (100 символов):
        const displaySnippet = reviewData.snippet.length > 100 
            ? reviewData.snippet.substring(0, 100) + '...' : reviewData.snippet;
        container.innerHTML = `
            <details class="daily-review-details" open>
                <summary>⏳ Давно не читали: ${catName} / ${reviewData.note.title}</summary>
                <div class="daily-review-body" data-id="${reviewData.note.id}">${displaySnippet}</div>
            </details>
        `;

        // 6. Обработка клика по абзацу
        container.querySelector('.daily-review-body').addEventListener('click', () => {
            // Помечаем сегодняшний день как просмотренный
            localStorage.setItem('daily_review_seen', today);
            container.innerHTML = ''; // Прячем карточку
            // "Трогаем" заметку на сервере (сохраняем её же без изменений, 
            // чтобы обновился updated_at и она ушла в конец очереди)
            NotesApi.sync(reviewData.note.title, reviewData.note.content, true);
            // Открываем заметку и активируем внутритекстовый поиск
            Actions.loadNote(reviewData.note.id, reviewData.snippet);
        });
    }
};

//*****************************************************************************

class SearchController
{
    constructor()
	{
        // 1. Инициализация DOM-элементов
        this.$input = document.getElementById('search-input');
        this.$btn = document.getElementById('search-action-btn');	// единая кнопка "Поиск / Найти еще"
        this.$clearBtn = document.getElementById('search-clear-btn');
        this.$liveResults = document.getElementById('search-live-results');
        this.$deepResults = document.getElementById('search-deep-results');
        this.$container = document.getElementById('search-results');
        // 2. Внутреннее состояние
        this.state = { query: '', offset: 0, limit: 10 };
        this.timeout = null;
        // 3. Запуск слушателей
        this.initEvents();
    }

    // --- НАСТРОЙКА СОБЫТИЙ ---
    initEvents()
	{
        this.$input.addEventListener('input', (e) => this.handleInput(e));
        this.$clearBtn.addEventListener('click', () => this.clearSearch());
        this.$btn.addEventListener('click', () => this.executeDeepSearch());
        this.$input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter')
			{
                e.preventDefault();
                this.state.offset = 0; // Принудительный сброс перед новым поиском
                this.executeDeepSearch();
            }
        });

        // Делегирование клика по результатам
        this.$container.addEventListener('click', (e) => {
            const item = e.target.closest('.search-item');
            if (item)
			{
                e.preventDefault();
                // Передаем текущий поисковый запрос (this.state.query):
                Actions.loadNote(item.dataset.id, this.state.query);
                $rightSidebar.close(); // Закрываем панель
            }
        });
    }

    open()
	{
        if (!$rightSidebar.open)
		{
            Actions.preparePanel('right');
            $rightSidebar.show();
        }
        switchRightTab('search');
        // Фокус ставим через this.$input, так как мы внутри класса
        setTimeout(() => this.$input.focus(), 100);
    }

    // --- ХЕЛПЕРЫ UI ---
    setBtnState(state)
	{
        if (state === 'search') { this.$btn.textContent = 'Поиск'; this.$btn.classList.remove('hidden'); }
        else if (state === 'loading') { this.$btn.textContent = 'Загрузка...'; this.$btn.classList.remove('hidden'); }
        else if (state === 'more') { this.$btn.textContent = 'Найти еще'; this.$btn.classList.remove('hidden'); }
        else if (state === 'hidden') this.$btn.classList.add('hidden');
    }

	// создает сниппет текста с подсветкой искомого слова:
    createSnippet (htmlContent, query)
	{
        if (!htmlContent) return '';
		// Очищаем от HTML тегов:
        const text = htmlContent.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        const lowerText = text.toLowerCase();
        const index = lowerText.indexOf(query.toLowerCase());

        if (index === -1) return text.substring(0, 80) + '...';
		// Берем 40 символов до и после слова:
        const start = Math.max(0, index - 40);
        const end = Math.min(text.length, index + query.length + 40);
        let snippet = text.substring(start, end);

        if (start > 0) snippet = '...' + snippet;
        if (end < text.length) snippet = snippet + '...';
		// Подсветка (экранируем спецсимволы в запросе для RegExp):
        const safeQuery = query.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
        const regex = new RegExp(`(${safeQuery})`, 'gi');
        return snippet.replace(regex, '<mark>$1</mark>');
    }

    // --- РЕНДЕРЫ ---
    renderLiveList (items)	// клиентский live-поиск по названиям
	{
        if (!items || items.length === 0) return '';
        return items.map(n => {
            const cat = NotesApi.getCategoryName(n.parent_id);
            const catPrefix = (cat && cat !== '[INBOX]') ? `<span class="search-item-cat">${cat}</span>` : '';
            return `
            <div class="search-item" data-id="${n.id}">
                ${catPrefix}<span class="search-item-title">${n.title}</span>
            </div>`;
        }).join('');
    }

    renderDeepList (items, query)	// серверный поиск по содержимому
	{
        return items.map(note => {
            const catName = NotesApi.getCategoryName(note.parent_id) || 'Без раздела';
            const snippet = this.createSnippet(note.content, query);
            return `
                <div class="search-item" data-id="${note.id}">
                    <div class="search-item-cat">${catName}</div>
                    <div class="search-item-title">${note.title}</div>
                    <div class="search-item-snippet">${snippet}</div>
                </div>
            `;
        }).join('');
    }

    // --- ЛОГИКА ---
    handleInput (e)
	{
        const query = e.target.value.trim().toLowerCase();
		this.setBtnState('search'); 
        this.$deepResults.innerHTML = '';
        this.state.offset = 0; 
        clearTimeout(this.timeout);
        if (query.length < 3) return this.$liveResults.innerHTML = '';
        this.timeout = setTimeout(() => {
            const liveHits = NotesApi.items.filter(i => 
                i.type === TYPES.NOTE && i.title.toLowerCase().includes(query)	);
            this.$liveResults.innerHTML = this.renderLiveList(liveHits);
        }, 200);
    }

    async executeDeepSearch()
	{
        const q = this.$input.value.trim();
        if (q.length < 3) return;

        const isLoadMore = this.state.offset > 0;
        this.state.query = q;

        this.setBtnState('loading');
        
        if (!isLoadMore)
            this.$deepResults.innerHTML = '<div style="text-align:center; padding:10px;">⏳ Поиск...</div>';

        try {
            const results = await NotesApi.search(this.state.query, this.state.limit, this.state.offset);
            
            if (!isLoadMore) this.$deepResults.innerHTML = ''; 

            if (results.length === 0 && !isLoadMore)
			{
                this.$deepResults.innerHTML = '<p style="text-align:center; color:#999;"> Ничего не найдено </p>';
                this.setBtnState('hidden');
                return;
            }

            this.$deepResults.insertAdjacentHTML('beforeend', this.renderDeepList(results, this.state.query));

            if (results.length === this.state.limit)
			{
                this.state.offset += this.state.limit; 
                this.setBtnState('more');
            }
			else this.setBtnState('hidden'); 
        } catch (e) {
            console.error("Ошибка поиска:", e);
            this.$deepResults.innerHTML = '<p class="error"> Ошибка поиска на сервере </p>';
            this.setBtnState('search');
        }
    }

    clearSearch()
	{
        this.$input.value = '';
        this.$liveResults.innerHTML = '';
        this.$deepResults.innerHTML = '';
        this.state.offset = 0;
        this.setBtnState('search');
        this.$input.focus();
    }
}

const Search = new SearchController();	// Запускаем модуль (создаем экземпляр)

//••••••••••••••••••••••••••••••••••••••••••••••••••••••••
// Контекстное меню для save-status
const menuItems = [
	{ id: 'btn-ctx-fav', label: '⭐ Favourite', action: () => Actions.toggleFavourite() },
	{ label: '📦 Archive', action: () => Actions.archiveCurrent() },
    { label: '📁 Move to...', action: () => {	// Кнопка смены категории
        const id = NotesApi.getCurrentId();
        if (id === DRAFT_ID) return alert('Сначала сохраните заметку!');
        openCategoryPicker(id);
    }},
    { label: '📋 Copy', action: () => navigator.clipboard.writeText(Note.text) },
    { label: '🗑️ Delete', action: () => Actions.deleteCurrent() },
    { label: '📤 Export .html', action: async () => {
        const name = ($title.value || 'note').replace(/[\/:*?"<>|]/g, '_') + '.html';
        await window.Native.call('fs.mkdir', { path: NOTES_PATHS.exportDir });
        await window.Native.call('fs.writeText', { path: `${NOTES_PATHS.exportDir}/${name}`, text: Note.html });
        await window.Native.call('system.toast', { text: `Сохранено: ${name}` });
    }},
];

// Создаём меню один раз
const ctxMenu = document.createElement('div');
ctxMenu.id = 'ctx-menu';
ctxMenu.className = 'ctx-menu';
menuItems.forEach(({ id, label, action }) => {
    const btn = document.createElement('button');
	if (id) btn.id = id; // Прописываем ID кнопке, чтобы её находить
    btn.textContent = label;
    btn.className = 'ctx-menu-btn';
    btn.addEventListener('pointerup', (e) => {
        e.preventDefault();
        closeMenu();
        // Даем браузеру 10мс на скрытие меню перед тем как повесить окно confirm
        setTimeout(action, 10);
    });
    ctxMenu.appendChild(btn);
});
document.body.appendChild(ctxMenu);

function openMenu (anchorEl)
{
    const rect = anchorEl.getBoundingClientRect();
    ctxMenu.style.top = `${rect.bottom + 4}px`;
    ctxMenu.style.display = 'block';
}
function closeMenu() { ctxMenu.style.display = 'none' }

// Закрыть по тапу вне меню
document.addEventListener('touchend', (e) => { 
    if (!ctxMenu.contains(e.target) && e.target.id !== 'save-status') closeMenu()	
}, { passive: true });

//•••••••••••••••••••••••••••••••••••••••••••••••••••••••••••••
//•••••••••••••••••••• СЛУШАТЕЛИ ••••••••••••••••••••••

//	слушатель левой панели:
$leftSidebar.addEventListener('pointerup', (e) => {
	
	//	1. Ищем клик по любым кнопкам управления (add, export, dashboard и т.д.):
    const btn = e.target.closest('.btn[data-action]');
    if (btn)
	{
		e.preventDefault();
		const action = btn.dataset.action;
		if (action === 'favourite') return Actions.showDashboard();
		if (action === 'section') return NotesApi.addSection();	// ADD SECTION
		// EXPORT DB TO JSON:
		if (action === 'export')
		{
			(async () => {
				const data = await apiFetch('api.php?action=export', { method: 'POST' });
				if (data.status === 'ok') alert(`✅ Экспорт сохранён: ${data.file}`);
			})();
			return;
		}
		if (action === 'reminders')
		{
			$leftSidebar.close(); 
			return Reminders.view(); 
		}
	}

	// Добавление заметки в категорию
    const addNoteBtn = e.target.closest('.btn-add-note');
	if (addNoteBtn)
	{
        e.preventDefault(); e.stopPropagation();
		return Actions.newNote(addNoteBtn.dataset.sectionId, addNoteBtn.dataset.sectionTitle);
    }

	//	3. Основная навигация (клик по строке раздела или заметки)
	const item = e.target.closest('.nav-item');
    if (!item) return;
    e.preventDefault();
	// Если кликнули по ГРУППЕ (категории) -> сворачиваем / разворачиваем список
    if (item.classList.contains(TYPES.GROUP))
	{
        const block = item.closest('.category-block');
        const childrenContainer = block.querySelector('.category-children');
        if (childrenContainer) childrenContainer.classList.toggle('hidden');
        return;
    }
    
    Actions.loadNote(item.dataset.id);	// клик по ЗАМЕТКЕ -> открываем в редакторе

});

// сохранение по клику на индикатор и контекстное меню:
$saveStatus.addEventListener('click', async (e) => {
    if (ctxMenu.style.display === 'block') return closeMenu();	// Если меню уже открыто — просто закрываем
    Actions.saveCurrent();	// сохранение (без await, fire-and-forget)
    openMenu(e.currentTarget);	// контекстное меню
});

['note-title', 'note-content'].forEach(id => {
    document.getElementById(id).addEventListener('input', (e) => {
        NotesApi.updateStatus('dirty');
        Note.scheduleSave(); // debounce-автосохранение
		// подсветка тегов при вводе:
        if (id === 'note-content') Highlights();
    });
});

// BEFOREUNLOAD - защита от потери данных
window.addEventListener('beforeunload', (e) => Note.onBeforeUnload(e));

// sanitize paste:
$content.addEventListener('paste', (e) => {
    e.preventDefault();
    const text = e.clipboardData.getData('text/plain'); // только plain text
    // document.execCommand('insertHTML', false, sanitize(html));
	document.execCommand('insertText', false, text);
    Note.scheduleSave(); // ← debounce, не форс
});

// Клик по цитате в $content:
$content.addEventListener('click', (e) => {
	// ---- НОВОЕ: Обработка клика в дашборде ----
    if (AppState.mode === 'dashboard')
	{
        const item = e.target.closest('.dash-item');
        if (item)
		{
            e.preventDefault();
            Actions.loadNote(item.dataset.id);
        }
    }
});

// возврат в список цитат: - TODO: переделать, так как уже нет цитат
// $breadcrumb.addEventListener('click', () => { Actions.showQuotes(AppState.categoryId, AppState.page) });

// Слушаем системное событие обновления данных и перерисовываем сайдбар:
document.addEventListener('api:UpdList', updateSidebar);

//••••••••••••••••••••••••••••••••••••••••••••••••••••••••
//		---		ИМПОРТ ФАЙЛОВ (DRAG & DROP)		---
let dragCounter = 0; // Счетчик для предотвращения мерцания при наведении на дочерние элементы

// Рекурсивная функция для чтения папок
async function getFilesFromDataTransfer (dataTransfer)
{
    if (!dataTransfer.items) return [];

    // Рекурсивная функция обработки одной записи (возвращает массив файлов)
    const readEntry = async (entry) => {
        if (entry.isFile)
		{
            return new Promise(resolve => entry.file(file => {
                file.fullPath = entry.fullPath.substring(1);
                resolve([file]); // Оборачиваем в массив
            }));
        } 
        if (entry.isDirectory)
		{
            // Читаем папку за один раз (без батчинга)
            const entries = await new Promise(resolve => entry.createReader().readEntries(resolve));
            // Рекурсивно читаем содержимое и сливаем в один плоский массив
            const results = await Promise.all(entries.map(readEntry));
            return results.flat();
        }
        return [];
    };

    // 1. Берем все элементы, превращаем в Entry, фильтруем пустые
    const rootEntries = Array.from(dataTransfer.items)
        .map(item => item.webkitGetAsEntry?.())
        .filter(Boolean);

    // 2. Параллельно обходим всё дерево и схлопываем результат в один массив
    const allFiles = await Promise.all(rootEntries.map(readEntry));
    return allFiles.flat();
}

$leftSidebar.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragCounter++;
    $leftSidebar.classList.add('drag-active');
});

$leftSidebar.addEventListener('dragover', (e) => { e.preventDefault(); });	// Обязательно для разрешения drop

$leftSidebar.addEventListener('dragleave', (e) => {
    dragCounter--;
    if (dragCounter === 0) $leftSidebar.classList.remove('drag-active');
});

$leftSidebar.addEventListener('drop', async (e) =>
{
    e.preventDefault();
    dragCounter = 0;
    $leftSidebar.classList.remove('drag-active');
    // Получаем плоский список всех файлов (включая вложенные папки)
    const files = await getFilesFromDataTransfer(e.dataTransfer);
    if (!files.length) return;

    $leftSidebar.close();
    renderImportPreview(files);
});

function renderImportPreview (files)
{
    setMode('import');	// Переводим приложение в режим 'import'
	NotesApi.setCurrentId(DRAFT_ID); // Чтобы автосохранение не перезаписало реальную заметку    
    $title.value = `Импорт : ${files.length} файлов`;
    
    let html = '<div class="import-file-list">';
    files.forEach(file => {
        // Получаем расширение (например, .md)
        const ext = file.name.slice((file.name.lastIndexOf(".") - 1 >>> 0) + 2).toLowerCase();
        // Проверяем поддержку (по MIME или расширению)
        const isSupported = CONFIG.IMPORT_ALLOWED_TYPES.includes(file.type) || 
                            CONFIG.IMPORT_ALLOWED_TYPES.includes('.' + ext);
        const sizeKb = (file.size / 1024).toFixed(0) + ' kb';
        const status = isSupported ? '' : '<span class="error"> [Тип не поддерживается] </span>';
        html += `<div class="import-file-item">
            📄 <b>${file.fullPath || file.name}</b> <span style="color:#666">(${sizeKb})</span> ${status}
        </div>`;
    });
	// кнопкa импорта:
    html += `</div><div><button id="btn-run-import" class="btn"> Начать Импорт! </button></div>`;
    // Записываем HTML и отключаем автосохранение (сбросом статуса)
    $content.innerHTML = html;
    Note.setDirty(false); 
	// обработчик кнопки импорта:
    document.getElementById('btn-run-import').onclick = () => executeImport(files);
}

// Функция импорта файлов в БД - читает содержимое, распределяет по категориям и отправляет на сервер:
async function executeImport (files)
{
    const btn = document.getElementById('btn-run-import');
    btn.disabled = true;
    // 1. Отбираем только поддерживаемые файлы
    const validFiles = files.filter(file => {
        const ext = file.name.slice((file.name.lastIndexOf(".") - 1 >>> 0) + 2).toLowerCase();
        return CONFIG.IMPORT_ALLOWED_TYPES.includes(file.type) || CONFIG.IMPORT_ALLOWED_TYPES.includes('.' + ext);
    });
    if (!validFiles.length)
	{
        alert('Нет поддерживаемых файлов для импорта!');
        btn.disabled = false;
        return;
    }
    // 2. Кэш категорий, чтобы не создавать дубликаты папок
    const categoryCache = {};
    NotesApi.items.filter(i => i.type === TYPES.GROUP).forEach(g => {
        categoryCache[g.title] = g.id	});
    let successCount = 0;
    // 3. Последовательно читаем и сохраняем
    for (let i = 0; i < validFiles.length; i++)
	{
        const file = validFiles[i];
        btn.textContent = `Импорт: ${i + 1} / ${validFiles.length}...`;
        try {
            const content = await file.text(); // Читаем содержимое файла
//	если для каких-то типов это не нужно - доб. здесь проверку:
const htmlToSave = mdToHtml(content); // превратили в HTML для БД
            // Разбираем путь (folder1/folder2/file.md)
            const pathParts = (file.fullPath || file.name).split('/');
            const fileName = pathParts.pop(); 
            const noteTitle = fileName.replace(/\.[^/.]+$/, ""); // Убираем расширение (.md, .txt)
            // Если файл не в папке - кладем в "INBOX", иначе объединяем названия папок			
            const categoryName = pathParts.length > 0 ? pathParts.join(' / ') : '[INBOX]';
            if (!categoryCache[categoryName])	// Проверяем / Создаем категорию
			{
                // Для группы parent_id не нужен, поэтому не передаем
                const res = await apiPost('save', { title: categoryName, type: TYPES.GROUP, content: '' });
                if (!res || !res.id) throw new Error("Сервер не вернул ID для категории: " + categoryName);
                categoryCache[categoryName] = res.id;
            }
            const categoryId = categoryCache[categoryName];
            await apiPost('save', {	// Сохраняем саму заметку
                title: noteTitle,
                content: htmlToSave,
                type: TYPES.NOTE,
                parent_id: categoryId
            });
            successCount++;
        } catch (e) { console.error(`Ошибка при импорте ${file.name}:`, e) }
    }

    // 4. Финализация
    alert(`✅ Импорт завершен!\nДобавлено файлов: ${successCount}`);
    // Обновляем левую панель, чтобы появились новые категории и файлы
    document.dispatchEvent(new CustomEvent('api:UpdList'));
    // Сбрасываем редактор и открываем левую панель
    Actions.resetEditor();
    setMode('editor');
    $leftSidebar.show();
}

//••••••••••••••••••••••••••••••••••••••••••••••••••••••••
//	───		Диалог выбора категории для заметки 	───
let $catPicker = null;
function openCategoryPicker (noteId)	//	TODO: move to Actions
{
	if (!$catPicker)
	{
		$catPicker = document.createElement('dialog');
		$catPicker.id = 'cat-picker-dialog';
		$catPicker.innerHTML = `
			<div style="padding:15px">
				<h3 style="margin:0 0 10px"> Переместить в раздел </h3>
				<div id="cat-picker-list" style="display:flex;flex-direction:column;gap:6px;max-height:60vh;overflow-y:auto"></div>
			</div>`;
		$catPicker.addEventListener('click', e => { if(e.target === $catPicker) $catPicker.close() });
		document.body.appendChild($catPicker);
	}

	const list = $catPicker.querySelector('#cat-picker-list');
	const groups = NotesApi.items.filter(i => i.type === TYPES.GROUP).sort((a,b)=>a.title.localeCompare(b.title));

	list.innerHTML = groups.map(g => `
		<button class="cat-option" data-id="${g.id}" style="padding:10px;border:1px solid #eee;background:white;border-radius:6px;text-align:left;cursor:pointer">
			${g.title}
		</button>
	`).join('');

	list.onclick = async (e) => {
		const btn = e.target.closest('.cat-option');
		if (!btn) return;
		$catPicker.close();
		try {
			await NotesApi.setCategory(noteId, btn.dataset.id);
			// Если это текущая заметка — обновляем UI:
            if (noteId == NotesApi.getCurrentId())
                Actions.applyCategoryChange(btn.dataset.id, btn.textContent.trim());
			// Иначе (если переносим из левой панели) — просто обновляем сайдбар:
			else document.dispatchEvent(new CustomEvent('api:UpdList'));
		} catch (e) {
			alert('Не удалось переместить: ' + e.message);
			// Не закрываем диалог, чтобы пользователь мог повторить
			$catPicker.showModal();
		}
	};

	$catPicker.showModal();
}

//••••••••••••••••••••••••••••••••••••••••••••••••••••••••
//•••••••••••••••••••••• SELECT •••••••••••••••••••••••

function getActiveText() { return lineSelect.enabled ? lineSelect.getText() : window.getSelection().toString().trim() }

// обработчик тапа в SelectMode:
// $content.addEventListener('pointerup', (e) => {
    // if (!lineSelect.enabled) return;
    // // Ищем строку:
    // const line = e.target.closest('div, p, h1, h2, h3, li');
    // if (!lineSelect.isLine(line)) return;
    // lineSelect.toggleLine(line);
    // e.preventDefault(); // выкл натив.выделение
// }, { passive: false });

/*••••••••••••••••••••••••••••••••••••••••••••••••••••••••
•••••••• SMART SELECT MODE (Короткий / Долгий тап) •••••••
1) Обычный тап: переключает выделение 1 строки (как раньше).
2) Долгий тап (Range): выделяет весь диапазон от предыдущей выбранной строки до той, на которой вы задержали палец.
*/
let ls_longPressTimer = null;
let ls_startLine = null;
let ls_startX = 0;
let ls_startY = 0;
let ls_isScrolling = false;
$content.addEventListener('pointerdown', (e) => {	// Захват касания
    if (!lineSelect.enabled) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return; // Игнорируем правый клик мыши
    const line = e.target.closest('div, p, h1, h2, h3, li, blockquote');
    if (!lineSelect.isLine(line)) return;
    ls_startLine = line;
    ls_startX = e.clientX;
    ls_startY = e.clientY;
    ls_isScrolling = false;
    // Запускаем таймер долгого тапа (400мс)
    ls_longPressTimer = setTimeout(() => {
        ls_longPressTimer = null;
        if (ls_isScrolling) return; // Если палец поехал, не выделяем
        lineSelect.selectRange(line); // Выделяем диапазон
        if (navigator.userActivation?.isActive) navigator.vibrate?.(30); // Тактильный отклик
    }, 400);
});
$content.addEventListener('pointermove', (e) => {	// Движение (Если палец поехал — отменяем долгий тап)
    if (!lineSelect.enabled || !ls_startLine) return;
    // Если сдвинулись больше чем на 10 пикселей — это скролл страницы
    if (Math.abs(e.clientX - ls_startX) > 10 || Math.abs(e.clientY - ls_startY) > 10)
	{
        ls_isScrolling = true;
        if (ls_longPressTimer)
		{
            clearTimeout(ls_longPressTimer);
            ls_longPressTimer = null;
        }
    }
});
const endSelection = (e) => {	// Отпускание пальца (Обычный короткий тап)
    if (!lineSelect.enabled || !ls_startLine) return;
    // Если таймер не успел сработать (мы отпустили палец быстро) и мы не скроллили
    if (ls_longPressTimer)
	{
        clearTimeout(ls_longPressTimer);
        ls_longPressTimer = null;
        
        if (!ls_isScrolling) {
            lineSelect.toggleLine(ls_startLine); // Обычное выделение 1 строки
        }
    }
    ls_startLine = null;
    ls_isScrolling = false;
};
$content.addEventListener('pointerup', endSelection);
$content.addEventListener('pointercancel', endSelection); // Если браузер перехватил скролл
// Блокируем системное контекстное меню на мобильных при долгом тапе
$content.addEventListener('contextmenu', (e) => {
    if (lineSelect.enabled) e.preventDefault();
});

//••••••••••••••••••••••••••••••••••••••••••••••••••••••••
//•••••• Обработчик кнопок md панели ••••••
const toolbarActions = {
    h1: () => document.execCommand('formatBlock', false, 'H1'),
    bold: () => document.execCommand('bold', false, null),
    list: () => document.execCommand('insertUnorderedList', false, null),
    sep: () => document.execCommand('insertHorizontalRule', false, null),
    undo: () => document.execCommand('undo'),
    redo: () => document.execCommand('redo'),
	save: () => Actions.saveCurrent(),
    dashboard: () => Actions.showDashboard(),
    copy: () => {
        const text = getActiveText();
        if (text) { navigator.clipboard.writeText(text), lineSelect.clear() }
    },
    paste: async () => {
        try {
            const text = await navigator.clipboard.readText();
            $content.focus();	// Возвращаем фокус редактору
            document.execCommand('insertText', false, text);
        } catch (err) { alert("Нет доступа к буферу"); }
    },
	cut: () => {
		const text = getActiveText();
		if (!text) return;
		// 1. Сначала удаляем строки из редактора (синхронно)
		if (lineSelect.enabled)
		{
			lineSelect.removeSelected();
			Note.scheduleSave();
		}
		else document.execCommand('delete');
		// 2. Копируем текст в буфер (асинхронно, в фоне)
		navigator.clipboard.writeText(text).catch(err => console.error("Ошибка буфера:", err));
	},
	search: () => Search.open(),
	select: () => {
		const wasEnabled = lineSelect.enabled;
		lineSelect.enable(!wasEnabled);           // переключить флаг + clear если выкл
		lineSelect.updateButton(!wasEnabled);     // цвет кнопки
		lineSelect.updateEditor($content, !wasEnabled); // contentEditable + класс
	},
	
	clear: () => {
		// (1) : Режим Select Mode: жесткая очистка (замена DOM-узлов):
        if (lineSelect.enabled && lineSelect.selected.size > 0)
		{
            Array.from(lineSelect.selected).forEach(line => {
                const text = line.innerText || line.textContent || '';
                const lines = text.split('\n');
                
                // Если очищаем блок кода — разбираем его на отдельные обычные строки
                if (line.tagName === 'PRE') {
                    const fragment = document.createDocumentFragment();
                    lines.forEach(t => {
                        const div = document.createElement('div');
                        div.className = 'line-selected';
                        div.textContent = t;
                        if (!t) div.appendChild(document.createElement('br'));
                        fragment.appendChild(div);
                        lineSelect.selected.add(div);
                    });
                    line.replaceWith(fragment);
                    lineSelect.selected.delete(line);
                } else {
                    const cleanDiv = document.createElement('div');
                    cleanDiv.className = 'line-selected';
                    cleanDiv.textContent = text;
                    if (!text) cleanDiv.appendChild(document.createElement('br'));
                    line.replaceWith(cleanDiv);
                    lineSelect.selected.delete(line);
                    lineSelect.selected.add(cleanDiv);
                }
            });
            Note.scheduleSave();
            return;
        }

        // Обычный режим: используем нативные API (сохраняется возможность Ctrl+Z):
        const sel = window.getSelection();
        if (!sel.rangeCount) return;

        const node = sel.anchorNode.nodeType === 3 ? sel.anchorNode.parentNode : sel.anchorNode;        
        const block = node.closest('div, p, h1, h2, h3, li, pre, blockquote');
        
        // ! КРИТИЧНО: Защита от зависания браузера!
        if (!block || block.id === 'note-content') return;

        // Если очищаем блок кода — безопасно разбираем его вручную на строки
        if (block.tagName === 'PRE')
		{
            const text = block.innerText || block.textContent;
            const lines = text.split('\n');
            const fragment = document.createDocumentFragment();
            let lastDiv = null;
            lines.forEach(lineText => {
                const div = document.createElement('div');
                div.textContent = lineText;
                if (!lineText) div.appendChild(document.createElement('br'));
                fragment.appendChild(div);
                lastDiv = div;
            });
            
            block.replaceWith(fragment);
            
            // Ставим курсор в конец разобранного текста
            if (lastDiv)
			{
                sel.removeAllRanges();
                const newRange = document.createRange();
                newRange.selectNodeContents(lastDiv);
                newRange.collapse(false); // false = курсор в конец
                sel.addRange(newRange);
            }
            Note.scheduleSave();
            return;
        }

        // Стандартная очистка для обычных строк (Снимет H1, жирный шрифт и т.д.)
        const range = document.createRange();
        range.selectNodeContents(block);
        sel.removeAllRanges();
        sel.addRange(range);
        
        document.execCommand('removeFormat', false, null);
        document.execCommand('formatBlock', false, 'DIV');
        sel.collapseToEnd(); 
        Note.scheduleSave();
    },
	
	// Обертка в Code
	//	todo: добавить экранирование '<'>'
    code: () => {
        // Сценарий 1: Режим выделения строк (Select Mode)
        if (lineSelect.enabled && lineSelect.selected.size > 0)
		{
			// Собираем все строки по порядку:
            const lines = Array.from(lineSelect.selected).sort((a, b) => 
                a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
            
            const pre = document.createElement('pre');
            const code = document.createElement('code');
            code.textContent = lines.map(l => l.innerText || l.textContent).join('\n');
            pre.appendChild(code);
            // Заменяем первую строку на блок, остальные удаляем:
            lines[0].replaceWith(pre);
            for (let i = 1; i < lines.length; i++) lines[i].remove();
            
            lineSelect.clear();
            Note.scheduleSave();
            return;
        }

        // Обычный режим
        const sel = window.getSelection();
        if (!sel.rangeCount) return;
        const range = sel.getRangeAt(0);
        const text = sel.toString();

        // Сценарий 2: Инлайн-код (выделено одно или несколько слов внутри ОДНОЙ строки)
        if (!sel.isCollapsed && !text.includes('\n'))
		{
            document.execCommand('insertHTML', false, `<code>${text}</code>`);
            return;
        }

        // Сценарий 3: Блочный код (захватываем ВСЮ строку или несколько строк целиком)
        const editor = document.getElementById('note-content');
        
        // 1. Находим все элементы-строки, которых хотя бы краем коснулось выделение
        let blocks = Array.from(editor.querySelectorAll('div, p, li')).filter(b => 
            !b.closest('pre') && range.intersectsNode(b));

        // 2. Очищаем от вложенности (чтобы текст не задвоился, если один блок лежит внутри другого)
        blocks = blocks.filter(b => !blocks.some(parent => parent !== b && parent.contains(b)));

        if (blocks.length > 0)
		{
            const pre = document.createElement('pre');
            const code = document.createElement('code');
            
            // Забираем ВЕСЬ текст из задетых строк
            code.textContent = blocks.map(b => b.innerText || b.textContent).join('\n');
            pre.appendChild(code);
            
            // Заменяем первую строку нашим блоком, остальные задетые строки удаляем
            blocks[0].replaceWith(pre);
            for (let i = 1; i < blocks.length; i++) blocks[i].remove();
            
            sel.removeAllRanges(); // Снимаем текстовое выделение, чтобы не мешало
            Note.scheduleSave();
        }
    },
	
	source: () => {
        const btn = document.querySelector('button[data-cmd="source"]');
        if (AppState.mode === 'editor')
        {
            // Форматируем: добавляем переносы строк вокруг блочных тегов и <br>
            const formatted = $content.innerHTML
                .replace(/(<\/?(div|p|h[1-6]|ul|ol|li|blockquote|table|tr)[^>]*>)/gi, '\n$1\n')
                .replace(/<br\s*\/?>/gi, '<br>\n')
                .replace(/\n{2,}/g, '\n') // Убираем лишние пустые строки
                .trim();
                
            $source.value = formatted;
            setMode('source', { categoryId: AppState.categoryId, categoryName: AppState.categoryName });
            if (btn) btn.classList.add('active');
        }
        else if (AppState.mode === 'source')
        {
            // Возврат в визуальный режим (без sanitize, как вы и просили)
            $content.innerHTML = $source.value;
            setMode('editor', { categoryId: AppState.categoryId, categoryName: AppState.categoryName });
            if (btn) btn.classList.remove('active');
            // Если что-то изменили, помечаем и кидаем автосохранение при выходе
            NotesApi.updateStatus('dirty');
            Note.scheduleSave();
        }
    },
			
/*	clip: () => {
		const text = getActiveText();
		if (!text) return;
		// Сохраняем диапазон ТОЛЬКО для нативного выделения:
		const range = !lineSelect.enabled && window.getSelection().rangeCount > 0
			? window.getSelection().getRangeAt(0).cloneRange() : null;
		// Снимаем нативное выделение (скрываем системное меню на мобильных)
		if (!lineSelect.enabled) window.getSelection().removeAllRanges();

		openClipDialog(text, () => {
			if (lineSelect.enabled)
			{
				lineSelect.removeSelected();
				Note.scheduleSave();
				lineSelect.enable(false);
			}
			else if (range)
			{
				$content.focus(); // критично для execCommand
				const sel = window.getSelection();
				sel.removeAllRanges();
				sel.addRange(range);
				if (!document.execCommand('delete'))
				{
					range.deleteContents(); // фоллбэк
					Note.save();
				}
				sel.removeAllRanges();
			}
		});
	},
	/*	OLD:
	case 'clip':
		let textToClip='', range=null;
		if (lineSelectMode)
			textToClip = getSelectedLinesText(); // Берем текст из кастомного выделения
		else
		{
			const selection = window.getSelection();
			textToClip = selection.toString().trim(); // Берем текст из обычного
			if (!textToClip) break;
			// Сохраняем КОПИЮ диапазона (обязательно cloneRange!)
			range = selection.rangeCount > 0 ? selection.getRangeAt(0).cloneRange() : null;
			// Снимаем нативное выделение, чтобы спрятать системное меню на телефоне
			selection.removeAllRanges();
		}
		if (!textToClip) break;

		// 3. Открываем диалог
		openClipDialog(textToClip, () => {
			// 3. КОЛЛБЭК УДАЛЕНИЯ (Срабатывает после подтверждения в диалоге)
				if (lineSelectMode)
				{
					// Удаляем целые DOM-узлы (строки)
					selectedLines.forEach(line => line.remove());
					// Вручную вызываем сохранение, так как execCommand не было
					saveNote();
				}
				else if (range)
				{
					// Возвращаем фокус редактору перед удалением (важно для execCommand)
					$content.focus();
					const selection = window.getSelection();
					selection.removeAllRanges();
					selection.addRange(range);
					// Пытаемся удалить штатно (чтобы работал Ctrl+Z)
					if (!document.execCommand('delete')) {
						// Фолбэк, если браузер блокирует execCommand
						range.deleteContents();
						saveNote(); // Сохраняем, т.к. deleteContents не вызывает input
					}

					selection.removeAllRanges(); // Снова снимаем курсор
				}

				// выход из режима выделения
				if (lineSelectMode) exitLineSelectMode();
		});
	break; */
};

$toolbar.addEventListener('mousedown', async (e) => {
	
    const btn = e.target.closest('button');
    if (!btn) return;
    e.preventDefault(); // ПРЕДОТВРАЩАЕМ потерю фокуса с редактора!
	const cmd = btn.dataset.cmd;
	if (toolbarActions[cmd]) toolbarActions[cmd](); // Вызываем команду
	// Сбрасываем режим выделения после любого действия (кроме самой кнопки select):
	if (cmd !== 'select' && lineSelect.enabled)
	{
		lineSelect.enable(false);
		lineSelect.updateButton(false);
		lineSelect.updateEditor($content, false);
	}
});

/*••••••••••••••••••••••••••••••••••••••••••••••••••••••••
//•••••••••••••••••••••••••[ CLIP ]•••••••••••••••••••••••
// Модульное хранилище для данных текущего открытия
let clipDialogState = null;
// Глобальный обработчик — вешается ОДИН РАЗ
const clipContainer = document.getElementById('clip-categories');
clipContainer.addEventListener('click', async (e) => { // click надежнее touchend на десктопе
    const item = e.target.closest('.nav-item');
    if (!item || !clipDialogState) return;

    const { text, onConfirm } = clipDialogState;
    clipDialogState = null;	// очистка данных предыдущего открытия

    // $clipDialog.close();

    const categoryId = item.dataset.id;
    const categoryName = item.dataset.name;
    // await NotesApi.saveQuote(text, categoryId, null);
    onConfirm?.();

    const preview = text.slice(0, 20) + (text.length > 20 ? '…' : '');
    alert(`✅ «${preview}»\n→ ${categoryName}`);
    $content?.focus();
});

//	<dialog> автоматически закрывается при клике на ::backdrop
// Очистка состояния при закрытии диалога без выбора
$clipDialog.addEventListener('close', () => { clipDialogState = null });

function openClipDialog(text, onConfirm)
{
    // Сохраняем данные для глобального обработчика
    clipDialogState = { text, onConfirm };
    // Рендерим категории
    const container = document.getElementById('clip-categories');
    const categories = NotesApi.items.filter(i => i.type === TYPES.GROUP);
    container.innerHTML = categories.map(c =>
        `<div class="nav-item ${TYPES.GROUP}" data-id="${c.id}" data-name="${c.title}">${c.title}</div>`
    ).join('');
    // $clipDialog.showModal();
}
*/
//•••••••••••••••••••••••••••••••••••••••••••••••••••••••••
//•••••••••••	ACTIONS (единая точка действий) •••••••••••
//•••••••••••••••••••••••••••••••••••••••••••••••••••••••••

window.Actions = {

	//  ─	ПРОЕКТЫ / Избранное / Последние	─
    async showDashboard()
	{
        if (!(await this.saveCurrent())) return;
        lineSelect.clear();
        setMode('dashboard');
        // Отбираем только заметки
        const notes = NotesApi.items.filter(i => i.type === TYPES.NOTE);
		// 1. Находим ID категории "ПРОЕКТЫ":
		const projectsCategory = NotesApi.items.find(i => 
			i.type === TYPES.GROUP && i.title.trim().toUpperCase() === 'ПРОЕКТЫ');
		const projectsCatId = projectsCategory ? projectsCategory.id : null;
		// 2. Распределяем заметки по 3 массивам:
		const favNotes = [], projectNotes = [], recentPool = [];
		notes.forEach(n => {
			const isFav = n.flags && FLAGS.has(n.flags, FLAGS.FAV);
			const isProject = projectsCatId && n.parent_id === projectsCatId;
			if (isFav)
			{
				if (isProject)
					projectNotes.push(n);	// FAV + 'ПРОЕКТЫ'
				else favNotes.push(n);		// FAV
			}
			else recentPool.push(n);       // БЕЗ FAV (идут в 'последние')
		});
        // 3. "Последние" - Сортируем по updated_at. (Если updated_at нет, страхуемся сортировкой по id)
        const recentNotes = recentPool
            .sort((a, b) => {
                const timeA = a.updated_at || a.id || 0;
                const timeB = b.updated_at || b.id || 0;
                return timeB - timeA;
            }).slice(0, 15);
        // Генератор HTML для списков
        const renderList = (list, showCategory=true) => list.length === 0 
            ? '<p> Пусто </p>'
            : list.map(n => {
                // Если showCategory = false, префикс останется пустым
                const cat = showCategory ? NotesApi.getCategoryName(n.parent_id) : null;
                const catPrefix = (cat && cat !== '[INBOX]') ? `<span class="cat-prefix">${cat} </span>` : '';
                return `
                <div class="dash-item" data-id="${n.id}">
                    ${catPrefix}<span class="dash-title">${n.title}</span>
                </div>`;
            }).join('');	
        // Рендерим 3 колонки:
        $content.innerHTML = `
			<div id="dashboard-alerts-container"></div>	<!-- Активные напоминания -->
			<div id="daily-review-container"></div>		<!-- "Случайная заметка" -->
            <div class="dashboard-container">
				<div class="dashboard-col">
                    <h3> 🕒 Последние </h3> ${renderList(recentNotes)}
                </div>
				<div class="dashboard-col">
					<h3> 🚀 Проекты </h3> ${renderList(projectNotes, false)}
				</div>
				<div class="dashboard-col">
                    <h3> ⭐ Избранное </h3> ${renderList(favNotes)}
                </div>
            </div>`;
        $leftSidebar.close(), $rightSidebar?.close();
		Reminders.checkAlerts();
		DailyReview.render();
    },
	
    //	─	ЗАГРУЗКА ЗАМЕТКИ (с защитой от гонок)	─
	async loadNote (id, searchQuery = null)
	{
		if (!(await this.saveCurrent())) return; // ждем сохранения старой заметки
		
        try {
            lineSelect.clear();	// сброс Select Mode
			InNoteSearch.clear(); // Очищаем панель при переходе в другую заметку
            setMode('editor');
            if (document.activeElement) document.activeElement.blur();	// Прячем клавиатуру при загрузке заметки
			
            NotesApi.setCurrentId(id);	// AppState как источник правды: ID ДО fetch
            Note._isSaving = false;		// Сбрасываем флаг сохранения при смене заметки

            const note = await NotesApi.getNote(id);

            // Защита от гонок: если уже кликнул другую заметку — игнорим устаревший ответ
            if (NotesApi.getCurrentId() !== id) return;
            if (!note) return;
			
			// режим заметки: Получаем имя категории и передаем в setMode
			const catName = NotesApi.getCategoryName(note.parent_id);
			setMode('editor', { categoryId: note.parent_id, categoryName: catName });

			$content.innerHTML = note.content || '<div><br></div>';
            $title.value = note.title;
            localStorage.setItem('lastNoteId', id);
            Note.setDirty(false); //NotesApi.updateStatus('saved');
            $leftSidebar.close(), $rightSidebar?.close();
            updateTOC();
			Highlights(); // Подсвечиваем теги после загрузки
			// Сбрасываем правую панель на "Оглавление" ТОЛЬКО при загрузке новой заметки
            switchRightTab('toc');
			// фон кнопки 'Favourite' в меню заметки:
            const favBtn = document.getElementById('btn-ctx-fav');
            if (favBtn)
			{
                // Проверяем, есть ли флаг FAV в маске загруженной заметки
                const isFav = FLAGS.has(note.flags, FLAGS.FAV);
                favBtn.classList.toggle('active', isFav);
            }
			// Запускаем поиск, если передан запрос
            if (searchQuery)
                setTimeout(() => InNoteSearch.init(searchQuery), 50); // Небольшая задержка для рендера
			
			// Показ количества символов при открытии
            const $charCount = document.getElementById('note-char-count');
            if ($charCount)
			{
                // innerText берет только видимый текст без HTML-тегов
                const charLen = $content.innerText.trim().length;
                // Умное форматирование числа
                let displayLen = charLen;
                if (charLen >= 10000) displayLen = Math.round(charLen / 1000) + 'k';
					else if (charLen >= 1000)
						// toFixed(1) оставляет один знак, replace меняет точку на запятую
						displayLen = (charLen / 1000).toFixed(1).replace('.', ',') + 'k';
                $charCount.textContent = `${displayLen} символов`;
                $charCount.classList.remove('hidden');
				clearTimeout(window._charCountTimeout);
                window._charCountTimeout = setTimeout(() => $charCount.classList.add('hidden'), 5000);
            }
        } catch (e) {
            if (NotesApi.getCurrentId() !== id) return;	// Если уже переключился — игнорируем ошибку
			localStorage.removeItem('lastNoteId');
			NotesApi.setCurrentId(DRAFT_ID);
            console.error('Ошибка при загрузке заметки:', e);
        }
    },

	//	─	ОЧИСТКА РЕДАКТОРА	─
    resetEditor()
	{
		$title.value = '', $content.innerHTML = '<div><br></div>', updateTOC(),
		Note.setDirty(false);
		Highlights() // <- Уберет старые цвета, если мы очистили редактор
	},

    //	─	НОВАЯ ЗАМЕТКА	─
    async newNote (categoryId = AppState.categoryId, categoryName = AppState.categoryName)
	{
		if (!categoryId) return alert('Сначала выберите категорию для создания заметки!'), false;
		// сохранить заметку перед созданием новой:
        if (!(await this.saveCurrent())) return; // ждем сохранения старой заметки
        this.resetEditor();
        NotesApi.addNote(categoryId);	// setCurrentId(DRAFT_ID)
		setMode('editor', { categoryId, categoryName }); // СОХРАНЯЕМ СТЕЙТ
        $title.focus();
        $leftSidebar.close(), $rightSidebar?.close();
        return true;
    },

    //	─	ПЕРЕКЛЮЧЕНИЕ ПАНЕЛИ	─
	// логика подготовки панели перед открытием (для togglePanel/initGestures):
    preparePanel (side)
	{
        // Проверяем, можно ли уйти, и кидаем сохранение в фон
        if (!this.tryLeaveCurrent()) return false;
        // Специфичные действия для каждой панели
        if (side === 'left')	// Обновляем имя заметки в левой панели при открытии:
		{
            const sidebarItem = document.querySelector(`.nav-item[data-id="${NotesApi.getCurrentId()}"] span`);
            if (sidebarItem) sidebarItem.innerText = $title.value;
        }
		else	// Для правой панели — обновляем TOC перед открытием:
			if (side === 'right' && AppState.mode === 'editor') updateTOC();
				// Если мы на Дашборде — принудительно активируем вкладку Поиска:
				else switchRightTab('search');

        return true; // Разрешаем открытие
    },
    togglePanel (side)
	{
        const panel = side === 'left' ? $leftSidebar : $rightSidebar;
        if (!panel) return;
		if (!panel.open)
		{
            // Если пытаемся открыть — прогоняем через общую подготовку
            if (this.preparePanel(side)) panel.show();
        }
		else panel.close();	// Если уже открыта — просто закрываем
    },

    //	─	сохранить текущую заметку с ожиданием ответа	─
    async saveCurrent()
	{
		// Если это заметка — проверяем наличие заголовка:
		if ((AppState.mode === 'editor' || AppState.mode === 'source') && !Note.canLeave())
		{
			// Пользователь не ввёл заголовок — вибрация "отказа"
			navigator.vibrate?.([50, 30, 50]);	// not work
			return false;
		}
		// Если мы не в режиме редактирования вообще — нечего сохранять:
		if (AppState.mode !== 'editor' && AppState.mode !== 'source') return true;
		// если мы в режиме кода — синхронизируем перед сохранением:
        if (AppState.mode === 'source') $content.innerHTML = $source.value;
		
		// Если текст не менялся, не "дергаем" сервер и не обновляем дату!
        if (!Note.isDirty)
		{
            window.showSaveFeedback(true);
            return true;
        }
		
		try {
            // Принудительное сохранение с ожиданием ответа сервера
            await Note.save(true);
            return true;	// Разрешаем переход
        } catch (e) {	// ловим Note.save Exception
			console.error('❌ Ошибка сохранения:', e);
			return false;
		}
    },

    // ФОНОВОЕ СОХРАНЕНИЕ (используем ТОЛЬКО для открытия боковых панелей в preparePanel)	NEED??
	// Метод проверяет, можно ли покинуть текущий редактор, и запускает фоновое сохранение
    tryLeaveCurrent()
	{
		if (AppState.mode === 'editor' || AppState.mode === 'source')
		{
            if (!Note.canLeave()) return false;	// Блокируем уход, если нет заголовка
			if (AppState.mode === 'source') $content.innerHTML = $source.value; // Синхронизируем
            Note.saveInBackground();	// Сохраняем в фоне
        }
        return true; // Мгновенно разрешаем дальнейшее действие (открытие панели)
    },

    //	CONTEXT-AWARE ESCAPE / Стек приоритетов на закрытие по Escape:
    async handleEscape()
	{
        // 1. Модальные окна
        // if ($clipDialog?.open)	$clipDialog.close();	// Открыто модальное окно clip-диалога
		// else
        if ($catPicker?.open)	$catPicker.close();		// Открыт диалог выбора категории
		else
        if (ctxMenu.style.display === 'block')	closeMenu();	// Открыто контекстное меню save-status
		else
        // 2. Боковые панели
        if ($leftSidebar?.open)	$leftSidebar.close();
		else
        if ($rightSidebar?.open) $rightSidebar.close();
		else
        if (lineSelect.enabled)	// 4. Select Mode → снять выделение
		{
            lineSelect.enable(false);
            lineSelect.updateButton(false);
            lineSelect.updateEditor($content, false);
        }
		else this.togglePanel('left');	// 5. Иначе — показать левую панель
    },
	
	//	─	УДАЛИТЬ ТЕКУЩУЮ ЗАМЕТКУ/ЦИТАТУ	─
    async deleteCurrent()
	{
		if (AppState.mode === 'editor' || AppState.mode === 'source')
		{
            const id = NotesApi.getCurrentId();
            if (id === DRAFT_ID) return;
            if (!confirm("Удалить заметку #" + id + " ?")) return;
            await NotesApi.deleteNote(id);
            this.resetEditor();
        }
    },
	
	// Переключение флага "Избранное":
    async toggleFavourite()
	{
        const id = NotesApi.getCurrentId();
        if (id === DRAFT_ID) return alert('Сначала сохраните заметку!');
        try {
            // Отправляем строку 'FAV', как и договаривались
            const res = await NotesApi.toggleFlag(id, 'FAV');
            const favBtn = document.getElementById('btn-ctx-fav');
            if (favBtn)
			{
                // Используем битовый хелпер для проверки (есть ли флаг 1 в новой маске)
                const isFav = FLAGS.has(res.flags, FLAGS.FAV);
                favBtn.classList.toggle('active', isFav);
            }
        } catch (e) {
            console.error(e);
            alert('Ошибка при изменении флага');
        }
    },
	
	// хелпер обновления UI после смены категории
    applyCategoryChange (newId, newTitle)
	{
        document.dispatchEvent(new CustomEvent('api:UpdList')); // Обновляем левую панель
		// Обновляем глобальное состояние
        AppState.categoryId = newId;
        AppState.categoryName = newTitle;
		// Перерисовываем хлебную крошку:
        const breadcrumb = document.getElementById('note-breadcrumb');
        if (breadcrumb) breadcrumb.textContent = newTitle;
        window.showSaveFeedback(true);	// визуальный отклик
    },
	
	// Перенос текущей заметки в Архив:
    async archiveCurrent()
	{
        const id = NotesApi.getCurrentId();
        if (id === DRAFT_ID) return alert('Сначала сохраните заметку!');
		
        // Ищем категорию "АРХИВ" (игнорируем регистр и пробелы)
        const archiveCategory = NotesApi.items.find(i => 
            i.type === TYPES.GROUP && i.title.trim().toUpperCase() === 'АРХИВ');
        if (!archiveCategory) return alert('❌ Категория "АРХИВ" не найдена в базе!');
		
		// если заметка УЖЕ в архиве:
        if (AppState.categoryId == archiveCategory.id)
            return alert('[!] Заметка уже в архиве!');
		
        try {
            // Отправляем запрос на сервер
            await NotesApi.setCategory(id, archiveCategory.id);
			// обновление UI после смены категории:
			this.applyCategoryChange(archiveCategory.id, archiveCategory.title);
        } catch (e) { console.error(e), alert('Ошибка переноса в архив') }
    },
};

const Actions = window.Actions;	// alias

//•••••••••••••••••••••••••••••••••••••••••••••••••••••••••••••
//••••••••••••••	[ ЗАПУСК ПРИЛОЖЕНИЯ ]	•••••••••••••••••••

	await updateSidebar();	// загружаем список заметок в левую панель
	
	// Проверка напоминаний:
	Reminders.checkAlerts();	// при загрузке страницы
	// Проверка при возвращении в приложение (разблокировка экрана / переключение вкладки)
	document.addEventListener('visibilitychange', () => {
		if (!document.hidden)
		{
			Reminders.checkAlerts();
			DailyReview.render();
		}
	});

	if (CONFIG.START_WITH_DASHBOARD)
		Actions.showDashboard();	// открываем Дашборд
	else
	{
		// если есть ID последней заметки или категории — Восстанавливаем последнюю сессию:
		const lastNoteId = localStorage.getItem('lastNoteId');
		const lastCategoryId = localStorage.getItem('lastCategoryId');
		if (lastNoteId)	Actions.loadNote(lastNoteId);
			else Actions.showDashboard(); // фоллбэк, если сессия пуста
	}
window.addEventListener('system:back', (ev) => {
    const hasOpen = $catPicker?.open || ctxMenu.style.display === 'block' ||
                    $leftSidebar?.open || $rightSidebar?.open || lineSelect.enabled;
    if (hasOpen) {
        Actions.handleEscape();
        ev.preventDefault();
    }
});
