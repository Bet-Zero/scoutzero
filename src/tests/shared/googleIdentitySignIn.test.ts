import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  auth: { currentUser: null as unknown },
  linkWithCredential: vi.fn(),
  linkWithPopup: vi.fn(),
  signInWithCredential: vi.fn(),
  signInWithPopup: vi.fn(),
  credential: vi.fn(),
  credentialFromError: vi.fn(),
  requestGoogleAccessToken: vi.fn(),
  ready: true,
}));

vi.mock('@/firebaseConfig', () => ({
  auth: { get currentUser() { return mocks.auth.currentUser; } },
}));
vi.mock('@/shared/hooks/useAuth', () => ({ getAnonymousUser: vi.fn() }));
vi.mock('firebase/auth', () => {
  class GoogleAuthProvider {
    static PROVIDER_ID = 'google.com';
    static credential = mocks.credential;
    static credentialFromError = mocks.credentialFromError;
    setCustomParameters() {}
  }
  return {
    GoogleAuthProvider,
    linkWithCredential: mocks.linkWithCredential,
    linkWithPopup: mocks.linkWithPopup,
    signInWithCredential: mocks.signInWithCredential,
    signInWithPopup: mocks.signInWithPopup,
    signOut: vi.fn(),
  };
});
vi.mock('@/shared/utils/googleIdentity', async () => {
  const actual = await vi.importActual<typeof import('@/shared/utils/googleIdentity')>(
    '@/shared/utils/googleIdentity'
  );
  return {
    GoogleIdentityError: actual.GoogleIdentityError,
    usesGoogleIdentityPopup: () => true,
    isGoogleIdentityReady: () => mocks.ready,
    requestGoogleAccessToken: mocks.requestGoogleAccessToken,
  };
});

import { signInWithGoogle } from '@/shared/utils/googleSignIn';
import { GoogleIdentityError } from '@/shared/utils/googleIdentity';

const guest = { uid: 'guest-1', isAnonymous: true, providerData: [] };
const googleCredential = { providerId: 'google.com', accessToken: 'token-1' };
const authError = (code: string) => Object.assign(new Error(code), { code });

beforeEach(() => {
  for (const fn of [
    mocks.linkWithCredential, mocks.linkWithPopup, mocks.signInWithCredential,
    mocks.signInWithPopup, mocks.credential, mocks.credentialFromError,
    mocks.requestGoogleAccessToken,
  ]) fn.mockReset();
  mocks.auth.currentUser = guest;
  mocks.ready = true;
  mocks.requestGoogleAccessToken.mockResolvedValue('token-1');
  mocks.credential.mockReturnValue(googleCredential);
});

describe("signInWithGoogle with Google's own pop-up", () => {
  it('upgrades the guest with the Google token, without Firebase pop-ups', async () => {
    mocks.linkWithCredential.mockResolvedValue({ user: guest });
    await expect(signInWithGoogle()).resolves.toEqual({ kind: 'linked' });
    expect(mocks.credential).toHaveBeenCalledWith(null, 'token-1');
    expect(mocks.linkWithCredential).toHaveBeenCalledWith(guest, googleCredential);
    expect(mocks.linkWithPopup).not.toHaveBeenCalled();
    expect(mocks.signInWithPopup).not.toHaveBeenCalled();
  });

  it('opens the pop-up inside the click, before any wait', () => {
    void signInWithGoogle();
    expect(mocks.requestGoogleAccessToken).toHaveBeenCalledTimes(1);
  });

  it('switches to the Google account when it already has its own account', async () => {
    const error = authError('auth/credential-already-in-use');
    const fromError = { providerId: 'google.com', idToken: 'from-error' };
    mocks.linkWithCredential.mockRejectedValue(error);
    mocks.credentialFromError.mockReturnValue(fromError);
    mocks.signInWithCredential.mockResolvedValue({});
    await expect(signInWithGoogle()).resolves.toEqual({ kind: 'switched' });
    expect(mocks.signInWithCredential).toHaveBeenCalledWith(expect.anything(), fromError);
  });

  it('switches with its own token when the error carries no credential', async () => {
    mocks.linkWithCredential.mockRejectedValue(authError('auth/credential-already-in-use'));
    mocks.credentialFromError.mockReturnValue(null);
    mocks.signInWithCredential.mockResolvedValue({});
    await expect(signInWithGoogle()).resolves.toEqual({ kind: 'switched' });
    expect(mocks.signInWithCredential).toHaveBeenCalledWith(expect.anything(), googleCredential);
  });

  it('stays a guest when the user declines the switch', async () => {
    mocks.linkWithCredential.mockRejectedValue(authError('auth/credential-already-in-use'));
    await expect(signInWithGoogle({ confirmSwitch: () => false })).resolves.toEqual({
      kind: 'cancelled',
    });
    expect(mocks.signInWithCredential).not.toHaveBeenCalled();
  });

  it('signs in directly when there is no guest session', async () => {
    mocks.auth.currentUser = null;
    mocks.signInWithCredential.mockResolvedValue({});
    await expect(signInWithGoogle()).resolves.toEqual({ kind: 'signedIn' });
    expect(mocks.signInWithCredential).toHaveBeenCalledWith(expect.anything(), googleCredential);
  });

  it('treats closing Google’s pop-up as a cancel', async () => {
    mocks.requestGoogleAccessToken.mockRejectedValue(new GoogleIdentityError('cancelled'));
    await expect(signInWithGoogle()).resolves.toEqual({ kind: 'cancelled' });
    expect(mocks.linkWithCredential).not.toHaveBeenCalled();
  });

  it('explains a blocked pop-up', async () => {
    mocks.requestGoogleAccessToken.mockRejectedValue(new GoogleIdentityError('blocked'));
    const result = await signInWithGoogle();
    expect(result).toEqual({ kind: 'error', message: expect.stringMatching(/blocked the sign-in window/) });
  });

  it("falls back to Firebase's pop-up when Google's script has not loaded", async () => {
    mocks.ready = false;
    mocks.linkWithPopup.mockResolvedValue({ user: guest });
    await expect(signInWithGoogle()).resolves.toEqual({ kind: 'linked' });
    expect(mocks.requestGoogleAccessToken).not.toHaveBeenCalled();
    expect(mocks.linkWithPopup).toHaveBeenCalled();
  });
});
