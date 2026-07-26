/* ============================================
   ShortLearn — Application Logic
   A vertical short-video learning platform
   ============================================ */

// ── Configuration ────────────────────────────
const CONFIG = {
    API_URL: 'videos.json',         // Change to '/api/videos' for backend
    PLAYER_POOL: 2,                  // Keep players within this distance
    TAP_DIST: 10,                    // Max px movement for a tap
    TAP_TIME: 300,                   // Max ms for a tap
    DEBOUNCE: 250,                   // Search debounce ms
    RECENT_MAX: 30,                  // Max recently watched items
    TOAST_DURATION: 2500,            // Toast display time
    YT_TIMEOUT: 12000,              // YouTube API load timeout
    STORAGE: {
        CATEGORY: 'sl_category',
        VIDEO: 'sl_videoIdx',
        LIKED: 'sl_liked',
        SAVED: 'sl_saved',
        RECENT: 'sl_recent'
    }
};

// ── Application State ────────────────────────
const state = {
    videos: [],
    filtered: [],
    categories: [],
    selectedCat: 'All',
    swiper: null,
    players: new Map(),
    ytReady: false,
    ytCallbacks: [],
    recent: [],
    currentIdx: 0,
    isPlaying: new Map(),
    hasSwiped: false,
    generation: 0,       // Tracks swiper rebuilds to cancel stale player creation
    lastVideoIdx: 0
};

// ── DOM Cache ────────────────────────────────
const $ = (s) => document.querySelector(s);
const dom = {
    app: $('#app'),
    skeleton: $('#skeleton'),
    topBar: $('#topBar'),
    chips: $('#categoryChips'),
    desktopCats: $('#desktopCategories'),
    randomBtn: $('#randomBtn'),
    swiperEl: $('#swiperContainer'),
    wrapper: $('.swiper-wrapper'),
    bottomInfo: $('#bottomInfo'),
    videoTitle: $('#videoTitle'),
    videoCategory: $('#videoCategory'),
    videoCounter: $('#videoCounter'),
    shareBtn: $('#shareBtn'),
    ppOverlay: $('#playPauseOverlay'),
    ppIcon: $('#playPauseIcon'),
    swipeInd: $('#swipeIndicator'),
    emptyState: $('#emptyState'),
    emptyReset: $('#emptyResetBtn'),
    toasts: $('#toastContainer')
};

// ── YouTube IFrame API ───────────────────────
function loadYouTubeAPI() {
    return new Promise((resolve) => {
        if (window.YT && window.YT.Player) {
            state.ytReady = true;
            resolve();
            return;
        }
        window.onYouTubeIframeAPIReady = () => {
            state.ytReady = true;
            state.ytCallbacks.forEach(cb => cb());
            state.ytCallbacks = [];
            resolve();
        };
        const s = document.createElement('script');
        s.src = 'https://www.youtube.com/iframe_api';
        document.head.appendChild(s);
    });
}

/** Returns a promise that resolves when YT API is ready (with timeout) */
function onYTReady() {
    return new Promise((resolve) => {
        if (state.ytReady) { resolve(); return; }
        state.ytCallbacks.push(resolve);
        setTimeout(() => resolve(), CONFIG.YT_TIMEOUT);
    });
}

// ── Data Layer (Future-Ready) ────────────────
// Replace the URL in fetchVideos() to switch to a real API
async function fetchVideos() {
    const res = await fetch(CONFIG.API_URL);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
}

// ── Filtering & Search ───────────────────────
function filterVideos() {
    let result = state.videos;
    if (state.selectedCat !== 'All') {
        result = result.filter(v => v.category === state.selectedCat);
    }
    state.filtered = result;
}

