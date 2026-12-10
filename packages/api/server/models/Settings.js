import mongoose from 'mongoose';

export const DEFAULT_CONTAINER_TYPES = [
    'EDTA tube (lavender)',
    'Serum tube (gold)',
    'Citrate tube (light blue)',
    'Sterile container',
    'Stool container',
    'Semen container',
    'Bone marrow aspirate (EDTA)',
    'Swab',
];

// The starting timezone: LAB_TIMEZONE if it names a real zone, else the server's.
function defaultTimezone() {
    for (const zone of [process.env.LAB_TIMEZONE, Intl.DateTimeFormat().resolvedOptions().timeZone]) {
        if (!zone) continue;
        try {
            new Intl.DateTimeFormat('en', { timeZone: zone });
            return zone;
        } catch {
            // not a timezone name; try the next one
        }
    }
    return 'UTC';
}

// Lab-wide settings: one document with _id 'lab'.
const SettingsSchema = new mongoose.Schema(
    {
        _id: { type: String, default: 'lab' },
        labName: { type: String, default: 'Scopex laboratory' },
        address: { type: String, default: '' },
        phone: { type: String, default: '' },
        reportFooter: { type: String, default: '' },
        timezone: { type: String, default: defaultTimezone },
        twoPersonVerification: { type: Boolean, default: true },
        containerTypes: { type: [String], default: () => [...DEFAULT_CONTAINER_TYPES] },
        label: {
            widthMm: { type: Number, default: 50 },
            heightMm: { type: Number, default: 25 },
            showDob: { type: Boolean, default: true },
            showPanels: { type: Boolean, default: true },
            showCollected: { type: Boolean, default: true },
        },
    },
    { timestamps: true, versionKey: false },
);

// Defined once: tests and the dev server may import this module more than once.
const defineSettings = () => mongoose.model('Settings', SettingsSchema);
const Settings = /** @type {ReturnType<typeof defineSettings>} */ (mongoose.models.Settings) ?? defineSettings();

export async function getSettings() {
    return Settings.findOneAndUpdate({ _id: 'lab' }, { $setOnInsert: { _id: 'lab' } }, { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }).lean();
}

export default Settings;
