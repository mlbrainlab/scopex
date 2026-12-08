import { createContext, useCallback, useContext, useRef, useState } from 'react';

const ToastContext = createContext(() => {});

export function useToast() {
    return useContext(ToastContext);
}

const icons = {
    success: <path d="M5 12.5l4.5 4.5L19 7.5" />,
    error: <path d="M12 7v6M12 16.5v.5" />,
};

// Non-blocking notices in the bottom corner; each goes away by itself.
export function ToastProvider({ children }) {
    const [toasts, setToasts] = useState([]);
    const nextId = useRef(0);

    const dismiss = useCallback((id) => setToasts((all) => all.filter((t) => t.id !== id)), []);

    const notify = useCallback(
        (message, tone = 'success') => {
            const id = ++nextId.current;
            setToasts((all) => [...all, { id, message, tone }]);
            setTimeout(() => dismiss(id), tone === 'error' ? 7000 : 4000);
        },
        [dismiss],
    );

    return (
        <ToastContext.Provider value={notify}>
            {children}
            <div className="toast-stack" role="status" aria-live="polite">
                {toasts.map((t) => (
                    <div key={t.id} className={`toast toast-${t.tone}`}>
                        <span className="toast-icon" aria-hidden="true">
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                {icons[t.tone]}
                            </svg>
                        </span>
                        <span>{t.message}</span>
                        <button type="button" className="toast-close" onClick={() => dismiss(t.id)} aria-label="Dismiss">
                            ×
                        </button>
                    </div>
                ))}
            </div>
        </ToastContext.Provider>
    );
}