// ── Category Rendering ───────────────────────
function renderCategories() {
    const cats = ['All', ...state.categories];
    
    // Mobile chips
    dom.chips.innerHTML = cats.map(c => `
        <button class="chip shrink-0 px-3.5 py-1.5 rounded-full text-[11px] font-semibold border border-white/8 bg-white/5 text-gray-400 ${state.selectedCat === c ? 'chip-active' : ''}"
            data-cat="${c}" role="tab" aria-selected="${state.selectedCat === c}">${c}</button>
    `).join('');

    dom.chips.querySelectorAll('.chip').forEach(el => {
        el.addEventListener('click', () => selectCategory(el.dataset.cat));
    });

    // Desktop chips
    if (dom.desktopCats) {
        dom.desktopCats.innerHTML = cats.map(c => `
            <button class="desktop-chip text-left px-4 py-2.5 rounded-xl text-sm font-medium transition-all duration-200 border border-transparent ${state.selectedCat === c ? 'bg-gradient-to-r from-brand-500/20 to-brand-600/10 text-brand-400 border-brand-500/20 shadow-inner' : 'text-gray-400 hover:bg-white/5 hover:text-white'}"
                data-cat="${c}" role="tab" aria-selected="${state.selectedCat === c}">
                <div class="flex items-center gap-3">
                    <i class="fas ${c === 'All' ? 'fa-layer-group' : 'fa-hashtag'} ${state.selectedCat === c ? 'text-brand-500' : 'opacity-50'}"></i>
                    <span>${c}</span>
                </div>
            </button>
        `).join('');

        dom.desktopCats.querySelectorAll('.desktop-chip').forEach(el => {
            el.addEventListener('click', () => selectCategory(el.dataset.cat));
        });
    }

    // Scroll active chip into view
    requestAnimationFrame(() => {
        const active = dom.chips.querySelector('.chip-active');
        if (active) active.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
        
        if (dom.desktopCats) {
            const activeDesktop = dom.desktopCats.querySelector('[aria-selected="true"]');
            if (activeDesktop) activeDesktop.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
    });
}

function selectCategory(cat) {
    if (state.selectedCat === cat) return;
    state.selectedCat = cat;
    localStorage.setItem(CONFIG.STORAGE.CATEGORY, cat);
    state.lastVideoIdx = 0;
    localStorage.setItem(CONFIG.STORAGE.VIDEO, '0');
    renderCategories();
    rebuildSwiper();
}

// ── Slide Rendering ──────────────────────────
function renderSlides() {
    if (state.filtered.length === 0) {
        dom.wrapper.innerHTML = '';
        dom.emptyState.classList.remove('hidden');
        dom.emptyState.classList.add('flex');
        return;
    }
    dom.emptyState.classList.add('hidden');
    dom.emptyState.classList.remove('flex');

    dom.wrapper.innerHTML = state.filtered.map((v, i) => `
        <div class="swiper-slide" data-idx="${i}">
            <div class="slide-touch-overlay"></div>
            <div id="player-${i}" class="yt-player-container"></div>
        </div>
    `).join('');
}

// ── YouTube Player Management ────────────────

/** Calculate player dimensions to cover the viewport (like object-fit: cover) */
function getPlayerSize() {
    const w = dom.app.clientWidth;
    const h = dom.app.clientHeight;
    const ratio = 9 / 16; // Shorts aspect ratio
    let pw, ph;
    if (w / h > ratio) {
        pw = w;
        ph = Math.ceil(w / ratio);
    } else {
        ph = h;
        pw = Math.ceil(h * ratio);
    }
    return { width: Math.max(pw, 100), height: Math.max(ph, 100) };
}

/** Create a YouTube player for the given slide index */
async function createPlayer(idx) {
    const gen = state.generation;
    if (state.players.has(idx)) return state.players.get(idx);

    await onYTReady();
    // Abort if swiper was rebuilt while awaiting
    if (gen !== state.generation) return null;

    const video = state.filtered[idx];
    if (!video) return null;

    const container = document.getElementById(`player-${idx}`);
    if (!container) return null;

    const { width, height } = getPlayerSize();

    try {
        const player = new YT.Player(`player-${idx}`, {
            videoId: video.youtubeId,
            width,
            height,
            playerVars: {
                autoplay: 0,
                mute: 0,
                controls: 0,
                modestbranding: 1,
                rel: 0,
                showinfo: 0,
                playsinline: 1,
                fs: 0,
                iv_load_policy: 3,
                cc_load_policy: 0,
                cc_lang_pref: 'xx', // Force an invalid language to break default captions
                disablekb: 1
            },
            events: {
                onReady: () => {
                    // Forcefully turn off captions (multiple aggressive methods)
                    try { player.unloadModule('captions'); } catch (e) { }
                    try { player.unloadModule('cc'); } catch (e) { }
                    try { player.setOption('captions', 'track', {}); } catch (e) { }
                    try { player.setOption('captions', 'track', { languageCode: '' }); } catch (e) { }
                    
                    // Only play if still the active slide
                    if (gen === state.generation && idx === state.currentIdx) {
                        try { player.playVideo(); } catch (e) { }
                        state.isPlaying.set(idx, true);
                    }
                },
                onStateChange: (e) => {
                    if (e.data === YT.PlayerState.PLAYING) {
                        // Double check captions are off once it starts playing
                        try { player.unloadModule('captions'); } catch (err) { }
                        try { player.setOption('captions', 'track', {}); } catch (err) { }
                        
                        state.isPlaying.set(idx, true);
                        if (idx === state.currentIdx) {
                            dom.bottomInfo.style.opacity = '0';
                            dom.topBar.style.opacity = '0';
                        }
                    } else if (e.data === YT.PlayerState.PAUSED) {
                        state.isPlaying.set(idx, false);
                        if (idx === state.currentIdx) {
                            dom.bottomInfo.style.opacity = '1';
                            dom.topBar.style.opacity = '1';
                        }
                    } else if (e.data === YT.PlayerState.ENDED) {
                        state.isPlaying.set(idx, false);
                        if (idx === state.currentIdx) {
                            dom.bottomInfo.style.opacity = '1';
                            dom.topBar.style.opacity = '1';
                        }
                        // Auto-advance to next video
                        if (state.swiper && idx === state.currentIdx && idx + 1 < state.filtered.length) {
                            setTimeout(() => state.swiper.slideNext(380), 300);
                        }
                    }
                },
                onError: (e) => {
                    if (e.data === 2 || e.data === 100 || e.data === 101 || e.data === 150) {
                        // Video unavailable — show error state in slide
                        const slide = container.closest('.swiper-slide');
                        if (slide && !slide.querySelector('.player-error')) {
                            const err = document.createElement('div');
                            err.className = 'player-error';
                            err.innerHTML = '<i class="fas fa-film"></i><span>Video unavailable</span>';
                            slide.appendChild(err);
                        }
                    }
                }
            }
        });

        state.players.set(idx, player);
        return player;
    } catch (err) {
        console.warn('Player creation failed:', err);
        return null;
    }
}

function playVideo(idx) {
    const p = state.players.get(idx);
    if (p && typeof p.playVideo === 'function') {
        try { p.playVideo(); } catch (e) { }
    }
}

function pauseVideo(idx) {
    const p = state.players.get(idx);
    if (p && typeof p.pauseVideo === 'function') {
        try { p.pauseVideo(); } catch (e) { }
    }
}

function pauseAllExcept(idx) {
    state.players.forEach((p, i) => { if (i !== idx) pauseVideo(i); });
}

function destroyPlayer(idx) {
    const p = state.players.get(idx);
    if (p && typeof p.destroy === 'function') {
        try { p.destroy(); } catch (e) { }
    }
    state.players.delete(idx);
    state.isPlaying.delete(idx);
}

function cleanupDistantPlayers(currentIdx) {
    state.players.forEach((_, idx) => {
        if (Math.abs(idx - currentIdx) > CONFIG.PLAYER_POOL) {
            destroyPlayer(idx);
        }
    });
}

function cleanupAllPlayers() {
    state.players.forEach((_, idx) => destroyPlayer(idx));
}

// ── Swiper Initialization ────────────────────
function initSwiper() {
    // Destroy existing swiper
    if (state.swiper) {
        state.swiper.destroy(true, true);
        state.swiper = null;
    }

    state.generation++;
    renderSlides();
    if (state.filtered.length === 0) return;

    state.swiper = new Swiper('#swiperContainer', {
        direction: 'vertical',
        slidesPerView: 1,
        spaceBetween: 0,
        speed: 380,
        mousewheel: { sensitivity: 1, thresholdDelta: 25 },
        keyboard: { enabled: true, onlyInViewport: true },
        touch: { moveStartThreshold: 8 },
        threshold: 8,
        resistance: true,
        resistanceRatio: 0.6,
        on: {
            init: () => {
                onSlideChange(0);
                revealUI();
            },
            slideChangeTransitionEnd: (sw) => onSlideChange(sw.activeIndex),
            tap: () => togglePlayPause()
        }
    });
}

function onSlideChange(idx) {
    state.currentIdx = idx;
    updateBottomInfo(idx);
    pauseAllExcept(idx);
    createPlayer(idx);

    // Preload next slide's player
    if (idx + 1 < state.filtered.length) {
        setTimeout(() => createPlayer(idx + 1), 600);
    }

    cleanupDistantPlayers(idx);
    trackRecent(idx);
    localStorage.setItem(CONFIG.STORAGE.VIDEO, String(idx));

    // Hide swipe indicator after first swipe
    if (!state.hasSwiped && idx > 0) {
        state.hasSwiped = true;
        dom.swipeInd.style.opacity = '0';
    }
}

function rebuildSwiper() {
    filterVideos();
    cleanupAllPlayers();
    initSwiper();
    // Restore video position
    if (state.lastVideoIdx > 0 && state.lastVideoIdx < state.filtered.length && state.swiper) {
        state.swiper.slideTo(state.lastVideoIdx, 0);
    }
}

// ── UI Updates ───────────────────────────────
function updateBottomInfo(idx) {
    const v = state.filtered[idx];
    if (!v) return;
    dom.videoTitle.textContent = v.title;
    dom.videoCategory.textContent = `#${v.category}`;
    dom.videoCounter.textContent = `${idx + 1} / ${state.filtered.length}`;
}



function revealUI() {
    dom.topBar.style.opacity = '1';
    dom.swiperEl.style.opacity = '1';
    dom.bottomInfo.style.opacity = '1';
    // Show swipe indicator briefly
    setTimeout(() => { dom.swipeInd.style.opacity = '1'; }, 600);
    setTimeout(() => { if (!state.hasSwiped) dom.swipeInd.style.opacity = '0'; }, 5000);
}

// ── Play / Pause ─────────────────────────────
function togglePlayPause() {
    const idx = state.currentIdx;
    const playing = state.isPlaying.get(idx);
    if (playing) {
        pauseVideo(idx);
        flashPlayIcon(false);
    } else {
        playVideo(idx);
        flashPlayIcon(true);
    }
}

function flashPlayIcon(isPlaying) {
    dom.ppIcon.className = isPlaying ? 'fas fa-pause text-2xl text-white/90' : 'fas fa-play text-2xl text-white/90';
    dom.ppOverlay.style.opacity = '1';
    clearTimeout(flashPlayIcon._t);
    flashPlayIcon._t = setTimeout(() => { dom.ppOverlay.style.opacity = '0'; }, 550);
}

// ── Action Handlers ──────────────────────────
function handleShare() {
    const v = state.filtered[state.currentIdx];
    if (!v) return;
    const url = `https://www.youtube.com/shorts/${v.youtubeId}`;
    if (navigator.share) {
        navigator.share({ title: v.title, text: `${v.title} — ${v.description}`, url }).catch(() => { });
    } else {
        copyToClipboard(url);
    }
}


function handleRandomCategory() {
    const pool = state.categories.filter(c => c !== state.selectedCat);
    if (pool.length === 0) { showToast('No other categories', 'info'); return; }
    const pick = pool[Math.floor(Math.random() * pool.length)];
    selectCategory(pick);
    showToast(`Shuffled to ${pick}`, 'info');
}

function handleEmptyReset() {
    state.selectedCat = 'All';
    localStorage.setItem(CONFIG.STORAGE.CATEGORY, 'All');
    renderCategories();
    rebuildSwiper();
}

function pulseElement(el) {
    el.classList.remove('action-pulse');
    void el.offsetWidth; // Force reflow
    el.classList.add('action-pulse');
}


// ── Clipboard ────────────────────────────────
async function copyToClipboard(text) {
    try {
        await navigator.clipboard.writeText(text);
        showToast('Link copied to clipboard', 'success');
    } catch {
        // Fallback for older browsers
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed;opacity:0';
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); showToast('Link copied', 'success'); }
        catch { showToast('Could not copy link', 'error'); }
        document.body.removeChild(ta);
    }
}

