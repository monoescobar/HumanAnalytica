// main.js for Human Analytica - extracted from index.html

const APP_VERSION = 'V0.026';

// Configuration object for timeouts and settings
const CONFIG = {
    timeouts: {
        ui: 2134,
        clickDelay: 300,
        tapDuration: 200,
        gestureDetection: 500,
        crossfade: 500,
        debugCheck: 5000,
        fullscreenHint: 2000,
        fallbackInit: 1000
    }
};

// Logger object for consistent logging
const LOGGER = {
    debug: (...args) => { if (location.search.includes('debug=1')) console.log('[DEBUG]', ...args); },
    system: (...args) => console.log('[SYSTEM]', ...args),
    user: (...args) => console.log('[USER]', ...args),
    ui: (...args) => console.log('[UI]', ...args),
    video: (...args) => console.log('[VIDEO]', ...args),
    warn: (...args) => console.warn('[WARN]', ...args),
    error: (...args) => console.error('[ERROR]', ...args)
};

// Utility function to detect mobile devices
function isMobile() {
    return window.VIDEO_URLS?.currentPlatform === 'mobile';
}

// Playback is deliberately independent of viewport orientation and media transport.
const VideoManager = {};
const UIStateManager = {};
const FADE_SECONDS = CONFIG.timeouts.crossfade / 1000;
const PRELOAD_DEADLINE = 20000;
const VIDEO_RETRY_LIMIT = 2;
const videoFailures = new Map();
let preloadCleanup = null;
let retryTimer = null;
let currentFade = null;
let clockId = null;

// A companion score can be mapped by filename in VIDEO_SCORE_URLS. It is decoded
// separately so Web Audio can mix it on iOS even when video hosts lack CORS.
// Existing embedded-audio videos remain playable without companions.
const AudioMixer = {
    context: null,
    tracks: new WeakMap(),
    sources: new WeakMap(),
    nativeVolume: !/iPhone|iPad|iPod/.test(navigator.userAgent) &&
        !(navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1),
    ensureContext() {
        if (this.context) return this.context;
        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        if (!AudioContextClass) return null;
        try { this.context = new AudioContextClass(); } catch (_) {}
        return this.context;
    },
    unlock() {
        if (!window.VIDEO_SCORE_URLS || !Object.keys(window.VIDEO_SCORE_URLS).length) return;
        const context = this.ensureContext();
        if (!context) return;
        context.resume().then(() => {
            if (STATE.soundEnabled && STATE.activeVideo) {
                this.start(STATE.activeVideo);
                if (currentFade) this.start(currentFade.next);
                this.mix(currentFade ? Math.min(1, (performance.now() - currentFade.start) / CONFIG.timeouts.crossfade) : 1);
            }
        }).catch(() => {});
    },
    async prepare(video, url, signal) {
        this.stop(video);
        this.tracks.delete(video);
        const name = url.split('/').pop().split('?')[0];
        const score = window.VIDEO_SCORE_URLS && window.VIDEO_SCORE_URLS[name];
        if (!score || !this.ensureContext()) return;
        try {
            const scoreURL = new URL(score, location.href);
            const response = await fetch(scoreURL, {signal});
            if (!response.ok) throw new Error('Score unavailable');
            const buffer = await this.context.decodeAudioData(await response.arrayBuffer());
            if (!signal.aborted && video.src === url) this.tracks.set(video, buffer);
        } catch (_) { /* Existing audio is preferred over silence if a score cannot load. */ }
    },
    stop(video) {
        const s = this.sources.get(video);
        if (s) {
            try { s.source.stop(); } catch (_) {}
            s.source.disconnect();
            s.gain.disconnect();
            this.sources.delete(video);
        }
    },
    start(video) {
        const c = this.context, b = this.tracks.get(video);
        if (!c || c.state !== 'running' || !b || this.sources.has(video)) return;
        const source = c.createBufferSource(), gain = c.createGain();
        source.buffer = b; source.loop = true; gain.gain.value = 0;
        source.connect(gain); gain.connect(c.destination);
        source.start(0, (video.currentTime % b.duration + b.duration) % b.duration);
        this.sources.set(video, {source, gain});
    },
    apply(video, level, active) {
        const separate = this.sources.get(video);
        if (separate) {
            video.muted = true;
            separate.gain.gain.value = STATE.soundEnabled ? level : 0;
        } else if (this.nativeVolume) {
            video.volume = STATE.soundEnabled ? Math.max(0, Math.min(1, level)) : 0;
            video.muted = !STATE.soundEnabled;
        } else {
            // Mobile Safari cannot reliably set embedded-video volume. Never play
            // two full-volume tracks: hand off the embedded track at midpoint.
            video.muted = !STATE.soundEnabled || !active;
        }
    },
    mix(progress) {
        if (currentFade) {
            const a = Math.cos(progress * Math.PI / 2), b = Math.sin(progress * Math.PI / 2);
            this.apply(currentFade.previous, a, progress < .5);
            this.apply(currentFade.next, b, progress >= .5);
        } else if (STATE.activeVideo) {
            this.apply(STATE.activeVideo, 1, true);
            if (STATE.inactiveVideo) {
                STATE.inactiveVideo.muted = true;
                this.stop(STATE.inactiveVideo);
            }
        }
    }
};

