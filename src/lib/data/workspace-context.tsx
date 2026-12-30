"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import { can as canWith, type Permission } from "@/lib/permissions";
import type { EstateRepository, Workspace } from "./repository";

interface WorkspaceContextValue {
  workspace: Workspace;
  repository: EstateRepository;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

/**
 * Provides the active workspace and its repository to every feature component. The app
 * mounts it with a LiveRepository (`/app`) and the public demo with a DemoRepository
 * (`/demo`); feature components cannot tell the difference and never import either.
 */
export function WorkspaceProvider({
  workspace,
  repository,
  children,
}: WorkspaceContextValue & { children: ReactNode }) {
  const value = useMemo(() => ({ workspace, repository }), [workspace, repository]);
  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

function useWorkspaceContext(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error("useWorkspace must be used inside <WorkspaceProvider>.");
  return ctx;
}

export function useWorkspace(): Workspace {
  return useWorkspaceContext().workspace;
}

export function useRepository(): EstateRepository {
  return useWorkspaceContext().repository;
}

/** Permission check for UI affordances. Authorization itself is enforced by the database. */
export function useCan(): (permission: Permission) => boolean {
  const { permissions } = useWorkspace();
  return useMemo(() => (p: Permission) => canWith(permissions, p), [permissions]);
}

/**
 * Whether the member may change records of the whole organization with a permission they hold.
 * Like `useCan`, for UI affordances only.
 */
export function useAllClientsAccess(): boolean {
  return useWorkspace().clientAccess === "all";
}

/** Prefixes an in-app path with the workspace base path ("/app" or "/demo"). */
export function useHref(): (path: string) => string {
  const { basePath } = useWorkspace();
  return useMemo(
    () => (path: string) => (path === "/" || path === "" ? basePath : `${basePath}${path}`),
    [basePath],
  );
}
