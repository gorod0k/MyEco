
import { GESTURE_CONF } from './config.js';

// Логика жестов
export function initGestures({ leftPanel, rightPanel, onBeforeLeft, onBeforeRight, onSelectLine })
{
    let lastTapTime = 0, startX = 0, startY = 0;
	
	// Вспомогательная функция открытия панели с проверкой бизнес-логики
    const openPanel = (panel, beforeCallback) => {
        if (panel.open) return;
        // Если коллбэк вернул false (например, юзер не ввел заголовок) — прерываем открытие
        if (beforeCallback && beforeCallback() === false) return; 
        panel.showModal();
    };

	// ========	1. ДЕТЕКЦИЯ ТАПА (на touchstart, чтобы предотвратить зум/мерцание)	========
    document.addEventListener('touchstart', e => {
    	
    	// ЕСЛИ ЕСТЬ ОТКРЫТЫЙ ДИАЛОГ — закрыть
		if (document.querySelector('dialog[open]'))
		{
			lastTapTime = 0; // Сбрасываем счетчик тапов, чтобы не срабатывал дабл-тап
			return; // Больше ничего не делаем, даем index.html закрыть панель
		}
    
        const now = Date.now();
		const touch = e.touches[0];
        const width = window.innerWidth;
        
        // Проверка на двойной тап
        if (now - lastTapTime < GESTURE_CONF.DOUBLE_TAP_DELAY)
		{
			// РЕЖИМ 1: Открытие панелей (по краям экрана)
            if (GESTURE_CONF.DOUBLE_TAP_ACTION === 'panels')
			{
				// Проверка зон (лево/право)
				const isLeftZone = touch.clientX < width * GESTURE_CONF.TRIGGER_ZONE_RATIO;
				const isRightZone = touch.clientX > width * (1 - GESTURE_CONF.TRIGGER_ZONE_RATIO);
				if (isLeftZone)
				{	// КРИТИЧНО: предотвращаем системный зум и выделение в textarea
					if (e.cancelable) e.preventDefault();
					openPanel(leftPanel, onBeforeLeft);
				}
				else if (isRightZone)
				{
					if (e.cancelable) e.preventDefault();
					openPanel(rightPanel, onBeforeRight);
				}				
			}
			// РЕЖИМ 2: выделение строки под тапом:
            else if (GESTURE_CONF.DOUBLE_TAP_ACTION === 'select')
            {
                if (onSelectLine)
				{
                    if (e.cancelable) e.preventDefault(); // Предотвращаем системный зум
                    onSelectLine(e.target); // Передаем целевой элемент в main.js
                }
            }

			lastTapTime = 0; // Сброс
			return;
		}
		// Сохраняем координаты для логики свайпа
		lastTapTime = now;
		startX = touch.clientX; startY = touch.clientY;
	}, { passive: false }); // passive: false позволяет использовать preventDefault()

// ======== 2. ДЕТЕКЦИЯ СВАЙПА ДЛЯ ОТКРЫТИЯ (на глобальном touchend) ========
    document.addEventListener('touchend', e => {
    	
		// Если открыты диалоги - игнорируем жесты свайпа
		if (document.querySelector('dialog[open]')) return;
		
		const touch = e.changedTouches[0];
		const diffX = touch.clientX - startX;
        const diffY = Math.abs(touch.clientY - startY);

        // Если движение было вертикальным — это скролл, игнорируем:
        if (diffY > GESTURE_CONF.MAX_SWIPE_Y_DELTA) return;
        // Свайп вправо от левого края - открыть левую панель:
        if (diffX > GESTURE_CONF.MIN_SWIPE_DISTANCE && startX < GESTURE_CONF.EDGE_ZONE_PX)
		{
			if (e.cancelable) e.preventDefault();
			e.stopImmediatePropagation(); // ОСТАНОВИТЬ другие события
			openPanel(leftPanel, onBeforeLeft);
		}
        // Свайп влево от правого края - открыть правую панель:
        if (diffX < -GESTURE_CONF.MIN_SWIPE_DISTANCE && startX > window.innerWidth - GESTURE_CONF.EDGE_ZONE_PX)
		{
			if (e.cancelable) e.preventDefault();
			e.stopImmediatePropagation();
			openPanel(rightPanel, onBeforeRight);
		}
    });

// ======== 3. ЛОГИКА ЗАКРЫТИЯ ПАНЕЛЕЙ (локальные обработчики) ========
    [leftPanel, rightPanel].forEach(dialog => {
		if (!dialog) return;
		let panelStartX = 0, panelStartY = 0;

		dialog.addEventListener('touchstart', (e) => {
			const touch = e.touches[0];
			panelStartX = touch.clientX;
			panelStartY = touch.clientY;
			// Тап по интерактивному элементу — не даём событию всплыть к глобальному обработчику
			if (e.target.closest(GESTURE_CONF.INTERACTIVE_ELEMENTS)) e.stopPropagation();
		}, { passive: true });

		dialog.addEventListener('touchend', (e) => {
			const touch = e.changedTouches[0];
			
/*	OLD:
			const movedX = Math.abs(touch.clientX - panelStartX);
			const movedY = Math.abs(touch.clientY - panelStartY);
			// Палец сдвинулся — это скролл, панель не трогаем:
			if (movedX > GESTURE_CONF.TAP_MOVE_TOLERANCE || movedY > GESTURE_CONF.TAP_MOVE_TOLERANCE) return;
			// Тап по фону (backdrop):
			if (e.target === dialog) { dialog.close(); return; }
			// Тап не по интерактивному элементу — закрыть:
			if (!e.target.closest(GESTURE_CONF.INTERACTIVE_ELEMENTS)) dialog.close();
*/
//	NEW (добавлено закрытие панелей свайпом):
			// Вычисляем смещение с учетом направления (плюс/минус)
            const diffX = touch.clientX - panelStartX;
            const diffY = touch.clientY - panelStartY;
            const absX = Math.abs(diffX);
            const absY = Math.abs(diffY);
            // 1. ПРОВЕРКА НА СВАЙП ДЛЯ ЗАКРЫТИЯ
            // Игнорируем, если палец сильно ушел по вертикали (это скролл)
            if (absX > GESTURE_CONF.MIN_SWIPE_DISTANCE && absY < GESTURE_CONF.MAX_SWIPE_Y_DELTA)
			{
                // Левую панель закрываем свайпом ВЛЕВО (отрицательный diffX)
                if (dialog === leftPanel && diffX < 0) return dialog.close();
                // Правую панель закрываем свайпом ВПРАВО (положительный diffX)
                if (dialog === rightPanel && diffX > 0) return dialog.close();
            }
			// 2. ПРОВЕРКА НА ТАП (если палец почти не сдвинулся)
            if (absX < GESTURE_CONF.TAP_MOVE_TOLERANCE && absY < GESTURE_CONF.TAP_MOVE_TOLERANCE)
			{
                // Тап по фону (backdrop):
                if (e.target === dialog) return dialog.close();
                // Тап не по интерактивному элементу — закрыть:
                if (!e.target.closest(GESTURE_CONF.INTERACTIVE_ELEMENTS)) dialog.close();
            }
			
		}, { passive: true });
	});
	
	// Глобальный перехватчик: закрывает панели при клике мимо них
	// слушаем pointerdown (касание пальца или клик мыши).
	// Если панели открыты, а ты тапнул по тексту заметки или Дашборду — панели закроются, а сам клик "проглотится" (preventDefault), чтобы ты случайно не поставил курсор в текст и не открыл ссылку при попытке просто закрыть панель!
	document.addEventListener('pointerdown', (e) => {
		const openDialogs = document.querySelectorAll('dialog[open]');
		if (openDialogs.length === 0) return;
		// Игнорируем клики по тулбару и заголовку (там находятся кнопки, которые эти панели открывают)
		if (e.target.closest('#md-toolbar, .title-container, .btn-group')) return;
		// Проверяем, попал ли клик внутрь хотя бы одной открытой панели
		const isInside = Array.from(openDialogs).some(dialog => dialog.contains(e.target));
		// Если кликнули мимо панелей (по редактору или Дашборду)
		if (!isInside)
		{
			e.preventDefault(); // "Проглатываем" клик, чтобы не сбить курсор в редакторе
			openDialogs.forEach(dialog => dialog.close());
		}
	}, { passive: false });
}
