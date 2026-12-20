export function buildScript(o: {
  workdir: string;
  env?: Record<string, string>;
  command?: string;
  log?: string;
}): string;
