// ============================================================
// Pixel Stage — пиксельные персонажи вашего РП в отдельном окне
// Главный герой = персона юзера, собеседник = карточка персонажа,
// NPC = другие персонажи из списка, упомянутые в тексте РП.
// ============================================================
(function () {
    'use strict';

    const MODULE = 'pixelStage';

    const DEFAULTS = {
        enabled: true,
        windowOpen: true,
        spriteSize: 56,
        bubbleMs: 7000,
        mentionScan: true,
        showNarration: true,
        winX: 60, winY: 80, winW: 560, winH: 300,
    };

    const WALK_SPEED = 55;      // px/сек
    const GROUND_PAD = 6;       // отступ от низа сцены
    const TALK_DISTANCE = 110;  // на какое расстояние подходят собеседники

    let settings = {};
    let $win = null, $world = null, $sky = null;
    const sprites = new Map();  // key -> sprite object
    let rafId = null, lastTs = 0;
    let lastSpeakerKey = null;

    const getCtx = () => SillyTavern.getContext();
    const rand = (a, b) => a + Math.random() * (b - a);
    const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

    // ------------------------------------------------------------
    // Настройки
    // ------------------------------------------------------------
    function initSettings() {
        const c = getCtx();
        c.extensionSettings[MODULE] = Object.assign({}, DEFAULTS, c.extensionSettings[MODULE] || {});
        settings = c.extensionSettings[MODULE];
    }
    const save = () => getCtx().saveSettingsDebounced();

    // ------------------------------------------------------------
    // Аватарки
    // ------------------------------------------------------------
    function getPersonaAvatarUrl() {
        const chat = getCtx().chat || [];
        for (let i = chat.length - 1; i >= 0; i--) {
            if (chat[i].is_user && chat[i].force_avatar) return chat[i].force_avatar;
        }
        const ua = getCtx().userAvatar || window.user_avatar;
        if (ua) return `User Avatars/${encodeURIComponent(ua)}`;
        const img = document.querySelector('#user_avatar_block .avatar-container.selected img, #avatar_div img');
        if (img && img.src) return img.src;
        return null;
    }

    function getCharAvatarUrl(charObj) {
        if (!charObj) return null;
        if (charObj.avatar && charObj.avatar !== 'none') {
            return `/characters/${encodeURIComponent(charObj.avatar)}`;
        }
        return null;
    }

    function getCurrentCharacter() {
        const c = getCtx();
        if (c.characterId !== undefined && c.characters && c.characters[c.characterId]) {
            return c.characters[c.characterId];
        }
        return null;
    }

    function getUserName() {
        return getCtx().name1 || 'You';
    }

    // ------------------------------------------------------------
    // Создание окна
    // ------------------------------------------------------------
    function buildWindow() {
        if ($win) return;

        $win = document.createElement('div');
        $win.id = 'pixel-stage-window';
        $win.style.left = settings.winX + 'px';
        $win.style.top = settings.winY + 'px';
        $win.style.width = settings.winW + 'px';
        $win.style.height = settings.winH + 'px';

        $win.innerHTML = `
            <div class="ps-titlebar">
                <span class="ps-title">▩ PIXEL STAGE</span>
                <div class="ps-title-buttons">
                    <div class="ps-btn" id="ps-btn-reset" title="Пересобрать сцену">⟳</div>
                    <div class="ps-btn" id="ps-btn-close" title="Закрыть">✕</div>
                </div>
            </div>
            <div class="ps-viewport">
                <div class="ps-sky"></div>
                <div class="ps-clouds">
                    <div class="ps-cloud c1"></div>
                    <div class="ps-cloud c2"></div>
                    <div class="ps-cloud c3"></div>
                </div>
                <div class="ps-ground"></div>
                <div class="ps-world"></div>
            </div>
            <div class="ps-resize"></div>
        `;
        document.body.appendChild($win);

        $world = $win.querySelector('.ps-world');
        $sky = $win.querySelector('.ps-sky');

        $win.querySelector('#ps-btn-close').addEventListener('click', () => {
            settings.windowOpen = false;
            save();
            toggleWindow(false);
        });
        $win.querySelector('#ps-btn-reset').addEventListener('click', () => rebuildScene());

        makeDraggable($win, $win.querySelector('.ps-titlebar'));
        makeResizable($win, $win.querySelector('.ps-resize'));
    }

    function toggleWindow(show) {
        if (!$win) buildWindow();
        $win.style.display = show ? 'flex' : 'none';
        if (show && !rafId) startLoop();
    }

    function makeDraggable(el, handle) {
        let sx, sy, ox, oy, dragging = false;
        handle.addEventListener('pointerdown', (e) => {
            if (e.target.classList.contains('ps-btn')) return;
            dragging = true;
            sx = e.clientX; sy = e.clientY;
            ox = el.offsetLeft; oy = el.offsetTop;
            handle.setPointerCapture(e.pointerId);
        });
        handle.addEventListener('pointermove', (e) => {
            if (!dragging) return;
            el.style.left = clamp(ox + e.clientX - sx, 0, window.innerWidth - 80) + 'px';
            el.style.top = clamp(oy + e.clientY - sy, 0, window.innerHeight - 40) + 'px';
        });
        handle.addEventListener('pointerup', () => {
            dragging = false;
            settings.winX = el.offsetLeft;
            settings.winY = el.offsetTop;
            save();
        });
    }

    function makeResizable(el, grip) {
        let sx, sy, ow, oh, resizing = false;
        grip.addEventListener('pointerdown', (e) => {
            resizing = true;
            sx = e.clientX; sy = e.clientY;
            ow = el.offsetWidth; oh = el.offsetHeight;
            grip.setPointerCapture(e.pointerId);
            e.preventDefault();
        });
        grip.addEventListener('pointermove', (e) => {
            if (!resizing) return;
            el.style.width = clamp(ow + e.clientX - sx, 340, window.innerWidth) + 'px';
            el.style.height = clamp(oh + e.clientY - sy, 200, window.innerHeight) + 'px';
        });
        grip.addEventListener('pointerup', () => {
            resizing = false;
            settings.winW = el.offsetWidth;
            settings.winH = el.offsetHeight;
            save();
        });
    }

    // ------------------------------------------------------------
    // Спрайты (квадратик-аватарка + ручки + ножки)
    // ------------------------------------------------------------
    function makeSprite(key, name, avatarUrl, role) {
        if (sprites.has(key)) return sprites.get(key);

        const size = settings.spriteSize;
        const el = document.createElement('div');
        el.className = 'ps-sprite ps-role-' + role;
        el.style.setProperty('--ps-size', size + 'px');

        const bodyBg = avatarUrl
            ? `background-image:url("${avatarUrl}");`
            : `background: linear-gradient(135deg,#7a5cff,#ff5c8a);`;

        el.innerHTML = `
            <div class="ps-bubble" style="display:none">
                <div class="ps-bubble-text"></div>
                <div class="ps-bubble-tail"></div>
            </div>
            <div class="ps-emote" style="display:none"></div>
            <div class="ps-body-wrap">
                <div class="ps-arm ps-arm-l"></div>
                <div class="ps-arm ps-arm-r"></div>
                <div class="ps-body" style="${bodyBg}">
                    ${avatarUrl ? '' : `<span class="ps-body-letter">${escapeHtml(name.charAt(0).toUpperCase())}</span>`}
                </div>
                <div class="ps-leg ps-leg-l"></div>
                <div class="ps-leg ps-leg-r"></div>
            </div>
            <div class="ps-nametag">${escapeHtml(name)}</div>
            <div class="ps-shadow"></div>
        `;
        $world.appendChild(el);

        const worldW = $world.clientWidth || 500;
        const spr = {
            key, name, role, el,
            x: role === 'user' ? worldW * 0.22 : (role === 'char' ? worldW * 0.7 : rand(0.1, 0.9) * worldW),
            targetX: null,
            facing: 1,
            state: 'idle',           // idle | walk | talk
            idleTimer: rand(1, 4),
            bubbleTimeout: null,
            emoteTimeout: null,
            walkPhase: 0,
        };
        spr.el.style.transform = `translateX(${spr.x}px)`;
        sprites.set(key, spr);
        return spr;
    }

    function removeSprite(key) {
        const s = sprites.get(key);
        if (s) {
            s.el.remove();
            sprites.delete(key);
        }
    }

    function clearSprites() {
        for (const s of sprites.values()) s.el.remove();
        sprites.clear();
    }

    function escapeHtml(s) {
        return String(s).replace(/[&<>"']/g, m => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[m]));
    }

    // ------------------------------------------------------------
    // Построение сцены из текущего чата
    // ------------------------------------------------------------
    function rebuildScene() {
        if (!$world) return;
        clearSprites();

        // Главный герой — персона юзера
        makeSprite('__user__', getUserName(), getPersonaAvatarUrl(), 'user');

        // Собеседник — карточка персонажа (или участники группы)
        const c = getCtx();
        if (c.groupId && c.groups) {
            const group = c.groups.find(g => g.id === c.groupId);
            if (group && Array.isArray(group.members)) {
                for (const memberAvatar of group.members) {
                    const ch = (c.characters || []).find(x => x.avatar === memberAvatar);
                    if (ch) makeSprite('char:' + ch.avatar, ch.name, getCharAvatarUrl(ch), 'char');
                }
            }
        } else {
            const ch = getCurrentCharacter();
            if (ch) makeSprite('char:' + (ch.avatar || ch.name), ch.name, getCharAvatarUrl(ch), 'char');
        }

        // Просканировать историю на упоминания NPC
        if (settings.mentionScan) {
            const chat = c.chat || [];
            const tail = chat.slice(-30);
            for (const msg of tail) scanForNpcMentions(msg.mes || '');
        }
    }

    // Спавн NPC: другие персонажи из вашего списка, чьё имя упомянуто в РП
    function scanForNpcMentions(text) {
        if (!settings.mentionScan || !text) return;
        const c = getCtx();
        const current = getCurrentCharacter();
        const chars = c.characters || [];
        const lowerText = ' ' + text.toLowerCase() + ' ';

        for (const ch of chars) {
            if (!ch.name || ch.name.length < 3) continue;
            if (current && ch.avatar === current.avatar) continue;
            const key = 'npc:' + (ch.avatar || ch.name);
            if (sprites.has(key) || sprites.has('char:' + (ch.avatar || ch.name))) continue;

            // Имя как отдельное слово (учитываем юникод-буквы для кириллицы)
            const escaped = ch.name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const re = new RegExp('(^|[^\\p{L}\\p{N}])' + escaped + '($|[^\\p{L}\\p{N}])', 'iu');
            if (re.test(lowerText)) {
                const spr = makeSprite(key, ch.name, getCharAvatarUrl(ch), 'npc');
                // NPC входит со стороны
                spr.x = Math.random() < 0.5 ? -60 : ($world.clientWidth + 20);
                spr.targetX = rand(0.15, 0.85) * $world.clientWidth;
                spr.state = 'walk';
                showEmote(spr, '✨', 2500);
            }
        }
    }

    // ------------------------------------------------------------
    // Реплики и облачка
    // ------------------------------------------------------------
    function extractSpeech(text) {
        if (!text) return null;
        // убрать теги размышлений, код и т.п.
        let t = text
            .replace(/