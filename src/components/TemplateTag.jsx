import { getTemplate } from '../data/templates';

// Test name with its identity dot. The name is always shown, so colour is
// never the only cue.
export default function TemplateTag({ name }) {
    const color = getTemplate(name)?.color ?? 'var(--text-tertiary)';
    return (
        <span className="template-tag">
            <span className="template-dot" style={{ background: color }} aria-hidden="true" />
            {name}
        </span>
    );
}
