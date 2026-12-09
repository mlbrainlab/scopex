import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { t } from '../i18n';
import { fetchReviewQueue } from '../lib/api';
import { formatDateTime, patientName } from '../lib/lis';
import PanelTag from '../components/PanelTag';

// Results waiting for a second person: urgent first, then oldest first.
export default function ReviewQueuePage() {
    const navigate = useNavigate();
    const [rows, setRows] = useState(null);
    const [error, setError] = useState(false);

    useEffect(() => {
        fetchReviewQueue()
            .then(setRows)
            .catch(() => setError(true));
    }, []);

    return (
        <>
            <div className="page-header">
                <div>
                    <h1>{t('review.title')}</h1>
                    <p className="page-lede">{t('review.lede')}</p>
                </div>
            </div>
            {error && (
                <div className="banner banner-error" role="alert">
                    {t('review.loadError')}
                </div>
            )}
            <section className="card table-card">
                <div className="card-head">
                    <h2 className="card-title">{t('review.waiting')}</h2>
                    {rows && <span className="muted">{t('review.count', { count: rows.length })}</span>}
                </div>
                <table className="table table-stack">
                    <thead>
                        <tr>
                            <th>{t('order.patient')}</th>
                            <th>{t('order.tests')}</th>
                            <th className="hide-sm">{t('order.accession')}</th>
                            <th>{t('review.entered')}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {!rows && !error && (
                            <tr className="skeleton-row">
                                <td colSpan={4}>
                                    <span className="skeleton" />
                                </td>
                            </tr>
                        )}
                        {rows?.map((r) => {
                            const to = `/review/${r.accession}/${r.panel.code}`;
                            return (
                                <tr key={r._id} className="row-clickable" onClick={() => navigate(to)}>
                                    <td className="cell-primary">
                                        <Link to={to} className="row-link patient-name" onClick={(e) => e.stopPropagation()}>
                                            {patientName(r.patient)}
                                        </Link>
                                        {r.priority === 'urgent' && <span className="urgent"> {t('order.urgent')}</span>}
                                    </td>
                                    <td className="cell-secondary">
                                        <PanelTag panel={r.panel} />
                                        {r.version > 1 && <span className="muted small"> · {t('review.correction')}</span>}
                                    </td>
                                    <td className="hide-sm mono">{r.accession}</td>
                                    <td className="cell-tertiary small">
                                        <div>{t('review.byWhen', { name: r.enteredBy?.name ?? '—', when: formatDateTime(r.submittedAt) })}</div>
                                        {r.enteredByMe && <div className="muted">{t('review.yours')}</div>}
                                    </td>
                                </tr>
                            );
                        })}
                        {rows?.length === 0 && (
                            <tr>
                                <td colSpan={4} className="empty">
                                    {t('review.empty')}
                                </td>
                            </tr>
                        )}
                    </tbody>
                </table>
            </section>
        </>
    );
}
