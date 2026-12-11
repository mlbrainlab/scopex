import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { t } from '../i18n';
import { errorMessage, fetchOrder, fetchPrinters, fetchPrintJob, fetchSettings, markLabelsPrinted, printOnPrinter, retryPrintJob } from '../lib/api';
import { formatDateTime, formatDay, patientName, printedBarcode, sexLabel } from '../lib/lis';
import Barcode from '../components/Barcode';

const MAX_ORDERS = 100;
// Specimens per print job (the API takes up to 500).
const PER_JOB = 500;
const FINAL = ['done', 'failed', 'cancelled'];

// Loads orders a few at a time.
async function loadOrders(accessions) {
    const out = [];
    for (let i = 0; i < accessions.length; i += 6) out.push(...(await Promise.all(accessions.slice(i, i + 6).map(fetchOrder))));
    return out;
}

// Print-only sheet of specimen labels, one per page at the configured label
// size, for any printer the operating system knows (label printers included).
// One order (/print/labels/:accession) or several (?orders=A,B, from an import).
// With label printers set up, the labels can go to one through the lab
// bridge instead; they count as printed once the bridge says so.
export default function LabelsPage() {
    const { accession } = useParams();
    const [params] = useSearchParams();
    const list = accession ? [accession] : (params.get('orders') ?? '').split(',').filter(Boolean).slice(0, MAX_ORDERS);
    const key = list.join(',');
    const [data, setData] = useState(null);
    const [error, setError] = useState(false);
    const [printerId, setPrinterId] = useState('');
    const [jobs, setJobs] = useState([]);
    const [sending, setSending] = useState(false);
    const [sendError, setSendError] = useState('');

    useEffect(() => {
        Promise.all([loadOrders(key.split(',').filter(Boolean)), fetchSettings(), fetchPrinters().catch(() => [])])
            .then(([orders, settings, all]) => {
                // A bridge that has checked in without saying it can print needs updating first.
                const printers = all.filter((p) => p.active && !p.bridgeRevoked && (p.bridgeCanPrint || !p.bridgeSeen));
                setData({ orders, settings, printers });
                setPrinterId((printers.find((p) => p.isDefault) ?? printers[0])?._id ?? '');
            })
            .catch(() => setError(true));
    }, [key]);

    // Jobs not finished yet are checked every two seconds.
    const waiting = jobs.some((j) => !FINAL.includes(j.status));
    useEffect(() => {
        if (!waiting) return undefined;
        let live = true;
        const timer = setInterval(async () => {
            const fresh = await Promise.all(jobs.map((j) => (FINAL.includes(j.status) ? j : fetchPrintJob(j._id).catch(() => j))));
            if (live) setJobs(fresh);
        }, 2000);
        return () => {
            live = false;
            clearInterval(timer);
        };
    }, [waiting, jobs]);

    if (error || !list.length) return <p className="labels-toolbar">{t('order.loadError')}</p>;
    if (!data) return <p className="labels-toolbar muted">{t('common.loading')}</p>;

    const { orders, settings, printers } = data;
    const printer = printers.find((p) => p._id === printerId);
    const label = settings.label;
    const printable = orders.flatMap(({ order, patient, specimens }) => specimens.filter((s) => s.status !== 'rejected').map((s) => ({ s, order, patient })));

    const print = () => {
        window.print();
        // The API takes up to 50 at a time.
        const ids = printable.map(({ s }) => s._id);
        for (let i = 0; i < ids.length; i += 50) markLabelsPrinted(ids.slice(i, i + 50)).catch(() => {});
    };

    const sendToPrinter = async () => {
        if (!printer) return;
        setSending(true);
        setSendError('');
        const ids = printable.map(({ s }) => s._id);
        const made = [];
        try {
            for (let i = 0; i < ids.length; i += PER_JOB) made.push(await printOnPrinter(printer._id, ids.slice(i, i + PER_JOB)));
        } catch (err) {
            setSendError(errorMessage(err, t('common.failed')));
        } finally {
            setJobs(made);
            setSending(false);
        }
    };

    const retry = async (job) => {
        try {
            const again = await retryPrintJob(job._id);
            setJobs((list) => list.map((j) => (j._id === job._id ? again : j)));
        } catch (err) {
            setSendError(errorMessage(err, t('common.failed')));
        }
    };

    return (
        <div className="labels-page">
            <style>{`@page { size: ${label.widthMm}mm ${label.heightMm}mm; margin: 0; }`}</style>
            <div className="labels-toolbar">
                <Link to={accession ? `/orders/${accession}` : '/imports'} className="btn btn-ghost">
                    {t('common.back')}
                </Link>
                <span className="muted">{t('labels.summary', { count: printable.length, w: label.widthMm, h: label.heightMm })}</span>
                <div className="labels-actions">
                    {printers.length > 1 && (
                        <select className="select" aria-label={t('labels.printer')} value={printerId} onChange={(e) => setPrinterId(e.target.value)}>
                            {printers.map((p) => (
                                <option key={p._id} value={p._id}>
                                    {p.name}
                                </option>
                            ))}
                        </select>
                    )}
                    {printer && (
                        <button type="button" className="btn btn-primary" onClick={sendToPrinter} disabled={sending || waiting || !printable.length} autoFocus>
                            {t('labels.printOn', { name: printer.name })}
                        </button>
                    )}
                    <button type="button" className={printer ? 'btn btn-ghost' : 'btn btn-primary'} onClick={print} autoFocus={!printer}>
                        {t('labels.print')}
                    </button>
                </div>
            </div>
            {(jobs.length > 0 || sendError) && (
                <div className="labels-status" role="status">
                    {jobs.map((j) => (
                        <span key={j._id}>
                            {jobText(j)}{' '}
                            {j.status === 'failed' && (
                                <button type="button" className="btn btn-ghost btn-sm" onClick={() => retry(j)}>
                                    {t('labels.job.retry')}
                                </button>
                            )}
                        </span>
                    ))}
                    {sendError && <span className="text-danger">{sendError}</span>}
                </div>
            )}
            <div className="labels-sheet">
                {printable.map(({ s, order, patient }) => (
                    <div key={s._id} className="label" style={{ width: `${label.widthMm}mm`, height: `${label.heightMm}mm` }}>
                        <div className="label-name">{patientName(patient)}</div>
                        <div className="label-line">
                            <span>{patient.mrn}</span>
                            {label.showDob && patient.dob && <span>{formatDay(patient.dob)}</span>}
                            <span>{sexLabel(patient.sex).charAt(0)}</span>
                            {order.priority === 'urgent' && <strong>{t('order.urgent').toUpperCase()}</strong>}
                        </div>
                        <Barcode value={s.barcode} className="label-barcode" />
                        <div className="label-line">
                            <strong>{printedBarcode(s.barcode)}</strong>
                            {label.showPanels && <span>{s.panelCodes.join(' ')}</span>}
                        </div>
                        <div className="label-line label-small">
                            <span>{s.containerType}</span>
                            {label.showCollected && <span>{s.collectedAt ? formatDateTime(s.collectedAt) : t('labels.collectedBlank')}</span>}
                        </div>
                    </div>
                ))}
            </div>
        </div>
    );
}

function jobText(j) {
    const name = j.printerName;
    if (j.status === 'done') return t('labels.job.done', { count: j.printed, name });
    if (j.status === 'failed') return t('labels.job.failed', { name, reason: j.lastError });
    if (j.status === 'cancelled') return t('labels.job.cancelled');
    if (j.status === 'pending' && j.lastError) return t('labels.job.retrying', { reason: j.lastError });
    return t(j.status === 'leased' ? 'labels.job.leased' : 'labels.job.pending', { name });
}
