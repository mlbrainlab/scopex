import { useState } from 'react';
import { verifyAuditLog } from '../lib/api';
import { formatFullDateTime } from '../lib/lis';
import { t } from '../i18n';

// Admin → Audit log: checks the hash chain and shows the latest record, so
// the lab can note its fingerprint outside the database.
export default function AuditPage() {
    const [state, setState] = useState({ status: 'idle' });
    const [copied, setCopied] = useState(false);

    const check = async () => {
        setState({ status: 'checking' });
        setCopied(false);
        try {
            setState({ status: 'done', result: await verifyAuditLog() });
        } catch {
            setState({ status: 'error' });
        }
    };

    const r = state.result;
    const copy = async () => {
        await navigator.clipboard?.writeText(`${r.latest.seq}:${r.latest.hash}`);
        setCopied(true);
    };

    return (
        <>
            <div className="page-header">
                <div>
                    <h1>{t('audit.title')}</h1>
                    <p className="page-lede">{t('audit.lede')}</p>
                </div>
                <button type="button" className="btn btn-primary" onClick={check} disabled={state.status === 'checking'}>
                    {state.status === 'checking' ? t('audit.checking') : t('audit.check')}
                </button>
            </div>

            {state.status === 'error' && (
                <div className="banner banner-error" role="alert">
                    {t('common.failed')}
                </div>
            )}

            {r && (
                <div className="stack" aria-live="polite">
                    {r.ok ? (
                        <div className="banner banner-success" role="status">
                            <strong>{t('audit.ok')}</strong> {t('audit.okDetail', { count: r.rows })} {r.earlier.rows > 0 && t('audit.earlier', { count: r.earlier.rows })}
                        </div>
                    ) : (
                        <div className="banner banner-error" role="alert">
                            <div className="stack">
                                <div>
                                    <strong>{t('audit.bad', { count: r.problemCount })}</strong> {t('audit.badDetail')}
                                </div>
                                <ul className="audit-problems">
                                    {r.problems.map((p, i) => (
                                        <li key={i}>{t(`audit.problem.${p.kind}`, p)}</li>
                                    ))}
                                </ul>
                                {r.problemCount > r.problems.length && <div>{t('audit.more', { count: r.problemCount - r.problems.length })}</div>}
                            </div>
                        </div>
                    )}

                    <section className="card card-pad stack">
                        <h2 className="section-title">{t('audit.latest')}</h2>
                        {r.latest ? (
                            <>
                                <dl className="meta-grid">
                                    <dt>#</dt>
                                    <dd className="mono">{r.latest.seq}</dd>
                                    <dt>{t('audit.recorded')}</dt>
                                    <dd>{formatFullDateTime(r.latest.at)}</dd>
                                </dl>
                                <code className="audit-hash">{r.latest.hash}</code>
                                <div className="twofa-actions">
                                    <button type="button" className="btn btn-ghost btn-sm" onClick={copy}>
                                        {t('audit.copy')}
                                    </button>
                                    <span className="muted small" role="status">
                                        {copied ? t('audit.copied') : ''}
                                    </span>
                                </div>
                                <p className="muted small">{t('audit.latestHint', { seq: r.latest.seq, hash: r.latest.hash })}</p>
                            </>
                        ) : (
                            <p className="muted">{t('audit.empty')}</p>
                        )}
                    </section>
                </div>
            )}
        </>
    );
}
