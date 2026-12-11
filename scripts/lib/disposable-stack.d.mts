// Types for disposable-stack.mjs (used by the unit tests).
export const MARKER_FILE: string;
export const DISPOSABLE_LABEL: string;
export const TOKEN_PATTERN: RegExp;
export class StackSafetyError extends Error {}
export function canonicalPath(path: string, platform?: NodeJS.Platform): string;
export function checkStackDir(input: {
  root: string;
  dir: string;
  platform?: NodeJS.Platform;
}): string;
export function checkOwnership(input: {
  dir: string;
  project: string;
  creating: boolean;
}): "owned" | "new";
export function checkProject(input: {
  project: string;
  rootConfig: string;
  stackConfig?: string;
}): void;
export function checkEndpoints(input: { apiUrl: string; dbUrl: string; offset: number }): void;
export function labelDatabase(dbUrl: string, token: string): Promise<void>;
export function checkNoLinks(input: { dir: string; platform?: NodeJS.Platform }): void;
export function checkWriteTarget(input: {
  dir: string;
  target: string;
  platform?: NodeJS.Platform;
}): void;
