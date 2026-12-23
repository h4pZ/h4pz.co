// Animated halftone dot-matrix background for the homepage right column.
// Colors follow the site theme defined in /static/css/colors.css.
document.addEventListener('DOMContentLoaded', function() {
    const canvas = document.getElementById('dots-canvas');

    if (!canvas) {
        return;
    }

    const ctx = canvas.getContext('2d');
    const column = canvas.parentElement;
    const rightInfo = document.getElementById('rightinfo');

    if (!ctx || !column) {
        return;
    }

    // Defensive layout guards so the canvas stays pinned behind #rightinfo
    // even if an older/cached stylesheet without .dots-canvas is loaded
    canvas.style.position = 'absolute';
    canvas.style.top = '0';
    canvas.style.left = '0';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.zIndex = '1';
    canvas.style.pointerEvents = 'none';
    canvas.style.display = 'block';

    if (rightInfo) {
        rightInfo.style.position = 'relative';
        rightInfo.style.zIndex = '2';
    }

    const NOISE_SPEED = 0.14;
    const MIN_FRAME_MS = 33;
    const MAX_CANVAS_DIM = 4096;

    // 4-stop color ramps aligned with colors.css for dark and light themes
    const PALETTES = {
        dark: {
            stops: [
                { t: 0.00, c: [42, 42, 61] },
                { t: 0.35, c: [93, 64, 240] },
                { t: 0.72, c: [247, 0, 103] },
                { t: 1.00, c: [255, 175, 195] }
            ],
            alphaMin: 0.38,
            alphaMax: 0.90,
            maskFloor: 0.18
        },
        light: {
            stops: [
                { t: 0.00, c: [204, 202, 224] },
                { t: 0.35, c: [150, 134, 238] },
                { t: 0.72, c: [93, 64, 240] },
                { t: 1.00, c: [214, 0, 79] }
            ],
            alphaMin: 0.36,
            alphaMax: 0.62,
            maskFloor: 0.14
        }
    };

    // Deterministic permutation table doubled to avoid modulo wrapping in noise lookups
    const perm = new Uint8Array(512);
    const basePerm = new Uint8Array(256);

    for (let i = 0; i < 256; i++) {
        basePerm[i] = i;
    }

    let seed = 1337;
    for (let i = 255; i > 0; i--) {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        const j = seed % (i + 1);
        const tmp = basePerm[i];
        basePerm[i] = basePerm[j];
        basePerm[j] = tmp;
    }

    for (let i = 0; i < 512; i++) {
        perm[i] = basePerm[i & 255];
    }

    function fade(t) {
        return t * t * t * (t * (t * 6 - 15) + 10);
    }

    function lerp(a, b, t) {
        return a + (b - a) * t;
    }

    function smoothstep(edge0, edge1, x) {
        const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
        return t * t * (3 - 2 * t);
    }

    function noise2D(x, y) {
        const xi = Math.floor(x) & 255;
        const yi = Math.floor(y) & 255;
        const xf = x - Math.floor(x);
        const yf = y - Math.floor(y);

        const u = fade(xf);
        const v = fade(yf);

        const aa = perm[perm[xi] + yi] / 255;
        const ab = perm[perm[xi] + yi + 1] / 255;
        const ba = perm[perm[xi + 1] + yi] / 255;
        const bb = perm[perm[xi + 1] + yi + 1] / 255;

        const x1 = lerp(aa, ba, u);
        const x2 = lerp(ab, bb, u);

        return lerp(x1, x2, v);
    }

    function fbm(x, y, octaves) {
        let value = 0;
        let amplitude = 0.5;
        let frequency = 1;
        let norm = 0;

        for (let i = 0; i < octaves; i++) {
            value += amplitude * noise2D(x * frequency, y * frequency);
            norm += amplitude;
            frequency *= 2.0;
            amplitude *= 0.5;
        }

        return value / norm;
    }

    function samplePalette(palette, t) {
        const stops = palette.stops;

        for (let i = 0; i < stops.length - 1; i++) {
            const s0 = stops[i];
            const s1 = stops[i + 1];

            if (t >= s0.t && t <= s1.t) {
                const localT = (t - s0.t) / (s1.t - s0.t);
                const r = Math.round(lerp(s0.c[0], s1.c[0], localT));
                const g = Math.round(lerp(s0.c[1], s1.c[1], localT));
                const b = Math.round(lerp(s0.c[2], s1.c[2], localT));
                return r + ',' + g + ',' + b;
            }
        }

        const last = stops[stops.length - 1].c;
        return last[0] + ',' + last[1] + ',' + last[2];
    }

    function getActivePalette() {
        return document.body.getAttribute('data-theme') === 'dark'
            ? PALETTES.dark
            : PALETTES.light;
    }

    let width = 0;
    let height = 0;
    let lastCanvasWidth = 0;
    let lastCanvasHeight = 0;
    let maskCenterX = 0;
    let maskCenterY = 0;
    let maskRx = 1;
    let maskRy = 1;
    let maskEdge0 = 0.55;
    let maskEdge1 = 1.35;
    let hasMask = false;

    let rafId = null;
    let lastDrawTime = 0;
    let startTime = performance.now();
    let lastElapsed = 0;

    const reducedMotionQuery = window.matchMedia
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;

    function isReducedMotion() {
        return reducedMotionQuery ? reducedMotionQuery.matches : false;
    }

    function updateLayout() {
        const rect = column.getBoundingClientRect();
        width = Math.max(1, rect.width);
        height = Math.max(1, rect.height);

        const isCompact = width <= 600;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const bufW = Math.min(MAX_CANVAS_DIM, Math.round(width * dpr));
        const bufH = Math.min(MAX_CANVAS_DIM, Math.round(height * dpr));

        // Skip tiny reallocations (e.g. mobile address-bar jitter) to avoid flickers
        if (Math.abs(bufW - lastCanvasWidth) > 2 || Math.abs(bufH - lastCanvasHeight) > 2) {
            lastCanvasWidth = bufW;
            lastCanvasHeight = bufH;
            canvas.width = bufW;
            canvas.height = bufH;
        }

        ctx.setTransform(bufW / width, 0, 0, bufH / height, 0, 0);

        // Compute elliptical mask over #rightinfo so text and icons stay crisp
        if (rightInfo) {
            const infoRect = rightInfo.getBoundingClientRect();
            const halfW = infoRect.width * 0.5;
            const halfH = infoRect.height * 0.5;

            if (halfW > 0 && halfH > 0) {
                maskCenterX = infoRect.left - rect.left + halfW;
                maskCenterY = infoRect.top - rect.top + halfH;
                maskRx = halfW * (isCompact ? 1.08 : 1.35);
                maskRy = halfH * (isCompact ? 1.10 : 1.35);
                maskEdge0 = isCompact ? 0.45 : 0.55;
                maskEdge1 = isCompact ? 1.05 : 1.35;
                hasMask = true;
            } else {
                hasMask = false;
            }
        }
    }

    function drawFrame(elapsedSeconds) {
        const palette = getActivePalette();
        const isCompact = width <= 600;
        const cellSize = isCompact ? 9 : 13;
        const minRadius = cellSize * (isCompact ? 0.14 : 0.13);
        const maxRadius = cellSize * 0.44;
        const scale = isCompact
            ? Math.max(135, Math.min(width, height) * 0.38)
            : Math.max(220, Math.min(width, height) * 0.42);
        const t = elapsedSeconds * NOISE_SPEED;

        ctx.clearRect(0, 0, width, height);

        const cols = Math.ceil(width / cellSize);
        const rows = Math.ceil(height / cellSize);
        const offsetX = (width - (cols - 1) * cellSize) * 0.5;
        const offsetY = (height - (rows - 1) * cellSize) * 0.5;
        const twoPi = Math.PI * 2;

        for (let row = 0; row < rows; row++) {
            const y = offsetY + row * cellSize;
            const ny = y / scale;

            for (let col = 0; col < cols; col++) {
                const x = offsetX + col * cellSize;
                const nx = x / scale;

                // Domain-warped FBM produces organic fluid clusters
                const wx = fbm(nx + t * 0.7, ny - t * 0.5, 2) - 0.5;
                const wy = fbm(nx + 5.2 - t * 0.6, ny + 1.3 + t * 0.4, 2) - 0.5;
                const v = fbm(nx + wx * 1.8 + t * 0.35, ny + wy * 1.8 - t * 0.25, 3);

                const intensity = smoothstep(0.42, 0.74, v);
                const radius = lerp(minRadius, maxRadius, intensity);
                let alpha = lerp(palette.alphaMin, palette.alphaMax, intensity);

                if (hasMask) {
                    const dx = (x - maskCenterX) / maskRx;
                    const dy = (y - maskCenterY) / maskRy;
                    const dist = Math.sqrt(dx * dx + dy * dy);
                    const maskFactor = lerp(palette.maskFloor, 1.0, smoothstep(maskEdge0, maskEdge1, dist));
                    alpha *= maskFactor;
                }

                if (alpha <= 0.01) {
                    continue;
                }

                const rgb = samplePalette(palette, intensity);
                ctx.fillStyle = 'rgba(' + rgb + ',' + alpha.toFixed(3) + ')';
                ctx.beginPath();
                ctx.arc(x, y, radius, 0, twoPi);
                ctx.fill();
            }
        }
    }

    function stopAnimation() {
        if (rafId !== null) {
            cancelAnimationFrame(rafId);
            rafId = null;
        }
    }

    function tick(now) {
        if (document.hidden || isReducedMotion()) {
            stopAnimation();
            return;
        }

        if (now - lastDrawTime >= MIN_FRAME_MS) {
            lastDrawTime = now;
            lastElapsed = (now - startTime) / 1000;
            drawFrame(lastElapsed);
        }

        rafId = requestAnimationFrame(tick);
    }

    function startAnimation() {
        if (isReducedMotion() || document.hidden) {
            stopAnimation();
            drawFrame(lastElapsed);
            return;
        }

        if (rafId === null) {
            lastDrawTime = 0;
            rafId = requestAnimationFrame(tick);
        }
    }

    function handleResize() {
        updateLayout();
        drawFrame(lastElapsed);
    }

    // Re-render immediately when the theme toggles on <body>
    const themeObserver = new MutationObserver(function() {
        drawFrame(lastElapsed);
    });
    themeObserver.observe(document.body, {
        attributes: true,
        attributeFilter: ['data-theme']
    });

    if (window.ResizeObserver) {
        const resizeObserver = new ResizeObserver(function() {
            handleResize();
        });
        resizeObserver.observe(column);
    } else {
        window.addEventListener('resize', handleResize);
    }

    document.addEventListener('visibilitychange', function() {
        if (document.hidden) {
            stopAnimation();
        } else {
            startAnimation();
        }
    });

    if (reducedMotionQuery && reducedMotionQuery.addEventListener) {
        reducedMotionQuery.addEventListener('change', function() {
            startAnimation();
        });
    }

    updateLayout();
    drawFrame(0);
    startAnimation();
});
