import { useCallback, useEffect, useState } from 'react';
import { t } from '../i18n';
import { createPanel, errorMessage, fetchPanels, fetchSettings, loadExamplePanels, updatePanel } from '../lib/api';
import { panelColor } from '../lib/lis';
import Drawer from '../components/Drawer';
import { useToast } from '../components/Toast';

const TYPES = ['numeric', 'text', 'choice', 'longtext'];
const YEAR = 365;

export default function CataloguePage() {
    const notify = useToast();
    const [panels, setPanels] = useState(null);
    const [containers, setContainers] = useState([]);
    const [editing, setEditing] = useState(null); // a panel, or {} for a new one

    const load = useCallback(() => {
        fetchPanels()
            .then(setPanels)
            .catch(() => setPanels([]));
    }, []);
    useEffect(() => {
        load();
        fetchSettings()
            .then((s) => setContainers(s.containerTypes))
            .catch(() => {});
    }, [load]);

    const loadExamples = async () => {
        try {
            const { added } = await loadExamplePanels();
            notify(t('catalogue.examplesLoaded', { count: added.length }));
            load();
        } catch (err) {
            notify(errorMessage(err, t('common.failed')), 'error');
        }
    };

    const hasExamples = panels?.some((p) => p.example);

    return (
        <>
            <div className="page-header">
                <div>
                    <h1>{t('catalogue.title')}</h1>
                    <p className="page-lede">{t('catalogue.lede')}</p>
                </div>
                <div className="header-actions">
                    {panels?.length > 0 && !hasExamples && (
                        <button type="button" className="btn btn-ghost" onClick={loadExamples}>
                            {t('catalogue.loadExamples')}
                        </button>
                    )}
                    <button type="button" className="btn btn-primary" onClick={() => setEditing({})}>
                        {t('catalogue.newPanel')}
                    </button>
                </div>
            </div>

            {hasExamples && (
                <div className="banner banner-warning" role="note">
                    {t('catalogue.exampleWarning')}
                </div>
            )}

            <div className="card table-card">
                <table className="table table-stack">
                    <thead>
                        <tr>
                            <th>{t('catalogue.panel')}</th>
                            <th>{t('catalogue.code')}</th>
                            <th className="hide-sm">{t('specimen.container')}</th>
                            <th className="hide-sm">{t('catalogue.analytes')}</th>
                            <th>{t('order.status')}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {panels?.map((p) => (
                            <tr key={p.code} className="row-clickable" onClick={() => setEditing(p)}>
                                <td className="cell-primary">
                                    <button type="button" className="row-link template-tag" onClick={(e) => (e.stopPropagation(), setEditing(p))}>
                                        <span className="template-dot" style={{ background: panelColor(p.color) }} aria-hidden="true" />
                                        {p.name}
                                    </button>
                                </td>
                                <td className="mono cell-secondary">{p.code}</td>
                                <td className="hide-sm">{p.containerType}</td>
                                <td className="hide-sm num">{p.analytes.filter((a) => a.active).length}</td>
                                <td className="cell-tertiary">{p.active ? t('catalogue.active') : <span className="muted">{t('catalogue.inactive')}</span>}</td>
                            </tr>
                        ))}
                        {panels?.length === 0 && (
                            <tr>
                                <td colSpan={5} className="empty">
                                    <p>{t('catalogue.empty')}</p>
                                    <button type="button" className="btn btn-primary" onClick={loadExamples}>
                                        {t('catalogue.loadExamples')}
                                    </button>
                                </td>
                            </tr>
                        )}
                    </tbody>
                </table>
            </div>

            <PanelEditor
                panel={editing}
                containers={containers}
                onClose={() => setEditing(null)}
                onSaved={(saved, isNew) => {
                    notify(t(isNew ? 'catalogue.created' : 'catalogue.saved', { name: saved.name }));
                    setEditing(null);
                    load();
                }}
            />
        </>
    );
}

// Form state keeps numbers as strings; these convert both ways.
const str = (v) => (v == null ? '' : String(v));
const num = (v) => (v === '' || v == null ? undefined : Number(v));
const list = (v) =>
    v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

