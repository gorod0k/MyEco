import { apiFetch } from './api.js';

class RemindersController
{
    constructor()
	{
		this._isFetching = false;
        this.initGlobalListeners();
	}
	
	// ВЕШАЕМ СЛУШАТЕЛЬ ОДИН РАЗ (Глобальное делегирование)
    initGlobalListeners()
	{
        const $content = document.getElementById('note-content');
        if (!$content) return;
        $content.addEventListener('click', (e) => {
            // Ищем клик только по кнопкам алертов на Дашборде
            const btn = e.target.closest('.dash-alert-actions button[data-do]');
            if (!btn) return;
            e.preventDefault();
            this.takeAction(btn.closest('.dash-alert-card').dataset.id, btn.dataset.do);
            btn.closest('.dash-alert-card').remove();
        });
    }

    async checkAlerts()    // Проверка напоминаний
	{
		if (this._isFetching) return;	// Защита от параллельных запросов
		this._isFetching = true;
		
        try {
			// Добавлен анти-кэш (&t=):
            const res = await apiFetch('api.php?action=reminders_check&t=' + Date.now());
            // console.log('Сработавшие напоминания:', res);	// logs
			const container = document.getElementById('dashboard-alerts-container');
            // Если мы не на Дашборде (контейнера нет), ничего не делаем:
            if (!container) return;
			// Если сервер вернул пустой массив — очищаем контейнер
            if (!res || res.length === 0)
			{
                container.innerHTML = '';
                return;
            }
			
			/* если сервер вернул сработавшие напоминания, а ты находишься в редакторе, скрипт автоматически сохранит текущую заметку и откроет Дашборд с напоминанием:
            if (this.activeAlerts.length > 0)
			{
                // Если мы не на Дашборде — принудительно переключаем вид!
                if (window.AppState.mode !== 'dashboard')
                    // Actions.showDashboard сам безопасно сохранит заметку и вызовет renderAlerts
                    await Actions.showDashboard(); 
                else this.renderAlerts(); // Если уже на Дашборде — просто обновляем
            }
			else this.renderAlerts(); // Очищаем контейнер, если алертов больше нет
			*/
			
			//	РЕНДЕР СРАБОТАВШИX АЛЕРТОВ:
			container.innerHTML = res.map(r => {
				const dateStr = new Date(r.target_date * 1000).toLocaleString('ru-RU', {day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit'});
			// Динамический текст для кнопки "Готово":
			const doneTextMap = {'day':'Через день', 'week':'Через неделю', 'month':'Через месяц', 'year':'Через год'};
			const doneText = doneTextMap[r.recurrence] ? `✅ ${doneTextMap[r.recurrence]}` : '✅ Завершить';
			// Убираем кнопку "Завтра", если повтор и так ежедневный:
			const snoozeDayBtn = r.recurrence === 'day' ? '' : '<button data-do="snooze_day">🌙 Завтра</button>';
			// Если напоминание одноразовое (recurrence пустое): Оно помечается как выполненное (status = 1) и навсегда удаляется из активных. Если напоминание регулярное (например, month): Сервер берет дату события, прибавляет к ней ровно 1 месяц и обновляет запись в базе. Напоминание "засыпает" и снова сработает только в следующем месяце.
			return `
				<div class="dash-alert-card" data-id="${r.id}">
					<b>⏰ ${r.text}</b><br><small style="color:grey"> время: ${dateStr} </small>
					<div class="dash-alert-actions">
						<button data-do="done"> ${doneText} </button>
						<button data-do="snooze_hour">⏳ +1 Час</button>
						${snoozeDayBtn}
					</div>
				</div>`;
			}).join('');
        } catch (e) { console.error("Ошибка проверки напоминаний", e) }
		finally { this._isFetching = false } // Снимаем блокировку
    }

	// Отправка реакции на сервер
	async takeAction (id, actionStr)
	{
		// ОПТИМИСТИЧНЫЙ UI: Мгновенно прячем карточку с экрана, не дожидаясь сервера
        const card = document.querySelector(`.dash-alert-card[data-id="${id}"]`);
        if (card) card.remove();
		
        const fd = new FormData();
        fd.append('id', id); fd.append('do', actionStr);
        await apiFetch('api.php?action=reminders_action', { method: 'POST', body: fd });
		// Опционально: фоновая проверка, вдруг на эту же минуту было еще одно напоминание
        this.checkAlerts();
    }
	
	// --- ГЛАВНЫЙ ЭКРАН УПРАВЛЕНИЯ (Вызывается из боковой панели) ---
    async view()
	{
        // Защита: сохраняем текущую заметку перед уходом
        if (!(await Actions.saveCurrent())) return;
		window.setMode('reminders');	// Меняем глобальный режим

        const $content = document.getElementById('note-content');
        $content.innerHTML = '<div class="reminders-container"><p>⏳ Загрузка...</p></div>';

        try {
            // Запрашиваем все активные напоминания (+ анти-кэш &t=):
			const reminders = await apiFetch('api.php?action=reminders_list&t=' + Date.now());
            this.currentReminders = reminders; // Запоминаем массив для редактирования
            // Дата "на завтра" для формы
            const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1);
            const dateVal = tomorrow.toISOString().split('T')[0];
            // 1. Формируем список (с учетом статуса):
            const listHTML = reminders.length ? reminders.map(r => {
				const isDone = parseInt(r.status) === 1;
                const dateStr = new Date(r.target_date * 1000).toLocaleString('ru-RU', {day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit'});
                const advMap = { '86400': 'За 1 день', '259200': 'За 3 дня', '604800': 'За неделю' };
                const recurMap = { 'day': 'Каждый день', 'week': 'Раз в неделю', 'month': 'Раз в месяц', 'year': 'Раз в год' };
                const metaInfo = `Событие: ${dateStr} | ${advMap[r.advance_seconds] || ''} ${r.recurrence ? ` | Повтор: ${recurMap[r.recurrence]}` : ''}`;
                return `
				<div class="reminder-item ${isDone ? 'completed' : ''}" data-id="${r.id}">
					<div class="reminder-title">${isDone ? '✅ ' : ''}${r.text}</div>
                    <div class="reminder-meta">${metaInfo}</div>
                    <button class="reminder-del-btn" data-action="delete">${isDone ? 'Удалить насовсем' : 'Отменить'}</button>
                    <button class="reminder-edit-btn" data-action="edit">✏️ Редактировать</button>
                </div>`;
            }).join('') : '<p style="color:#999; text-align:center; padding: 20px;"> Нет напоминаний </p>';

            // 2. Внедряем HTML в редактор
            $content.innerHTML = `
				<button id="rem-btn-dashboard" title="Дашборд">⭐</button>
                <div class="reminders-container">
                    <details id="rem-create-details">
						<summary id="rem-form-title">➕ Создать новое напоминание </summary>
                        <form id="reminders-form">
							<input type="hidden" id="rem-id" value="">
                            <input type="text" id="rem-text" placeholder="Что напомнить?" required autocomplete="off">
                            <div style="display:flex; gap:10px;">
                                <input type="date" id="rem-date" value="${dateVal}" required style="flex:2;">
                                <select id="rem-time" style="flex:1;">
                                    <option value="09:00">09:00 (Утро)</option>
                                    <option value="12:00" selected>12:00 (День)</option>
                                    <option value="18:00">18:00 (Вечер)</option>
                                    <option value="21:00">21:00 (Ночь)</option>
                                </select>
                            </div>
                            <select id="rem-advance">
                                <option value="0">Без предварительного предупреждения</option>
                                <option value="86400">Предупредить за 1 день до события</option>
                                <option value="259200">Предупредить за 3 дня</option>
                                <option value="604800">Предупредить за неделю</option>
                            </select>
                            <select id="rem-recurrence">
                                <option value="">Без повтора (Одноразово)</option>
                                <option value="day">Каждый день</option>
                                <option value="week">Каждую неделю</option>
                                <option value="month">Каждый месяц</option>
                                <option value="year">Каждый год</option>
                            </select>
                            <button type="submit" class="btn" style="background:var(--accent); color:white; font-weight:bold; width:100%;">Сохранить</button>
                        </form>
                    </details>
                    <div id="rem-management-list">${listHTML}</div>
                </div>
            `;
            // 3. Вешаем слушатели на свежий HTML
			document.getElementById('rem-btn-dashboard').addEventListener('click', () => Actions.showDashboard());
            document.getElementById('reminders-form').addEventListener('submit', (e) => {
                e.preventDefault();
                this.submitForm();
            });
			// Обработка кликов (Удаление / Редактирование)
            document.getElementById('rem-management-list').addEventListener('click', async (e) => {
                const btn = e.target.closest('button[data-action]');
                if (!btn) return;
                const id = btn.closest('.reminder-item').dataset.id;
				if (btn.dataset.action === 'delete')
				{
                    if (confirm('Отменить / Удалить это напоминание?'))
					{
                        const fd = new FormData(); fd.append('id', id);
                        await apiFetch('api.php?action=reminders_delete', { method: 'POST', body: fd });
                        this.view();
                    }
                } 
                else if (btn.dataset.action === 'edit')
				{
					const $details = document.getElementById('rem-create-details');
					const $title = document.getElementById('rem-form-title');
                    // Ищем данные напоминания в кэше
                    const r = this.currentReminders.find(x => x.id == id);
                    if (!r) return;
					// Заполняем форму
                    document.getElementById('rem-id').value = r.id;
                    document.getElementById('rem-text').value = r.text;
                    // Парсим локальную дату
                    const d = new Date(r.target_date * 1000);
                    const pad = n => n.toString().padStart(2, '0');
                    document.getElementById('rem-date').value = `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
					
					// Безопасная установка значения в select
                    const timeString = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
                    const timeSelect = document.getElementById('rem-time');
                    // Проверяем, есть ли такой option. Если нет - ставим '12:00'
                    if (Array.from(timeSelect.options).some(opt => opt.value === timeString))
                        timeSelect.value = timeString;
                    else timeSelect.value = '12:00';
                    // document.getElementById('rem-time').value = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
                    document.getElementById('rem-advance').value = r.advance_seconds;
                    document.getElementById('rem-recurrence').value = r.recurrence || '';
					// Открываем блок Details и меняем заголовок
                    $title.textContent = '✏️ Редактирование';
                    $details.open = true;
                    document.getElementById('rem-text').focus();
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                }
            });

        } catch (e) { $content.innerHTML = '<p class="error"> Ошибка загрузки </p>' }
    }

	async submitForm()
	{
		const id = document.getElementById('rem-id').value;
        const text = document.getElementById('rem-text').value.trim();
        const dateVal = document.getElementById('rem-date').value;
        const timeVal = document.getElementById('rem-time').value;
        const advance = document.getElementById('rem-advance').value;
        const recurrence = document.getElementById('rem-recurrence').value;
		// Переводим локальное время браузера в универсальные секунды (Timestamp):
        const localDate = new Date(`${dateVal}T${timeVal}:00`);
        const unixTimestamp = Math.floor(localDate.getTime() / 1000);

        try {
            const btn = document.querySelector('#reminders-form button[type="submit"]');
            btn.textContent = 'Сохранение...'; btn.disabled = true;
            const fd = new FormData();
			if (id) fd.append('id', id); // Отправляем ID, если это редактирование
            fd.append('text', text);
            fd.append('target_date', unixTimestamp);	// Отправляем на сервер готовое число, а не строку!
            fd.append('advance_seconds', advance);	// за сколько до события должно сработать предупреждение
			fd.append('recurrence', recurrence);	// регулярность повторения. строковые значения: day, week, month, year или пусто (без повтора)
            await apiFetch('api.php?action=reminders_save', { method: 'POST', body: fd });
            // Успех: просто перезагружаем текущий вид! Форма закроется, а список обновится.
            this.view(); 
        } catch (e) { alert('Ошибка сохранения!') }
    }
}
	
// Создаем экземпляр модуля
export const Reminders = new RemindersController();
