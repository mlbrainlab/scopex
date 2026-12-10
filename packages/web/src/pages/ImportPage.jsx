import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { DATE_FORMATS } from '@scopex/shared/cells';
import { t } from '../i18n';
import { authClient } from '../lib/auth';
import { commitImport, errorMessage, fetchImportMappings, fetchPanels, finishImport, previewImport, saveImportMapping, startImport } from '../lib/api';
import { ImportFileError, readImportFile } from '../lib/importFile';
import { FIELDS, LONG_ONLY, MAX_ROWS, applySaved, buildItems, chunks, columnNames, dataRows, guessMapping, mappingProblems, problemCsv } from '../lib/importMapping';
import { formatDateTime } from '../lib/lis';
import { useToast } from '../components/Toast';

const KINDS = ['results', 'orders'];
const SHOWN = 300;

// The status chip for an item's outcome.
const STATUS_CLASS = { ready: 'status-good', imported: 'status-good', warning: 'status-pending', skip: 'status-neutral', skipped: 'status-neutral', error: 'status-danger', failed: 'status-danger' };

// What a row's outcome says, in one line.
function describe(o) {
    if (o.code === 'too_long') return t('import.tooLong', { field: t(`import.field.${o.field}`) });
    if (o.code === 'group_too_big') return t('import.groupTooBig');
    return [o.message, ...(o.warnings ?? []).map((w) => w.message)].filter(Boolean).join(' · ');
}