// ── Local Storage ────────────────────────────
function loadStorage() {
    try {
        const cat = localStorage.getItem(CONFIG.STORAGE.CATEGORY);
        if (cat && (cat === 'All' || state.categories.includes(cat))) state.selectedCat = cat;
    } catch (e) { }

    try { state.recent = JSON.parse(localStorage.getItem(CONFIG.STORAGE.RECENT) || '[]'); } catch (e) { }

    try { state.lastVideoIdx = parseInt(localStorage.getItem(CONFIG.STORAGE.VIDEO) || '0', 10); } catch (e) { }
}



function trackRecent(idx) {
    const v = state.filtered[idx];
    if (!v) return;
    state.recent = state.recent.filter(id => id !== v.id);
    state.recent.unshift(v.id);
    if (state.recent.length > CONFIG.RECENT_MAX) state.recent.length = CONFIG.RECENT_MAX;
    try { localStorage.setItem(CONFIG.STORAGE.RECENT, JSON.stringify(state.recent)); } catch (e) { }
}

// ── Toast Notifications ──────────────────────
function showToast(msg, type = 'info') {
    const el = document.createElement('div');
    const bg = { success: 'bg-emerald-600/90', error: 'bg-red-600/90', info: 'bg-white/12' }[type] || 'bg-white/12';
    const icon = { success: 'fa-check-circle', error: 'fa-exclamation-circle', info: 'fa-info-circle' }[type] || 'fa-info-circle';
    el.className = `toast-enter ${bg} backdrop-blur-xl text-white text-[13px] px-4 py-2.5 rounded-xl flex items-center gap-2 shadow-2xl pointer-events-auto border border-white/5`;
    el.innerHTML = `<i class="fas ${icon} text-xs opacity-80"></i><span>${msg}</span>`;
    dom.toasts.appendChild(el);
    setTimeout(() => {
        el.classList.replace('toast-enter', 'toast-exit');
        el.addEventListener('animationend', () => el.remove());
    }, CONFIG.TOAST_DURATION);
}

