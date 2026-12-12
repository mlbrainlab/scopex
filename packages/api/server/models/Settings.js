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
        // Verifiers sign each release with their password. Settings saved
        // before this switch existed have no value, which counts as on
        // (results/signature.ts). Every change is audited.
        signAtVerification: { type: Boolean, default: true },
        // Whether records imported from an earlier system go out through the
        // HL7, FHIR and file interfaces (Phases 5-6). Off: they are shown in
        // Scopex only. Every change is audited.
        exportHistorical: { type: Boolean, default: false },
        // Years records are kept after their work ended; null keeps them for
        // ever. Nothing is deleted until an admin runs the purge
        // (retention/purge.ts). Every change is audited.
        retentionYears: { type: Number, default: null },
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
