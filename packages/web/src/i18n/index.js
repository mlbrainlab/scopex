import en from './en.js';

// All UI text is looked up here, so a translation is one more dictionary.
// Values may hold {name} placeholders; a value can also be an object of
// plural forms ({ one, other }) chosen by vars.count.
const dictionary = en;
const plurals = new Intl.PluralRules('en');

export function t(key, vars) {
    let text = dictionary[key];
    if (text === undefined) {
        if (import.meta.env?.DEV) console.warn(`Missing UI text: ${key}`);
        return key;
    }
    if (typeof text === 'object') text = text[plurals.select(vars?.count ?? 0)] ?? text.other;
    return vars ? text.replace(/\{(\w+)\}/g, (m, name) => (vars[name] ?? m).toString()) : text;
}