// ── Keyboard Shortcuts ───────────────────────
function onKeydown(e) {
    switch (e.key) {
        case 'ArrowUp':
            e.preventDefault();
            if (state.swiper && state.currentIdx > 0) state.swiper.slidePrev();
            break;
        case 'ArrowDown':
            e.preventDefault();
            if (state.swiper && state.currentIdx < state.filtered.length - 1) state.swiper.slideNext();
            break;
        case ' ':
            e.preventDefault();
            togglePlayPause();
            break;
        case 'r': case 'R': handleRandomCategory(); break;

    }
}

// ── Resize Handling ──────────────────────────
let resizeTimer = null;
function onResize() {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
        const { width, height } = getPlayerSize();
        state.players.forEach((p) => {
            try { p.setSize(width, height); } catch (e) { }
        });
    }, 200);
}

// ── Category Extraction ──────────────────────
function extractCategories(videos) {
    return [...new Set(videos.map(v => v.category))].sort();
}

// ── Initialization ───────────────────────────
async function init() {
    // Load stored preferences first (categories not yet known)
    try { state.recent = JSON.parse(localStorage.getItem(CONFIG.STORAGE.RECENT) || '[]'); } catch (e) { }
    try { state.lastVideoIdx = parseInt(localStorage.getItem(CONFIG.STORAGE.VIDEO) || '0', 10); } catch (e) { }

    // Start YouTube API loading in parallel
    loadYouTubeAPI();

    // Fetch video data
    let videos;
    try {
        videos = await fetchVideos();
    } catch (err) {
        console.error('Failed to load videos:', err);
        dom.skeleton.style.opacity = '0';
        setTimeout(() => {
            dom.skeleton.style.display = 'none';
            dom.emptyState.classList.remove('hidden');
            dom.emptyState.classList.add('flex');
            dom.emptyState.querySelector('h3').textContent = 'Failed to load videos';
            dom.emptyState.querySelector('p').textContent = 'Make sure videos.json is in the same folder. Try using a local server if opening via file://.';
        }, 500);
        return;
    }

    if (!Array.isArray(videos) || videos.length === 0) {
        dom.skeleton.style.opacity = '0';
        setTimeout(() => {
            dom.skeleton.style.display = 'none';
            dom.emptyState.classList.remove('hidden');
            dom.emptyState.classList.add('flex');
        }, 500);
        return;
    }

    state.videos = videos;
    state.categories = extractCategories(videos);

    // Restore category from storage (now we know valid categories)
    const storedCat = localStorage.getItem(CONFIG.STORAGE.CATEGORY);
    if (storedCat && (storedCat === 'All' || state.categories.includes(storedCat))) {
        state.selectedCat = storedCat;
    }

    // Filter and render
    filterVideos();
    renderCategories();

    // Hide skeleton with fade
    dom.skeleton.style.opacity = '0';
    setTimeout(() => { dom.skeleton.style.display = 'none'; }, 500);

    // Initialize swiper
    initSwiper();

    // Restore last video position
    if (state.lastVideoIdx > 0 && state.lastVideoIdx < state.filtered.length && state.swiper) {
        setTimeout(() => { state.swiper.slideTo(state.lastVideoIdx, 0); }, 150);
    }

    // Attach event listeners
    dom.shareBtn.addEventListener('click', (e) => { e.stopPropagation(); handleShare(); });
    dom.randomBtn.addEventListener('click', handleRandomCategory);
    dom.emptyReset.addEventListener('click', handleEmptyReset);
    document.addEventListener('keydown', onKeydown);
    window.addEventListener('resize', onResize);

    // Log keyboard shortcuts hint
    console.log(
        '%c ShortLearn Keyboard Shortcuts:%c\n' +
        '  ↑/↓  Navigate videos\n' +
        '  Space  Play / Pause\n' +
        '  L  Like  |  S  Save\n' +
        '  C  Copy link  |  R  Random category',
        'font-weight:bold;color:#f97316;', 'color:#999;'
    );
}

// Start
init();