// Import wizard: 1 kind and file, 2 columns, 3 preview, 4 import, 5 summary.
export default function ImportPage() {
    const notify = useToast();
    const { data: session } = authClient.useSession();
    const isAdmin = session?.user.role === 'admin';
    const [kind, setKind] = useState('results');
    const [file, setFile] = useState(null); // { name, size, sha256, sheets }
    const [fileError, setFileError] = useState('');
    const [reading, setReading] = useState(false);
    const [sheet, setSheet] = useState(0);
    const [headerRow, setHeaderRow] = useState(1);
    const [layout, setLayout] = useState('wide');
    const [dateFormat, setDateFormat] = useState('YYYY-MM-DD');
    const [submit, setSubmit] = useState(false);
    const [createDuplicates, setCreateDuplicates] = useState(false);
    const [onePanel, setOnePanel] = useState('');
    const [panelList, setPanelList] = useState([]);
    const [mapping, setMapping] = useState([]);
    const [saved, setSaved] = useState([]);
    const [step, setStep] = useState('file'); // file, map, preview, done
    const [run, setRun] = useState(null); // { batch, previous, items, refused, preview, committed, progress }
    const [busy, setBusy] = useState(false);
    const [showAll, setShowAll] = useState(false);
    const [onlyProblems, setOnlyProblems] = useState(false);
    const [mappingName, setMappingName] = useState('');
    const fileInput = useRef(null);
    // A saved mapping chosen together with a layout change waits for the
    // layout's columns before it applies.
    const pendingSaved = useRef(null);

    // The catalogue, for guessing which columns are results. Read when the
    // columns are guessed, so a late answer never undoes someone's choices.
    const panelsRef = useRef([]);
    useEffect(() => {
        fetchPanels().then(
            (list) => {
                panelsRef.current = list;
                setPanelList(list.filter((p) => p.active !== false));
            },
            () => {},
        );
    }, []);
    useEffect(() => {
        fetchImportMappings(kind).then(setSaved, () => setSaved([]));
    }, [kind]);

    const rows = file?.sheets[sheet]?.rows ?? [];
    const columns = useMemo(() => columnNames(rows[headerRow - 1] ?? []), [rows, headerRow]);
    const data = useMemo(() => dataRows(rows, headerRow), [rows, headerRow]);
    const fieldsHere = FIELDS[kind].filter((f) => kind !== 'results' || layout === 'long' || !LONG_ONLY.includes(f));

    // A fresh guess whenever the columns or the layout change.
    useEffect(() => {
        if (!columns.length) return;
        if (pendingSaved.current) setMapping(applySaved(columns, pendingSaved.current));
        else setMapping(guessMapping(columns, kind, layout, panelsRef.current));
        pendingSaved.current = null;
    }, [columns, kind, layout]);

    const chooseFile = async (f) => {
        if (!f) return;
        setFileError('');
        setReading(true);
        try {
            const read = await readImportFile(f);
            if (!read.sheets.some((s) => s.rows.length)) throw new ImportFileError('empty');
            setFile(read);
            setSheet(Math.max(0, read.sheets.findIndex((s) => s.rows.length)));
            setHeaderRow(1);
            setStep('map');
        } catch (err) {
            setFileError(t(`import.fileError.${err instanceof ImportFileError ? err.code : 'unreadable'}`));
        } finally {
            setReading(false);
        }
    };

    const chooseSaved = (id) => {
        const m = saved.find((x) => x._id === id);
        if (!m) return;
        if (m.options?.dateFormat) setDateFormat(m.options.dateFormat);
        setMappingName(m.name);
        if (m.options?.layout && m.options.layout !== layout) {
            pendingSaved.current = m;
            setLayout(m.options.layout);
        } else {
            setMapping(applySaved(columns, m));
        }
    };

    const saveMapping = async () => {
        const name = mappingName.trim();
        if (!name) return;
        try {
            const m = await saveImportMapping({ name, kind, columns: columns.map((column, i) => ({ column, field: mapping[i] })), options: { layout, dateFormat } });
            setSaved((list) => [...list.filter((x) => x._id !== m._id), m].sort((a, b) => a.name.localeCompare(b.name)));
            notify(t('import.mappingSaved', { name: m.name }));
        } catch (err) {
            notify(errorMessage(err, t('common.failed')), 'error');
        }
    };

    const problems = mappingProblems(kind, layout, mapping);
    const tooMany = data.length > MAX_ROWS;
    const options = { layout, dateFormat, submit: kind === 'results' && submit, createDuplicates: kind === 'orders' && createDuplicates };

    const preview = async () => {
        setBusy(true);
        setShowAll(false);
        setOnlyProblems(false);
        try {
            const { items, refused } = buildItems({ kind, layout, columns, mapping, rows: data, dateFormat, panel: kind === 'results' ? onePanel : '' });
            const started = await startImport({
                kind,
                fileName: file.name,
                fileSha256: file.sha256,
                fileSize: file.size,
                rowCount: Math.max(1, data.length),
                columns: columns.map((column, i) => ({ column, field: mapping[i] })),
                options,
            });
            const state = { batch: started.batch, previous: started.previous, items, refused, preview: [], committed: null, progress: 0 };
            setRun(state);
            setStep('preview');
            const outcomes = [];
            for (const part of chunks(items)) {
                const res = await previewImport(started.batch._id, part);
                outcomes.push(...res.items);
                setRun({ ...state, preview: [...outcomes], progress: outcomes.length });
            }
        } catch (err) {
            notify(errorMessage(err, t('import.previewFailed')), 'error');
            setStep('map');
        } finally {
            setBusy(false);
        }
    };

    const commit = async () => {
        setBusy(true);
        setShowAll(false);
        setOnlyProblems(false);
        // Every item is sent, so the import's history records every row; each
        // carries the revisions its preview saw.
        const items = run.items.map((item, i) => (run.preview[i]?.revs ? { ...item, revs: run.preview[i].revs } : item));
        const outcomes = [];
        try {
            for (const part of chunks(items)) {
                const res = await commitImport(run.batch._id, part);
                outcomes.push(...res.items);
                setRun((r) => ({ ...r, committed: [...outcomes], progress: outcomes.length }));
            }
            const batch = await finishImport(run.batch._id);
            setRun((r) => ({ ...r, batch, committed: outcomes }));
            setStep('done');
        } catch (err) {
            notify(errorMessage(err, t('import.commitFailed')), 'error');
            setRun((r) => ({ ...r, committed: outcomes }));
        } finally {
            setBusy(false);
        }
    };

    const restart = () => {
        setFile(null);
        setRun(null);
        setStep('file');
        if (fileInput.current) fileInput.current.value = '';
    };

    const outcomes = run ? [...(step === 'done' || run.committed ? (run.committed ?? []) : run.preview), ...run.refused] : [];
    const counts = outcomes.reduce((c, o) => ({ ...c, [o.status]: (c[o.status] ?? 0) + 1 }), {});
    const listed = onlyProblems ? outcomes.filter((o) => !['ready', 'imported'].includes(o.status)) : outcomes;
    const rowCells = useMemo(() => new Map(data.map((r) => [r.n, r.cells])), [data]);
    const created = (run?.committed ?? []).filter((o) => o.status === 'imported' && o.accession);

    const downloadProblems = () => {
        const csv = problemCsv(columns, data, outcomes, describe);
        const url = URL.createObjectURL(new Blob([`﻿${csv}`], { type: 'text/csv;charset=utf-8' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = `${file.name.replace(/\.[^.]+$/, '')}-not-imported.csv`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    };

    return (
        <>
            <div className="page-header">
                <div>
                    <h1>{t('import.title')}</h1>
                    <p className="page-lede">{t('import.lede')}</p>
                </div>
                <div className="header-actions">
                    <Link to="/imports/history" className="btn btn-ghost">
                        {t('import.history')}
                    </Link>
                </div>
            </div>

            <ol className="steps" aria-label={t('import.steps')}>
                {['file', 'map', 'preview', 'done'].map((s, i) => (
                    <li key={s} className={s === step ? 'current' : undefined} aria-current={s === step ? 'step' : undefined}>
                        {i + 1}. {t(`import.step.${s}`)}
                    </li>
                ))}
            </ol>

            {step === 'file' && (
                <section className="card card-pad stack">
                    <fieldset className="field">
                        <legend>{t('import.kind')}</legend>
                        <div className="check-grid">
                            {KINDS.map((k) => (
                                <label key={k} className={kind === k ? 'check-card selected' : 'check-card'}>
                                    <input type="radio" name="kind" value={k} checked={kind === k} onChange={() => setKind(k)} />
                                    <span className="check-text">
                                        <span className="check-name">{t(`import.kind.${k}`)}</span>
                                        <span className="muted small">{t(`import.kind.${k}.help`)}</span>
                                    </span>
                                </label>
                            ))}
                        </div>
                    </fieldset>
                    <div className="field">
                        <label htmlFor="import-file">{t('import.file')}</label>
                        <input
                            id="import-file"
                            ref={fileInput}
                            type="file"
                            className="input"
                            accept=".csv,.tsv,.txt,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                            onChange={(e) => chooseFile(e.target.files[0])}
                            disabled={reading}
                            aria-describedby="import-file-help"
                        />
                        <span id="import-file-help" className="muted small">
                            {t('import.fileHelp', { max: MAX_ROWS.toLocaleString() })}
                        </span>
                        {reading && <span className="muted small">{t('import.reading')}</span>}
                        {fileError && (
                            <p className="field-error" role="alert">
                                {fileError}
                            </p>
                        )}
                    </div>
                </section>
            )}

            {step === 'map' && file && (
                <>
                    <section className="card card-pad stack">
                        <p className="strong">
                            {file.name} · {t(`import.kind.${kind}`)}
                        </p>
                        <div className="field-grid">
                            {file.sheets.length > 1 && (
                                <div className="field">
                                    <label htmlFor="import-sheet">{t('import.sheet')}</label>
                                    <select id="import-sheet" className="select" value={sheet} onChange={(e) => setSheet(Number(e.target.value))}>
                                        {file.sheets.map((s, i) => (
                                            <option key={s.name} value={i}>
                                                {s.name}
                                            </option>
                                        ))}
                                    </select>
                                </div>
                            )}
                            <div className="field">
                                <label htmlFor="import-header">{t('import.headerRow')}</label>
                                <input
                                    id="import-header"
                                    className="input"
                                    type="number"
                                    min={1}
                                    max={Math.max(1, rows.length)}
                                    value={headerRow}
                                    onChange={(e) => setHeaderRow(Math.min(Math.max(1, Number(e.target.value) || 1), Math.max(1, rows.length)))}
                                />
                            </div>
                            {kind === 'results' && (
                                <fieldset className="field">
                                    <legend>{t('import.layout')}</legend>
                                    <div className="segmented">
                                        {['wide', 'long'].map((l) => (
                                            <label key={l} className={layout === l ? 'selected' : undefined}>
                                                <input type="radio" name="layout" checked={layout === l} onChange={() => setLayout(l)} />
                                                {t(`import.layout.${l}`)}
                                            </label>
                                        ))}
                                    </div>
                                    <span className="muted small">{t(`import.layout.${layout}.help`)}</span>
                                </fieldset>
                            )}
                            <div className="field">
                                <label htmlFor="import-dates">{t('import.dateFormat')}</label>
                                <select id="import-dates" className="select" value={dateFormat} onChange={(e) => setDateFormat(e.target.value)} aria-describedby="import-dates-help">
                                    {DATE_FORMATS.map((f) => (
                                        <option key={f} value={f}>
                                            {t(`import.dateFormat.${f}`)}
                                        </option>
                                    ))}
                                </select>
                                <span id="import-dates-help" className="muted small">
                                    {t('import.dateFormatHelp')}
                                </span>
                            </div>
                            {kind === 'results' && !mapping.includes('panel') && (
                                <div className="field">
                                    <label htmlFor="import-panel">{t('import.onePanel')}</label>
                                    <select id="import-panel" className="select" value={onePanel} onChange={(e) => setOnePanel(e.target.value)} aria-describedby="import-panel-help">
                                        <option value="">{t('import.onePanel.any')}</option>
                                        {panelList.map((p) => (
                                            <option key={p.code} value={p.code}>
                                                {p.name} ({p.code})
                                            </option>
                                        ))}
                                    </select>
                                    <span id="import-panel-help" className="muted small">
                                        {t('import.onePanelHelp')}
                                    </span>
                                </div>
                            )}
                            {saved.length > 0 && (
                                <div className="field">
                                    <label htmlFor="import-saved">{t('import.savedMapping')}</label>
                                    <select id="import-saved" className="select" defaultValue="" onChange={(e) => chooseSaved(e.target.value)}>
                                        <option value="">{t('common.choose')}</option>
                                        {saved.map((m) => (
                                            <option key={m._id} value={m._id}>
                                                {m.name}
                                            </option>
                                        ))}
                                    </select>
                                </div>
                            )}
                        </div>
                        {kind === 'results' ? (
                            <label className="check-line">
                                <input type="checkbox" checked={submit} onChange={(e) => setSubmit(e.target.checked)} />
                                <span>
                                    {t('import.submit')}
                                    <span className="muted small block">{t('import.submitHelp')}</span>
                                </span>
                            </label>
                        ) : (
                            <label className="check-line">
                                <input type="checkbox" checked={createDuplicates} onChange={(e) => setCreateDuplicates(e.target.checked)} />
                                <span>
                                    {t('import.createDuplicates')}
                                    <span className="muted small block">{t('import.createDuplicatesHelp')}</span>
                                </span>
                            </label>
                        )}
                    </section>

                    <section className="card table-card" aria-labelledby="import-columns">
                        <div className="card-head">
                            <h2 id="import-columns" className="card-title">
                                {t('import.columns')}
                            </h2>
                            <span className="muted small">{t('import.rowCount', { count: data.length })}</span>
                        </div>
                        <div className="table-scroll">
                            <table className="table">
                                <thead>
                                    <tr>
                                        <th scope="col">{t('import.column')}</th>
                                        <th scope="col">{t('import.sample')}</th>
                                        <th scope="col">{t('import.field')}</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {columns.map((c, i) => (
                                        <tr key={`${i}-${c}`}>
                                            <th scope="row" className="mono">
                                                {c}
                                            </th>
                                            <td className="muted small">
                                                {data
                                                    .slice(0, 3)
                                                    .map((r) => (r.cells[i] instanceof Date ? r.cells[i].toISOString().slice(0, 10) : String(r.cells[i] ?? '')))
                                                    .filter(Boolean)
                                                    .join(' · ')}
                                            </td>
                                            <td>
                                                <select
                                                    className="select"
                                                    aria-label={t('import.fieldFor', { column: c })}
                                                    value={mapping[i] ?? 'ignore'}
                                                    onChange={(e) => setMapping((m) => m.map((f, j) => (j === i ? e.target.value : f)))}
                                                >
                                                    <option value="ignore">{t('import.field.ignore')}</option>
                                                    {kind === 'results' && layout === 'wide' && <option value="result">{t('import.field.result', { column: c })}</option>}
                                                    {fieldsHere.map((f) => (
                                                        <option key={f} value={f}>
                                                            {t(`import.field.${f}`)}
                                                        </option>
                                                    ))}
                                                </select>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </section>

                    {isAdmin && (
                        <section className="card card-pad">
                            <div className="field">
                                <label htmlFor="import-mapping-name">{t('import.saveMappingName')}</label>
                                <div className="scan-row">
                                    <input id="import-mapping-name" className="input" maxLength={100} value={mappingName} onChange={(e) => setMappingName(e.target.value)} />
                                    <button type="button" className="btn btn-ghost" onClick={saveMapping} disabled={!mappingName.trim()}>
                                        {t('import.saveMapping')}
                                    </button>
                                </div>
                                <span className="muted small">{t('import.saveMappingHelp')}</span>
                            </div>
                        </section>
                    )}

                    {(!problems.ok || tooMany) && (
                        <div className="banner banner-warning" role="status">
                            {tooMany && <p>{t('import.tooManyRows', { max: MAX_ROWS.toLocaleString() })}</p>}
                            {problems.missing.length > 0 && <p>{t('import.needFields', { fields: problems.missing.map((f) => t(`import.field.${f}`)).join(', ') })}</p>}
                            {problems.noResults && <p>{t('import.needResults')}</p>}
                        </div>
                    )}
                    <div className="form-actions">
                        <button type="button" className="btn btn-ghost" onClick={restart}>
                            {t('import.otherFile')}
                        </button>
                        <button type="button" className="btn btn-primary" onClick={preview} disabled={!problems.ok || tooMany || !data.length || busy}>
                            {t('import.preview')}
                        </button>
                    </div>
                </>
            )}

            {(step === 'preview' || step === 'done') && run && (
                <>
                    {run.previous && step === 'preview' && (
                        <div className="banner banner-warning" role="status">
                            {t('import.importedBefore', { when: formatDateTime(run.previous.createdAt), name: run.previous.createdBy?.name ?? '' })}
                        </div>
                    )}
                    <section className="card card-pad stack" aria-live="polite">
                        {busy ? (
                            <>
                                <p>{t(step === 'preview' && !run.committed ? 'import.previewing' : 'import.importing', { done: run.progress, total: run.items.length })}</p>
                                <progress max={run.items.length || 1} value={run.progress} />
                            </>
                        ) : (
                            <p className="strong">
                                {step === 'done'
                                    ? t('import.doneSummary', { imported: counts.imported ?? 0, skipped: counts.skipped ?? 0, failed: (counts.failed ?? 0) + (counts.error ?? 0) })
                                    : t('import.previewSummary', { ready: counts.ready ?? 0, warning: counts.warning ?? 0, skip: counts.skip ?? 0, error: counts.error ?? 0 })}
                            </p>
                        )}
                        {!busy && step === 'preview' && (
                            <div className="form-actions">
                                <button type="button" className="btn btn-ghost" onClick={() => setStep('map')}>
                                    {t('import.backToColumns')}
                                </button>
                                <button type="button" className="btn btn-primary" onClick={commit} disabled={!(counts.ready || counts.warning)}>
                                    {t('import.commit', { count: (counts.ready ?? 0) + (counts.warning ?? 0) })}
                                </button>
                            </div>
                        )}
                        {!busy && step === 'done' && (
                            <div className="form-actions">
                                {outcomes.some((o) => o.status !== 'imported') && (
                                    <button type="button" className="btn btn-ghost" onClick={downloadProblems}>
                                        {t('import.downloadProblems')}
                                    </button>
                                )}
                                {kind === 'orders' &&
                                    chunks(created, 100).map((part, i) => (
                                        <Link key={i} className="btn btn-ghost" to={`/print/labels?orders=${part.map((o) => o.accession).join(',')}`}>
                                            {chunks(created, 100).length > 1 ? t('import.printLabelsPart', { n: i + 1 }) : t('import.printLabels', { count: created.length })}
                                        </Link>
                                    ))}
                                <Link to={`/imports/history/${run.batch._id}`} className="btn btn-ghost">
                                    {t('import.openHistory')}
                                </Link>
                                <button type="button" className="btn btn-primary" onClick={restart}>
                                    {t('import.another')}
                                </button>
                            </div>
                        )}
                    </section>

                    {outcomes.length > 0 && (
                        <section className="card table-card" aria-labelledby="import-rows">
                            <div className="card-head">
                                <h2 id="import-rows" className="card-title">
                                    {t('import.rows')}
                                </h2>
                                <label className="check-line small">
                                    <input type="checkbox" checked={onlyProblems} onChange={(e) => setOnlyProblems(e.target.checked)} />
                                    {t('import.onlyProblems')}
                                </label>
                            </div>
                            <div className="table-scroll">
                                <table className="table">
                                    <thead>
                                        <tr>
                                            <th scope="col">{t('import.row')}</th>
                                            <th scope="col">{kind === 'orders' ? t('order.patient') : t('order.accession')}</th>
                                            <th scope="col">{t('order.status')}</th>
                                            <th scope="col">{t('import.details')}</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {(showAll ? listed : listed.slice(0, SHOWN)).map((o) => (
                                            <OutcomeRow key={o.rows.join(',')} o={o} kind={kind} cells={rowCells.get(o.rows[0])} mapping={mapping} />
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                            {!showAll && listed.length > SHOWN && (
                                <div className="card-pad">
                                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowAll(true)}>
                                        {t('import.showAll', { count: listed.length })}
                                    </button>
                                </div>
                            )}
                        </section>
                    )}
                </>
            )}
        </>
    );
}

function OutcomeRow({ o, kind, cells, mapping }) {
    const cell = (f) => {
        const i = mapping.indexOf(f);
        return i < 0 || !cells ? '' : String(cells[i] ?? '');
    };
    const who = kind === 'orders' ? [cell('familyName'), cell('givenName')].filter(Boolean).join(', ') : o.accession || cell('accession');
    return (
        <tr className={['error', 'failed'].includes(o.status) ? 'row-error' : undefined}>
            <td className="nowrap mono">{o.rows.length > 3 ? `${o.rows[0]}–${o.rows.at(-1)}` : o.rows.join(', ')}</td>
            <td>
                {o.status === 'imported' && o.accession ? <Link className="text-link" to={`/orders/${o.accession}`}>{kind === 'orders' ? `${who} · ${o.accession}` : o.accession}</Link> : who}
                {o.panels?.length > 0 && <span className="muted small"> · {o.panels.join(', ')}</span>}
                {o.patient && <span className="muted small"> · {t(`import.patient.${o.patient}`)}</span>}
            </td>
            <td>
                <span className={`status ${STATUS_CLASS[o.status] ?? 'status-neutral'}`}>{t(`import.status.${o.status}`)}</span>
            </td>
            <td className="small">
                {describe(o)}
                {o.changes?.length > 0 && (
                    <ul className="tag-list">
                        {o.changes.map((c) => (
                            <li key={`${c.panel}-${c.key}`}>{t('import.change', { label: c.label, from: c.from, to: c.to })}</li>
                        ))}
                    </ul>
                )}
            </td>
        </tr>
    );
}