VideoManager.getSequentialIndex = function (fromIndex) {
    const length = STATE.videoList.length;
    if (!length) return null;
    for (let offset = 1; offset <= length; offset++) {
        const index = (fromIndex + offset + length) % length;
        if (!STATE.failedVideoIndexes.has(index) && index !== STATE.currentVideoIndex) return index;
    }
    return null;
};
VideoManager.showSequenceUnavailable = function () {
    if (STATE.currentVideoIndex >= 0) return; // Existing picture continues, never blank out.
    ELEMENTS.loading.querySelector('.text').textContent = 'Unable to load video. Reload to retry.';
    ELEMENTS.loading.classList.add('show');
    ELEMENTS.loading.setAttribute('aria-hidden', 'false');
};
VideoManager.startFlow = function () {
    const indexes = STATE.videoList.map((_, i) => i).filter(i => !STATE.failedVideoIndexes.has(i));
    if (!indexes.length) return VideoManager.showSequenceUnavailable();
    const latest = (window.VIDEO_URLS?.startVideo || 0) - 1;
    const initial = window.VIDEO_URLS?.strategy === 'lastFirst' && indexes.includes(latest)
        ? latest : indexes[Math.floor(Math.random() * indexes.length)];
    VideoManager.preloadFlowVideo(initial, true);
};
VideoManager.preloadFlowVideo = function (index, isInitial = false) {
    clearTimeout(retryTimer);
    if (preloadCleanup) preloadCleanup();
    if (index === null || !STATE.videoList[index]) return VideoManager.showSequenceUnavailable();

    const target = STATE.inactiveVideo;
    const url = STATE.videoList[index];
    const id = ++STATE.preloadRequestId;
    const controller = new AbortController();
    STATE.nextVideoIndex = index;
    STATE.nextVideoReady = false;
    AudioMixer.stop(target);
    target.pause();
    target.style.transition = 'none';
    target.style.opacity = '0';
    target.muted = true;
    target.loop = true; // Never freeze if its successor is late.
    target.preload = 'auto';
    let timer;
    const cleanup = () => {
        clearTimeout(timer);
        target.removeEventListener('canplay', ready);
        target.removeEventListener('error', failed);
        controller.abort();
        if (preloadCleanup === cleanup) preloadCleanup = null;
    };
    const failed = () => {
        if (id !== STATE.preloadRequestId) return;
        cleanup();
        STATE.nextVideoReady = false;
        const tries = (videoFailures.get(index) || 0) + 1;
        videoFailures.set(index, tries);
        if (tries >= VIDEO_RETRY_LIMIT) STATE.failedVideoIndexes.add(index);
        target.removeAttribute('src');
        target.load();
        const candidate = tries < VIDEO_RETRY_LIMIT ? index : VideoManager.getSequentialIndex(index);
        retryTimer = setTimeout(() => VideoManager.preloadFlowVideo(candidate, isInitial), tries * 500);
    };
    const ready = async () => {
        if (id !== STATE.preloadRequestId) return;
        clearTimeout(timer);
        target.removeEventListener('canplay', ready);
        target.removeEventListener('error', failed);
        target.pause();
        target.currentTime = 0;
        // A missing/slow companion may not block the picture. Only mapped audio is requested.
        const audioDeadline = setTimeout(() => controller.abort(), 2500);
        await AudioMixer.prepare(target, target.src, controller.signal);
        clearTimeout(audioDeadline);
        if (id !== STATE.preloadRequestId) return;
        STATE.nextVideoReady = true;
        videoFailures.delete(index);
        if (isInitial) VideoManager.crossfadeToPreparedVideo(true);
    };
    preloadCleanup = cleanup;
    target.addEventListener('canplay', ready, {once:true});
    target.addEventListener('error', failed, {once:true});
    timer = setTimeout(failed, PRELOAD_DEADLINE);
    target.src = url;
    target.load();
};
VideoManager.crossfadeToPreparedVideo = async function (isInitial = false) {
    if (STATE.isTransitioning || !STATE.nextVideoReady || (!isInitial && STATE.mode !== 'flow')) return;
    const previous = STATE.activeVideo, next = STATE.inactiveVideo, index = STATE.nextVideoIndex;
    STATE.isTransitioning = true;
    next.muted = true;
    next.loop = true;
    next.currentTime = 0;
    next.style.zIndex = '2';
    previous.style.zIndex = '1';
    previous.style.opacity = isInitial ? '0' : '1';
    next.style.transition = 'none';
    next.style.opacity = '0';
    try {
        await next.play();
        if (!isInitial && (STATE.mode === 'hold' || document.hidden)) {
            next.pause(); next.currentTime = 0; STATE.isTransitioning = false; return;
        }
        // The now-playing video has a decoded frame; don't fade to a blank player.
        if (!isInitial && previous.paused) await previous.play().catch(() => {});
        if (STATE.soundEnabled) AudioMixer.start(next);
        currentFade = {previous, next, start: performance.now(), index, initial:isInitial};
        AudioMixer.mix(0);
        if (isInitial) {
            next.style.opacity = '1';
            finishFade();
        } else {
            // Commit the hidden state before starting the incoming opacity transition.
            next.getBoundingClientRect();
            next.style.transition = 'opacity 500ms linear';
            next.style.opacity = '1';
        }
    } catch (e) {
        LOGGER.warn('Playback not ready', e);
        STATE.isTransitioning = false; STATE.nextVideoReady = false;
        next.pause();
        AudioMixer.stop(next);
        // Failed autoplay must not condemn working media immediately.
        const tries = (videoFailures.get(index) || 0) + 1;
        videoFailures.set(index, tries);
        if (tries >= VIDEO_RETRY_LIMIT) STATE.failedVideoIndexes.add(index);
        retryTimer = setTimeout(() => VideoManager.preloadFlowVideo(
            tries < VIDEO_RETRY_LIMIT ? index : VideoManager.getSequentialIndex(index), isInitial), 800);
    }
};
function finishFade() {
    const f = currentFade;
    if (!f) return;
    f.previous.muted = true;
    f.previous.pause();
    AudioMixer.stop(f.previous);
    f.previous.style.transition = 'none';
    f.previous.style.opacity = '0';
    f.previous.style.zIndex = '1';
    f.next.style.opacity = '1';
    STATE.activeVideo = f.next;
    STATE.inactiveVideo = f.previous;
    STATE.currentVideoIndex = f.index;
    STATE.nextVideoIndex = null;
    STATE.nextVideoReady = false;
    STATE.currentCycleComplete = false;
    STATE.videoLoadCount++;
    STATE.isTransitioning = false;
    currentFade = null;
    AudioMixer.mix(1);
    ELEMENTS.loading.classList.remove('show');
    ELEMENTS.loading.setAttribute('aria-hidden','true');
    if (STATE.videoLoadCount === 1) updateNotificationText();
    if (STATE.infoVisible) updateDeviceInfoContent();
    VideoManager.preloadFlowVideo(VideoManager.getSequentialIndex(STATE.currentVideoIndex));
}
function renderClock() {
    clockId = null;
    if (document.hidden) return;
    if (currentFade) {
        const progress = Math.max(0, Math.min(1, (performance.now() - currentFade.start) / CONFIG.timeouts.crossfade));
        AudioMixer.mix(progress);
        if (currentFade.next.paused && !currentFade.recoveryAttempted) {
            // Some mobile browsers pause a formerly muted video when unmuted.
            // Recover picture playback once rather than fading to a frozen frame.
            const next = currentFade.next;
            currentFade.recoveryAttempted = true;
            STATE.soundEnabled = false;
            next.muted = true;
            AudioMixer.mix(progress);
            next.play().catch(() => {});
            showSoundNotification();
        }
        if (progress >= 1) finishFade();
    } else {
        const v = STATE.activeVideo;
        if (STATE.mode === 'flow' && STATE.nextVideoReady && !STATE.isTransitioning &&
            v && !v.paused && Number.isFinite(v.duration) && v.duration - v.currentTime <= FADE_SECONDS + .04) {
            VideoManager.crossfadeToPreparedVideo();
        }
    }
    clockId = requestAnimationFrame(renderClock);
}
VideoManager.handleFlowEnded = function (event) {
    // Most cycles use native looping. Keep this as a recovery for browser end events.
    if (event.target !== STATE.activeVideo) return;
    if (!STATE.isTransitioning && STATE.mode === 'flow' && STATE.nextVideoReady) {
        VideoManager.crossfadeToPreparedVideo();
    } else {
        STATE.activeVideo.currentTime = 0;
        STATE.activeVideo.play().catch(() => {});
    }
};
VideoManager.toggleFlowHold = function () {
    if (STATE.currentVideoIndex < 0) return;
    STATE.mode = STATE.mode === 'flow' ? 'hold' : 'flow';
    STATE.currentCycleComplete = false;
    STATE.activeVideo.loop = true;
    showModeNotification();
};
VideoManager.toggleMute = function () {
    if (STATE.currentVideoIndex < 0) return;
    STATE.soundEnabled = !STATE.soundEnabled;
    AudioMixer.unlock();
    if (STATE.soundEnabled) {
        AudioMixer.start(STATE.activeVideo);
        if (currentFade) AudioMixer.start(currentFade.next);
    }
    AudioMixer.mix(currentFade ? Math.min(1, (performance.now() - currentFade.start) / CONFIG.timeouts.crossfade) : 1);
    const target = currentFade?.next || STATE.activeVideo;
    if (target.paused) target.play().catch(() => {
        STATE.soundEnabled = false;
        AudioMixer.mix(1);
        showSoundNotification();
    });
    showSoundNotification();
};
VideoManager.transitionToNext = function () {
    if (STATE.mode === 'flow' && STATE.nextVideoReady) VideoManager.crossfadeToPreparedVideo();
};
VideoManager.loadNextVideo = VideoManager.transitionToNext;

