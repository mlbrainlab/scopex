import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { t } from '../i18n';
import { errorMessage, fetchReport, sendBackReport, verifyReport } from '../lib/api';
import { ageText, currentVersion, formatDateTime, formatDay, formatFullDateTime, patientName, reportState, sexLabel } from '../lib/lis';
import { isCritical } from '@scopex/shared/flags';
import ReasonDrawer from '../components/ReasonDrawer';
import SignDrawer from '../components/SignDrawer';
import ResultsTable from '../components/ResultsTable';
import StatusBadge from '../components/StatusBadge';
import { useToast } from '../components/Toast';

// One test's results as a verifier sees them: values, flags, the patient's
// previous result and who entered them. Verify and release, or send back.
export default function ReviewPage() {
    const { accession, code } = useParams();
    const navigate = useNavigate();
    const notify = useToast();
    const [data, setData] = useState(null);
    const [error, setError] = useState(null);
    const [sendingBack, setSendingBack] = useState(false);
    const [signing, setSigning] = useState(false);
    const [busy, setBusy] = useState(false);

    const load = useCallback(() => {
        fetchReport(accession, code)
            .then(setData)
            .catch((err) => setError(err?.response?.status === 404 ? 'notFound' : 'loadError'));
    }, [accession, code]);
    useEffect(load, [load]);

    if (error) {
        return (
            <div className="page-header">
                <div>
                    <h1>{t(`review.${error}`)}</h1>
                    <p className="page-lede">
                        <Link to="/review">{t('review.backToQueue')}</Link>
                    </p>
                </div>
            </div>
        );
    }
    if (!data) return <p className="muted">{t('common.loading')}</p>;

    const { report, patient, order, previous, panel } = data;
    const version = currentVersion(report);
    const waiting = report?.status === 'awaiting_review';
    const ownEntry = data.enteredByMe && data.twoPersonVerification;
    const critical = (version?.values ?? []).filter((v) => isCritical(v.flag));

    // Resolves to null when released, or to a message for the signing drawer
    // when the password was wrong.
    const verify = async (password) => {
        setBusy(true);
        try {
            await verifyReport(accession, code, report.rev, password);
            notify(t('review.released', { test: panel?.name ?? code, accession }));
            navigate('/review');
            return null;
        } catch (err) {
            const body = err?.response?.data;
            if (body?.code === 'wrong_password') return t('sign.wrong', { count: body.attemptsLeft ?? 0 });
            setSigning(false);
            notify(errorMessage(err, t('common.failed')), 'error');
            load();
            return null;
        } finally {
            setBusy(false);
        }
    };
    const startVerify = () => (data.signAtVerification ? setSigning(true) : verify());

    const sendBack = async (comment) => {
        try {
            await sendBackReport(accession, code, comment, report.rev);
            notify(t('review.sentBack', { test: panel?.name ?? code }));
            navigate('/review');
        } catch (err) {
            notify(errorMessage(err, t('common.failed')), 'error');
            setSendingBack(false);
            load();
        }
    };

    return (
        <>
            <nav className="crumbs" aria-label={t('common.breadcrumb')}>
                <Link to="/review">{t('review.title')}</Link> <span aria-hidden="true">/</span>{' '}
                <Link to={`/orders/${accession}`} className="mono">
                    {accession}
                </Link>
            </nav>
            <div className="page-header">
                <div>
                    <h1 className="title-row">
                        <span>{panel?.name ?? code}</span>
                        <StatusBadge status={reportState(report)} />
                        {order.priority === 'urgent' && <span className="urgent">{t('order.urgent')}</span>}
                    </h1>
                    <p className="page-lede">
                        <strong className="patient-name">{patientName(patient)}</strong> · <span className="mono">{patient.mrn}</span> · {sexLabel(patient.sex)}
                        {patient.dob && (
                            <>
                                {' '}
                                · {formatDay(patient.dob)} ({ageText(patient.dob)})
                            </>
                        )}
                    </p>
                </div>
                {waiting && (
                    <div className="header-actions">
                        <button type="button" className="btn btn-ghost" onClick={() => setSendingBack(true)}>
                            {t('review.sendBack')}
                        </button>
                        {!ownEntry && (
                            <button type="button" className="btn btn-primary" disabled={busy} onClick={startVerify}>
                                {t('review.verify')}
                            </button>
                        )}
                    </div>
                )}
            </div>

            {!waiting && (
                <div className="banner banner-neutral" role="status">
                    {t('review.notWaiting')}
                    <Link to={`/orders/${accession}`} className="btn btn-ghost btn-sm">
                        {t('review.openOrder')}
                    </Link>
                </div>
            )}
            {waiting && ownEntry && (
                <div className="banner banner-info" role="status">
                    {t('review.ownEntry')}
                </div>
            )}
            {critical.length > 0 && (
                <div className="banner banner-error" role="alert">
                    {t('review.critical', { tests: critical.map((v) => v.label ?? v.key).join(', ') })}
                </div>
            )}
            {version?.correctionReason && (
                <div className="banner banner-info" role="status">
                    {t('results.correctionOf', { n: version.n - 1, reason: version.correctionReason })}
                </div>
            )}

            <section className="card table-card" aria-labelledby="sec-values">
                <div className="card-head">
                    <h2 id="sec-values" className="card-title">
                        {t('order.results')}
                    </h2>
                    <span className="muted small">
                        {version?.submittedAt && t('results.enteredBy', { name: version.enteredBy?.name ?? '—', when: formatDateTime(version.submittedAt) })}
                    </span>
                </div>
                <ResultsTable values={version?.values} previous={previous} />
                {previous && (
                    <p className="muted small card-pad">
                        {t('review.previousFrom', { accession: previous.accession, when: formatFullDateTime(previous.releasedAt) })}
                    </p>
                )}
            </section>
            {version?.comment && (
                <section className="card card-pad" aria-labelledby="sec-comment">
                    <h2 id="sec-comment" className="card-title">
                        {t('results.comment')}
                    </h2>
                    <p className="notes">{version.comment}</p>
                </section>
            )}

            <SignDrawer open={signing} onClose={() => setSigning(false)} onSign={verify} subtitle={`${panel?.name ?? code} · ${accession}`} />

            <ReasonDrawer
                request={sendingBack || null}
                onClose={() => setSendingBack(false)}
                onSubmit={sendBack}
                title={t('review.sendBackTitle')}
                subtitle={t('review.sendBackHelp')}
                action={t('review.sendBack')}
                label={t('review.commentLabel')}
                tone="primary"
                maxLength={1000}
            />
        </>
    );
}
