export function setupMapSheet(panel, compactLayout, onDismiss, { fullSurface = false } = {}) {
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let drag;
  let animation;

  function reset() {
    drag = undefined;
    animation?.cancel();
    animation = undefined;
    panel.style.removeProperty('transform');
  }

  function dismiss() {
    panel.hidden = true;
    reset();
    onDismiss();
  }

  function close() {
    if (panel.hidden || animation) return;
    if (!compactLayout.matches || reducedMotion.matches) {
      dismiss();
      return;
    }
    const from = getComputedStyle(panel).transform;
    panel.getAnimations().forEach((current) => current.cancel());
    const exit = panel.animate([{ transform: from }, { transform: 'translateY(100%)' }], {
      duration: 180, easing: 'ease-in', fill: 'forwards',
    });
    animation = exit;
    exit.finished.then(() => { if (animation === exit) dismiss(); }, () => {});
  }

  function settle() {
    const from = panel.style.transform;
    reset();
    if (from && !reducedMotion.matches) {
      panel.animate([{ transform: from }, { transform: 'none' }], { duration: 160, easing: 'ease-out' });
    }
  }

  panel.addEventListener('pointerdown', (event) => {
    if (!compactLayout.matches || animation || !event.isPrimary || event.button !== 0) return;
    if (!fullSurface && (!event.target.closest('.sheet-grip, .card-top, .history-controls') ||
        event.target.closest('button, a, input'))) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, active: false,
      samples: [{ y: event.clientY, time: event.timeStamp }] };
  });
  panel.addEventListener('pointermove', (event) => {
    if (drag?.id !== event.pointerId) return;
    const dy = event.clientY - drag.y;
    const dx = Math.abs(event.clientX - drag.x);
    if (!drag.active) {
      if (Math.max(Math.abs(dy), dx) < 8) return;
      if (dy <= dx) { reset(); return; }
      drag.active = true;
      panel.getAnimations().forEach((current) => current.cancel());
      panel.setPointerCapture(event.pointerId);
    }
    panel.style.transform = 'translateY(' + Math.max(0, dy) + 'px)';
    drag.samples = drag.samples.filter(({ time }) => event.timeStamp - time <= 100);
    drag.samples.push({ y: event.clientY, time: event.timeStamp });
  });
  panel.addEventListener('pointerup', (event) => {
    if (drag?.id !== event.pointerId) return;
    const distance = event.clientY - drag.y;
    const recent = drag.samples.find(({ time }) => event.timeStamp > time && event.timeStamp - time <= 100);
    const velocity = recent ? (event.clientY - recent.y) / (event.timeStamp - recent.time) : 0;
    const dismissSwipe = drag.active && (distance >= 44 || (distance >= 14 && velocity >= .55));
    drag = undefined;
    if (dismissSwipe) close();
    else settle();
  });
  panel.addEventListener('pointercancel', (event) => { if (drag?.id === event.pointerId) settle(); });
  panel.addEventListener('lostpointercapture', (event) => {
    if (event.target === panel && drag?.id === event.pointerId) settle();
  });
  panel.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    close();
  });
  compactLayout.addEventListener('change', () => { if (animation) dismiss(); else reset(); });
  return { close, reset };
}