function updateNotificationText() {
    const text = ELEMENTS.soundNotification.querySelector('.text');
    text.innerHTML = isMobile()
        ? 'One Tap<br>Sound On / Off<br><br>Two Taps<br>Flow / Hold'
        : 'One Click<br>Sound On / Off<br><br>Two Clicks<br>Flow / Hold<br><br>Three Clicks<br>Full Screen';
    if (STATE.infoVisible) updateDeviceInfoContent();
    ELEMENTS.soundStatus.textContent = `Sound: ${STATE.soundEnabled ? 'On' : 'Off'}`;
}

UIStateManager.toggleFullscreen = function () {
    // Clear any active notification timeout and hide notifications
    clearTimeout(TIMEOUTS.notification);
    ELEMENTS.soundNotification.classList.remove('show');
    ELEMENTS.loading.classList.remove('show');
    ELEMENTS.nextButton.classList.remove('show');
    ELEMENTS.humanAnalyticaButton.classList.remove('show');

    if (document.fullscreenElement) {
        document.exitFullscreen().catch(err => {
            LOGGER.debug('Error exiting fullscreen:', err);
        });
    } else {
        document.documentElement.requestFullscreen().catch(err => {
            LOGGER.debug('Error entering fullscreen:', err);
        });
    }
};

// DOM Element References
const ELEMENTS = {
    video: document.getElementById('video'),
    video2: document.getElementById('video2'),
    deviceInfo: document.getElementById('device-info'),
    loading: document.getElementById('loading'),
    soundNotification: document.getElementById('sound-notification'),
    nextButton: document.getElementById('next-button'),
    humanAnalyticaButton: document.getElementById('human-analytica-button'),
    infoArea: document.getElementById('info-area'),
    deviceType: document.getElementById('device-type'),
    videoCount: document.getElementById('video-count'),
    soundStatus: document.getElementById('sound-status'),
    lastModified: document.getElementById('last-modified'),
    currentVideo: document.getElementById('current-video'),
    videoContainer: document.getElementById('video-container'),
    // New elements for device info area
    deviceCount: document.getElementById('device-count'),
    storageKey: document.getElementById('storage-key'),
    appVersion: document.getElementById('app-version')
};

