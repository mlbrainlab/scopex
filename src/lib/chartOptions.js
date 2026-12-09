// Chart.js settings shared by the dashboard charts: recessive axes and grid,
// a tooltip in the surface colours.

export function axisOptions(theme, { indexAxis = 'x' } = {}) {
    const value = {
        beginAtZero: true,
        ticks: { precision: 0, color: theme['text-secondary'], font: { size: 12 } },
        grid: { color: theme['chart-grid'] },
        border: { display: false },
    };
    const category = {
        ticks: { color: theme['text-secondary'], font: { size: 12 }, autoSkip: true, maxRotation: 0 },
        grid: { display: false },
        border: { color: theme['chart-axis'] },
    };
    return indexAxis === 'y' ? { x: value, y: category } : { x: category, y: value };
}

export function tooltip(theme) {
    return {
        backgroundColor: theme['surface-raised'],
        titleColor: theme['text-primary'],
        bodyColor: theme['text-secondary'],
        borderColor: theme.border,
        borderWidth: 1,
        padding: 10,
        displayColors: false,
        cornerRadius: 8,
    };
}

export function countBy(items, keyFn) {
    const out = {};
    for (const it of items) {
        const k = keyFn(it);
        out[k] = (out[k] ?? 0) + 1;
    }
    return out;
}
