export function buildScript(o: {
  workdir: string;
  env?: Record<string, string>;
  command?: string;
  log?: string;
}): string;
export function exitOnBuildFailure(result: { status: number | null; signal?: string | null }): void;