// Application State
const STATE = {
    currentVideoIndex: -1, // Start at -1 so first video becomes index 0
    videoList: [],
    isPlaying: false,
    activeVideo: null, // Will be set after DOMContentLoaded
    inactiveVideo: null, // Will be set after DOMContentLoaded
    infoVisible: false,
    infoAreaVisible: false,
    isTransitioning: false,
    soundEnabled: false,
    hasShownLoadingOnce: false,
    hasShownInitialInstructions: false,
    eventHandlersSetup: false, // Track if event handlers have been set up
    videoLoadCount: 0, // Track how many videos have been loaded (for first video detection)
    failedVideoIndexes: new Set(),
    mode: 'flow',
    nextVideoIndex: null,
    nextVideoReady: false,
    currentCycleComplete: false,
    preloadRequestId: 0
};


// Timeout References
const TIMEOUTS = {
    notification: null,
    deviceInfo: null
};

function updateStatus(message) {
    LOGGER.system(message);
}

function getTextWidth(text, font) {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    context.font = font;
    const metrics = context.measureText(text);
    return metrics.width;
}

function setBottomButtonWidthsToWord(word) {
    const haBtn = ELEMENTS.humanAnalyticaButton;
    const infoBtn = ELEMENTS.nextButton;
    if (!haBtn || !infoBtn) return;
    const style = window.getComputedStyle(haBtn);
    const font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const textWidth = getTextWidth(word, font);
    const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
    const totalWidth = Math.ceil(textWidth + padding);
    haBtn.style.width = totalWidth + 'px';
    infoBtn.style.width = totalWidth + 'px';
    haBtn.style.minWidth = totalWidth + 'px';
    infoBtn.style.minWidth = totalWidth + 'px';
    haBtn.style.maxWidth = totalWidth + 'px';
    infoBtn.style.maxWidth = totalWidth + 'px';
}

// Generic button event handler to reduce code duplication
function addButtonEventListeners(element, clickHandler, condition = null) {
    // Click handler for desktop
    element.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!condition || condition()) {
            clickHandler();
        }
    });

    // Touch handlers for mobile - prevent default to avoid double-firing
    element.addEventListener('touchstart', (e) => {
        e.preventDefault();
        e.stopPropagation();
    });

    element.addEventListener('touchend', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!condition || condition()) {
            clickHandler();
        }
    });
}

// Centralized event handler setup

// --- Modular Event Handler Setup ---
function setupEventHandlers() {
    // Prevent duplicate event handler setup
    if (STATE.eventHandlersSetup) {
        LOGGER.debug('Event handlers already set up, skipping');
        return;
    }

    LOGGER.debug('Setting up event handlers');
    setupVideoContainerHandlers();
    setupTouchHandlers();
    setupKeyboardHandlers();
    setupWindowHandlers();
    setupButtonHandlers();

    STATE.eventHandlersSetup = true;
    LOGGER.debug('Event handlers setup complete');
}