function toForm(panel) {
    return {
        code: panel.code ?? '',
        name: panel.name ?? '',
        color: panel.color ?? 1,
        containerType: panel.containerType ?? '',
        codes: (panel.codes ?? []).join(', '),
        active: panel.active ?? true,
        analytes: (panel.analytes ?? []).map((a) => ({
            saved: true,
            key: a.key,
            label: a.label,
            type: a.type,
            unit: a.unit ?? '',
            decimals: str(a.decimals),
            required: a.required,
            active: a.active,
            loinc: a.loinc ?? '',
            codes: (a.codes ?? []).join(', '),
            choices: (a.choices ?? []).join(', '),
            normalChoices: (a.normalChoices ?? []).join(', '),
            criticalLow: str(a.criticalLow),
            criticalHigh: str(a.criticalHigh),
            refRanges: (a.refRanges ?? []).map((r) => ({
                sex: r.sex,
                ageFrom: r.ageFromDays == null ? '' : String(Math.round(r.ageFromDays / YEAR)),
                ageTo: r.ageToDays == null ? '' : String(Math.round(r.ageToDays / YEAR)),
                low: str(r.low),
                high: str(r.high),
            })),
        })),
    };
}

function fromForm(form) {
    return {
        name: form.name,
        color: Number(form.color),
        containerType: form.containerType,
        codes: list(form.codes),
        active: form.active,
        analytes: form.analytes.map((a) => ({
            key: a.key.trim(),
            label: a.label.trim() || a.key.trim(),
            type: a.type,
            unit: a.unit.trim() || undefined,
            decimals: num(a.decimals),
            required: a.required,
            active: a.active,
            loinc: a.loinc.trim(),
            codes: list(a.codes),
            choices: a.type === 'choice' ? list(a.choices) : undefined,
            normalChoices: a.type === 'choice' ? list(a.normalChoices) : undefined,
            criticalLow: a.type === 'numeric' ? num(a.criticalLow) : undefined,
            criticalHigh: a.type === 'numeric' ? num(a.criticalHigh) : undefined,
            refRanges:
                a.type === 'numeric'
                    ? a.refRanges.map((r) => ({
                          sex: r.sex,
                          ageFromDays: r.ageFrom === '' ? undefined : Number(r.ageFrom) * YEAR,
                          ageToDays: r.ageTo === '' ? undefined : Number(r.ageTo) * YEAR,
                          low: num(r.low),
                          high: num(r.high),
                      }))
                    : [],
        })),
    };
}

const NEW_ANALYTE = { saved: false, key: '', label: '', type: 'numeric', unit: '', decimals: '', required: false, active: true, loinc: '', codes: '', choices: '', normalChoices: '', criticalLow: '', criticalHigh: '', refRanges: [] };

