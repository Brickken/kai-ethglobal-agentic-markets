'use client';

import { createAuthClient } from 'better-auth/react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import styles from './dashboard.module.css';

const authClient = createAuthClient();

export function AuthButton({ action }: { action: 'sign-in' | 'sign-out' }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const isSignIn = action === 'sign-in';

  async function handleClick() {
    setPending(true);
    setFailed(false);

    try {
      if (isSignIn) {
        const { error } = await authClient.signIn.social({ provider: 'github', callbackURL: '/' });
        if (!error) return;
      } else {
        const { error } = await authClient.signOut();
        if (!error) {
          router.refresh();
          return;
        }
      }
    } catch {
      // Use the same message for network failures and provider errors.
    }

    setFailed(true);
    setPending(false);
  }

  return (
    <>
      <button type="button" className={styles.button} onClick={handleClick} disabled={pending}>
        {isSignIn ? 'Sign in with GitHub' : 'Sign out'}
      </button>
      {failed && (
        <span className={styles.feedback} role="alert">
          Could not {isSignIn ? 'sign in' : 'sign out'}. Try again.
        </span>
      )}
    </>
  );
}
