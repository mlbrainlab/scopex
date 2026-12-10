import { t } from '../i18n';
import { rangeText } from '@scopex/shared/flags';
import FlagBadge from './FlagBadge';

// Stored results with their flag, unit and the reference range they were
// judged against. With `previous`, adds the patient's earlier result.
export default function ResultsTable({ values, previous }) {
    if (!values?.length) return <p className="muted">{t('results.none')}</p>;
    const before = new Map((previous?.values ?? []).map((v) => [v.key, v]));
    return (
        <table className="table results-table">
            <thead>
                <tr>
                    <th>{t('results.test')}</th>
                    <th>{t('results.result')}</th>
                    <th className="hide-phone">{t('results.range')}</th>
                    {previous && <th className="hide-phone">{t('results.previous')}</th>}
                </tr>
            </thead>
            <tbody>
                {values.map((v) => {
                    const prev = before.get(v.key);
                    return (
                        <tr key={v.key} className={v.flag && v.flag !== 'N' ? 'result-flagged' : undefined}>
                            <td>{v.label ?? v.key}</td>
                            <td className={v.type === 'longtext' ? 'result-long' : 'result-value'}>
                                <span className={v.flag && v.flag !== 'N' ? 'strong' : undefined}>{v.value}</span>
                                {v.unit && <span className="muted"> {v.unit}</span>} <FlagBadge flag={v.flag} />
                                {v.flagComputed && v.flag && v.flag !== 'N' && (
                                    <span className="muted small" title={t('results.flagComputed')}>
                                        {' '}
                                        *<span className="visually-hidden">{t('results.flagComputed')}</span>
                                    </span>
                                )}
                            </td>
                            <td className="hide-phone muted">{rangeText(v.refRange) || '—'}</td>
                            {previous && (
                                <td className="hide-phone muted">
                                    {prev ? (
                                        <>
                                            {prev.value} <FlagBadge flag={prev.flag} />
                                        </>
                                    ) : (
                                        '—'
                                    )}
                                </td>
                            )}
                        </tr>
                    );
                })}
            </tbody>
        </table>
    );
}
