import type { Request } from 'express';
import { fromNodeHeaders } from 'better-auth/node';
import { getAuth } from '../auth.js';
import { auditReq } from '../audit.js';
import SignatureFailure from '../models/SignatureFailure.ts';
import { Problem } from '../problem.ts';

// Signing results at verification: the verifier gives their password again,
// so the release is tied to the person and not only to whoever left a
// session open. Wrong passwords are counted; after MAX_FAILURES in
// WINDOW_MS the person's sessions end and they sign in again.
export const MAX_FAILURES = 5;
const WINDOW_MS = 15 * 60 * 1000;

// What a signature means, as recorded on the version and shown to the signer.
export const SIGNATURE_MEANING = 'reviewed_and_approved_for_release';

// Settings written before this switch existed have no value: signing is on.
export function signingRequired(settings: { signAtVerification?: boolean | null }): boolean {
    return settings.signAtVerification !== false;
}

async function endSessions(userId: string) {
    const auth = await getAuth();
    const ctx = await auth.$context;
    await ctx.internalAdapter.deleteUserSessions(userId);
}

// Checks the signed-in person's password; throws a Problem when it is
// missing or wrong. Never answers 401 for a wrong password (the web app
// takes 401 as signed out), except when the sessions were just ended.
export async function checkSignature(req: Request, password: string | undefined, entityId: string): Promise<void> {
    const user = req.user!;
    if (!password) throw new Problem(400, 'signature_required', 'Enter your password to sign these results.');
    const since = new Date(Date.now() - WINDOW_MS);
    if ((await SignatureFailure.countDocuments({ user: user.id, at: { $gt: since } })) >= MAX_FAILURES) {
        await endSessions(user.id);
        throw new Problem(401, 'signed_out', 'Too many wrong passwords: sign in again.');
    }
    const auth = await getAuth();
    let ok = false;
    try {
        ok = (await auth.api.verifyPassword({ body: { password }, headers: fromNodeHeaders(req.headers) }))?.status === true;
    } catch {
        ok = false;
    }
    if (ok) {
        await SignatureFailure.deleteMany({ user: user.id });
        return;
    }
    await SignatureFailure.create({ user: user.id });
    const failures = await SignatureFailure.countDocuments({ user: user.id, at: { $gt: since } });
    const left = Math.max(0, MAX_FAILURES - failures);
    await auditReq(req, { action: 'report.sign_failed', entity: 'report', entityId, details: { attemptsLeft: left } });
    if (!left) {
        await endSessions(user.id);
        await auditReq(req, { action: 'auth.signed_out_after_failed_signatures', entity: 'session', details: { failures } });
        throw new Problem(401, 'signed_out', 'Too many wrong passwords: sign in again.');
    }
    throw new Problem(403, 'wrong_password', 'That password is not right.', { attemptsLeft: left });
}
