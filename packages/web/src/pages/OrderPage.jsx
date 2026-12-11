import { useCallback, useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { t } from '../i18n';
import { cancelOrder, collectSpecimen, correctReport, errorMessage, fetchOrder, receiveSpecimen, rejectSpecimen, sendOrderResults } from '../lib/api';
import { ageText, currentVersion, formatDate, formatDateTime, formatDay, patientName, printedBarcode, releasedVersion, reportState, sexLabel } from '../lib/lis';
import { authClient } from '../lib/auth';
import OrderDocuments from '../components/OrderDocuments';
import PanelTag from '../components/PanelTag';
import ReasonDrawer from '../components/ReasonDrawer';
import ResultEntryDrawer from '../components/ResultEntryDrawer';
import StatusBadge, { DELIVERY_TONES } from '../components/StatusBadge';
import { useToast } from '../components/Toast';

export default function OrderPage() {
    const { accession } = useParams();
    const [params] = useSearchParams();
    const notify = useToast();
    const [detail, setDetail] = useState(null);
    const [error, setError] = useState(null);
    // { kind: 'cancel' }, { kind: 'reject', specimen } or { kind: 'correct', panel, report }
    const [reasonFor, setReasonFor] = useState(null);
    const [busy, setBusy] = useState(null);
    const [resultsFor, setResultsFor] = useState(null); // panel code
    const { data: session } = authClient.useSession();
    const canVerify = ['verifier', 'admin'].includes(session?.user.role);
    const closeResults = useCallback(() => setResultsFor(null), []);

    const load = useCallback(() => {
        fetchOrder(accession)
            .then(setDetail)
            .catch((err) => setError(err?.response?.status === 404 ? 'notFound' : 'loadError'));
    }, [accession]);
    useEffect(load, [load]);

    if (error) {
        return (
            <div className="page-header">
                <div>
                    <h1>{t(`order.${error}`)}</h1>
                    <p className="page-lede">
                        <Link to="/">{t('order.backToWorklist')}</Link>
                    </p>
                </div>
            </div>
        );
    }
    if (!detail) return <p className="muted">{t('common.loading')}</p>;

    const { order, patient, specimens, reports = [], imported, emr, deliveries = [] } = detail;
    const isAdmin = session?.user.role === 'admin';
    const cancelled = order.status === 'cancelled';
    const anyReleased = reports.some((r) => releasedVersion(r));

    const sendResults = async () => {
        setBusy('send-results');
        try {
            const res = await sendOrderResults(order.accession);
            notify(t('order.resultsQueued', { count: res.queued }));
            load();
        } catch (err) {
            notify(errorMessage(err, t('common.failed')), 'error');
        } finally {
            setBusy(null);
        }
    };

    const act = async (specimen, action) => {
        setBusy(specimen._id);
        try {
            if (action === 'collect') await collectSpecimen(specimen._id);
            if (action === 'receive') await receiveSpecimen(specimen._id);
            notify(t(action === 'receive' ? 'specimen.received' : 'specimen.collected', { barcode: printedBarcode(specimen.barcode) }));
            load();
        } catch (err) {
            notify(errorMessage(err, t('common.failed')), 'error');
        } finally {
            setBusy(null);
        }
    };

    const submitReason = async (reason) => {
        try {
            if (reasonFor.kind === 'cancel') {
                setDetail(await cancelOrder(order.accession, reason));
                notify(t('order.cancelled', { accession: order.accession }));
            } else if (reasonFor.kind === 'correct') {
                await correctReport(order.accession, reasonFor.panel.code, reason, reasonFor.report.rev);
                notify(t('results.correctionStarted', { test: reasonFor.panel.name }));
                setResultsFor(reasonFor.panel.code);
                load();
            } else {
                await rejectSpecimen(reasonFor.specimen._id, reason);
                notify(t('specimen.rejected', { barcode: printedBarcode(reasonFor.specimen.barcode) }));
                load();
            }
            setReasonFor(null);
        } catch (err) {
            notify(errorMessage(err, t('common.failed')), 'error');
        }
    };

    return (
        <>
            <nav className="crumbs" aria-label={t('common.breadcrumb')}>
                <Link to="/">{t('worklist.title')}</Link> <span aria-hidden="true">/</span> <span className="mono">{order.accession}</span>
            </nav>
            <div className="page-header">
                <div>
                    <h1 className="title-row">
                        <span>{t('order.title', { accession: order.accession })}</span>
                        <StatusBadge status={order.status} />
                        {order.priority === 'urgent' && <span className="urgent">{t('order.urgent')}</span>}
                    </h1>
                    <p className="page-lede">{imported ? t('order.importedOn', { when: formatDate(order.createdAt) }) : t('order.orderedBy', { name: order.createdBy?.name ?? '—', when: formatDateTime(order.createdAt) })}</p>
                </div>
                <div className="header-actions">
                    {!cancelled && order.status !== 'completed' && !anyReleased && (
                        <button type="button" className="btn btn-ghost" onClick={() => setReasonFor({ kind: 'cancel' })}>
                            {t('order.cancel')}
                        </button>
                    )}
                    {anyReleased && (
                        <Link to={`/print/report/${order.accession}`} className="btn btn-ghost">
                            {t('order.printReport')}
                        </Link>
                    )}
                    {!cancelled && (
                        <Link to={`/print/labels/${order.accession}`} className="btn btn-primary">
                            {t('order.printLabels')}
                        </Link>
                    )}
                </div>
            </div>

            {params.get('created') && !cancelled && (
                <div className="banner banner-info" role="status">
                    {t('order.createdBanner')}
                    <Link to={`/print/labels/${order.accession}`} className="btn btn-primary btn-sm">
                        {t('order.printLabels')}
                    </Link>
                </div>
            )}
            {cancelled && (
                <div className="banner banner-neutral" role="status">
                    {t('order.cancelledBanner', { name: order.cancelledBy?.name ?? '—', when: formatDateTime(order.cancelledAt), reason: order.cancelReason })}
                </div>
            )}

            {imported && (
                <div className="banner banner-neutral" role="note">
                    <span>
                        <strong>{t('order.importedRecord')}</strong> {t('order.importedDetail', { id: imported.externalId, file: imported.fileName ?? '—', when: formatDateTime(imported.importedAt), name: imported.importedBy ?? '—' })}
                    </span>
                </div>
            )}

            <div className="detail-grid">
                <section className="card card-pad" aria-labelledby="sec-patient">
                    <div className="card-title-row">
                        <h2 id="sec-patient" className="card-title">
                            {t('order.patient')}
                        </h2>
                        <Link to={`/patients/${patient._id}`} className="small">
                            {t('patient.open')}
                        </Link>
                    </div>
                    <p className="patient-name big-name">{patientName(patient)}</p>
                    <dl className="meta-grid">
                        <div>
                            <dt>{t('patient.mrn')}</dt>
                            <dd className="mono">{patient.mrn}</dd>
                        </div>
                        <div>
                            <dt>{t('patient.dob')}</dt>
                            <dd>
                                {formatDay(patient.dob)}
                                {patient.dob && <span className="muted"> ({ageText(patient.dob)})</span>}
                            </dd>
                        </div>
                        <div>
                            <dt>{t('patient.sex')}</dt>
                            <dd>{sexLabel(patient.sex)}</dd>
                        </div>
                    </dl>
                </section>

                <section className="card card-pad" aria-labelledby="sec-order">
                    <h2 id="sec-order" className="card-title">
                        {t('order.details')}
                    </h2>
                    <div className="tag-list">
                        {order.panels.map((p) => (
                            <PanelTag key={p.code} panel={p} />
                        ))}
                    </div>
                    <dl className="meta-grid">
                        <div>
                            <dt>{t('order.clinician')}</dt>
                            <dd>{order.clinician || '—'}</dd>
                        </div>
                        <div>
                            <dt>{t('order.priority')}</dt>
                            <dd>{t(`order.priority.${order.priority}`)}</dd>
                        </div>
                        {emr && (
                            <div>
                                <dt>{t('order.placerNumbers')}</dt>
                                <dd className="small">
                                    <span className="block muted">{t('order.fromEmr', { name: emr.name || '—' })}</span>
                                    {emr.placerTests.map((p) => (
                                        <span key={p.placer} className="block">
                                            <span className="mono">{p.placer}</span> · {p.panel}
                                        </span>
                                    ))}
                                </dd>
                            </div>
                        )}
                    </dl>
                    {order.notes && <p className="notes">{order.notes}</p>}
                </section>
            </div>

            <section className="card table-card" aria-labelledby="sec-specimens">
                <div className="card-head">
                    <h2 id="sec-specimens" className="card-title">
                        {t('order.specimens')}
                    </h2>
                </div>
                <table className="table table-stack table-stack-actions">
                    <thead>
                        <tr>
                            <th>{t('specimen.barcode')}</th>
                            <th>{t('specimen.container')}</th>
                            <th>{t('order.status')}</th>
                            <th className="hide-sm">{t('specimen.history')}</th>
                            <th aria-label={t('common.actions')} />
                        </tr>
                    </thead>
                    <tbody>
                        {specimens.map((s) => (
                            <tr key={s._id}>
                                <td className="cell-primary">
                                    <span className="mono">{printedBarcode(s.barcode)}</span>
                                </td>
                                <td className="cell-secondary">
                                    <div>{s.containerType}</div>
                                    <div className="muted small">{s.panelCodes.join(', ')}</div>
                                </td>
                                <td className="cell-tertiary">
                                    <StatusBadge status={s.status} />
                                </td>
                                <td className="hide-sm small">
                                    <SpecimenHistory specimen={s} imported={Boolean(imported)} />
                                </td>
                                <td className="cell-action">
                                    {!cancelled && (
                                        <div className="row-actions">
                                            {s.status === 'awaiting_collection' && (
                                                <button type="button" className="btn btn-ghost btn-sm" disabled={busy === s._id} onClick={() => act(s, 'collect')}>
                                                    {t('specimen.collect')}
                                                </button>
                                            )}
                                            {(s.status === 'awaiting_collection' || s.status === 'collected') && (
                                                <button type="button" className="btn btn-primary btn-sm" disabled={busy === s._id} onClick={() => act(s, 'receive')}>
                                                    {t('specimen.receive')}
                                                </button>
                                            )}
                                            {s.status !== 'rejected' && !reports.some((r) => r.releasedAt && s.panelCodes.includes(r.panel.code)) && (
                                                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setReasonFor({ kind: 'reject', specimen: s })}>
                                                    {t('specimen.reject')}
                                                </button>
                                            )}
                                        </div>
                                    )}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </section>

            <section className="card table-card" aria-labelledby="sec-results">
                <div className="card-head">
                    <h2 id="sec-results" className="card-title">
                        {t('order.results')}
                    </h2>
                </div>
                <table className="table table-stack table-stack-actions">
                    <thead>
                        <tr>
                            <th>{t('order.tests')}</th>
                            <th>{t('results.progress')}</th>
                            <th>{t('order.status')}</th>
                            <th aria-label={t('common.actions')} />
                        </tr>
                    </thead>
                    <tbody>
                        {order.panels.map((panel) => {
                            const report = reports.find((r) => r.panel.code === panel.code);
                            const state = reportState(report);
                            const specimen = specimens.find((s) => s.panelCodes.includes(panel.code));
                            const canEnter = !cancelled && specimen?.status === 'received' && ['not_started', 'draft', 'correcting'].includes(state);
                            return (
                                <tr key={panel.code}>
                                    <td className="cell-primary">
                                        <PanelTag panel={panel} />
                                    </td>
                                    <td className="cell-secondary small">
                                        <ResultProgress report={report} specimen={specimen} />
                                    </td>
                                    <td className="cell-tertiary">
                                        <StatusBadge status={state} />
                                    </td>
                                    <td className="cell-action">
                                        <div className="row-actions">
                                            {canEnter && (
                                                <button type="button" className="btn btn-primary btn-sm" onClick={() => setResultsFor(panel.code)}>
                                                    {state === 'not_started' ? t('results.enter') : t('results.continue')}
                                                </button>
                                            )}
                                            {state === 'awaiting_review' && canVerify && (
                                                <Link to={`/review/${order.accession}/${panel.code}`} className="btn btn-primary btn-sm">
                                                    {t('review.open')}
                                                </Link>
                                            )}
                                            {(state === 'awaiting_review' || state === 'released') && (
                                                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setResultsFor(panel.code)}>
                                                    {t('results.view')}
                                                </button>
                                            )}
                                            {state === 'released' && !cancelled && (
                                                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setReasonFor({ kind: 'correct', panel, report })}>
                                                    {t('results.correct')}
                                                </button>
                                            )}
                                        </div>
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </section>

            {(deliveries.length > 0 || (isAdmin && anyReleased && emr)) && (
                <section className="card table-card" aria-labelledby="sec-deliveries">
                    <div className="card-head">
                        <h2 id="sec-deliveries" className="card-title">
                            {t('order.sentToEmr')}
                        </h2>
                        {isAdmin && anyReleased && (
                            <button type="button" className="btn btn-ghost btn-sm" onClick={sendResults} disabled={busy === 'send-results'}>
                                {t('order.sendResults')}
                            </button>
                        )}
                    </div>
                    {deliveries.length > 0 && (
                        <table className="table table-stack">
                            <thead>
                                <tr>
                                    <th scope="col">{t('interfaces.name')}</th>
                                    <th scope="col">{t('interfaces.test')}</th>
                                    <th scope="col">{t('order.status')}</th>
                                    <th scope="col">{t('interfaces.when')}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {deliveries.map((d) => (
                                    <tr key={d._id}>
                                        <td data-label={t('interfaces.name')}>{d.endpointName || '—'}</td>
                                        <td data-label={t('interfaces.test')}>
                                            {d.panel}
                                            {d.version > 1 && <span className="muted small"> · {t('delivery.version', { n: d.version })}</span>}
                                        </td>
                                        <td data-label={t('order.status')}>
                                            <StatusBadge status={d.status} prefix="deliveryStatus" tones={DELIVERY_TONES} />
                                            {['failed', 'rejected', 'pending'].includes(d.status) && d.lastError && <span className="muted small block">{d.lastError}</span>}
                                        </td>
                                        <td data-label={t('interfaces.when')} className="small nowrap">
                                            {formatDateTime(d.doneAt ?? d.failedAt ?? d.queuedAt)}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                </section>
            )}

            <OrderDocuments order={order} isAdmin={isAdmin} />

            <ResultEntryDrawer accession={order.accession} code={resultsFor} onClose={closeResults} onChanged={load} />

            <ReasonDrawer
                request={reasonFor}
                onClose={() => setReasonFor(null)}
                onSubmit={submitReason}
                title={
                    reasonFor?.kind === 'cancel'
                        ? t('order.cancelTitle', { accession: order.accession })
                        : reasonFor?.kind === 'correct'
                          ? t('results.correctTitle', { test: reasonFor.panel.name })
                          : t('specimen.rejectTitle')
                }
                subtitle={
                    reasonFor?.kind === 'reject'
                        ? `${printedBarcode(reasonFor.specimen.barcode)} · ${reasonFor.specimen.containerType}`
                        : reasonFor?.kind === 'correct'
                          ? t('results.correctHelp')
                          : undefined
                }
                action={reasonFor?.kind === 'cancel' ? t('order.cancel') : reasonFor?.kind === 'correct' ? t('results.correct') : t('specimen.reject')}
                tone={reasonFor?.kind === 'correct' ? 'primary' : 'danger'}
            />
        </>
    );
}

// Who entered and verified the current results, or what they're waiting for.
function ResultProgress({ report, specimen }) {
    const v = currentVersion(report);
    const released = releasedVersion(report);
    const lines = [
        !report && specimen?.status !== 'received' && t(specimen?.status === 'rejected' ? 'results.specimenRejectedShort' : 'results.waitingForSpecimen'),
        v && v.n > 1 && t('results.version', { n: v.n }),
        v?.source?.kind === 'instrument' && v.source.instrument && t('results.fromInstrument', { name: v.source.instrument }),
        v?.submittedAt &&
            (v.source?.kind === 'historical' ? t('results.importedBy', { name: v.enteredBy?.name ?? '—' }) : t('results.enteredBy', { name: v.enteredBy?.name ?? '—', when: formatDateTime(v.submittedAt) })),
        released && t('results.verifiedBy', { name: released.verifiedBy?.name ?? '—', when: (released.source?.kind === 'historical' ? formatDate : formatDateTime)(released.verifiedAt) }),
    ].filter(Boolean);
    return lines.length ? (
        <ul className="history">
            {lines.map((line) => (
                <li key={line}>{line}</li>
            ))}
        </ul>
    ) : (
        <span className="muted">—</span>
    );
}

function SpecimenHistory({ specimen: s, imported }) {
    // Imported specimens have a day, but no time and no one who handled them here.
    const steps = [
        s.collectedAt && (imported ? t('specimen.collectedOn', { when: formatDate(s.collectedAt) }) : t('specimen.collectedBy', { name: s.collectedBy?.name ?? '—', when: formatDateTime(s.collectedAt) })),
        s.receivedAt && !imported && t('specimen.receivedBy', { name: s.receivedBy?.name ?? '—', when: formatDateTime(s.receivedAt) }),
        s.rejectedAt && t('specimen.rejectedBy', { name: s.rejectedBy?.name ?? '—', when: formatDateTime(s.rejectedAt), reason: s.rejectReason }),
        s.labelsPrinted > 0 && t('specimen.labelsPrinted', { count: s.labelsPrinted }),
    ].filter(Boolean);
    return steps.length ? (
        <ul className="history">
            {steps.map((line) => (
                <li key={line}>{line}</li>
            ))}
        </ul>
    ) : (
        <span className="muted">—</span>
    );
}
