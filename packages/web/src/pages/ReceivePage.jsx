import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { t } from '../i18n';
import { receiveByBarcode } from '../lib/api';
import { formatDateTime, patientName, printedBarcode } from '../lib/lis';

const ERRORS = {
    unknown: 'receive.unknown',
    already_received: 'receive.alreadyReceived',
    rejected: 'receive.rejected',
    cancelled: 'receive.cancelled',
};

// Scan-to-receive. USB barcode scanners type the code followed by Enter, so
// the input keeps focus between scans.
export default function ReceivePage() {
    const [code, setCode] = useState('');
    const [log, setLog] = useState([]);
    const [busy, setBusy] = useState(false);
    const input = useRef(null);
    const nextId = useRef(0);

    const submit = async (e) => {
        e.preventDefault();
        const scanned = code.trim();
        if (!scanned || busy) return;
        setBusy(true);
        setCode('');
        let entry;
        try {
            const r = await receiveByBarcode(scanned);
            entry = { ok: true, barcode: r.specimen.barcode, patient: r.patient, accession: r.order.accession, urgent: r.order.priority === 'urgent', container: r.specimen.containerType };
        } catch (err) {
            const key = ERRORS[err?.response?.data?.code] ?? (err?.response?.status === 404 ? ERRORS.unknown : 'common.failed');
            entry = { ok: false, barcode: scanned, message: t(key) };
        }
        setLog((l) => [{ ...entry, id: ++nextId.current, at: new Date() }, ...l].slice(0, 100));
        setBusy(false);
        input.current?.focus();
    };

    const received = log.filter((l) => l.ok).length;
    const last = log[0];

    return (
        <>
            <div className="page-header">
                <div>
                    <h1>{t('receive.title')}</h1>
                    <p className="page-lede">{t('receive.lede')}</p>
                </div>
            </div>

            <form className="card card-pad scan-box" onSubmit={submit}>
                <label htmlFor="scan" className="scan-label">
                    {t('receive.scanLabel')}
                </label>
                <div className="scan-row">
                    <input
                        id="scan"
                        ref={input}
                        className="input scan-input mono"
                        value={code}
                        onChange={(e) => setCode(e.target.value)}
                        autoComplete="off"
                        inputMode="numeric"
                        autoFocus
                    />
                    <button type="submit" className="btn btn-primary" disabled={!code.trim() || busy}>
                        {t('receive.submit')}
                    </button>
                </div>
                <div className="sr-status" role="status" aria-live="assertive">
                    {last && (last.ok ? t('receive.okAnnounce', { barcode: printedBarcode(last.barcode) }) : `${printedBarcode(last.barcode)}: ${last.message}`)}
                </div>
            </form>

            {log.length > 0 && (
                <section className="card table-card" aria-labelledby="scan-log">
                    <div className="card-head">
                        <h2 id="scan-log" className="card-title">
                            {t('receive.thisSession')}
                        </h2>
                        <span className="muted small">{t('receive.count', { count: received })}</span>
                    </div>
                    <table className="table">
                        <tbody>
                            {log.map((l) => (
                                <tr key={l.id} className={l.ok ? undefined : 'row-error'}>
                                    <td className="nowrap mono">{printedBarcode(l.barcode)}</td>
                                    <td>
                                        {l.ok ? (
                                            <>
                                                <span className="status status-good">{t('status.received')}</span>{' '}
                                                <Link to={`/orders/${l.accession}`}>{patientName(l.patient)}</Link>
                                                <span className="muted small"> · {l.container}</span>
                                                {l.urgent && <span className="urgent">{t('order.urgent')}</span>}
                                            </>
                                        ) : (
                                            <span className="status status-danger">{l.message}</span>
                                        )}
                                    </td>
                                    <td className="nowrap muted small">{formatDateTime(l.at)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </section>
            )}
        </>
    );
}
