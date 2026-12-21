// Reading progress decoration for individual blog posts and projects
document.addEventListener('DOMContentLoaded', function() {
    const progressBar = document.querySelector('.reading-progress');

    // The bar is only rendered on individual reading pages.
    if (!progressBar) {
        return;
    }

    const pattern = progressBar.querySelector('.reading-progress-pattern');
    const gap = progressBar.querySelector('.reading-progress-gap');
    const start = progressBar.querySelector('.reading-progress-start');
    const end = progressBar.querySelector('.reading-progress-end');

    if (!pattern || !gap || !start || !end) {
        console.warn('Reading progress elements not found');
        return;
    }

    function populatePattern() {
        const startWidth = start.getBoundingClientRect().width;
        const endWidth = end.getBoundingClientRect().width;
        const characterWidth = startWidth || 8;
        const repetitions = Math.ceil(window.innerWidth / (characterWidth * 2)) + 1;

        pattern.style.left = startWidth + 'px';
        pattern.style.right = endWidth + 'px';
        pattern.textContent = '◢◤'.repeat(repetitions);
    }

    function updateProgress() {
        const scrollableHeight = document.documentElement.scrollHeight - window.innerHeight;
        const progress = scrollableHeight > 0
            ? Math.min(Math.max(window.scrollY / scrollableHeight, 0), 1)
            : 1;

        if (progress <= 0) {
            progressBar.style.opacity = '0';
            gap.style.left = '0px';
            gap.style.width = '100%';
            return;
        }

        const startWidth = start.getBoundingClientRect().width;
        const endWidth = end.getBoundingClientRect().width;
        const availableWidth = Math.max(
            progressBar.getBoundingClientRect().width - startWidth - endWidth,
            0
        );

        const gapWidth = availableWidth * (1 - progress);
        const gapOffset = startWidth + (availableWidth - gapWidth) / 2;

        progressBar.style.opacity = '1';
        gap.style.left = gapOffset + 'px';
        gap.style.width = gapWidth + 'px';
    }

    populatePattern();
    updateProgress();

    if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(function() {
            populatePattern();
            updateProgress();
        });
    }

    window.addEventListener('scroll', updateProgress, { passive: true });
    window.addEventListener('resize', function() {
        populatePattern();
        updateProgress();
    });
});
