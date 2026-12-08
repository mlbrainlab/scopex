import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { t } from '../i18n';
import { fetchOrder, fetchSettings, markLabelsPrinted } from '../lib/api';
import { formatDateTime, formatDay, patientName, printedBarcode, sexLabel } from '../lib/lis';
import Barcode from '../components/Barcode';

// Print-only sheet of specimen labels, one per page at the configured label
// size, for any printer the operating system knows (label printers included).
export default function LabelsPage() {
    const { accession } = useParams();
    const [data, setData] = useState(null);
    const [error, setError] = useState(false);

    useEffect(() => {
        Promise.all([fetchOrder(accession), fetchSettings()])
            .then(([detail, settings]) => setData({ ...detail, settings }))
            .catch(() => setError(true));
    }, [accession]);

    if (error) return <p className="labels-toolbar">{t('order.loadError')}</p>;
    if (!data) return <p className="labels-toolbar muted">{t('common.loading')}</p>;

    const { order, patient, specimens, settings } = data;
    const label = settings.label;
    const printable = specimens.filter((s) => s.status !== 'rejected');

    const print = () => {
        window.print();
        markLabelsPrinted(printable.map((s) => s._id)).catch(() => {});
    };

    return (
        <div className="labels-page">
            <style>{`@page { size: ${label.widthMm}mm ${label.heightMm}mm; margin: 0; }`}</style>
            <div className="labels-toolbar">
                <Link to={`/orders/${order.accession}`} className="btn btn-ghost">
                    {t('common.back')}
                </Link>
                <span className="muted">{t('labels.summary', { count: printable.length, w: label.widthMm, h: label.heightMm })}</span>
                <button type="button" className="btn btn-primary" onClick={print} autoFocus>
                    {t('labels.print')}
                </button>
            </div>
            <div className="labels-sheet">
                {printable.map((s) => (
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
