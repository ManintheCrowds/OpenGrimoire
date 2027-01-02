import { useEffect, useState, type RefObject } from 'react';

/** CSS cannot freeze WebGL, so watch ancestor `data-static` for replay and captures. */
export function useAncestorStatic(ref: RefObject<HTMLElement | null>): boolean {
  const [frozen, setFrozen] = useState(false);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;

    const read = () => {
      setFrozen(Boolean(node.closest('[data-static]')));
    };
    read();

    const observer = new MutationObserver(read);
    let current: HTMLElement | null = node;
    while (current) {
      observer.observe(current, { attributes: true, attributeFilter: ['data-static'] });
      current = current.parentElement;
    }
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-static'] });
    return () => observer.disconnect();
  }, [ref]);

  return frozen;
}
