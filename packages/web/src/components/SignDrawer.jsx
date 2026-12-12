import { useEffect, useState } from 'react';
import { t } from '../i18n';
import { authClient } from '../lib/auth';
import { fetchDemoAccounts } from '../lib/api';
import Drawer from './Drawer';

// Signs an action (a release by default): says what signing means and who is
// signing, and asks for the person's password. onSign(password) resolves to null when signed, or to
// an error message to show here (a wrong password keeps the drawer open).
export default function SignDrawer({ open, onClose, onSign, subtitle, title = t('sign.title'), meaning = t('sign.meaning'), action = t('sign.action'), tone = 'primary' }) {
    const { data: session } = authClient.useSession();
    const [password, setPassword] = useState('');
    const [error, setError] = useState(null);
    const [busy, setBusy] = useState(false);
    // A demo-mode test account: its password is public, so it is filled in.
    const [demo, setDemo] = useState(false);
    const email = session?.user?.email;
    useEffect(() => {
        setPassword('');
        setError(null);
        setDemo(false);
        if (!open || !email) return undefined;
        let live = true;
        fetchDemoAccounts().then((accounts) => {
            const mine = accounts.find((a) => a.email === email);
            if (live && mine) {
                setPassword(mine.password);
                setDemo(true);
            }
        });
        return () => {
            live = false;
        };
    }, [open, email]);

    const submit = async (e) => {
        e.preventDefault();
        if (!password) return;
        setBusy(true);
        const problem = await onSign(password);
        setBusy(false);
        if (problem) {
            setPassword('');
            setError(problem);
        }
    };

    return (
        <Drawer
            open={open}
            onClose={onClose}
            title={title}
            subtitle={subtitle}
            width={460}
            footer={
                <>
                    <button type="button" className="btn btn-ghost" onClick={onClose}>
                        {t('common.back')}
                    </button>
                    <button type="submit" form="sign-form" className={`btn btn-${tone}`} disabled={busy || !password}>
                        {action}
                    </button>
                </>
            }
        >
            <form id="sign-form" className="stack" onSubmit={submit}>
                <p className="notes">{meaning}</p>
                <p className="muted small">{t('sign.as', { name: session?.user?.name || session?.user?.email || '' })}</p>
                {error && (
                    <div className="banner banner-error" role="alert">
                        {error}
                    </div>
                )}
                {demo && <div className="banner banner-info">{t('sign.demoFilled')}</div>}
                <div className="field">
                    <label htmlFor="sign-password">
                        {t('sign.password')} <span className="req">*</span>
                    </label>
                    <input
                        id="sign-password"
                        type="password"
                        className="input"
                        autoComplete="current-password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        data-autofocus
                    />
                </div>
            </form>
        </Drawer>
    );
}
