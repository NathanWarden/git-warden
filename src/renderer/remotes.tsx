import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';

export const optionKey = navigator.platform.startsWith('Mac') ? 'Option' : 'Alt';

export const remoteHint = `Hold ${optionKey} to choose a remote`;

/** Whether Option (Alt) is held. Pointer events correct the state after a key release the window never saw. */
export function useOptionKey() {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    const update = (event: KeyboardEvent | PointerEvent) => setHeld(event.altKey);
    const release = () => setHeld(false);
    window.addEventListener('keydown', update);
    window.addEventListener('keyup', update);
    window.addEventListener('pointermove', update);
    window.addEventListener('blur', release);
    return () => {
      window.removeEventListener('keydown', update);
      window.removeEventListener('keyup', update);
      window.removeEventListener('pointermove', update);
      window.removeEventListener('blur', release);
    };
  }, []);
  return held;
}

/** A sync button that runs its usual action, or asks which remote to use when Option (Alt) is held. */
export function RemoteButton({ title, className, disabled, canChoose, run, choose, children }: {
  title: string; className?: string; disabled: boolean; canChoose: boolean;
  run: () => void; choose: () => void; children: ReactNode;
}) {
  const held = useOptionKey();
  // A choice can be available when the usual action is not, such as pulling without an upstream.
  return <button className={className} disabled={held ? !canChoose : disabled} data-alternate={held && canChoose || undefined}
    title={`${title}\n${remoteHint}`}
    onClick={event => { if (event.altKey) choose(); else run(); }}>{children}</button>;
}
