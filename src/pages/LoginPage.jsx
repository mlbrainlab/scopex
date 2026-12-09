import { useEffect, useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { authClient, roleLabel } from '../lib/auth';
import { fetchDemoAccounts } from '../lib/api';
import { initials } from '../lib/format';
import { t } from '../i18n';

// Only same-site paths are allowed as a post-login destination.
function safeNext(value) {
    return value && value.startsWith('/') && !value.startsWith('//') ? value : '/';
}

export default function LoginPage() {
    const { data: session, isPending } = authClient.useSession();
    const [params] = useSearchParams();
    const navigate = useNavigate();
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [demoAccounts, setDemoAccounts] = useState([]);
    // After a correct password, people with two-factor sign-in enter a code.
    const [needCode, setNeedCode] = useState(false);
    const next = safeNext(params.get('next'));

    useEffect(() => {
        let live = true;
        fetchDemoAccounts().then((accounts) => live && setDemoAccounts(accounts));
        return () => {
            live = false;
        };
    }, []);

    if (!isPending && session) return <Navigate to={next} replace />;

    const signIn = async (credentials) => {
        setError('');
        setBusy(true);
        const { data, error: err } = await authClient.signIn.email(credentials);
        setBusy(false);
        if (err) {
            setError(err.status === 429 ? t('login.tooMany') : t('login.wrong'));
            return;
        }
        if (data?.twoFactorRedirect) {
            setNeedCode(true);
            return;
        }
        navigate(next, { replace: true });
    };

    if (needCode) {
        return (
            <CodeStep
                onDone={() => navigate(next, { replace: true })}
                onStartOver={(message) => {
                    setNeedCode(false);
                    setPassword('');
                    setError(message ?? '');
                }}
            />
        );
    }

    const submit = (e) => {
        e.preventDefault();
        signIn({ email: email.trim(), password });
    };

    return (
        <div className="login-screen">
            <form className="card login-card" onSubmit={submit} noValidate>
                <LoginBrand />

                {error && (
                    <div className="banner banner-error" role="alert">
                        {error}
                    </div>
                )}

                {demoAccounts.length > 0 && (
                    <div className="demo-accounts" role="group" aria-labelledby="demo-accounts-title">
                        <div id="demo-accounts-title" className="demo-accounts-title">
                            {t('login.demoTitle')}
                        </div>
                        {demoAccounts.map((a) => (
                            <button
                                key={a.email}
                                type="button"
                                className="demo-account"
                                disabled={busy}
                                onClick={() => signIn({ email: a.email, password: a.password })}
                                aria-label={t('login.demoSignIn', { name: a.name })}
                            >
                                <span className="avatar" aria-hidden="true">
                                    {initials(a.name)}
                                </span>
                                <span className="demo-account-text">
                                    <span className="demo-account-name">{a.name}</span>
                                    <span className="muted small">{a.email}</span>
                                </span>
                                <span className="role-badge">{roleLabel(a.role)}</span>
                            </button>
                        ))}
                        <div className="demo-accounts-divider">
                            <span>{t('login.demoOr')}</span>
                        </div>
                    </div>
                )}

                <div className="field">
                    <label htmlFor="login-email">{t('login.email')}</label>
                    <input id="login-email" className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus={demoAccounts.length === 0} />
                </div>
                <div className="field">
                    <label htmlFor="login-password">{t('login.password')}</label>
                    <input
                        id="login-password"
                        className="input"
                        type="password"
                        autoComplete="current-password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        required
                    />
                </div>
                <button type="submit" className="btn btn-primary login-submit" disabled={busy || !email || !password}>
                    {busy ? t('login.busy') : t('login.submit')}
                </button>
                <p className="muted login-help">{t('login.help')}</p>
            </form>
        </div>
    );
}

export function LoginBrand({ subtitle = t('login.subtitle') }) {
    return (
        <div className="login-brand">
            <img src="/logo-mark.svg" alt="" width="44" height="44" />
            <div>
                <h1>Scopex</h1>
                <p className="muted">{subtitle}</p>
            </div>
        </div>
    );
}

// The second step: a code from the authenticator app, or a backup code.
function CodeStep({ onDone, onStartOver }) {
    const [backup, setBackup] = useState(false);
    const [code, setCode] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);

    const clean = backup ? code.trim() : code.replace(/\D/g, '');
    const ready = backup ? clean.length >= 6 : clean.length === 6;

    const submit = async (e) => {
        e.preventDefault();
        if (!ready) return;
        setError('');
        setBusy(true);
        const { error: err } = backup ? await authClient.twoFactor.verifyBackupCode({ code: clean }) : await authClient.twoFactor.verifyTotp({ code: clean });
        setBusy(false);
        if (!err) return onDone();
        const reason = err.code ?? '';
        if (/COOKIE|TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE/.test(reason)) return onStartOver(t('login.expired'));
        if (err.status === 429 || /LOCKED/.test(reason)) return setError(t('login.locked'));
        setCode('');
        setError(t('login.wrongCode'));
    };

    const toggle = () => {
        setBackup((b) => !b);
        setCode('');
        setError('');
    };

    return (
        <div className="login-screen">
            <form className="card login-card" onSubmit={submit} noValidate>
                <LoginBrand subtitle={t('login.codeTitle')} />
                <p className="muted">{backup ? t('login.backupLede') : t('login.codeLede')}</p>
                {error && (
                    <div className="banner banner-error" role="alert">
                        {error}
                    </div>
                )}
                <div className="field">
                    <label htmlFor="login-code">{backup ? t('login.backupCode') : t('login.code')}</label>
                    <input
                        key={backup ? 'backup' : 'totp'}
                        id="login-code"
                        className="input input-code"
                        inputMode={backup ? 'text' : 'numeric'}
                        autoComplete="one-time-code"
                        maxLength={backup ? 32 : 7}
                        value={code}
                        onChange={(e) => setCode(e.target.value)}
                        autoFocus
                        aria-invalid={error ? 'true' : undefined}
                    />
                </div>
                <button type="submit" className="btn btn-primary login-submit" disabled={busy || !ready}>
                    {busy ? t('login.verifying') : t('login.verify')}
                </button>
                <div className="login-links">
                    <button type="button" className="btn-link" onClick={toggle}>
                        {backup ? t('login.useApp') : t('login.useBackup')}
                    </button>
                    <button type="button" className="btn-link" onClick={() => onStartOver()}>
                        {t('login.startOver')}
                    </button>
                </div>
                <p className="muted login-help">{t('login.lostDevice')}</p>
            </form>
        </div>
    );
}