function setupWindowHandlers() {
    ELEMENTS.video.addEventListener('ended', VideoManager.handleFlowEnded);
    ELEMENTS.video2.addEventListener('ended', VideoManager.handleFlowEnded);
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            if (clockId !== null) cancelAnimationFrame(clockId);
            clockId = null;
            if (currentFade) finishFade();
            if (STATE.activeVideo) {
                STATE.activeVideo.pause();
                AudioMixer.stop(STATE.activeVideo);
            }
        } else {
            if (STATE.activeVideo && STATE.currentVideoIndex >= 0) {
                STATE.activeVideo.play().then(() => {
                    if (STATE.soundEnabled) AudioMixer.start(STATE.activeVideo);
                    AudioMixer.mix(1);
                }).catch(() => {});
            }
            if (clockId === null) clockId = requestAnimationFrame(renderClock);
        }
    });
    document.addEventListener('fullscreenchange', () => {
        if (document.fullscreenElement) {
            clearTimeout(TIMEOUTS.notification);
            ELEMENTS.soundNotification.classList.remove('show');
            ELEMENTS.soundNotification.setAttribute('aria-hidden', 'true');
            ELEMENTS.loading.classList.remove('show');
            ELEMENTS.loading.setAttribute('aria-hidden', 'true');
            ELEMENTS.nextButton.classList.remove('show');
            ELEMENTS.humanAnalyticaButton.classList.remove('show');
        }
    });
}

function setupButtonHandlers() {
    // Set up click handlers for next button and human analytica button
    if (ELEMENTS.nextButton) {
        addButtonEventListeners(ELEMENTS.nextButton, () => {
            LOGGER.user('Info button clicked');
            toggleInfoArea();
        });
    }

    if (ELEMENTS.humanAnalyticaButton) {
        addButtonEventListeners(ELEMENTS.humanAnalyticaButton, () => {
            LOGGER.user('Human Analytica button clicked');
            openHumanAnalytica();
        });
    }

    // Set up click handler for info area to close when clicked
    if (ELEMENTS.infoArea) {
        ELEMENTS.infoArea.addEventListener('click', (e) => {
            if (STATE.infoAreaVisible) {
                LOGGER.user('Info area clicked - closing');
                toggleInfoArea();
                e.preventDefault();
                e.stopPropagation();
            }
        });
    }
}

function setupVideoContainerHandlers() {
    const videoContainer = ELEMENTS.videoContainer;
    let clickCount = 0;
    let clickTimer = null;
    videoContainer.addEventListener('click', (e) => {
        // On mobile devices, skip click events to prevent duplicate with touch events
        if (isMobile()) {
            e.preventDefault();
            return;
        }

        if (e.target.closest('#next-button') || e.target.closest('#human-analytica-button')) return;

        AudioMixer.unlock();
        clickCount++;
        clearTimeout(clickTimer);

        if (clickCount === 3) {
            LOGGER.user('Triple click detected - toggle fullscreen');
            // Immediately hide any notifications that might have appeared
            ELEMENTS.soundNotification.classList.remove('show');
            ELEMENTS.loading.classList.remove('show');
            ELEMENTS.loading.setAttribute('aria-hidden', 'true');
            UIStateManager.toggleFullscreen();
            clickCount = 0;
        } else {
            clickTimer = setTimeout(() => {
                if (clickCount === 1) {
                    LOGGER.user('Single click detected - toggle mute');
                    VideoManager.toggleMute();
                } else if (clickCount === 2) {
                    LOGGER.user('Double click detected - toggle Flow/Hold');
                    VideoManager.toggleFlowHold();
                }
                clickCount = 0;
            }, CONFIG.timeouts.clickDelay);
        }
    });
    videoContainer.addEventListener('contextmenu', (e) => e.preventDefault());
}

function setupTouchHandlers() {
    const videoContainer = ELEMENTS.videoContainer;
    let tapCount = 0;
    let tapTimer = null;
    let touchStartTime = 0;
    let gestureStartTime = 0;
    let maxFingers = 0;
    let gestureTimer = null;
    let gestureInProgress = false;
    let multiFingerGesture = false; // Track if this was a multi-finger gesture

    videoContainer.addEventListener('touchstart', (e) => {
        if (e.target.closest('#next-button') || e.target.closest('#human-analytica-button')) return;
        e.preventDefault();
        const fingers = e.touches.length;

        // Reset multi-finger flag at start of new gesture
        if (!gestureInProgress) {
            multiFingerGesture = false;
            gestureInProgress = true;
            gestureStartTime = Date.now();
            maxFingers = fingers;
            clearTimeout(gestureTimer);
            gestureTimer = setTimeout(() => {
                if (maxFingers >= 3) {
                    LOGGER.user('3+ finger gesture detected');
                    multiFingerGesture = true; // Mark as multi-finger gesture
                    toggleDeviceInfo();
                }
                gestureInProgress = false;
                maxFingers = 0;
            }, CONFIG.timeouts.gestureDetection);
        }
        if (fingers > maxFingers) {
            maxFingers = fingers;
            if (fingers >= 3) {
                multiFingerGesture = true; // Mark as multi-finger as soon as 3+ fingers detected
            }
        }
        touchStartTime = Date.now();
    });
    videoContainer.addEventListener('touchmove', (e) => {
        e.preventDefault();
        const fingers = e.touches.length;
        if (fingers > maxFingers) {
            maxFingers = fingers;
            if (fingers >= 3) {
                multiFingerGesture = true; // Mark as multi-finger during move
            }
        }
    });
    videoContainer.addEventListener('touchend', (e) => {
        if (e.target.closest('#next-button') || e.target.closest('#human-analytica-button')) return;
        e.preventDefault();

        // Skip tap detection if this was a multi-finger gesture
        if (multiFingerGesture) {
            LOGGER.debug('Skipping tap detection - multi-finger gesture detected');
            return;
        }

        AudioMixer.unlock();
        const currentTime = Date.now();
        const tapDuration = currentTime - touchStartTime;
        if (tapDuration < CONFIG.timeouts.tapDuration && e.changedTouches.length === 1) {
            tapCount++;
            if (tapCount === 1) {
                tapTimer = setTimeout(() => {
                    LOGGER.user('Single tap detected - toggle mute');
                    VideoManager.toggleMute();
                    tapCount = 0;
                }, CONFIG.timeouts.clickDelay);
            } else if (tapCount === 2) {
                clearTimeout(tapTimer);
                LOGGER.user('Double tap detected - toggle Flow/Hold');
                VideoManager.toggleFlowHold();
                tapCount = 0;
            }
        }
    });
}

