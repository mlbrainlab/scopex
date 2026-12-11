import mongoose from 'mongoose';
import { SEXES } from './Panel.js';

const PatientSchema = new mongoose.Schema(
    {
        mrn: { type: String, required: true, unique: true },
        familyName: { type: String, required: true },
        givenName: { type: String, default: '' },
        // A calendar date (YYYY-MM-DD), not an instant, so it never shifts by timezone.
        dob: { type: String },
        sex: { type: String, enum: SEXES, default: 'U' },
        phone: { type: String, default: '' },
        // Lower-cased "family given mrn" for search.
        search: { type: String, index: true },
        createdBy: { id: String, name: String },
    },
    { timestamps: true, versionKey: false },
);

PatientSchema.pre('validate', function setSearch() {
    this.search = [this.familyName, this.givenName, this.mrn].filter(Boolean).join(' ').toLowerCase();
});

// Defined once: tests and the dev server may import this module more than once.
// Host query: has anything changed since the bridge's last fetch?
PatientSchema.index({ updatedAt: -1 });

const definePatient = () => mongoose.model('Patient', PatientSchema);
export default /** @type {ReturnType<typeof definePatient>} */ (mongoose.models.Patient) ?? definePatient();
