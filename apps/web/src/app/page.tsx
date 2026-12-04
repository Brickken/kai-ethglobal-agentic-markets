import { headers } from 'next/headers';
import { Suspense } from 'react';
import { AuthButton } from '@/dashboard/AuthButton';
import { ConnectedDashboard } from '@/dashboard/ConnectedDashboard';
import { DashboardPanels, Panel } from '@/dashboard/DashboardPanels';
import { DashboardShell } from '@/dashboard/DashboardShell';
import styles from '@/dashboard/dashboard.module.css';
import { runIdSchema } from '@/runs/contracts';
import { getOperatorAccess } from '@/server/operator';

const signInMessage = {
  'signed-out': 'Sign in with an authorized GitHub account to open the dashboard.',
  forbidden: 'This GitHub account is not an authorized operator.',
  unavailable: 'Dashboard sign-in is unavailable. Check the server configuration.',
};

export default async function Home({ searchParams }: PageProps<'/'>) {
  const access = await getOperatorAccess(await headers());
  if (access.status !== 'authorized') {
    return (
      <DashboardShell showNavigation={false}>
        <h1 className={styles.title}>Kai operator dashboard</h1>
        <Panel id="sign-in" title="Operator access">
          <div className={styles.signIn}>
            <p>{signInMessage[access.status]}</p>
            {access.status !== 'unavailable' && (
              <AuthButton action={access.status === 'forbidden' ? 'sign-out' : 'sign-in'} />
            )}
          </div>
        </Panel>
      </DashboardShell>
    );
  }

  const initialRunId = runIdSchema.safeParse((await searchParams).run);
  return (
    <DashboardShell
      account={
        <>
          <span className={styles.accountName} title={access.name}>
            {access.name}
          </span>
          <AuthButton action="sign-out" />
        </>
      }
    >
      <Suspense
        fallback={
          <DashboardPanels
            overview={<p role="status">Loading agent status…</p>}
            mandate={<p>Loading mandate…</p>}
            consoleSnapshot={{ status: 'Loading agent and mandate…' }}
          />
        }
      >
        <ConnectedDashboard initialRunId={initialRunId.data} />
      </Suspense>
    </DashboardShell>
  );
}
