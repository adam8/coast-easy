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

export function setupInfoDialogDismissal(dialog) {
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let swipe;
  let exit;
  let pressedOutside = false;

  function outside(event) {
    const { left, right, top, bottom } = dialog.getBoundingClientRect();
    return event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom;
  }

  function finishSwipe(distance = 0, velocity = 0) {
    const { axis } = swipe;
    const direction = Math.sign(distance);
    const speed = Math.max(0, Math.min(3, velocity * direction));
    const dismiss = axis && (Math.abs(distance) >= 44 || (Math.abs(distance) >= 14 && speed >= .55));
    const from = dialog.style.transform;
    swipe = undefined;
    dialog.style.removeProperty('transform');
    if (reducedMotion.matches || !from) {
      if (dismiss) dialog.close();
      return;
    }
    if (!dismiss) {
      dialog.animate([{ transform: from }, { transform: 'none' }], { duration: 160, easing: 'ease-out' });
      return;
    }
    const duration = 130 + speed * 45;
    const coast = Math.max(36, speed * duration / 2);
    const end = distance + direction * coast;
    const animation = dialog.animate([
      { transform: from, opacity: 1 },
      { transform: `translate${axis}(${end}px)`, opacity: 0 },
    ], { duration, easing: 'cubic-bezier(.25, .5, .5, 1)', fill: 'forwards' });
    exit = animation;
    animation.finished.then(() => {
      if (exit === animation) dialog.close();
    }, () => {});
  }

  dialog.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0 || exit) return;
    pressedOutside = event.target === dialog && outside(event);
    if (!pressedOutside && event.pointerType !== 'mouse') {
      swipe = { id: event.pointerId, x: event.clientX, y: event.clientY, samples: [{ distance: 0, time: event.timeStamp }] };
    }
  });
  dialog.addEventListener('pointermove', (event) => {
    if (swipe?.id !== event.pointerId) return;
    const dx = event.clientX - swipe.x;
    const dy = event.clientY - swipe.y;
    if (!swipe.axis) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 8) return;
      swipe.axis = Math.abs(dx) >= Math.abs(dy) ? 'X' : 'Y';
      dialog.getAnimations().forEach((animation) => animation.cancel());
      dialog.setPointerCapture(event.pointerId);
    }
    const distance = swipe.axis === 'X' ? dx : dy;
    swipe.samples = swipe.samples.filter(({ time }) => event.timeStamp - time <= 90);
    swipe.samples.push({ distance, time: event.timeStamp });
    if (!reducedMotion.matches) dialog.style.transform = `translate${swipe.axis}(${distance}px)`;
  });
  dialog.addEventListener('pointerup', (event) => {
    if (swipe?.id !== event.pointerId) return;
    const distance = swipe.axis === 'X' ? event.clientX - swipe.x : event.clientY - swipe.y;
    const sample = swipe.samples.find(({ time }) => event.timeStamp > time && event.timeStamp - time <= 90);
    const velocity = sample ? (distance - sample.distance) / (event.timeStamp - sample.time) : 0;
    finishSwipe(distance, velocity);
  });
  dialog.addEventListener('pointercancel', (event) => {
    if (swipe?.id === event.pointerId) finishSwipe();
  });
  dialog.addEventListener('click', (event) => {
    if (pressedOutside && event.target === dialog && outside(event)) dialog.close();
    pressedOutside = false;
  });
  dialog.addEventListener('close', () => {
    swipe = undefined;
    exit = undefined;
    pressedOutside = false;
    dialog.getAnimations().forEach((animation) => animation.cancel());
    dialog.style.removeProperty('transform');
  });

  const layoutObserver = new ResizeObserver(() => {
    dialog.classList.toggle('is-scrollable', dialog.scrollHeight > dialog.clientHeight + 1);
  });
  layoutObserver.observe(dialog);
  for (const section of dialog.querySelectorAll('.info-copy')) layoutObserver.observe(section);
}
