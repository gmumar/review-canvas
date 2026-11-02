import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { storePathFor } from '../store/location.ts';

export interface ServerInfo { url: string; token: string; pid: number }

export async function serverInfoPath(repoDir: string): Promise<string> {
  return join(dirname(await storePathFor(repoDir)), 'server.json');
}

/** Writes <store dir>/server.json with mode 0600 and returns its path. */
export async function writeServerInfo(repoDir: string, info: ServerInfo): Promise<string> {
  const file = await serverInfoPath(repoDir);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(info), { mode: 0o600 });
  await chmod(file, 0o600);
  return file;
}

export async function readServerInfo(repoDir: string): Promise<ServerInfo | null> {
  try {
    const v = JSON.parse(await readFile(await serverInfoPath(repoDir), 'utf8')) as Partial<ServerInfo>;
    if (typeof v.url !== 'string' || typeof v.token !== 'string' || typeof v.pid !== 'number') return null;
    return { url: v.url, token: v.token, pid: v.pid };
  } catch {
    return null;
  }
}
