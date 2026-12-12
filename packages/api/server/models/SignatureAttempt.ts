import mongoose from 'mongoose';

// One attempt to sign with a password, recorded before the password is
// checked so parallel guesses are counted too, and removed when one
// succeeds. What's left are wrong passwords, counted per person over the
// last 15 minutes (results/signature.ts). Holds no password.
const SignatureAttemptSchema = new mongoose.Schema(
    {
        user: { type: String, required: true, index: true },
        at: { type: Date, default: Date.now, expires: 900 },
    },
    { versionKey: false },
);

// Defined once: tests and the dev server may import this module more than once.
const define = () => mongoose.model('SignatureAttempt', SignatureAttemptSchema);
export default (mongoose.models.SignatureAttempt as ReturnType<typeof define>) ?? define();
