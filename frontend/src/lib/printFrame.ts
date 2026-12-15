import { type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';

export type OpenPrintFrameOptions = {
  title: string;
  rootId: string;
  element: ReactElement;
  /** Additional CSS injected after the base print styles (e.g. page-break overrides). */
  extraStyles?: string;
};

/**
 * Renders a print layout in a full-viewport, same-origin iframe (avoids `window.open`
 * pop-up quirks and `createRoot` in a bare about:blank tab, which can yield a blank
 * page with cloned theme CSS).
 */
export function openPrintFrame({ title, rootId, element, extraStyles }: OpenPrintFrameOptions): boolean {
  if (typeof document === 'undefined') {
    return false;
  }

  const iframe = document.createElement('iframe');
  iframe.setAttribute('title', title);
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.cssText = [
    'position:fixed',
    'top:0',
    'left:0',
    'width:100vw',
    'height:100vh',
    'z-index:2147483646',
    'border:0',
    'background:#fff',
  ].join(';');

  document.body.appendChild(iframe);

  const idoc = iframe.contentDocument;
  const iwin = iframe.contentWindow;
  if (!idoc || !iwin) {
    iframe.remove();
    return false;
  }

  idoc.open();
  idoc.write(
    `<!DOCTYPE html><html lang="pl"><head><meta charset="utf-8"/><title>${escapeXml(
      title,
    )}</title></head><body><div id="${rootId}"></div></body></html>`,
  );
  idoc.close();

  injectPrintBaseStyles(idoc);
  cloneAppStylesInto(idoc);
  if (extraStyles) {
    const s = idoc.createElement('style');
    s.setAttribute('data-mojesaldoo-extra', '1');
    s.textContent = extraStyles;
    idoc.head.appendChild(s);
  }

  const container = idoc.getElementById(rootId);
  if (!container) {
    iframe.remove();
    return false;
  }

  let root: Root | null = createRoot(container);
  try {
    root.render(element);
  } catch (e) {
    console.error('Print view render failed', e);
    container.textContent =
      'Błąd generowania widoku druku. Otwórz konsolę deweloperską (F12) po szczegóły.';
  }

  const runPrint = () => {
    try {
      iwin.focus();
      iwin.print();
    } catch (e) {
      console.error('print() failed', e);
    }
  };

  // Wait for React to finish rendering before triggering print.
  // Strategy: show a "Drukuj" button in the iframe so the user triggers print
  // themselves — this guarantees the full tree is painted before print().
  injectPrintButton(idoc, iwin, runPrint);

  iwin.addEventListener(
    'afterprint',
    () => {
      try {
        root?.unmount();
      } catch {
        /* empty */
      }
      root = null;
      iframe.remove();
    },
    { once: true },
  );

  return true;
}

function injectPrintButton(doc: Document, win: Window, runPrint: () => void) {
  const bar = doc.createElement('div');
  bar.setAttribute('data-print-bar', '1');
  bar.style.cssText = [
    'position:fixed',
    'bottom:0',
    'left:0',
    'right:0',
    'z-index:9999',
    'display:flex',
    'align-items:center',
    'justify-content:center',
    'gap:12px',
    'padding:12px 16px',
    'background:#fff',
    'border-top:1px solid #e2e8f0',
    'box-shadow:0 -2px 8px rgba(0,0,0,0.08)',
  ].join(';');

  const btn = doc.createElement('button');
  btn.textContent = 'Drukuj';
  btn.style.cssText = [
    'background:#5856D6',
    'color:#fff',
    'border:none',
    'border-radius:14px',
    'padding:10px 32px',
    'font-size:15px',
    'font-weight:600',
    'cursor:pointer',
    'font-family:inherit',
  ].join(';');
  btn.onclick = () => {
    bar.style.display = 'none';
    runPrint();
  };

  const closeBtn = doc.createElement('button');
  closeBtn.textContent = 'Zamknij';
  closeBtn.style.cssText = [
    'background:transparent',
    'color:#64748b',
    'border:1px solid #cbd5e1',
    'border-radius:14px',
    'padding:10px 24px',
    'font-size:15px',
    'font-weight:500',
    'cursor:pointer',
    'font-family:inherit',
  ].join(';');
  closeBtn.onclick = () => {
    win.dispatchEvent(new Event('afterprint'));
  };

  bar.appendChild(closeBtn);
  bar.appendChild(btn);
  doc.body.appendChild(bar);

  // Also hide the bar from print output
  const style = doc.createElement('style');
  style.textContent = '@media print { [data-print-bar] { display: none !important; } }';
  doc.head.appendChild(style);
}

function injectPrintBaseStyles(doc: Document) {
  const s = doc.createElement('style');
  s.setAttribute('data-mojesaldoo-print', '1');
  s.textContent = [
    '@page{margin:0;}',
    'html,body{margin:0;padding:0;background:#fff !important;min-height:100%;}',
    'body{color:#111 !important;-webkit-font-smoothing:antialiased;}',
    // Ensure print root is never hidden by cloned theme / Tailwind
    `body [id$="-print-root"],body [id$="-print-root"] *{color:#000 !important;visibility:visible !important;}`,
  ].join('\n');
  doc.head.appendChild(s);
}

function cloneAppStylesInto(doc: Document) {
  try {
    document.querySelectorAll('link[rel="stylesheet"], style').forEach((node) => {
      doc.head.appendChild(node.cloneNode(true) as Node);
    });
  } catch {
    // ignore
  }
}

function escapeXml(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
