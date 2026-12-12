import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { t } from '../i18n';
import { fetchPatientReport, markReportPrinted } from '../lib/api';
import { ageText, formatDate, formatDay, formatFullDateTime, patientName, sexLabel } from '../lib/lis';
import { rangeText } from '@scopex/shared/flags';

// The patient report: released results only, laid out for A4 or Letter.
// Opening it and printing it are both recorded in the audit log.
export default function PatientReportPage() {
    const { accession } = useParams();
    const [data, setData] = useState(null);
    const [error, setError] = useState(false);

    useEffect(() => {
        fetchPatientReport(accession)
            .then(setData)
            .catch(() => setError(true));
    }, [accession]);

    if (error) return <p className="labels-toolbar">{t('order.loadError')}</p>;
    if (!data) return <p className="labels-toolbar muted">{t('common.loading')}</p>;

    const { lab, order, patient, tests, attachments = [], imported } = data;
    const released = tests.filter((x) => x.released);
    const pending = tests.filter((x) => !x.released);
    const collected = tests.map((x) => x.specimen?.collectedAt).filter(Boolean).sort()[0];
    const received = tests.map((x) => x.specimen?.receivedAt).filter(Boolean).sort()[0];

    const print = () => {
        window.print();
        markReportPrinted(accession).catch(() => {});
    };

    return (
        <div className="report-page">
            {/* No size: the printer's paper (A4 or Letter) decides. */}
            <style>{'@page { margin: 15mm 14mm; }'}</style>
            <div className="labels-toolbar">
                <Link to={`/orders/${accession}`} className="btn btn-ghost">
                    {t('common.back')}
                </Link>
                <span className="muted">{t('report.summary', { count: released.length, total: tests.length })}</span>
                <button type="button" className="btn btn-primary" onClick={print} disabled={!released.length} autoFocus>
                    {t('report.print')}
                </button>
            </div>

            <article className="report-sheet">
                <header className="report-lab">
                    <div>
                        <div className="report-lab-name">{lab.labName || t('report.labNameMissing')}</div>
                        {lab.address && <div className="report-lab-line">{lab.address}</div>}
                        {lab.phone && <div className="report-lab-line">{lab.phone}</div>}
                    </div>
                    <div className="report-title">{t('report.title')}</div>
                </header>

                <section className="report-meta">
                    <dl>
                        <div>
                            <dt>{t('order.patient')}</dt>
                            <dd className="report-strong">{patientName(patient)}</dd>
                        </div>
                        <div>
                            <dt>{t('patient.mrn')}</dt>
                            <dd>{patient.mrn}</dd>
                        </div>
                        <div>
                            <dt>{t('patient.dob')}</dt>
                            <dd>
                                {formatDay(patient.dob)}
                                {patient.dob && ` (${ageText(patient.dob)})`}
                            </dd>
                        </div>
                        <div>
                            <dt>{t('patient.sex')}</dt>
                            <dd>{sexLabel(patient.sex)}</dd>
                        </div>
                    </dl>
                    <dl>
                        <div>
                            <dt>{t('order.accession')}</dt>
                            <dd className="report-strong">{order.accession}</dd>
                        </div>
                        <div>
                            <dt>{t('order.clinician')}</dt>
                            <dd>{order.clinician || '—'}</dd>
                        </div>
                        <div>
                            <dt>{t('report.collected')}</dt>
                            <dd>{(imported ? formatDate : formatFullDateTime)(collected)}</dd>
                        </div>
                        <div>
                            <dt>{t('report.received')}</dt>
                            <dd>{(imported ? formatDate : formatFullDateTime)(received)}</dd>
                        </div>
                    </dl>
                </section>

                {imported && (
                    <div className="report-corrected" role="note">
                        <strong>{t('order.importedRecord')}</strong> {t('report.importedDetail', { id: imported.externalId })}
                    </div>
                )}

                {released.map(({ panel, version, corrected, originalReleasedAt }) => (
                    <section key={panel.code} className="report-test">
                        <h2>{panel.name}</h2>
                        {corrected && (
                            <div className="report-corrected" role="note">
                                <strong>{t('report.corrected')}</strong>{' '}
                                {t('report.correctedDetail', { when: formatFullDateTime(originalReleasedAt), reason: version.correctionReason })}
                            </div>
                        )}
                        <table className="report-table">
                            <thead>
                                <tr>
                                    <th>{t('results.test')}</th>
                                    <th>{t('results.result')}</th>
                                    <th>{t('report.flag')}</th>
                                    <th>{t('report.units')}</th>
                                    <th>{t('results.range')}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {version.values.map((v) => (
                                    <tr key={v.key} className={v.flag && v.flag !== 'N' ? 'report-flagged' : undefined}>
                                        <td>{v.label ?? v.key}</td>
                                        <td className={v.type === 'longtext' ? 'report-long' : 'report-value'}>{v.value}</td>
                                        <td className="report-flag">
                                            {v.flag && v.flag !== 'N' ? v.flag : ''}
                                            {v.flag && v.flag !== 'N' && v.flagComputed ? '*' : ''}
                                        </td>
                                        <td>{v.unit ?? ''}</td>
                                        <td>{rangeText(v.refRange)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                        {version.comment && <p className="report-comment">{version.comment}</p>}
                        <p className="report-sign">
                            {t(version.source === 'historical' ? 'report.importedLine' : version.signature ? 'report.signedLine' : 'report.verifiedLine', {
                                entered: version.enteredBy?.name ?? '—',
                                verified: version.verifiedBy?.name ?? '—',
                                when: (version.source === 'historical' ? formatDate : formatFullDateTime)(version.verifiedAt),
                            })}
                        </p>
                    </section>
                ))}

                {pending.length > 0 && (
                    <section className="report-test">
                        <h2>{t('report.toFollow')}</h2>
                        <ul className="report-pending">
                            {pending.map(({ panel, specimen }) => (
                                <li key={panel.code}>
                                    {panel.name}
                                    {specimen?.status === 'rejected' && ` · ${t('report.specimenRejected', { reason: specimen.rejectReason ?? '' })}`}
                                </li>
                            ))}
                        </ul>
                    </section>
                )}

                {attachments.length > 0 && (
                    <section className="report-test">
                        <h2>{t('report.attachments')}</h2>
                        <ul className="report-pending">
                            {attachments.map((a, i) => (
                                <li key={i}>
                                    {a.filename}
                                    {a.panelCode && ` · ${a.panelCode}`}
                                </li>
                            ))}
                        </ul>
                    </section>
                )}

                <footer className="report-footer">
                    <p className="report-legend">{t('report.legend')}</p>
                    {released.some(({ version }) => version.values.some((v) => v.flagComputed && v.flag && v.flag !== 'N')) && <p className="report-legend">{t('report.flagComputed')}</p>}
                    {lab.reportFooter && <p>{lab.reportFooter}</p>}
                    <p>{t('report.printedBy', { when: formatFullDateTime(new Date()) })}</p>
                </footer>
            </article>
        </div>
    );
}
