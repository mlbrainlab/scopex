import { useEffect, useMemo, useRef, useState } from 'react';
import { t } from '../i18n';
import { errorMessage, fetchReport, saveReport, submitReport } from '../lib/api';
import { currentVersion, formatDateTime, patientName, reportState } from '../lib/lis';
import { flagFor, isCritical, pickRange, rangeText } from '../../shared/flags.js';
import Drawer from './Drawer';
import FlagBadge from './FlagBadge';
import ResultsTable from './ResultsTable';
import StatusBadge from './StatusBadge';
import { useToast } from './Toast';

// Results for one test on one order. Editable while they are a draft;
// otherwise shows them read-only with their version history.
export default function ResultEntryDrawer({ accession, code, onClose, onChanged }) {
    const notify = useToast();
    const [data, setData] = useState(null);
    const [values, setValues] = useState({});
    const [comment, setComment] = useState('');
    const [problems, setProblems] = useState({});
    const [busy, setBusy] = useState(false);
    const formRef = useRef(null);
    // Read through a ref, so a new callback from the parent doesn't reload.
    const closeRef = useRef(onClose);
    closeRef.current = onClose;

    useEffect(() => {
        if (!code) return;
        setData(null);
        setProblems({});
        fetchReport(accession, code)
            .then((d) => {
                const v = currentVersion(d.report);
                setValues(Object.fromEntries((v?.values ?? []).map((x) => [x.key, x.value])));
                setComment(v?.comment ?? '');
                setData(d);
            })
            .catch((err) => {
                notify(errorMessage(err, t('common.failed')), 'error');
                closeRef.current();
            });
    }, [accession, code, notify]);

    const analytes = useMemo(() => (data?.panel?.analytes ?? []).filter((a) => a.active !== false), [data]);
    const preview = useMemo(
        () =>
            Object.fromEntries(
                analytes.map((a) => {
                    const range = a.type === 'numeric' ? pickRange(a.refRanges, data.patientContext) : null;
                    return [a.key, { range, flag: flagFor(a, values[a.key], range) }];
                }),
            ),
        [analytes, values, data],
    );

    if (!code) return null;

    const report = data?.report;
    const version = currentVersion(report);
    const state = reportState(report);
    const editable =
        data && (!report || report.status === 'draft') && data.specimen?.status === 'received' && data.order.status !== 'cancelled';
    const critical = analytes.filter((a) => isCritical(preview[a.key]?.flag));

    const setValue = (key, value) => {
        setValues((v) => ({ ...v, [key]: value }));
        setProblems((p) => {
            if (!p[key]) return p;
            const { [key]: _, ...rest } = p;
            return rest;
        });
    };

    const send = async (submit) => {
        setBusy(true);
        try {
            // Only the fields on screen: results the catalogue switched off since are dropped.
            const shown = Object.fromEntries(analytes.filter((a) => a.key in values).map((a) => [a.key, values[a.key]]));
            const body = { values: shown, comment, rev: report?.rev ?? 0 };
            const res = submit ? await submitReport(accession, code, body) : await saveReport(accession, code, body);
            setData((d) => ({ ...d, report: res.report }));
            onChanged?.();
            if (submit) {
                notify(t('results.submitted', { test: data.panel.name }));
                onClose();
            } else {
                notify(t('results.saved'));
            }
        } catch (err) {
            const { code: problem, fields } = err?.response?.data ?? {};
            if (fields?.length) {
                setProblems(Object.fromEntries(fields.map((f) => [f, problem])));
                formRef.current?.querySelector(`[name="${CSS.escape(fields[0])}"]`)?.focus();
            }
            notify(errorMessage(err, t('common.failed')), 'error');
        } finally {
            setBusy(false);
        }
    };

    const footer = editable ? (
        <>
            <button type="button" className="btn btn-ghost" onClick={onClose}>
                {t('common.cancel')}
            </button>
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => send(false)}>
                {t('results.saveDraft')}
            </button>
            <button type="submit" form="result-form" className="btn btn-primary" disabled={busy}>
                {t('results.submit')}
            </button>
        </>
    ) : (
        <button type="button" className="btn btn-ghost" onClick={onClose}>
            {t('common.close')}
        </button>
    );

    return (
        <Drawer
            open
            onClose={onClose}
            width={720}
            title={data ? data.panel?.name ?? code : t('common.loading')}
            subtitle={
                data && (
                    <span className="title-row">
                        <span>
                            {patientName(data.patient)} · <span className="mono">{accession}</span>
                        </span>
                        <StatusBadge status={state} />
                    </span>
                )
            }
            footer={data ? footer : null}
        >
            {!data && <p className="muted">{t('common.loading')}</p>}
            {data && (
                <>
                    {version?.correctionReason && (
                        <div className="banner banner-info" role="status">
                            {t('results.correctionOf', { n: version.n - 1, reason: version.correctionReason })}
                        </div>
                    )}
                    {version?.reviewNotes?.length > 0 && report.status === 'draft' && (
                        <div className="banner banner-warning" role="status">
                            {t('results.sentBack', {
                                name: version.reviewNotes.at(-1).by?.name ?? '—',
                                when: formatDateTime(version.reviewNotes.at(-1).at),
                                comment: version.reviewNotes.at(-1).comment,
                            })}
                        </div>
                    )}
                    {!editable && data.specimen?.status !== 'received' && (!report || report.status === 'draft') && (
                        <div className="banner banner-neutral" role="status">
                            {t(data.specimen?.status === 'rejected' ? 'results.specimenRejected' : 'results.specimenNotReceived')}
                        </div>
                    )}

                    {editable ? (
                        <form
                            id="result-form"
                            ref={formRef}
                            className="stack"
                            onSubmit={(e) => {
                                e.preventDefault();
                                send(true);
                            }}
                        >
                            {critical.length > 0 && (
                                <div className="banner banner-error" role="alert">
                                    {t('results.criticalWarning', { tests: critical.map((a) => a.label).join(', ') })}
                                </div>
                            )}
                            <div className="result-grid">
                                {analytes.map((a) => (
                                    <ResultField key={a.key} analyte={a} value={values[a.key] ?? ''} preview={preview[a.key]} problem={problems[a.key]} onChange={setValue} />
                                ))}
                            </div>
                            <div className="field">
                                <label htmlFor="result-comment">{t('results.comment')}</label>
                                <textarea id="result-comment" className="input" rows={3} value={comment} maxLength={5000} onChange={(e) => setComment(e.target.value)} />
                            </div>
                            <p className="muted small">{t('results.entryHelp')}</p>
                        </form>
                    ) : (
                        report && (
                            <>
                                <ResultsTable values={version?.values} />
                                {version?.comment && <p className="notes">{version.comment}</p>}
                                <VersionHistory report={report} />
                            </>
                        )
                    )}
                </>
            )}
        </Drawer>
    );
}

