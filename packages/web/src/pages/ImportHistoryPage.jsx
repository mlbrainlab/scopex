import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { t } from '../i18n';
import { attachmentUrl, fetchImport, fetchImports } from '../lib/api';
import { authClient } from '../lib/auth';
import { formatDateTime } from '../lib/lis';

const STATUS_CLASS = { imported: 'status-good', skipped: 'status-neutral', failed: 'status-danger' };

// Past imports, and one import row by row.
export default function ImportHistoryPage() {
    const { id } = useParams();
    return id ? <ImportDetail id={id} /> : <ImportList />;
}

function ImportList() {
    const [batches, setBatches] = useState(null);
    const [error, setError] = useState(false);
    useEffect(() => {
        fetchImports().then(setBatches, () => setError(true));
    }, []);

    return (
        <>
            <div className="page-header">
                <div>
                    <nav className="crumbs" aria-label={t('common.breadcrumb')}>
                        <Link to="/imports">{t('import.title')}</Link>
                    </nav>
                    <h1>{t('import.history')}</h1>
                    <p className="page-lede">{t('import.historyLede')}</p>
                </div>
            </div>
            {error && <p className="banner banner-error">{t('common.failed')}</p>}
            {!batches && !error && <p className="muted">{t('common.loading')}</p>}
            {batches?.length === 0 && <p className="empty">{t('import.noHistory')}</p>}
            {batches?.length > 0 && (
                <section className="card table-card">
                    <div className="table-scroll">
                        <table className="table">
                            <thead>
                                <tr>
                                    <th scope="col">{t('import.when')}</th>
                                    <th scope="col">{t('import.fileColumn')}</th>
                                    <th scope="col">{t('import.kindColumn')}</th>
                                    <th scope="col">{t('import.by')}</th>
                                    <th scope="col">{t('import.outcome')}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {batches.map((b) => (
                                    <tr key={b._id}>
                                        <td className="nowrap">
                                            <Link className="text-link" to={`/imports/history/${b._id}`}>{formatDateTime(b.createdAt)}</Link>
                                        </td>
                                        <td className="mono small">{b.fileName}</td>
                                        <td className="nowrap">{t(`import.kind.${b.kind}.short`)}</td>
                                        <td>{b.createdBy?.name}</td>
                                        <td className="small">{b.status === 'done' ? t('import.counts', b.counts ?? {}) : t('import.unfinished')}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </section>
            )}
        </>
    );
}

function ImportDetail({ id }) {
    const { data: session } = authClient.useSession();
    const isAdmin = session?.user.role === 'admin';
    const [data, setData] = useState(null);
    const [error, setError] = useState(false);
    useEffect(() => {
        fetchImport(id).then(setData, () => setError(true));
    }, [id]);

    if (error) return <p className="banner banner-error">{t('import.notFound')}</p>;
    if (!data) return <p className="muted">{t('common.loading')}</p>;
    const { batch, rows } = data;

    return (
        <>
            <div className="page-header">
                <div>
                    <nav className="crumbs" aria-label={t('common.breadcrumb')}>
                        <Link to="/imports">{t('import.title')}</Link> / <Link to="/imports/history">{t('import.history')}</Link>
                    </nav>
                    <h1 className="mono">{batch.fileName}</h1>
                    <p className="page-lede">
                        {t(`import.kind.${batch.kind}`)} · {batch.createdBy?.name} · {formatDateTime(batch.createdAt)}
                    </p>
                </div>
            </div>
            <section className="card card-pad">
                <dl className="meta-grid">
                    <div>
                        <dt>{t('import.outcome')}</dt>
                        <dd>{batch.status === 'done' ? t('import.counts', batch.counts ?? {}) : t('import.unfinished')}</dd>
                    </div>
                    <div>
                        <dt>{t('import.rowsInFile')}</dt>
                        <dd>{batch.rowCount}</dd>
                    </div>
                    {batch.fileSha256 && (
                        <div>
                            <dt>{t('import.fileHash')}</dt>
                            <dd className="audit-hash hash-text">{batch.fileSha256}</dd>
                            <dd className="muted small">{t(batch.hashFrom === 'server' ? 'import.hashFrom.server' : 'import.hashFrom.browser')}</dd>
                        </div>
                    )}
                    {batch.attachment && isAdmin && (
                        <div>
                            <dt>{t('import.sourceFile')}</dt>
                            <dd>
                                <a className="text-link" href={attachmentUrl(batch.attachment)}>
                                    {batch.fileName}
                                </a>
                            </dd>
                        </div>
                    )}
                </dl>
            </section>
            <section className="card table-card" aria-labelledby="history-rows">
                <div className="card-head">
                    <h2 id="history-rows" className="card-title">
                        {t('import.rows')}
                    </h2>
                </div>
                {rows.length === 0 ? (
                    <p className="empty">{t('import.noRows')}</p>
                ) : (
                    <div className="table-scroll">
                        <table className="table">
                            <thead>
                                <tr>
                                    <th scope="col">{t('import.row')}</th>
                                    <th scope="col">{t('order.accession')}</th>
                                    <th scope="col">{t('order.status')}</th>
                                    <th scope="col">{t('import.details')}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map((r) => (
                                    <tr key={r._id} className={r.status === 'failed' ? 'row-error' : undefined}>
                                        <td className="nowrap mono">{r.rows.length > 3 ? `${r.rows[0]}–${r.rows.at(-1)}` : r.rows.join(', ')}</td>
                                        <td>
                                            {r.accession ? <Link className="text-link" to={`/orders/${r.accession}`}>{r.accession}</Link> : ''}
                                            {r.panels?.length > 0 && <span className="muted small"> · {r.panels.join(', ')}</span>}
                                        </td>
                                        <td>
                                            <span className={`status ${STATUS_CLASS[r.status]}`}>{t(`import.status.${r.status}`)}</span>
                                        </td>
                                        <td className="small">{r.reason}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </section>
        </>
    );
}