function setupKeyboardHandlers() {
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && STATE.infoAreaVisible) {
            e.preventDefault();
            toggleInfoArea();
            return;
        }

        if (e.target.closest('button, a, input, textarea, select')) return;

        if (e.key === ' ') {
            e.preventDefault();
            LOGGER.user('Space key pressed - toggle mute');
            VideoManager.toggleMute();
        } else if (e.key === 'f' || e.key === 'F') {
            e.preventDefault();
            LOGGER.user('F key pressed - toggle Flow/Hold');
            VideoManager.toggleFlowHold();
        } else if (e.key === 'i' || e.key === 'I') {
            e.preventDefault();
            LOGGER.user('I key pressed - toggle device info');
            toggleDeviceInfoWithKeyboard();
        }
    });
}

function openHumanAnalytica() {
    window.open('https://escobarte.com', '_blank', 'noopener,noreferrer');
    LOGGER.user('Opening escobarte.com website in a new tab');
}

function toggleInfoArea() {
    LOGGER.user('Info area toggle requested, current state:', STATE.infoAreaVisible);
    if (STATE.infoAreaVisible) {
        ELEMENTS.infoArea.classList.remove('show');
        ELEMENTS.infoArea.setAttribute('aria-hidden', 'true');
        ELEMENTS.nextButton.setAttribute('aria-expanded', 'false');
        STATE.infoAreaVisible = false;
        LOGGER.ui('Info area hidden');

        // Restore bottom buttons if device info is visible
        if (STATE.infoVisible) {
            ELEMENTS.nextButton.classList.add('show');
            ELEMENTS.humanAnalyticaButton.classList.add('show');
            LOGGER.debug('Bottom buttons restored (device info is visible)');
        } else {
            LOGGER.debug('Bottom buttons remain hidden until next user interaction');
        }

        // Show fullscreen hint after a delay to avoid flash during closing transition
        setTimeout(() => {
            const fullscreenHint = document.getElementById('fullscreen-hint');
            if (fullscreenHint && !STATE.infoAreaVisible) {
                fullscreenHint.style.display = '';
            }
        }, 300); // Wait for CSS transition to complete
    } else {
        ELEMENTS.infoArea.classList.add('show');
        ELEMENTS.infoArea.setAttribute('aria-hidden', 'false');
        ELEMENTS.nextButton.setAttribute('aria-expanded', 'true');
        STATE.infoAreaVisible = true;

        // Only hide bottom buttons if device info is NOT visible
        if (!STATE.infoVisible) {
            ELEMENTS.nextButton.classList.remove('show');
            ELEMENTS.humanAnalyticaButton.classList.remove('show');
            LOGGER.ui('Info area shown, bottom buttons hidden');
        } else {
            LOGGER.ui('Info area shown, bottom buttons kept visible (device info is on)');
        }

        // Hide fullscreen hint immediately when info area is opening
        const fullscreenHint = document.getElementById('fullscreen-hint');
        if (fullscreenHint) {
            fullscreenHint.style.display = 'none';
        }
    }
}

function showInitialNotification() {
    const text = ELEMENTS.soundNotification.querySelector('.text');
    const mobile = isMobile();

    // Set initial instruction text
    if (mobile) {
        document.getElementById('info-close-hint').textContent = 'Tap anywhere to close';
        text.innerHTML = 'One Tap<br>Sound On / Off<br><br>Two Taps<br>Flow / Hold';
    } else {
        text.innerHTML = 'One Click<br>Sound On / Off<br><br>Two Clicks<br>Flow / Hold<br><br>Three Clicks<br>Full Screen';
    }

    // Show the notification and buttons
    ELEMENTS.soundNotification.classList.add('show');
    ELEMENTS.soundNotification.setAttribute('aria-hidden', 'false');
    if (!document.fullscreenElement) {
        ELEMENTS.nextButton.classList.add('show');
        ELEMENTS.humanAnalyticaButton.classList.add('show');
    }
    LOGGER.ui('Showing initial notification and buttons');

    // Auto-hide the center notification and bottom buttons together.
    clearTimeout(TIMEOUTS.notification);
    TIMEOUTS.notification = setTimeout(() => {
        ELEMENTS.soundNotification.classList.remove('show');
        ELEMENTS.soundNotification.setAttribute('aria-hidden', 'true');
        if (!STATE.infoVisible && !STATE.infoAreaVisible) {
            ELEMENTS.nextButton.classList.remove('show');
            ELEMENTS.humanAnalyticaButton.classList.remove('show');
        }
        LOGGER.ui('Auto-hiding initial notification and bottom buttons');
    }, CONFIG.timeouts.ui);
}

