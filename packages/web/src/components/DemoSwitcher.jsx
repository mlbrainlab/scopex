import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { authClient, roleLabel } from '../lib/auth';
import { fetchDemoAccounts } from '../lib/api';
import { initials } from '../lib/format';
import { useDismiss } from '../lib/useDismiss';
import { t } from '../i18n';

// With demo mode on, a menu in the top bar to switch to another test account
// in one click: try verifying what a technician entered without going back
// to the sign-in page. Hidden when the server isn't in demo mode.
export default function DemoSwitcher({ user }) {
    const [accounts, setAccounts] = useState([]);
    const [open, setOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const ref = useRef(null);
    const navigate = useNavigate();
    useDismiss(open, setOpen, ref);

    useEffect(() => {
        let live = true;
        fetchDemoAccounts().then((list) => live && setAccounts(list));
        return () => {
            live = false;
        };
    }, []);

    if (!accounts.length) return null;

    const switchTo = async (account) => {
        setBusy(true);
        // Signing in replaces the session; signing out first would send the
        // page to the sign-in screen in between.
        const { error } = await authClient.signIn.email({ email: account.email, password: account.password });
        setBusy(false);
        setOpen(false);
        navigate(error ? '/login' : '/', { replace: true });
    };

    return (
        <div className="demo-switch" ref={ref}>
            <button type="button" className="demo-switch-button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
                <span className="demo-switch-dot" aria-hidden="true" />
                {t('demo.mode')}
                <svg width="12" height="12" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
                </svg>
            </button>
            {open && (
                <div className="menu demo-switch-menu" role="menu" aria-label={t('demo.switchTitle')}>
                    <div className="menu-header">
                        <div className="menu-name">{t('demo.switchTitle')}</div>
                        <div className="muted">{t('demo.switchHelp')}</div>
                    </div>
                    {accounts.map((a) => {
                        const current = a.email === user.email;
                        return (
                            <button
                                key={a.email}
                                type="button"
                                role="menuitemradio"
                                aria-checked={current}
                                className="menu-item demo-switch-item"
                                disabled={busy || current}
                                onClick={() => switchTo(a)}
                            >
                                <span className="avatar" aria-hidden="true">
                                    {initials(a.name)}
                                </span>
                                <span className="demo-account-text">
                                    <span className="demo-account-name">{a.name}</span>
                                    <span className="muted">{current ? t('demo.current') : roleLabel(a.role)}</span>
                                </span>
                            </button>
                        );
                    })}
                </div>
            )}
        </div>
    );
}
