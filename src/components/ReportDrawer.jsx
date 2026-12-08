import { useEffect, useRef, useState } from 'react';
import Drawer from './Drawer';
import TemplateTag from './TemplateTag';
import { useToast } from './Toast';
import { getTemplate } from '../data/templates';
import { submitReport, uploadFile } from '../lib/api';
import { formatSize, isoDay } from '../lib/format';

// Result-entry form for one lab order, in a slide-over.
export default function ReportDrawer({ order, onClose, onSubmitted }) {
    const template = order ? getTemplate(order.labTest) : null;
    const notify = useToast();
    const [values, setValues] = useState({});
    const [file, setFile] = useState(null);
    const [showOptional, setShowOptional] = useState(false);
    const [missing, setMissing] = useState([]);
    const [submitting, setSubmitting] = useState(false);
    const fileInput = useRef(null);
    const formRef = useRef(null);

    // Fresh form for each order. 'Date' is the report date the dashboard filters on.
    useEffect(() => {
        setValues({ Date: isoDay() });
        setFile(null);
        setShowOptional(false);
        setMissing([]);
    }, [order]);

    if (!order || !template) return null;

    const required = [{ key: 'Date', label: 'Report date', type: 'date' }, ...template.requiredFields];
    const optionalFilled = template.optionalFields.filter((f) => values[f.key]).length;

    const setValue = (key, value) => {
        setValues((v) => ({ ...v, [key]: value }));
        if (value) setMissing((m) => m.filter((k) => k !== key));
    };

    const handleSubmit = async (e) => {
        e.preventDefault();
        const gaps = required.filter((f) => !String(values[f.key] ?? '').trim()).map((f) => f.key);
        setMissing(gaps);
        if (gaps.length) {
            formRef.current?.querySelector(`[name="${CSS.escape(gaps[0])}"]`)?.focus();
            return;
        }

        setSubmitting(true);
        try {
            const attachmentId = file ? await uploadFile(file) : null;
            await submitReport(order.labTest, {
                ...values,
                patientName: order.patientName,
                labID: order.labID,
                caseID: order.caseID,
                ...(attachmentId && { attachmentId }),
            });
            notify(`${order.labTest} report saved for ${order.patientName}.`);
            onSubmitted(order);
        } catch (err) {
            console.error('Error submitting report:', err);
            notify(file ? 'Could not upload the file or save the report. Try again.' : 'Could not save the report. Try again.', 'error');
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <Drawer
            open
            onClose={onClose}
            title={order.patientName}
            subtitle={<TemplateTag name={order.labTest} />}
            footer={
                <>
                    <span className="footer-hint">{missing.length > 0 && `${missing.length} required field${missing.length > 1 ? 's' : ''} missing`}</span>
                    <button type="button" className="btn btn-ghost" onClick={onClose}>
                        Cancel
                    </button>
                    <button type="submit" form="report-form" className="btn btn-primary" disabled={submitting}>
                        {submitting ? 'Saving…' : 'Save report'}
                    </button>
                </>
            }
        >
            <dl className="meta-grid">
                <div>
                    <dt>Lab ID</dt>
                    <dd>{order.labID}</dd>
                </div>
                <div>
                    <dt>Case ID</dt>
                    <dd>{order.caseID}</dd>
                </div>
                <div>
                    <dt>Fields</dt>
                    <dd>
                        {template.requiredFields.length} required · {template.optionalFields.length} optional
                    </dd>
                </div>
            </dl>

            <form id="report-form" ref={formRef} onSubmit={handleSubmit} noValidate>
                <section className="form-section">
                    <h3>Required results</h3>
                    <div className="field-grid">
                        {required.map((f, i) => (
                            <Field key={f.key} field={f} value={values[f.key]} onChange={setValue} invalid={missing.includes(f.key)} autoFocus={i === 1} required />
                        ))}
                    </div>
                </section>

                <section className="form-section">
                    <button type="button" className="disclosure" aria-expanded={showOptional} onClick={() => setShowOptional((s) => !s)}>
                        <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
                            <path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                        Optional results
                        <span className="disclosure-count">
                            {optionalFilled > 0 ? `${optionalFilled} of ${template.optionalFields.length} filled` : `${template.optionalFields.length} fields`}
                        </span>
                    </button>
                    {showOptional && (
                        <div className="field-grid">
                            {template.optionalFields.map((f) => (
                                <Field key={f.key} field={f} value={values[f.key]} onChange={setValue} />
                            ))}
                        </div>
                    )}
                </section>

                <section className="form-section">
                    <h3>Attachment</h3>
                    <label className={`dropzone ${file ? 'has-file' : ''}`}>
                        <input ref={fileInput} type="file" className="visually-hidden" onChange={(e) => setFile(e.target.files[0] ?? null)} />
                        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M12 16V4M7 9l5-5 5 5M5 20h14" />
                        </svg>
                        {file ? (
                            <span>
                                <strong>{file.name}</strong> · {formatSize(file.size)}
                            </span>
                        ) : (
                            <span>
                                <strong>Choose a file</strong> — slide image or scan (optional)
                            </span>
                        )}
                    </label>
                    {file && (
                        <button
                            type="button"
                            className="link-btn"
                            onClick={() => {
                                setFile(null);
                                if (fileInput.current) fileInput.current.value = '';
                            }}
                        >
                            Remove file
                        </button>
                    )}
                </section>
            </form>
        </Drawer>
    );
}

function Field({ field, value, onChange, invalid, required, autoFocus }) {
    const id = `f-${field.key.replace(/\W+/g, '-')}`;
    const common = {
        id,
        name: field.key,
        value: value ?? '',
        onChange: (e) => onChange(field.key, e.target.value),
        'aria-invalid': invalid || undefined,
        'aria-describedby': invalid ? `${id}-err` : undefined,
        'data-autofocus': autoFocus || undefined,
        className: 'input',
    };
    return (
        <div className={`field ${field.type === 'textarea' ? 'field-wide' : ''}`}>
            <label htmlFor={id}>
                {field.label}
                {required && <span className="req" aria-hidden="true"> *</span>}
            </label>
            {field.type === 'textarea' ? <textarea rows={3} {...common} /> : <input type={field.type} autoComplete="off" {...common} />}
            {invalid && (
                <span id={`${id}-err`} className="field-error">
                    Required
                </span>
            )}
        </div>
    );
}
