import { useEffect, useState } from 'react';
import { t } from '../i18n';
import Drawer from './Drawer';

// Asks for a reason (or a comment) before an action that needs one:
// cancelling an order, rejecting a specimen, correcting or sending back results.
export default function ReasonDrawer({ request, onClose, onSubmit, title, subtitle, action, tone = 'danger', label = t('common.reason'), maxLength = 200 }) {
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);
    useEffect(() => setReason(''), [request]);

    const submit = async (e) => {
        e.preventDefault();
        if (!reason.trim()) return;
        setBusy(true);
        await onSubmit(reason.trim());
        setBusy(false);
    };

    return (
        <Drawer
            open={Boolean(request)}
            onClose={onClose}
            title={title}
            subtitle={subtitle}
            width={460}
            footer={
                <>
                    <button type="button" className="btn btn-ghost" onClick={onClose}>
                        {t('common.back')}
                    </button>
                    <button type="submit" form="reason-form" className={`btn btn-${tone}`} disabled={busy || !reason.trim()}>
                        {action}
                    </button>
                </>
            }
        >
            <form id="reason-form" className="stack" onSubmit={submit}>
                <div className="field">
                    <label htmlFor="reason">
                        {label} <span className="req">*</span>
                    </label>
                    <textarea id="reason" className="input" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={maxLength} data-autofocus />
                </div>
            </form>
        </Drawer>
    );
}
