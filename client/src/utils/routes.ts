const enc = (val: string) => encodeURIComponent(val);

export function platformRoute(): string {
  return '/';
}

export function projectRoute(projectId: string): string {
  return `/project/${enc(projectId)}`;
}

export function episodeRoute(
  projectId: string,
  seasonId: string,
  episodeId: string
): string {
  return `/project/${enc(projectId)}/season/${enc(seasonId)}/episode/${enc(episodeId)}`;
}
