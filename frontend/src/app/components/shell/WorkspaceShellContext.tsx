import { createContext, useContext } from 'react';

export type WorkspaceShellSettingsRequest = {
  focus?: 'cli' | '';
  agentId?: string;
};

export type WorkspaceShellContextValue = {
  openSettings: (options?: WorkspaceShellSettingsRequest) => void;
  openCommandPalette: () => void;
  reportInboxCount: (userId: string, count: number | null) => void;
  settingsChangeSeq: number;
};

const noop = () => undefined;

export const WorkspaceShellContext = createContext<WorkspaceShellContextValue>({
  openSettings: noop,
  openCommandPalette: noop,
  reportInboxCount: noop,
  settingsChangeSeq: 0,
});

export function useWorkspaceShell(): WorkspaceShellContextValue {
  return useContext(WorkspaceShellContext);
}
