import { useLayoutEffect, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';

export function AnchoredMenu({
  open,
  anchorRef,
  label,
  children,
}: {
  open: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  label: string;
  children: ReactNode;
}) {
  const [box, setBox] = useState<{ top: number; left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const el = anchorRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      setBox({ top: rect.bottom + 4, left: rect.left, width: rect.width });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, anchorRef]);
  if (!open || !box) return null;
  return createPortal(
    <ul
      role="listbox"
      aria-label={label}
      style={{ top: box.top, left: box.left, width: box.width }}
      className="fixed z-[400] max-h-72 overflow-y-auto rounded-xl border border-slate-200 bg-white py-1 shadow-apple-md"
    >
      {children}
    </ul>,
    document.body,
  );
}
