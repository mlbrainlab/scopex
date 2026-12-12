import { useEffect, useMemo, useState } from 'react';
import { t } from '../i18n';
import { errorMessage, fetchSettings, saveSettings } from '../lib/api';
import { useToast } from '../components/Toast';

const zones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];

export default function LabSettingsPage() {
    const notify = useToast();
    const [form, setForm] = useState(null);
    const [busy, setBusy] = useState(false);
    const [original, setOriginal] = useState(null);

    useEffect(() => {
        fetchSettings()
            .then((s) => {
                setOriginal(s);
                setForm({ ...s, containerTypes: s.containerTypes.join('\n'), label: { ...s.label } });
            })
            .catch(() => notify(t('common.failed'), 'error'));
    }, [notify]);

    const zoneList = useMemo(() => zones.map((z) => <option key={z} value={z} />), []);
    if (!form) return <p className="muted">{t('common.loading')}</p>;

    const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
    const setLabel = (k) => (e) =>
        setForm((f) => ({ ...f, label: { ...f.label, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value } }));

    const submit = async (e) => {
        e.preventDefault();
        if (original.twoPersonVerification && !form.twoPersonVerification && !window.confirm(t('settings.onePersonConfirm'))) return;
        if (original.signAtVerification !== false && form.signAtVerification === false && !window.confirm(t('settings.noSignatureConfirm'))) return;
        setBusy(true);
        try {
            const saved = await saveSettings({
                labName: form.labName,
                address: form.address,
                phone: form.phone,
                reportFooter: form.reportFooter,
                timezone: form.timezone,
                twoPersonVerification: form.twoPersonVerification,
                signAtVerification: form.signAtVerification !== false,
                exportHistorical: Boolean(form.exportHistorical),
                retentionYears: form.retentionYears === '' || form.retentionYears == null ? null : Number(form.retentionYears),
                containerTypes: [...new Set(form.containerTypes.split('\n').map((s) => s.trim()).filter(Boolean))],
                label: {
                    widthMm: Number(form.label.widthMm),
                    heightMm: Number(form.label.heightMm),
                    showDob: form.label.showDob,
                    showPanels: form.label.showPanels,
                    showCollected: form.label.showCollected,
                },
            });
            setOriginal(saved);
            notify(t('settings.saved'));
        } catch (err) {
            const issues = err?.response?.data?.issues?.map((i) => `${i.path}: ${i.message}`).join('; ');
            notify(issues || errorMessage(err, t('common.failed')), 'error');
        } finally {
            setBusy(false);
        }
    };

    return (
        <form onSubmit={submit} noValidate>
            <div className="page-header">
                <div>
                    <h1>{t('settings.title')}</h1>
                    <p className="page-lede">{t('settings.lede')}</p>
                </div>
            </div>

            <div className="form-columns">
                <section className="card card-pad" aria-labelledby="sec-lab">
                    <h2 id="sec-lab" className="card-title">
                        {t('settings.lab')}
                    </h2>
                    <div className="field-grid">
                        <div className="field field-wide">
                            <label htmlFor="s-name">{t('settings.labName')}</label>
                            <input id="s-name" className="input" value={form.labName} onChange={set('labName')} />
                        </div>
                        <div className="field field-wide">
                            <label htmlFor="s-address">{t('settings.address')}</label>
                            <textarea id="s-address" className="input" rows={2} value={form.address} onChange={set('address')} />
                        </div>
                        <div className="field">
                            <label htmlFor="s-phone">{t('patient.phone')}</label>
                            <input id="s-phone" className="input" value={form.phone} onChange={set('phone')} />
                        </div>
                        <div className="field">
                            <label htmlFor="s-tz">{t('settings.timezone')}</label>
                            <input id="s-tz" className="input" list="tz-list" value={form.timezone} onChange={set('timezone')} />
                            <datalist id="tz-list">{zoneList}</datalist>
                            <span className="muted small">{t('settings.timezoneHelp')}</span>
                        </div>
                        <div className="field field-wide">
                            <label htmlFor="s-footer">{t('settings.reportFooter')}</label>
                            <textarea id="s-footer" className="input" rows={2} value={form.reportFooter} onChange={set('reportFooter')} />
                        </div>
                    </div>

                    <h3 className="section-title">{t('settings.verification')}</h3>
                    <label className="check-line">
                        <input type="checkbox" checked={form.twoPersonVerification} onChange={set('twoPersonVerification')} />
                        <span>
                            <strong>{t('settings.twoPerson')}</strong>
                            <span className="muted small block">{t('settings.twoPersonHelp')}</span>
                        </span>
                    </label>
                    <label className="check-line">
                        <input type="checkbox" checked={form.signAtVerification !== false} onChange={set('signAtVerification')} />
                        <span>
                            <strong>{t('settings.signAtVerification')}</strong>
                            <span className="muted small block">{t('settings.signAtVerificationHelp')}</span>
                        </span>
                    </label>

                    <h3 className="section-title">{t('settings.retention')}</h3>
                    <div className="field-grid">
                        <div className="field">
                            <label htmlFor="s-retention">{t('settings.retentionYears')}</label>
                            <input
                                id="s-retention"
                                className="input"
                                type="number"
                                min={2}
                                max={100}
                                step={1}
                                placeholder={t('settings.retentionForever')}
                                value={form.retentionYears ?? ''}
                                onChange={set('retentionYears')}
                            />
                        </div>
                    </div>
                    <p className="muted small">{t('settings.retentionHelp')}</p>

                    <h3 className="section-title">{t('settings.imported')}</h3>
                    <label className="check-line">
                        <input type="checkbox" checked={Boolean(form.exportHistorical)} onChange={set('exportHistorical')} />
                        <span>
                            <strong>{t('settings.exportHistorical')}</strong>
                            <span className="muted small block">{t('settings.exportHistoricalHelp')}</span>
                        </span>
                    </label>
                </section>

                <section className="card card-pad" aria-labelledby="sec-specimens">
                    <h2 id="sec-specimens" className="card-title">
                        {t('settings.specimens')}
                    </h2>
                    <div className="field">
                        <label htmlFor="s-containers">{t('settings.containerTypes')}</label>
                        <textarea id="s-containers" className="input" rows={8} value={form.containerTypes} onChange={set('containerTypes')} />
                        <span className="muted small">{t('settings.containerHelp')}</span>
                    </div>
                    <h3 className="section-title">{t('settings.labels')}</h3>
                    <div className="field-grid">
                        <div className="field">
                            <label htmlFor="s-lw">{t('settings.labelWidth')}</label>
                            <input id="s-lw" type="number" min="20" max="120" className="input" value={form.label.widthMm} onChange={setLabel('widthMm')} />
                        </div>
                        <div className="field">
                            <label htmlFor="s-lh">{t('settings.labelHeight')}</label>
                            <input id="s-lh" type="number" min="10" max="100" className="input" value={form.label.heightMm} onChange={setLabel('heightMm')} />
                        </div>
                        {['showDob', 'showPanels', 'showCollected'].map((k) => (
                            <label key={k} className="check-line">
                                <input type="checkbox" checked={form.label[k]} onChange={setLabel(k)} />
                                {t(`settings.label.${k}`)}
                            </label>
                        ))}
                    </div>
                </section>
            </div>

            <div className="form-actions">
                <button type="submit" className="btn btn-primary" disabled={busy}>
                    {t('common.save')}
                </button>
            </div>
        </form>
    );
}