function showModeNotification() {
    const text = ELEMENTS.soundNotification.querySelector('.text');
    text.innerHTML = STATE.mode === 'hold'
        ? 'Hold<br><br>This image remains'
        : 'Flow<br><br>The sequence continues';

    clearTimeout(TIMEOUTS.notification);
    ELEMENTS.soundNotification.classList.add('show');
    ELEMENTS.soundNotification.setAttribute('aria-hidden', 'false');
    ELEMENTS.nextButton.classList.add('show');
    ELEMENTS.humanAnalyticaButton.classList.add('show');

    TIMEOUTS.notification = setTimeout(() => {
        ELEMENTS.soundNotification.classList.remove('show');
        ELEMENTS.soundNotification.setAttribute('aria-hidden', 'true');
        if (!STATE.infoVisible && !STATE.infoAreaVisible) {
            ELEMENTS.nextButton.classList.remove('show');
            ELEMENTS.humanAnalyticaButton.classList.remove('show');
        }
    }, CONFIG.timeouts.ui);
}

function showSoundNotification() {
    const text = ELEMENTS.soundNotification.querySelector('.text');
    const mobile = isMobile();
    if (!STATE.soundEnabled) {
        text.textContent = 'Sound Off';
    } else {
        text.textContent = 'Sound On';
    }
    document.getElementById('sound-status').textContent = `Sound: ${STATE.soundEnabled ? 'On' : 'Off'}`;

    // Clear any existing timeout to reset the timer
    clearTimeout(TIMEOUTS.notification);

    // Add a small delay before showing to prevent flash during triple-click
    TIMEOUTS.notification = setTimeout(() => {
        // Show sound notification and bottom buttons
        ELEMENTS.soundNotification.classList.add('show');
        ELEMENTS.soundNotification.setAttribute('aria-hidden', 'false');
        ELEMENTS.nextButton.classList.add('show');
        ELEMENTS.humanAnalyticaButton.classList.add('show');

        // Set hide timeout
        TIMEOUTS.notification = setTimeout(() => {
            ELEMENTS.soundNotification.classList.remove('show');
            ELEMENTS.soundNotification.setAttribute('aria-hidden', 'true');
            // Only hide bottom buttons if device info is not visible
            if (!STATE.infoVisible) {
                ELEMENTS.nextButton.classList.remove('show');
                ELEMENTS.humanAnalyticaButton.classList.remove('show');
            }
        }, CONFIG.timeouts.ui);
    }, 350); // 350ms delay - longer than clickDelay to avoid flash during triple-click
}

function setDeviceInfoVisibility(show) {
    if (show) {
        STATE.infoVisible = true;
        updateDeviceInfoContent();
        ELEMENTS.deviceInfo.classList.add('show');
        ELEMENTS.nextButton.classList.add('show');
        ELEMENTS.humanAnalyticaButton.classList.add('show');
        // Force style recalculation

        LOGGER.ui('Device info and bottom buttons shown (persistent)');
    } else {
        STATE.infoVisible = false;
        ELEMENTS.deviceInfo.classList.remove('show');
        ELEMENTS.nextButton.classList.remove('show');
        ELEMENTS.humanAnalyticaButton.classList.remove('show');
        LOGGER.ui('Device info and bottom buttons hidden');
    }
}

function toggleDeviceInfo() {
    LOGGER.debug('toggleDeviceInfo() CALLED');
    setDeviceInfoVisibility(!STATE.infoVisible);
}

function toggleDeviceInfoWithKeyboard() {
    LOGGER.debug('toggleDeviceInfoWithKeyboard() CALLED');
    setDeviceInfoVisibility(!STATE.infoVisible);
}

