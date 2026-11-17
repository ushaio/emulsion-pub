// Executed in a CDP isolated world. Shadow DOM isolates styles, not authorization.
((configuration) => {
  const key = '__emulsionMediaHover';
  globalThis[key]?.stop();
  const binding = globalThis[configuration.binding];
  if (typeof binding !== 'function') return;
  const abort = new AbortController();
  const options = { capture: true, signal: abort.signal };
  const en = configuration.language === 'en';
  const host = document.createElement('div');
  host.setAttribute('data-emulsion-capture', '');
  host.lang = en ? 'en' : 'zh';
  // Only actual controls accept pointer events; page layout stays intact.
  host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;width:0!important;height:0!important;margin:0!important;padding:0!important;border:0!important;overflow:visible!important;pointer-events:none!important;z-index:2147483647!important;color-scheme:light dark!important';
  const shadow = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = `
    :host { all: initial; color-scheme: light dark; }
    button { font: 13px system-ui,sans-serif; color: ButtonText; background: ButtonFace; border: 1px solid GrayText; border-radius: 6px; min-height: 30px; padding: 5px 10px; cursor: pointer; pointer-events: auto; }
    button:hover { background: Highlight; color: HighlightText; }
    button:active { filter: brightness(.9); }
    button:focus-visible { outline: 2px solid Highlight; outline-offset: 2px; }
    button:disabled { opacity: .5; cursor: default; }
    #trigger { position: fixed; box-shadow: 0 1px 5px #0004; white-space: nowrap; }
    #destinations { position: fixed; inset: auto; margin: 0; padding: 6px; border: 1px solid GrayText; border-radius: 8px; background: Canvas; color: CanvasText; pointer-events: auto; box-shadow: 0 3px 12px #0003; min-width: 170px; }
    #destinations:popover-open { display: grid; gap: 4px; }
    #destinations button { text-align: start; }
    @media (pointer: coarse) { button { min-height: 44px; } }
  `;
  const trigger = document.createElement('button');
  trigger.id = 'trigger'; trigger.type = 'button';
  trigger.textContent = en ? 'Capture' : '采集';
  trigger.setAttribute('aria-label', en ? 'Capture media to Emulsion' : '采集素材到 Emulsion');
  const panel = document.createElement('div');
  panel.id = 'destinations'; panel.setAttribute('popover', 'auto');
  panel.setAttribute('role', 'group');
  panel.setAttribute('aria-label', en ? 'Capture destination' : '采集保存位置');
  trigger.setAttribute('popovertarget', panel.id);
  // Older runtimes retain the existing native menu; never build a focus trap.
  if (typeof panel.showPopover !== 'function') return;
  host.setAttribute('popover', 'manual');
  let candidate = null, pending = null, sequence = 0, active = true, frame = 0, lastEvent = null;
  const destinationButtons = [];
  const kindOf = node => node?.tagName === 'IMG' ? 'image' : node?.tagName === 'VIDEO' ? 'video' : node?.tagName === 'AUDIO' ? 'audio' : '';
  const sourceOf = node => node?.currentSrc || node?.src || '';
  const visible = node => {
    if (!node?.isConnected || !kindOf(node)) return false;
    const rect = node.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth;
  };
  function hide() {
    if (panel.matches(':popover-open')) panel.hidePopover();
    if (host.matches(':popover-open')) host.hidePopover();
    candidate = null;
  }
  function position() {
    if (!visible(candidate)) { hide(); return; }
    const rect = candidate.getBoundingClientRect();
    const x = Math.max(6, Math.min(innerWidth - trigger.offsetWidth - 6, rect.right - trigger.offsetWidth - 6));
    const y = Math.max(6, Math.min(innerHeight - trigger.offsetHeight - 6, rect.top + 6));
    trigger.style.left = `${x}px`; trigger.style.top = `${y}px`;
    panel.style.left = `${Math.max(6, Math.min(innerWidth - panel.offsetWidth - 6, x))}px`;
    panel.style.top = `${Math.max(6, Math.min(innerHeight - panel.offsetHeight - 6, y + trigger.offsetHeight + 4))}px`;
  }
  function show(node) {
    if (!visible(node) || !sourceOf(node)) { hide(); return; }
    candidate = node;
    if (!host.matches(':popover-open')) host.showPopover();
    position();
  }
  function hit(event) {
    const chain = event.composedPath();
    if (chain.includes(host) || chain.includes(trigger) || chain.includes(panel)) return;
    if (panel.matches(':popover-open') || shadow.activeElement) return;
    let node = chain.find(item => kindOf(item));
    if (!node && event.type === 'focusin' && event.target instanceof Element) {
      const media = event.target.querySelectorAll('img,video,audio');
      if (media.length === 1) node = media[0];
    }
    show(node);
  }
  function onPointer(event) {
    if (!event.isTrusted) return;
    // composedPath() is cleared after dispatch; preserve the actual hit now.
    const chain = event.composedPath();
    lastEvent = { type: event.type, target: event.target, composedPath: () => chain };
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; if (lastEvent) hit(lastEvent); });
  }
  for (const [destination, label] of [
    ['inbox', en ? 'Save to inbox' : '保存到采集箱'],
    ['library-folder', en ? 'Save to library folder…' : '保存到资源库目录…'],
    ['folder', en ? 'Save to folder…' : '另存到文件夹…'],
  ]) {
    const button = document.createElement('button');
    button.type = 'button'; button.textContent = label;
    button.disabled = destination !== 'folder' && !configuration.libraryAvailable;
    destinationButtons.push([destination, button]);
    button.addEventListener('click', event => {
      event.preventDefault(); event.stopPropagation();
      if (!event.isTrusted || !active || button.disabled || !visible(candidate)) return;
      const source = sourceOf(candidate); if (!source) return;
      const id = String(++sequence);
      pending = { id, destination, node: candidate, source, at: performance.now() };
      binding(JSON.stringify({ nonce: configuration.nonce, id, destination }));
      hide();
    });
    panel.append(button);
  }
  trigger.addEventListener('click', event => {
    event.stopPropagation();
    if (!event.isTrusted || !visible(candidate)) { event.preventDefault(); return; }
    position();
  });
  panel.addEventListener('toggle', () => { if (panel.matches(':popover-open')) position(); });
  shadow.addEventListener('keydown', event => {
    if (event.key === 'Escape' && event.isTrusted) {
      event.stopPropagation();
      if (panel.matches(':popover-open')) { panel.hidePopover(); trigger.focus(); }
      else hide();
    }
  });
  shadow.addEventListener('pointerdown', event => event.stopPropagation());
  shadow.addEventListener('click', event => event.stopPropagation());
  document.addEventListener('pointermove', onPointer, options);
  document.addEventListener('focusin', event => { if (event.isTrusted) hit(event); }, options);
  document.addEventListener('scroll', position, { ...options, passive: true });
  window.addEventListener('resize', position, { signal: abort.signal });
  const positionTimer = setInterval(() => { if (candidate) position(); }, 250);
  shadow.append(style, trigger, panel); document.documentElement.append(host);
  globalThis[key] = Object.freeze({
    availability(available) {
      for (const [destination, button] of destinationButtons) button.disabled = destination !== 'folder' && !available;
    },
    take(id) {
      const selected = pending; pending = null;
      if (!active || !selected || selected.id !== id || performance.now() - selected.at > 5000 || !visible(selected.node) || sourceOf(selected.node) !== selected.source) return null;
      return { source: selected.source, kind: kindOf(selected.node), frameURL: location.href, destination: selected.destination };
    },
    stop() {
      active = false; pending = null; abort.abort();
      clearInterval(positionTimer);
      if (frame) cancelAnimationFrame(frame);
      hide(); host.remove(); delete globalThis[key];
    },
  });
})(%s)
