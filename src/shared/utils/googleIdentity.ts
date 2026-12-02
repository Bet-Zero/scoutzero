/**
 * FILE: src/shared/utils/googleIdentity.ts
 * PURPOSE: Google's own sign-in pop-up (Google Identity Services token client) for the live site
 * OWNERSHIP: Shared: auth
 *
 * Firebase's pop-up waits for its result through a hidden frame and gives up
 * 8 seconds after the browser hides the pop-up from the page. In some browsers
 * that result never arrives in time (it only did with DevTools open), so
 * sign-in silently read as cancelled. Google's pop-up hands the access token
 * straight back to this page; Firebase then signs in with that token.
 *
 * LINKS:
 *  - Used in: src/shared/utils/googleSignIn.ts, src/core/layout/AccountMenu.tsx
 */

const GIS_SCRIPT_SRC = 'https://accounts.google.com/gsi/client';

/** The project's OAuth web client (public; shown in every Google sign-in pop-up). */
export const GOOGLE_OAUTH_CLIENT_ID =
  '105500121903-o2iavnnmb99o84c5pd686d0k9hn2jfvg.apps.googleusercontent.com';

/** Sites listed as Authorized JavaScript origins on that client. */
const GOOGLE_IDENTITY_HOSTS = new Set(['scoutzero.vercel.app']);

type TokenResponse = { access_token?: string; error?: string };
type TokenClientError = { type?: string };
type TokenClient = { requestAccessToken: () => void };
type GoogleOAuth2 = {
  initTokenClient: (config: {
    client_id: string;
    scope: string;
    prompt?: string;
    callback: (response: TokenResponse) => void;
    error_callback?: (error: TokenClientError) => void;
  }) => TokenClient;
};

declare global {
  interface Window {
    google?: { accounts?: { oauth2?: GoogleOAuth2 } };
  }
}

export type GoogleIdentityFailure = 'cancelled' | 'blocked' | 'failed';

export class GoogleIdentityError extends Error {
  constructor(public readonly kind: GoogleIdentityFailure) {
    super(`Google sign-in ${kind}`);
  }
}

export const usesGoogleIdentityPopup = (): boolean =>
  typeof window !== 'undefined' &&
  GOOGLE_IDENTITY_HOSTS.has(window.location.host);

const oauth2 = (): GoogleOAuth2 | undefined =>
  typeof window === 'undefined' ? undefined : window.google?.accounts?.oauth2;

/** True once Google's script is ready, so a click can open its pop-up at once. */
export const isGoogleIdentityReady = (): boolean => Boolean(oauth2());

let loading: Promise<void> | null = null;

/** Loads Google's sign-in script ahead of the click (a pop-up must open inside the click). */
export const preloadGoogleIdentity = (): Promise<void> => {
  if (!usesGoogleIdentityPopup() || isGoogleIdentityReady()) {
    return Promise.resolve();
  }
  loading ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = GIS_SCRIPT_SRC;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      loading = null;
      script.remove();
      reject(new Error('Google sign-in script failed to load'));
    };
    document.head.appendChild(script);
  });
  return loading;
};

/**
 * Opens Google's account chooser and resolves with an access token. Call it
 * synchronously from the click handler, or the browser blocks the pop-up.
 */
export const requestGoogleAccessToken = (): Promise<string> =>
  new Promise((resolve, reject) => {
    const api = oauth2();
    if (!api) {
      reject(new GoogleIdentityError('failed'));
      return;
    }
    const client = api.initTokenClient({
      client_id: GOOGLE_OAUTH_CLIENT_ID,
      scope: 'openid email profile',
      prompt: 'select_account',
      callback: (response) => {
        if (response.access_token) resolve(response.access_token);
        else
          reject(
            new GoogleIdentityError(
              response.error === 'access_denied' ? 'cancelled' : 'failed'
            )
          );
      },
      error_callback: (error) => {
        reject(
          new GoogleIdentityError(
            error?.type === 'popup_closed'
              ? 'cancelled'
              : error?.type === 'popup_failed_to_open'
                ? 'blocked'
                : 'failed'
          )
        );
      },
    });
    client.requestAccessToken();
  });
