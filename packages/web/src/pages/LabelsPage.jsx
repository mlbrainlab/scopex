import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { t } from '../i18n';
import { fetchOrder, fetchSettings, markLabelsPrinted } from '../lib/api';
import { formatDateTime, formatDay, patientName, printedBarcode, sexLabel } from '../lib/lis';
import Barcode from '../components/Barcode';

const MAX_ORDERS = 100;

// Loads orders a few at a time.
async function loadOrders(accessions) {
    const out = [];
    for (let i = 0; i < accessions.length; i += 6) out.push(...(await Promise.all(accessions.slice(i, i + 6).map(fetchOrder))));
    return out;
}

// Print-only sheet of specimen labels, one per page at the configured label
// size, for any printer the operating system knows (label printers included).
// One order (/print/labels/:accession) or several (?orders=A,B, from an import).
export default function LabelsPage() {
    const { accession } = useParams();
    const [params] = useSearchParams();
    const list = accession ? [accession] : (params.get('orders') ?? '').split(',').filter(Boolean).slice(0, MAX_ORDERS);
    const key = list.join(',');
    const [data, setData] = useState(null);
    const [error, setError] = useState(false);

    useEffect(() => {
        Promise.all([loadOrders(key.split(',').filter(Boolean)), fetchSettings()])
            .then(([orders, settings]) => setData({ orders, settings }))
            .catch(() => setError(true));
    }, [key]);

    if (error || !list.length) return <p className="labels-toolbar">{t('order.loadError')}</p>;
    if (!data) return <p className="labels-toolbar muted">{t('common.loading')}</p>;

    const { orders, settings } = data;
    const label = settings.label;
    const printable = orders.flatMap(({ order, patient, specimens }) => specimens.filter((s) => s.status !== 'rejected').map((s) => ({ s, order, patient })));

    const print = () => {
        window.print();
        // The API takes up to 50 at a time.
        const ids = printable.map(({ s }) => s._id);
        for (let i = 0; i < ids.length; i += 50) markLabelsPrinted(ids.slice(i, i + 50)).catch(() => {});
    };

    return (
        <div className="labels-page">
            <style>{`@page { size: ${label.widthMm}mm ${label.heightMm}mm; margin: 0; }`}</style>
            <div className="labels-toolbar">
                <Link to={accession ? `/orders/${accession}` : '/imports'} className="btn btn-ghost">
                    {t('common.back')}
                </Link>
                <span className="muted">{t('labels.summary', { count: printable.length, w: label.widthMm, h: label.heightMm })}</span>
                <button type="button" className="btn btn-primary" onClick={print} autoFocus>
                    {t('labels.print')}
                </button>
            </div>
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
