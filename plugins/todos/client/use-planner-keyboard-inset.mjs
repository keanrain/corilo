import { useLayoutEffect } from 'react';

// Some mobile browsers shrink only the visual viewport when their keyboard opens.
export function usePlannerKeyboardInset(root, editing) {
  useLayoutEffect(() => {
    const panel = root.current;
    const viewport = window.visualViewport;
    if (!panel || !viewport || !editing) return;
    function update() {
      const bounds = panel.getBoundingClientRect();
      const bottom = viewport.offsetTop + viewport.height;
      const inset = Math.min(bounds.height, Math.max(0, bounds.bottom - bottom));
      panel.style.setProperty('--planner-keyboard-inset', `${inset}px`);
    }
    const resize = new ResizeObserver(update);
    resize.observe(panel);
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    update();
    return () => {
      resize.disconnect();
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
      panel.style.removeProperty('--planner-keyboard-inset');
    };
  }, [root, editing]);
}
