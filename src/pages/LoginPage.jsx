import { useEffect, useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { authClient, roleLabel } from '../lib/auth';
import { fetchDemoAccounts } from '../lib/api';
import { initials } from '../lib/format';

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
        const { error: err } = await authClient.signIn.email(credentials);
        setBusy(false);
        if (err) {
            setError(err.status === 429 ? 'Too many attempts. Wait a minute and try again.' : 'Email or password is incorrect.');
            return;
        }
        navigate(next, { replace: true });
    };

    const submit = (e) => {
        e.preventDefault();
        signIn({ email: email.trim(), password });
    };

    return (
        <div className="login-screen">
            <form className="card login-card" onSubmit={submit} noValidate>
                <div className="login-brand">
                    <img src="/logo-mark.svg" alt="" width="44" height="44" />
                    <div>
                        <h1>Scopex</h1>
                        <p className="muted">Sign in to the lab system</p>
                    </div>
                </div>

                {error && (
                    <div className="banner banner-error" role="alert">
                        {error}
                    </div>
                )}

                {demoAccounts.length > 0 && (
                    <div className="demo-accounts" role="group" aria-labelledby="demo-accounts-title">
                        <div id="demo-accounts-title" className="demo-accounts-title">
                            Test accounts
                        </div>
                        {demoAccounts.map((a) => (
                            <button
                                key={a.email}
                                type="button"
                                className="demo-account"
                                disabled={busy}
                                onClick={() => signIn({ email: a.email, password: a.password })}
                                aria-label={`Sign in as ${a.name}`}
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
                            <span>or sign in with email</span>
                        </div>
                    </div>
                )}

                <div className="field">
                    <label htmlFor="login-email">Email</label>
                    <input id="login-email" className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus={demoAccounts.length === 0} />
                </div>
                <div className="field">
                    <label htmlFor="login-password">Password</label>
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
                    {busy ? 'Signing in…' : 'Sign in'}
                </button>
                <p className="muted login-help">Accounts are created by your lab’s Scopex administrator.</p>
            </form>
        </div>
    );
}