function updateDeviceInfoContent() {
    // Update device-specific content in the device info area
    const mobile = isMobile();
    const deviceType = mobile ? 'Mobile' : 'Desktop';
    const platform = mobile ? 'mobile' : 'desktop';
    const videoCount = STATE.videoList.length || 'Loading...';

    // Remove device type display (Row 1 - empty)
    if (ELEMENTS.deviceType) {
        ELEMENTS.deviceType.textContent = '';
    }

    // Row 2: Total video count
    if (ELEMENTS.videoCount) {
        ELEMENTS.videoCount.textContent = videoCount;
    }

    // Row 3: Current video position
    if (ELEMENTS.currentVideo) {
        const currentIndex = STATE.currentVideoIndex >= 0 ? STATE.currentVideoIndex + 1 : 1;
        ELEMENTS.currentVideo.textContent = `${currentIndex}/${videoCount}`;
    }

    // Row 4: Sound status
    if (ELEMENTS.soundStatus) {
        ELEMENTS.soundStatus.textContent = `Sound: ${STATE.soundEnabled ? 'On' : 'Off'}`;
    }

    // Row 5: Stored count from localStorage (device saved number)
    if (ELEMENTS.lastModified) {
        const storageKey = mobile ? 'HAMC' : 'HADC';
        let storedCount = null; try { storedCount = localStorage.getItem(storageKey); } catch (_) {}
        ELEMENTS.lastModified.textContent = storedCount ? `Stored: ${storedCount}` : 'Stored: None';
    }

    // NEW ROW 6: Device count from config
    if (ELEMENTS.deviceCount) {
        const configCount = window.VIDEO_URL_CONFIG ? window.VIDEO_URL_CONFIG[platform].count : 'N/A';
        ELEMENTS.deviceCount.textContent = `Count: ${configCount}`;
    }

    // NEW ROW 7: Storage key (HADC/HAMC) - REMOVED
    if (ELEMENTS.storageKey) {
        ELEMENTS.storageKey.textContent = '';
    }

    // NEW ROW 8: App Version
    if (ELEMENTS.appVersion) {
        ELEMENTS.appVersion.textContent = `Version: ${APP_VERSION}`;
    }

    LOGGER.debug(`Device info content updated for ${deviceType} device`);
}


// setupEventHandlers() is now called only in init() to avoid duplicate event listeners
if (!isMobile()) {
    setTimeout(() => {
        const infoArea = document.getElementById('info-area');
        if (infoArea && !document.getElementById('fullscreen-hint')) {
            let hint = document.createElement('div');
            hint.className = 'close-hint';
            hint.id = 'fullscreen-hint';
            hint.textContent = 'Three Clicks for fullscreen';
            infoArea.appendChild(hint);
        }
    }, CONFIG.timeouts.fullscreenHint);
}

function init() {
    if (STATE.initialized) return;
    STATE.initialized = true;
    LOGGER.system('Initializing application...');

    // Set up video references
    STATE.activeVideo = ELEMENTS.video;
    STATE.inactiveVideo = ELEMENTS.video2;

    // Ensure both videos start muted (required for autoplay)
    STATE.activeVideo.muted = true;
    STATE.inactiveVideo.muted = true;
    STATE.activeVideo.loop = true;
    STATE.inactiveVideo.loop = true;
    document.documentElement.dataset.platform = isMobile() ? 'mobile' : 'desktop';
    if (clockId === null) clockId = requestAnimationFrame(renderClock);

    // Set up event handlers
    setupEventHandlers();

    // Device info area is OFF by default
    STATE.infoVisible = false;
    LOGGER.ui('Device info area OFF by default - use 3-finger gesture (mobile) or I key (desktop) to show');

    // Initialize video list based on device type
    if (typeof window.VIDEO_URLS !== 'undefined') {
        const deviceType = isMobile() ? 'mobile' : 'desktop';
        const videoUrls = window.VIDEO_URLS[deviceType];

        if (videoUrls && videoUrls.length > 0) {
            STATE.videoList = videoUrls;
            LOGGER.system(`Loaded ${STATE.videoList.length} ${deviceType} videos`);

            // Start randomly, then continue in numbered order.
            VideoManager.startFlow();

            // Show initial notification after a brief delay
            setTimeout(() => {
                showInitialNotification();
            }, 1000);
        } else {
            LOGGER.warn(`No ${deviceType} video URLs found in window.VIDEO_URLS`);
        }
    } else {
        LOGGER.warn('window.VIDEO_URLS not found, checking for legacy videoUrls');
        if (typeof videoUrls !== 'undefined' && videoUrls.length > 0) {
            STATE.videoList = videoUrls;
            LOGGER.system(`Loaded ${STATE.videoList.length} videos from legacy videoUrls`);
            VideoManager.startFlow();

            // Show initial notification after a brief delay
            setTimeout(() => {
                showInitialNotification();
            }, 1000);
        } else {
            LOGGER.error('No video URLs found');
        }
    }

    LOGGER.system('Application initialized');
}

document.addEventListener('DOMContentLoaded', () => {
    setBottomButtonWidthsToWord('Human Analytica');
    LOGGER.system('DOM Content Loaded, initializing');
    init();
});
window.addEventListener('load', () => {
    LOGGER.system('Window loaded');
    if (STATE.videoList.length === 0) {
        LOGGER.warn('Fallback initialization');
        setTimeout(init, CONFIG.timeouts.fallbackInit);
    }
});
LOGGER.system('Application script loaded successfully');
window.testDeviceInfo = function () {
    LOGGER.debug('GLOBAL TEST: Testing device info display');
    toggleDeviceInfo();
};
window.testThreeFingers = function () {
    LOGGER.debug('SIMULATING 3-FINGER TOUCH');
    LOGGER.debug('Device info element:', ELEMENTS.deviceInfo);
    LOGGER.debug('Current classes:', ELEMENTS.deviceInfo.className);
    toggleDeviceInfo();
};
