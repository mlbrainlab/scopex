import mongoose from 'mongoose';

// A wrong password given to sign results. Counted per person over the last
// 15 minutes: too many and their sessions are ended (signature.ts). Holds no
// password, only who and when.
const SignatureFailureSchema = new mongoose.Schema(
    {
        user: { type: String, required: true, index: true },
        at: { type: Date, default: Date.now, expires: 900 },
    },
    { versionKey: false },
);

// Defined once: tests and the dev server may import this module more than once.
const define = () => mongoose.model('SignatureFailure', SignatureFailureSchema);
export default (mongoose.models.SignatureFailure as ReturnType<typeof define>) ?? define();
