import { t } from '../i18n';

// A result flag: the letter is always shown, and screen readers hear the
// word, so the colour is never the only cue. Normal results show nothing.
export default function FlagBadge({ flag }) {
    if (!flag || flag === 'N') return null;
    const critical = flag === 'LL' || flag === 'HH';
    return (
        <span className={`flag ${critical ? 'flag-critical' : 'flag-abnormal'}`} title={t(`flag.${flag}`)}>
            <span aria-hidden="true">{flag}</span>
            <span className="visually-hidden">{t(`flag.${flag}`)}</span>
        </span>
    );
}
