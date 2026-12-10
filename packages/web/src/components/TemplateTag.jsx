import { legacyTemplate } from '../lib/legacy';

// The name of an old report form with its identity dot (legacy reports).
// The name is always shown, so colour is never the only cue.
export default function TemplateTag({ name }) {
    const color = legacyTemplate(name)?.color ?? 'var(--text-tertiary)';
    return (
        <span className="template-tag">
            <span className="template-dot" style={{ background: color }} aria-hidden="true" />
            {name}
        </span>
    );
}
