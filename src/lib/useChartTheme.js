import { useEffect, useState } from 'react';

const VARS = ['--chart-accent', '--chart-muted', '--chart-grid', '--chart-axis', '--text-secondary', '--text-primary', '--surface-raised', '--border'];

function read() {
    const css = getComputedStyle(document.documentElement);
    return Object.fromEntries(VARS.map((v) => [v.slice(2), css.getPropertyValue(v).trim()]));
}

// Chart.js paints to canvas and can't use CSS variables, so read the theme
// tokens and re-read them when the OS switches light/dark.
export default function useChartTheme() {
    const [theme, setTheme] = useState(read);
    useEffect(() => {
        const mq = window.matchMedia('(prefers-color-scheme: dark)');
        const update = () => setTheme(read());
        mq.addEventListener('change', update);
        return () => mq.removeEventListener('change', update);
    }, []);
    return theme;
}
