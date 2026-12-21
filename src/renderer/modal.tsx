import { useLayoutEffect, useRef } from 'react';
import type { ReactNode, RefObject } from 'react';
import { X } from 'lucide-react';

export function Modal({ title, onCancel, children, initialFocus, descriptionId }: {
  title: string; onCancel: () => void; children: ReactNode;
  initialFocus?: RefObject<HTMLButtonElement | null>; descriptionId?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (node && !node.open) node.showModal();
    initialFocus?.current?.focus();
    return () => { if (node?.open) node.close(); };
  }, [initialFocus]);
  return <dialog ref={ref} aria-label={title} aria-describedby={descriptionId}
    onCancel={event => { event.preventDefault(); onCancel(); }}>
    <div className="modal-title"><h2>{title}</h2><button className="icon" aria-label="Close dialog" onClick={onCancel}><X size={18} /></button></div>
    {children}
  </dialog>;
}
