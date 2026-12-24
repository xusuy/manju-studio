const enc = (val: string) => encodeURIComponent(val);

export function platformRoute(): string {
  return '/';
}

export function projectRoute(projectId: string, seasonId?: string): string {
  const base = `/project/${enc(projectId)}`;
  if (seasonId) {
    return `${base}?season=${enc(seasonId)}`;
  }
  return base;
}

export function getRememberedSeasonId(projectId: string): string | null {
  if (!projectId) return null;
  try {
    return window.localStorage.getItem(`manju:lastSeason:${projectId}`);
  } catch {
    return null;
  }
}

export function setRememberedSeasonId(projectId: string, seasonId: string): void {
  if (!projectId || !seasonId) return;
  try {
    window.localStorage.setItem(`manju:lastSeason:${projectId}`, seasonId);
  } catch {
    // ignore storage quota or privacy mode errors
  }
}

export function episodeRoute(
  projectId: string,
  seasonId: string,
  episodeId: string
): string {
  return `/project/${enc(projectId)}/season/${enc(seasonId)}/episode/${enc(episodeId)}`;
}