function PanelEditor({ panel, containers, onClose, onSaved }) {
    const [form, setForm] = useState(null);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const isNew = panel && !panel.code;

    useEffect(() => {
        setForm(panel ? toForm(panel) : null);
        setError('');
    }, [panel]);

    if (!panel || !form) return null;

    const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
    const setAnalyte = (i, k, v) => setForm((f) => ({ ...f, analytes: f.analytes.map((a, j) => (j === i ? { ...a, [k]: v } : a)) }));
    const setRange = (i, r, k, v) =>
        setAnalyte(
            i,
            'refRanges',
            form.analytes[i].refRanges.map((x, j) => (j === r ? { ...x, [k]: v } : x)),
        );
    const containerOptions = [...new Set([...containers, form.containerType].filter(Boolean))];

    const save = async (e) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        try {
            const body = fromForm(form);
            const saved = isNew ? await createPanel({ ...body, code: form.code }) : await updatePanel(panel.code, body);
            onSaved(saved, isNew);
        } catch (err) {
            const data = err?.response?.data;
            const detail = data?.issues?.map((i) => `${i.path}: ${i.message}`).join('; ');
            setError([data?.error ?? t('common.failed'), detail].filter(Boolean).join(' — '));
        } finally {
            setBusy(false);
        }
    };

    return (
        <Drawer
            open
            onClose={onClose}
            title={isNew ? t('catalogue.newPanel') : panel.name}
            subtitle={isNew ? undefined : panel.code}
            width={760}
            footer={
                <>
                    <button type="button" className="btn btn-ghost" onClick={onClose}>
                        {t('common.cancel')}
                    </button>
                    <button type="submit" form="panel-form" className="btn btn-primary" disabled={busy}>
                        {t('common.save')}
                    </button>
                </>
            }
        >
            <form id="panel-form" className="stack" onSubmit={save} noValidate>
                {error && (
                    <div className="banner banner-error" role="alert">
                        {error}
                    </div>
                )}
                <div className="field-grid">
                    {isNew && (
                        <div className="field">
                            <label htmlFor="pe-code">
                                {t('catalogue.code')} <span className="req">*</span>
                            </label>
                            <input id="pe-code" className="input mono" value={form.code} onChange={(e) => set('code', e.target.value.toUpperCase())} maxLength={20} data-autofocus />
                            <span className="muted small">{t('catalogue.codeHelp')}</span>
                        </div>
                    )}
                    <div className="field">
                        <label htmlFor="pe-name">
                            {t('catalogue.name')} <span className="req">*</span>
                        </label>
                        <input id="pe-name" className="input" value={form.name} onChange={(e) => set('name', e.target.value)} />
                    </div>
                    <div className="field">
                        <label htmlFor="pe-container">
                            {t('specimen.container')} <span className="req">*</span>
                        </label>
                        <select id="pe-container" className="select" value={form.containerType} onChange={(e) => set('containerType', e.target.value)}>
                            <option value="">{t('common.choose')}</option>
                            {containerOptions.map((c) => (
                                <option key={c}>{c}</option>
                            ))}
                        </select>
                    </div>
                    <fieldset className="field">
                        <legend>{t('catalogue.colour')}</legend>
                        <div className="swatches">
                            {[1, 2, 3, 4, 5, 6].map((n) => (
                                <label key={n} className={Number(form.color) === n ? 'swatch selected' : 'swatch'}>
                                    <input type="radio" name="colour" value={n} checked={Number(form.color) === n} onChange={() => set('color', n)} />
                                    <span className="template-dot" style={{ background: panelColor(n) }} />
                                    <span className="visually-hidden">{t('catalogue.colourN', { n })}</span>
                                </label>
                            ))}
                        </div>
                    </fieldset>
                    <div className="field">
                        <label htmlFor="pe-codes">{t('catalogue.codes')}</label>
                        <input id="pe-codes" className="input mono" value={form.codes} onChange={(e) => set('codes', e.target.value)} aria-describedby="pe-codes-help" />
                        <span id="pe-codes-help" className="muted small">
                            {t('catalogue.codesHelp')}
                        </span>
                    </div>
                    <label className="check-line">
                        <input type="checkbox" checked={form.active} onChange={(e) => set('active', e.target.checked)} />
                        {t('catalogue.orderable')}
                    </label>
                </div>

                <h3 className="section-title">{t('catalogue.analytes')}</h3>
                <p className="muted small">{t('catalogue.keyHelp')}</p>
                {form.analytes.map((a, i) => (
                    <details key={i} className="analyte" open={!a.saved}>
                        <summary>
                            <span className="analyte-name">{a.label || a.key || t('catalogue.newAnalyte')}</span>
                            <span className="muted small">
                                {t(`catalogue.type.${a.type}`)}
                                {a.unit && ` · ${a.unit}`}
                                {a.required && ` · ${t('catalogue.required')}`}
                                {!a.active && ` · ${t('catalogue.inactive')}`}
                            </span>
                        </summary>
                        <div className="field-grid analyte-body">
                            <div className="field">
                                <label htmlFor={`a${i}-key`}>{t('catalogue.key')}</label>
                                <input id={`a${i}-key`} className="input mono" value={a.key} readOnly={a.saved} onChange={(e) => setAnalyte(i, 'key', e.target.value)} />
                            </div>
                            <div className="field">
                                <label htmlFor={`a${i}-label`}>{t('catalogue.label')}</label>
                                <input id={`a${i}-label`} className="input" value={a.label} onChange={(e) => setAnalyte(i, 'label', e.target.value)} />
                            </div>
                            <div className="field">
                                <label htmlFor={`a${i}-type`}>{t('catalogue.type')}</label>
                                <select id={`a${i}-type`} className="select" value={a.type} onChange={(e) => setAnalyte(i, 'type', e.target.value)}>
                                    {TYPES.map((ty) => (
                                        <option key={ty} value={ty}>
                                            {t(`catalogue.type.${ty}`)}
                                        </option>
                                    ))}
                                </select>
                            </div>
                            <div className="field">
                                <label htmlFor={`a${i}-loinc`}>LOINC</label>
                                <input id={`a${i}-loinc`} className="input mono" value={a.loinc} onChange={(e) => setAnalyte(i, 'loinc', e.target.value)} placeholder="718-7" />
                            </div>
                            <div className="field">
                                <label htmlFor={`a${i}-codes`}>{t('catalogue.codes')}</label>
                                <input id={`a${i}-codes`} className="input mono" value={a.codes} onChange={(e) => setAnalyte(i, 'codes', e.target.value)} title={t('catalogue.codesHelp')} />
                            </div>
                            {a.type === 'numeric' && (
                                <>
                                    <div className="field">
                                        <label htmlFor={`a${i}-unit`}>{t('catalogue.unit')}</label>
                                        <input id={`a${i}-unit`} className="input" value={a.unit} onChange={(e) => setAnalyte(i, 'unit', e.target.value)} />
                                    </div>
                                    <div className="field">
                                        <label htmlFor={`a${i}-dec`}>{t('catalogue.decimals')}</label>
                                        <input id={`a${i}-dec`} className="input" type="number" min="0" max="6" value={a.decimals} onChange={(e) => setAnalyte(i, 'decimals', e.target.value)} />
                                    </div>
                                    <div className="field">
                                        <label htmlFor={`a${i}-cl`}>{t('catalogue.criticalLow')}</label>
                                        <input id={`a${i}-cl`} className="input" type="number" step="any" value={a.criticalLow} onChange={(e) => setAnalyte(i, 'criticalLow', e.target.value)} />
                                    </div>
                                    <div className="field">
                                        <label htmlFor={`a${i}-ch`}>{t('catalogue.criticalHigh')}</label>
                                        <input id={`a${i}-ch`} className="input" type="number" step="any" value={a.criticalHigh} onChange={(e) => setAnalyte(i, 'criticalHigh', e.target.value)} />
                                    </div>
                                    <div className="field field-wide">
                                        <span className="label-like">{t('catalogue.ranges')}</span>
                                        {a.refRanges.length > 0 && (
                                            <table className="table range-table">
                                                <thead>
                                                    <tr>
                                                        <th>{t('patient.sex')}</th>
                                                        <th>{t('catalogue.ageFrom')}</th>
                                                        <th>{t('catalogue.ageTo')}</th>
                                                        <th>{t('catalogue.low')}</th>
                                                        <th>{t('catalogue.high')}</th>
                                                        <th aria-label={t('common.actions')} />
                                                    </tr>
                                                </thead>
                                                <tbody>
                                                    {a.refRanges.map((r, j) => (
                                                        <tr key={j}>
                                                            <td>
                                                                <select className="select" aria-label={t('patient.sex')} value={r.sex} onChange={(e) => setRange(i, j, 'sex', e.target.value)}>
                                                                    {['any', 'F', 'M'].map((s) => (
                                                                        <option key={s} value={s}>
                                                                            {t(`catalogue.sex.${s}`)}
                                                                        </option>
                                                                    ))}
                                                                </select>
                                                            </td>
                                                            {['ageFrom', 'ageTo', 'low', 'high'].map((k) => (
                                                                <td key={k}>
                                                                    <input className="input" type="number" step="any" aria-label={t(`catalogue.${k}`)} value={r[k]} onChange={(e) => setRange(i, j, k, e.target.value)} />
                                                                </td>
                                                            ))}
                                                            <td>
                                                                <button type="button" className="link-btn" onClick={() => setAnalyte(i, 'refRanges', a.refRanges.filter((_, x) => x !== j))}>
                                                                    {t('common.remove')}
                                                                </button>
                                                            </td>
                                                        </tr>
                                                    ))}
                                                </tbody>
                                            </table>
                                        )}
                                        <div>
                                            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAnalyte(i, 'refRanges', [...a.refRanges, { sex: 'any', ageFrom: '', ageTo: '', low: '', high: '' }])}>
                                                {t('catalogue.addRange')}
                                            </button>
                                        </div>
                                    </div>
                                </>
                            )}
                            {a.type === 'choice' && (
                                <>
                                    <div className="field">
                                        <label htmlFor={`a${i}-ch`}>{t('catalogue.choices')}</label>
                                        <input id={`a${i}-ch`} className="input" value={a.choices} onChange={(e) => setAnalyte(i, 'choices', e.target.value)} placeholder={t('catalogue.commaSeparated')} />
                                    </div>
                                    <div className="field">
                                        <label htmlFor={`a${i}-nc`}>{t('catalogue.normalChoices')}</label>
                                        <input id={`a${i}-nc`} className="input" value={a.normalChoices} onChange={(e) => setAnalyte(i, 'normalChoices', e.target.value)} placeholder={t('catalogue.commaSeparated')} />
                                    </div>
                                </>
                            )}
                            <label className="check-line">
                                <input type="checkbox" checked={a.required} onChange={(e) => setAnalyte(i, 'required', e.target.checked)} />
                                {t('catalogue.required')}
                            </label>
                            <label className="check-line">
                                <input type="checkbox" checked={a.active} onChange={(e) => setAnalyte(i, 'active', e.target.checked)} />
                                {t('catalogue.activeAnalyte')}
                            </label>
                            {!a.saved && (
                                <div className="field-wide">
                                    <button type="button" className="link-btn" onClick={() => set('analytes', form.analytes.filter((_, j) => j !== i))}>
                                        {t('common.remove')}
                                    </button>
                                </div>
                            )}
                        </div>
                    </details>
                ))}
                <div>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => set('analytes', [...form.analytes, { ...NEW_ANALYTE }])}>
                        {t('catalogue.addAnalyte')}
                    </button>
                </div>
            </form>
        </Drawer>
    );
}
