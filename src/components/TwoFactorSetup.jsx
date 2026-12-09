import { useMemo, useState } from 'react';
import { encode } from 'uqr';
import { authClient } from '../lib/auth';
import { LoginBrand } from '../pages/LoginPage';
import { t } from '../i18n';

// The QR code as one SVG path, dark modules on a white box (scanners need
// the contrast in dark mode too).
function QrCode({ text }) {
    const { size, path } = useMemo(() => {
        const { size: n, data } = encode(text, { border: 0, ecc: 'M' });
        let d = '';
        data.forEach((row, y) => row.forEach((on, x) => on && (d += `M${x} ${y}h1v1h-1z`)));
        return { size: n, path: d };
    }, [text]);
    return (
        <div className="qr-box">
            <svg viewBox={`-4 -4 ${size + 8} ${size + 8}`} width="200" height="200" role="img" aria-label={t('twofa.qrLabel')} shapeRendering="crispEdges">
                <rect x="-4" y="-4" width={size + 8} height={size + 8} fill="#fff" />
                <path d={path} fill="#000" />
            </svg>
        </div>
    );
}

// Shown instead of the app to verifiers and admins who haven't set up
// two-factor sign-in: password, then scan, save backup codes, enter a code.
export default function TwoFactorSetup({ user, onDone }) {
    const [password, setPassword] = useState('');
    const [setup, setSetup] = useState(null); // { totpURI, backupCodes }
    const [saved, setSaved] = useState(false);
    const [code, setCode] = useState('');
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const [busy, setBusy] = useState(false);

    const start = async (e) => {
        e.preventDefault();
        setError('');
        setBusy(true);
        const { data, error: err } = await authClient.twoFactor.enable({ password });
        setBusy(false);
        if (err) return setError(err.status === 400 ? t('twofa.wrongPassword') : t('common.failed'));
        setPassword('');
        setSetup(data);
    };

    const finish = async (e) => {
        e.preventDefault();
        setError('');
        setBusy(true);
        const { error: err } = await authClient.twoFactor.verifyTotp({ code: code.replace(/\D/g, '') });
        setBusy(false);
        if (err) {
            setCode('');
            return setError(t('twofa.wrongCode'));
        }
        onDone();
    };

    const signOut = async () => {
        await authClient.signOut();
        window.location.assign('/login');
    };

    const codesText = setup ? `${t('twofa.fileHeader', { email: user.email })}\n\n${setup.backupCodes.join('\n')}\n` : '';
    const copy = async () => {
        await navigator.clipboard?.writeText(codesText);
        setNotice(t('twofa.copied'));
    };
    const download = () => {
        const url = URL.createObjectURL(new Blob([codesText], { type: 'text/plain' }));
        const a = Object.assign(document.createElement('a'), { href: url, download: 'scopex-backup-codes.txt' });
        a.click();
        URL.revokeObjectURL(url);
    };

    const secret = setup ? new URL(setup.totpURI).searchParams.get('secret') : '';

    return (
        <div className="login-screen">
            <div className={`card login-card ${setup ? 'login-card-wide' : ''}`}>
                <LoginBrand subtitle={t('twofa.title')} />
                {error && (
                    <div className="banner banner-error" role="alert">
                        {error}
                    </div>
                )}

                {!setup ? (
                    <form onSubmit={start} noValidate className="stack">
                        <p className="muted">{t('twofa.lede')}</p>
                        <p className="muted small">{t('twofa.apps')}</p>
                        <div className="field">
                            <label htmlFor="twofa-password">{t('twofa.password')}</label>
                            <input id="twofa-password" className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
                        </div>
                        <button type="submit" className="btn btn-primary login-submit" disabled={busy || !password}>
                            {busy ? t('twofa.starting') : t('twofa.start')}
                        </button>
                    </form>
                ) : (
                    <form onSubmit={finish} noValidate className="stack">
                        <section className="twofa-step">
                            <h2>{t('twofa.step1')}</h2>
                            <QrCode text={setup.totpURI} />
                            <p className="muted small">{t('twofa.keyHint')}</p>
                            <code className="twofa-key">{secret.match(/.{1,4}/g)?.join(' ')}</code>
                            <a className="btn-link small show-md" href={setup.totpURI}>
                                {t('twofa.openApp')}
                            </a>
                        </section>

                        <section className="twofa-step">
                            <h2>{t('twofa.step2')}</h2>
                            <p className="muted small">{t('twofa.backupHint')}</p>
                            <ul className="backup-codes" aria-label={t('twofa.step2')}>
                                {setup.backupCodes.map((c) => (
                                    <li key={c}>{c}</li>
                                ))}
                            </ul>
                            <div className="twofa-actions">
                                <button type="button" className="btn btn-ghost btn-sm" onClick={copy}>
                                    {t('twofa.copy')}
                                </button>
                                <button type="button" className="btn btn-ghost btn-sm" onClick={download}>
                                    {t('twofa.download')}
                                </button>
                                <span className="muted small" role="status">
                                    {notice}
                                </span>
                            </div>
                            <label className="check-line">
                                <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
                                {t('twofa.saved')}
                            </label>
                        </section>

                        <section className="twofa-step">
                            <h2>
                                <label htmlFor="twofa-code">{t('twofa.step3')}</label>
                            </h2>
                            <input
                                id="twofa-code"
                                className="input input-code"
                                inputMode="numeric"
                                autoComplete="one-time-code"
                                maxLength={7}
                                value={code}
                                onChange={(e) => setCode(e.target.value)}
                                aria-invalid={error ? 'true' : undefined}
                            />
                        </section>
                        <button type="submit" className="btn btn-primary login-submit" disabled={busy || !saved || code.replace(/\D/g, '').length !== 6}>
                            {busy ? t('twofa.finishing') : t('twofa.finish')}
                        </button>
                    </form>
                )}
                <div className="login-links">
                    <button type="button" className="btn-link" onClick={signOut}>
                        {t('twofa.signOut')}
                    </button>
                </div>
            </div>
        </div>
    );
}
