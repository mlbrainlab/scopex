import { t } from '../i18n';

// Status pill with an icon and a label, so colour is never the only cue.
const TONES = {
    ordered: 'pending',
    in_progress: 'info',
    completed: 'good',
    cancelled: 'neutral',
    awaiting_collection: 'pending',
    collected: 'info',
    received: 'good',
    rejected: 'danger',
    not_started: 'neutral',
    draft: 'pending',
    correcting: 'pending',
    awaiting_review: 'info',
    released: 'good',
};

// Analyzer messages (the message log) and instrument connections.
export const MESSAGE_TONES = {
    matched: 'good',
    imported: 'good',
    resolved: 'good',
    partial: 'pending',
    unmatched: 'danger',
    received: 'info',
    qc: 'neutral',
    duplicate: 'neutral',
    error: 'danger',
    queued: 'pending',
    acknowledged: 'good',
    rejected: 'danger',
    failed: 'danger',
    superseded: 'neutral',
};
// Results sent to EMR interfaces.
export const DELIVERY_TONES = {
    pending: 'pending',
    leased: 'info',
    done: 'good',
    rejected: 'danger',
    failed: 'danger',
    superseded: 'neutral',
    cancelled: 'neutral',
};
export const CONNECTION_TONES = {
    connected: 'good',
    listening: 'info',
    connecting: 'pending',
    disconnected: 'neutral',
    error: 'danger',
    unsupported: 'neutral',
    unknown: 'neutral',
};

const ICONS = {
    pending: (
        <>
            <circle cx="12" cy="12" r="8.5" />
            <path d="M12 8v4.5l3 2" />
        </>
    ),
    info: <path d="M5 12h14M13 6l6 6-6 6" />,
    good: <path d="M5 12.5l4.5 4.5L19 7.5" />,
    danger: <path d="M7 7l10 10M17 7L7 17" />,
    neutral: <path d="M6 12h12" />,
};

// `prefix` and `tones` pick another family of statuses: messageStatus, connection.
export default function StatusBadge({ status, prefix = 'status', tones = TONES }) {
    const tone = tones[status] ?? 'neutral';
    return (
        <span className={`status status-${tone}`}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                {ICONS[tone]}
            </svg>
            {t(`${prefix}.${status}`)}
        </span>
    );
}
