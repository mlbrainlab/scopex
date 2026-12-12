import type { Request } from 'express';
import { fromNodeHeaders } from 'better-auth/node';
import { getAuth } from '../auth.js';
import { auditReq } from '../audit.js';
import SignatureAttempt from '../models/SignatureAttempt.ts';
import { Problem } from '../problem.ts';

// Signing with a password: releasing results at verification, and other
// actions that need the person's own confirmation. The person gives their
// password again, so the action is tied to them and not only to whoever
// left a session open. After MAX_FAILURES wrong passwords in WINDOW_MS the
// person's sessions end and signing stays refused until the window passes.
export const MAX_FAILURES = 5;
const WINDOW_MS = 15 * 60 * 1000;

// What a signature on a release means, as recorded on the version.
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

const signedOut = () => new Problem(401, 'signed_out', 'Too many wrong passwords: sign in again.');

// Checks the signed-in person's password; throws a Problem when it is
// missing or wrong. A wrong password answers 403 (the web app takes 401 as
// signed out), except when the sessions were just ended.
//
// The attempt is recorded before it is counted and before the password is
// checked: the n-th attempt counts at least n, so of any number sent at
// once no more than MAX_FAILURES reach the password check.
export async function checkSignature(req: Request, password: string | undefined, about: { entity: string; entityId: string }): Promise<void> {
    const user = req.user!;
    if (!password) throw new Problem(400, 'signature_required', 'Enter your password to sign.');
    const attempt = await SignatureAttempt.create({ user: user.id });
    const since = new Date(Date.now() - WINDOW_MS);
    const attempts = await SignatureAttempt.countDocuments({ user: user.id, at: { $gt: since } });
    if (attempts > MAX_FAILURES) {
        await attempt.deleteOne();
        await endSessions(user.id);
        throw signedOut();
    }
    const auth = await getAuth();
    let ok = false;
    try {
        ok = (await auth.api.verifyPassword({ body: { password }, headers: fromNodeHeaders(req.headers) }))?.status === true;
    } catch {
        ok = false;
    }
    if (ok) {
        await SignatureAttempt.deleteMany({ user: user.id });
        return;
    }
    const left = MAX_FAILURES - attempts;
    await auditReq(req, { action: 'signature.failed', entity: about.entity, entityId: about.entityId, details: { attemptsLeft: left } });
    if (left <= 0) {
        await endSessions(user.id);
        await auditReq(req, { action: 'auth.signed_out_after_failed_signatures', entity: 'session', details: { failures: attempts } });
        throw signedOut();
    }
    throw new Problem(403, 'wrong_password', 'That password is not right.', { attemptsLeft: left });
}
