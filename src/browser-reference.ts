type Bounds = { x: number; y: number; width: number; height: number };
type Frame = HTMLElement & {
  src: string;
  contentDocument?: Document | null;
  getURL?(): string;
  executeJavaScript?(code: string): Promise<{ text: string; bounds: Bounds } | null>;
  capturePage?(bounds: Bounds): Promise<{ toDataURL(): string }>;
};

export function pageAddress(raw: string) {
  try {
    const url = new URL(raw);
    return /^https?:$/.test(url.protocol) ? url.origin + url.pathname : '';
  } catch { return ''; }
}

// Also runs in a guest document. Do not serialize raw HTML, form values or event handlers.
function describe(doc: Document, x: number, y: number) {
  const node = doc.elementFromPoint(x, y);
  const view = doc.defaultView;
  if (!node || !view) return null;
  const style = view.getComputedStyle(node);
  const rect = node.getBoundingClientRect();
  const bounds = { x: Math.max(0, Math.floor(rect.x)), y: Math.max(0, Math.floor(rect.y)),
    width: Math.ceil(Math.min(view.innerWidth, rect.right) - Math.max(0, rect.left)),
    height: Math.ceil(Math.min(view.innerHeight, rect.bottom) - Math.max(0, rect.top)) };
  const tag = node.localName;
  const selector = node.id ? '#' + CSS.escape(node.id) : tag + [...node.classList].slice(0, 4).map(c => '.' + CSS.escape(c)).join('');
  const html = doc.implementation.createHTMLDocument().createElement(tag);
  for (const key of ['id', 'class', 'role']) if (node.hasAttribute(key)) html.setAttribute(key, node.getAttribute(key)!);
  const rules = ['display', 'width', 'height', 'color', 'background-color', 'font-size', 'padding', 'margin', 'border-radius'];
  return { text: html.outerHTML.slice(0, 500) + '\n' + selector + ' { ' + rules.map(k => k + ': ' + style.getPropertyValue(k)).join('; ') + ' }', bounds };
}

export async function pickElement(): Promise<{ text: string; image?: string; restricted?: boolean } | null> {
  const frames = [...document.querySelectorAll<Frame>('[data-sidebar-browser-frame]')].filter(frame => frame.getClientRects().length);
  if (!frames.length) throw new Error('请先打开侧栏浏览器');
  const cover = document.createElement('div');
  cover.style.cssText = 'position:fixed;inset:0;z-index:2147483647;cursor:crosshair';
  document.body.append(cover);
  const click = await new Promise<MouseEvent | null>(resolve => {
    const finish = (event: MouseEvent | null) => {
      document.removeEventListener('keydown', escape, true);
      window.clearTimeout(timer);
      cover.remove();
      resolve(event);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); finish(null); } };
    const timer = window.setTimeout(() => finish(null), 30000);
    document.addEventListener('keydown', escape, true);
    cover.onclick = event => { event.stopPropagation(); finish(event); };
  });
  if (!click) return null;
  const frame = frames.find(f => f === document.elementFromPoint(click.clientX, click.clientY));
  if (!frame?.isConnected) return null;
  const rect = frame.getBoundingClientRect();
  const x = Math.round(click.clientX - rect.left - frame.clientLeft), y = Math.round(click.clientY - rect.top - frame.clientTop);
  let address = pageAddress(frame.src);
  try {
    address = pageAddress(frame.getURL?.() || frame.src);
    const data = frame.contentDocument ? describe(frame.contentDocument, x, y)
      : await frame.executeJavaScript?.(`(${describe.toString()})(document,${x},${y})`);
    if (data && typeof data.text === 'string') {
      const image = await frame.capturePage?.(data.bounds).then(capture => capture.toDataURL()).catch(() => undefined);
      return { text: [address, data.text.slice(0, 2500)].filter(Boolean).join('\n'), image };
    }
  } catch { /* A sandbox or navigation can make the current document unavailable. */ }
  return { text: address, restricted: true };
}
