import { useEffect, useRef } from 'react';

// Slide-over panel. Closes on Escape or a click on the backdrop, keeps focus
// inside while open, and returns focus to whatever opened it.
export default function Drawer({ open, onClose, title, subtitle, children, footer, width = 560 }) {
    const panelRef = useRef(null);
    // Read onClose through a ref so a new callback each render doesn't re-run
    // the effect below (which would steal focus while the user types).
    const closeRef = useRef(onClose);
    closeRef.current = onClose;

    useEffect(() => {
        if (!open) return undefined;
        const opener = document.activeElement;
        const panel = panelRef.current;
        const focusables = () =>
            panel.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
        (panel.querySelector('[data-autofocus]') ?? focusables()[0])?.focus();

        const onKey = (e) => {
            if (e.key === 'Escape') closeRef.current();
            if (e.key === 'Tab') {
                const items = [...focusables()].filter((el) => !el.disabled);
                if (!items.length) return;
                const first = items[0];
                const last = items[items.length - 1];
                if (e.shiftKey && document.activeElement === first) {
                    e.preventDefault();
                    last.focus();
                } else if (!e.shiftKey && document.activeElement === last) {
                    e.preventDefault();
                    first.focus();
                }
            }
        };
        document.addEventListener('keydown', onKey);
        document.body.style.overflow = 'hidden';
        return () => {
            document.removeEventListener('keydown', onKey);
            document.body.style.overflow = '';
            opener?.focus?.();
        };
    }, [open]);

    if (!open) return null;

    return (
        <div className="drawer-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
            <aside
                ref={panelRef}
                className="drawer"
                style={{ '--drawer-width': `${width}px` }}
                role="dialog"
                aria-modal="true"
                aria-labelledby="drawer-title"
            >
                <header className="drawer-header">
                    <div>
                        <h2 id="drawer-title">{title}</h2>
                        {subtitle && <div className="drawer-subtitle">{subtitle}</div>}
                    </div>
                    <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
                        <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
                            <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                        </svg>
                    </button>
                </header>
                <div className="drawer-body">{children}</div>
                {footer && <footer className="drawer-footer">{footer}</footer>}
            </aside>
        </div>
    );
}
