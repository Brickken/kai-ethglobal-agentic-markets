'use client';

import { createContext, type ReactNode, useContext } from 'react';
import { useRunWorkspace } from './useRunWorkspace';

const RunWorkspaceContext = createContext<ReturnType<typeof useRunWorkspace> | null>(null);

export function RunWorkspace({
  chainId,
  initialRunId,
  children,
}: {
  chainId: number;
  initialRunId?: string;
  children: ReactNode;
}) {
  const workspace = useRunWorkspace(chainId, initialRunId);
  return <RunWorkspaceContext.Provider value={workspace}>{children}</RunWorkspaceContext.Provider>;
}

export function useRuns() {
  const workspace = useContext(RunWorkspaceContext);
  if (!workspace) throw new Error('Run dashboard components require RunWorkspace.');
  return workspace;
}
