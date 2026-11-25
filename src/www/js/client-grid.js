'use strict';

(() => {
  const grid = document.getElementById('clients');
  if (!grid || typeof ResizeObserver !== 'function') return;

  let cards = [];
  let frame = null;
  let lastWidth;

  const layout = () => {
    frame = null;
    const width = grid.getBoundingClientRect().width;
    const styles = getComputedStyle(grid);
    const gap = parseFloat(styles.getPropertyValue('--client-card-gap'));
    const minWidth = parseFloat(styles.getPropertyValue('--client-column-min'));
    const columns = Math.min(cards.length, Math.floor((width + gap) / (minWidth + gap)));
    if (!(columns > 1)) {
      grid.classList.remove('independent-columns');
      return;
    }

    const columnWidth = (width - (columns - 1) * gap) / columns;
    grid.style.setProperty('--client-column-width', `${columnWidth}px`);
    grid.classList.add('independent-columns');
    const heights = cards.map(card => card.getBoundingClientRect().height);
    const offsets = Array(columns).fill(0);
    cards.forEach((card, index) => {
      // Keep column assignment independent of card height and preserve DOM order.
      const column = index % columns;
      card.style.setProperty('--client-card-column', `${column * (columnWidth + gap)}px`);
      card.style.setProperty('--client-card-top', `${offsets[column]}px`);
      offsets[column] += heights[index] + gap;
    });
    grid.style.setProperty('--client-grid-height', `${Math.max(...offsets) - gap}px`);
  };

  const scheduleLayout = () => {
    if (frame === null) frame = requestAnimationFrame(layout);
  };
  const resizeObserver = new ResizeObserver(entries => {
    for (const { target, contentRect } of entries) {
      if (target !== grid || contentRect.width !== lastWidth) scheduleLayout();
      if (target === grid) lastWidth = contentRect.width;
    }
  });
  const observeCards = () => {
    cards.forEach(card => resizeObserver.unobserve(card));
    cards = Array.from(grid.children);
    cards.forEach(card => resizeObserver.observe(card, { box: 'border-box' }));
    scheduleLayout();
  };
  resizeObserver.observe(grid);
  new MutationObserver(observeCards).observe(grid, { childList: true });
  observeCards();
})();
