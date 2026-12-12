import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { t } from '../i18n';
import { errorMessage, fetchRetention, previewRetention, startPurge, stepPurge } from '../lib/api';
import { formatDate, formatDateTime } from '../lib/lis';
import { useToast } from '../components/Toast';
import SignDrawer from '../components/SignDrawer';

// What a purge counts and deletes, in the order shown.
const COUNTS = ['orders', 'reports', 'specimens', 'attachments', 'deliveries', 'messages', 'unmatched', 'importRows', 'importBatches', 'printJobs', 'legacyReports', 'patients'];
const KEPT = ['openOrders', 'unfinishedResults', 'sending'];

const add = (total, more) => {
    const out = { ...total };
    for (const [k, n] of Object.entries(more ?? {})) out[k] = (out[k] ?? 0) + n;
    return out;
};
const nothing = (counts) => !Object.values(counts ?? {}).some(Boolean);

// Admin → Records retention: count, then delete, records whose work ended
// before the lab's retention period. Audit rows are never deleted.
export default function RetentionPage() {
    const notify = useToast();
    const [data, setData] = useState(null);
    const [error, setError] = useState(false);
    const [preview, setPreview] = useState(null);
    const [working, setWorking] = useState(null); // 'counting' | 'deleting'
    const [phase, setPhase] = useState(null);
    const [signing, setSigning] = useState(false);
    const [result, setResult] = useState(null);

    const load = useCallback(() => fetchRetention().then(setData, () => setError(true)), []);
    useEffect(() => {
        load();
    }, [load]);

    const count = async () => {
        setWorking('counting');
        setResult(null);
        try {
            let counts = {};
            let kept = {};
            let cursor = null;
            do {
                const step = await previewRetention(cursor);
                counts = add(counts, step.counts);
                kept = add(kept, step.kept);
                cursor = step.next;
                setPhase(cursor?.phase ?? null);
            } while (cursor);
            setPreview({ counts, kept });
        } catch (err) {
            notify(errorMessage(err, t('common.failed')), 'error');
        } finally {
            setWorking(null);
            setPhase(null);
        }
    };

    // Resolves to null once started, or to a message for the drawer.
    const purge = async (password) => {
        let run;
        try {
            run = (await startPurge(password)).run;
        } catch (err) {
            const body = err?.response?.data;
            if (body?.code === 'wrong_password') return t('sign.wrong', { count: body.attemptsLeft ?? 0 });
            setSigning(false);
            notify(errorMessage(err, t('common.failed')), 'error');
            return null;
        }
        setSigning(false);
        setWorking('deleting');
        try {
            let step;
            do {
                step = await stepPurge(run);
                setPhase(step.phase);
            } while (!step.done);
            setResult(step);
            setPreview(null);
            notify(t('retention.done'));
        } catch (err) {
            notify(errorMessage(err, t('retention.stopped')), 'error');
        } finally {
            setWorking(null);
            setPhase(null);
            load();
        }
        return null;
    };

    // What was (or would be) deleted lists only what there is; what's kept lists all.
    const table = (counts, keys, prefix, all = false) => (
        <dl className="meta-grid">
            {keys
                .filter((k) => all || counts?.[k])
                .map((k) => (
                    <div key={k}>
                        <dt>{t(`${prefix}.${k}`)}</dt>
                        <dd>{counts?.[k] ?? 0}</dd>
                    </div>
                ))}
        </dl>
    );

    return (
        <>
            <div className="page-header">
                <div>
                    <h1>{t('retention.title')}</h1>
                    <p className="page-lede">{t('retention.lede')}</p>
                </div>
            </div>

            {error && <p className="banner banner-error">{t('common.failed')}</p>}
            {!data && !error && <p className="muted">{t('common.loading')}</p>}
            {data && !data.years && (
                <div className="banner banner-neutral" role="status">
                    {t('retention.off')}{' '}
                    <Link to="/admin/settings" className="btn btn-ghost btn-sm">
                        {t('nav.settings')}
                    </Link>
                </div>
            )}
            {data?.years && (
                <section className="card card-pad stack" aria-labelledby="sec-period">
                    <h2 id="sec-period" className="card-title">
                        {t('retention.period', { years: data.years })}
                    </h2>
                    <p>{t('retention.cutoff', { date: formatDate(data.cutoff) })}</p>
                    <p className="muted small">{t('retention.backupFirst')}</p>
                    <div className="row-actions">
                        <button type="button" className="btn btn-ghost" onClick={count} disabled={Boolean(working)}>
                            {t('retention.count')}
                        </button>
                        <button type="button" className="btn btn-danger" onClick={() => setSigning(true)} disabled={Boolean(working) || !preview || nothing(preview.counts)}>
                            {t('retention.delete')}
                        </button>
                    </div>
                    {working && (
                        <p role="status" className="muted">
                            {t(working === 'counting' ? 'retention.counting' : 'retention.deleting')}
                            {phase ? ` · ${t(`retention.phase.${phase}`)}` : ''}
                        </p>
                    )}
                    {preview && (
                        <>
                            <h3 className="section-title">{nothing(preview.counts) ? t('retention.nothing') : t('retention.wouldDelete')}</h3>
                            {!nothing(preview.counts) && table(preview.counts, COUNTS, 'retention.count')}
                            <h3 className="section-title">{t('retention.kept')}</h3>
                            {table(preview.kept, KEPT, 'retention.keptCount', true)}
                        </>
                    )}
                    {result && (
                        <>
                            <h3 className="section-title">{t('retention.deleted')}</h3>
                            {table(result.counts, COUNTS, 'retention.count')}
                        </>
                    )}
                </section>
            )}

            {data?.runs?.length > 0 && (
                <section className="card table-card" style={{ marginTop: 16 }} aria-labelledby="sec-runs">
                    <h2 id="sec-runs" className="card-title card-pad">
                        {t('retention.runs')}
                    </h2>
                    <div className="table-scroll">
                        <table className="table table-cards">
                            <thead>
                                <tr>
                                    <th scope="col">{t('retention.started')}</th>
                                    <th scope="col">{t('retention.by')}</th>
                                    <th scope="col">{t('retention.before')}</th>
                                    <th scope="col">{t('retention.ordersDeleted')}</th>
                                    <th scope="col">{t('retention.state')}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {data.runs.map((r) => (
                                    <tr key={r._id}>
                                        <td data-label={t('retention.started')}>{formatDateTime(r.startedAt)}</td>
                                        <td data-label={t('retention.by')}>{r.startedBy?.name ?? '—'}</td>
                                        <td data-label={t('retention.before')}>{formatDate(r.cutoff)}</td>
                                        <td data-label={t('retention.ordersDeleted')} className="mono">
                                            {r.counts?.orders ?? 0}
                                        </td>
                                        <td data-label={t('retention.state')}>{t(r.finishedAt ? 'retention.finished' : 'retention.unfinished')}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </section>
            )}

            <SignDrawer
                open={signing}
                onClose={() => setSigning(false)}
                onSign={purge}
                title={t('retention.confirmTitle')}
                subtitle={data?.cutoff ? t('retention.cutoff', { date: formatDate(data.cutoff) }) : undefined}
                meaning={t('retention.confirmMeaning')}
                action={t('retention.delete')}
                tone="danger"
            />
        </>
    );
}
