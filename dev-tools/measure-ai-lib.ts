import path from 'node:path';

/** The report can hold real data, so it must not be in the repository. */
export function resolveReportPath(out: string, repoRoot: string, cwd: string): string {
  const target = path.resolve(cwd, out);
  const relative = path.relative(repoRoot, target);
  if (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) {
    throw new Error(`Write the report outside the repository, not to ${target}.`);
  }
  return target;
}

/** The command reads only a database on this machine. */
export function assertLocalDatabase(url: string): void {
  const { hostname, search } = new URL(url);
  // A "host" parameter replaces the host of the URL in psql.
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(hostname) || /[?&]host(addr)?=/i.test(search)) {
    throw new Error('Use a database on this machine. The command does not read a remote database.');
  }
}
