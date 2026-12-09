import { panelColor } from '../lib/lis';

// Test (panel) name with its identity dot; the name is always shown.
export default function PanelTag({ panel, short = false }) {
    return (
        <span className="template-tag" title={short ? panel.name : undefined}>
            <span className="template-dot" style={{ background: panelColor(panel.color) }} aria-hidden="true" />
            {short ? panel.code : panel.name}
        </span>
    );
}
