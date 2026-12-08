import { useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { authClient } from '../lib/auth';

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
    const next = safeNext(params.get('next'));

    if (!isPending && session) return <Navigate to={next} replace />;

    const submit = async (e) => {
        e.preventDefault();
        setError('');
        setBusy(true);
        const { error: err } = await authClient.signIn.email({ email: email.trim(), password });
        setBusy(false);
        if (err) {
            setError(err.status === 429 ? 'Too many attempts. Wait a minute and try again.' : 'Email or password is incorrect.');
            return;
        }
        navigate(next, { replace: true });
    };

    return (
        <div className="login-screen">
            <form className="card login-card" onSubmit={submit} noValidate>
                <div className="login-brand">
                    <img src="/logo-mark.png" alt="" width="44" height="44" />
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

                <div className="field">
                    <label htmlFor="login-email">Email</label>
                    <input id="login-email" className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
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