function ResultField({ analyte: a, value, preview, problem, onChange }) {
    const id = `result-${a.key}`;
    const range = rangeText(preview?.range);
    const describedBy = `${id}-hint`;
    const common = {
        id,
        name: a.key,
        value,
        'aria-invalid': problem ? 'true' : undefined,
        'aria-describedby': describedBy,
        onChange: (e) => onChange(a.key, e.target.value),
    };
    let input;
    if (a.type === 'choice') {
        input = (
            <select className="select" {...common}>
                <option value="">{t('common.choose')}</option>
                {a.choices.map((c) => (
                    <option key={c}>{c}</option>
                ))}
            </select>
        );
    } else if (a.type === 'longtext') {
        input = <textarea className="input" rows={3} maxLength={5000} {...common} />;
    } else {
        input = <input className="input" inputMode={a.type === 'numeric' ? 'decimal' : undefined} autoComplete="off" maxLength={200} {...common} />;
    }
    return (
        <div className={`field result-field${a.type === 'longtext' ? ' result-field-wide' : ''}`}>
            <label htmlFor={id}>
                {a.label} {a.required && <span className="req">*</span>}
            </label>
            <div className="result-input">
                {input}
                {a.unit && <span className="result-unit">{a.unit}</span>}
                <FlagBadge flag={preview?.flag} />
            </div>
            <div id={describedBy} className={problem ? 'field-error' : 'muted small'}>
                {problem ? t(`results.problem.${problem}`) : range && t('results.rangeHint', { range })}
            </div>
        </div>
    );
}

function VersionHistory({ report }) {
    return (
        <>
            <h3 className="section-title">{t('results.history')}</h3>
            <ol className="history version-history">
                {[...report.versions].reverse().map((v) => (
                    <li key={v.n}>
                        <strong>{t('results.version', { n: v.n })}</strong>
                        {v.correctionReason && <span> · {t('results.correctionReason', { reason: v.correctionReason })}</span>}
                        {v.submittedAt && <div>{t('results.enteredBy', { name: v.enteredBy?.name ?? '—', when: formatDateTime(v.submittedAt) })}</div>}
                        {v.verifiedAt && <div>{t('results.verifiedBy', { name: v.verifiedBy?.name ?? '—', when: formatDateTime(v.verifiedAt) })}</div>}
                        {(v.reviewNotes ?? []).map((note) => (
                            <div key={String(note.at)} className="muted">
                                {t('results.sentBack', { name: note.by?.name ?? '—', when: formatDateTime(note.at), comment: note.comment })}
                            </div>
                        ))}
                    </li>
                ))}
            </ol>
        </>
    );
}
