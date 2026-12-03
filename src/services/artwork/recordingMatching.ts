import { artworkArtistCredits, artworkArtistKey, artworkSearchIdentity, normalizeForMatching } from "../metadata/normalization";
import { computeTextSimilarity } from "./musicbrainzClient";

type Identity = ReturnType<typeof artworkSearchIdentity>;
export type RecordingCandidate = {
  title: string;
  artist: string;
  album?: string;
  durationMs?: number;
  recordingId?: string;
  releaseId: string;
  compilation?: boolean;
};

export function levenshteinDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let row = 1; row <= a.length; row++) {
    const next = [row];
    for (let col = 1; col <= b.length; col++) {
      next[col] = Math.min(next[col - 1] + 1, previous[col] + 1,
        previous[col - 1] + Number(a[row - 1] !== b[col - 1]));
    }
    previous = next;
  }
  return previous[b.length];
}

function compatibleGuest(a: string, b: string): boolean {
  const left = artworkArtistKey(a);
  const right = artworkArtistKey(b);
  if (!left || !right) return false;
  if (left === right) return true;
  const shorter = left.length <= right.length ? left : right;
  const longer = left.length > right.length ? left : right;
  // A shortened stage credit is only considered after the primary artist has matched.
  return shorter.includes(" ") && shorter.length >= 7 && longer.startsWith(`${shorter} `);
}

export function recordingArtistCredits(identity: Identity, splitConnectors = false): string[] {
  const credits = splitConnectors && identity.artistCredits.length === 1 && !/\s(?:and|&)\s+the\b/i.test(identity.originalArtist)
    ? artworkArtistCredits(identity.originalArtist, true)
    : identity.artistCredits;
  return [...credits, ...identity.featuredArtists.filter((credit) => !credits.some((base) => compatibleGuest(base, credit)))];
}

function artistEvidence(query: Identity, candidate: Identity): number {
  const structured = query.artistCredits.length > 1 || candidate.artistCredits.length > 1 ||
    query.featuredArtists.length > 0 || candidate.featuredArtists.length > 0;
  const expected = recordingArtistCredits(query, structured);
  const observed = recordingArtistCredits(candidate, structured);
  if (!expected.length || expected.length !== observed.length) return 0;
  const left = expected.map(artworkArtistKey).sort();
  const right = observed.map(artworkArtistKey).sort();
  if (left.every((credit, index) => credit === right[index])) return 1;
  if (artworkArtistKey(expected[0]) !== artworkArtistKey(observed[0])) return 0;
  const guests = observed.slice(1);
  for (const credit of expected.slice(1)) {
    const index = guests.findIndex((guest) => compatibleGuest(credit, guest));
    if (index < 0) return 0;
    guests.splice(index, 1);
  }
  return 0.94;
}

export function recordingArtistMatches(saved: string, candidate: string): boolean {
  return artistEvidence(artworkSearchIdentity("", saved), artworkSearchIdentity("", candidate)) > 0;
}

export function recordingAlbumEvidence(saved: string | undefined, candidate: string | undefined): number {
  const expected = normalizeForMatching(saved?.normalize("NFKC") ?? "");
  const actual = normalizeForMatching(candidate?.normalize("NFKC") ?? "");
  if (!expected || !actual) return 0;
  if (expected === actual) return 2;
  const base = actual.replace(/\s+(?:(?:deluxe|expanded|special|anniversary)\s+(?:edition|version)|single|ep)$/, "");
  return expected === base ? 1 : 0;
}

function titleEvidence(query: Identity, candidate: Identity, corroborated: boolean): number {
  const left = normalizeForMatching(query.title);
  const right = normalizeForMatching(candidate.title);
  if (!left || !right) return 0;
  if (left === right) return 1;
  if (corroborated && ((query.titleWithoutSubtitle && normalizeForMatching(query.titleWithoutSubtitle) === right) ||
      (candidate.titleWithoutSubtitle && normalizeForMatching(candidate.titleWithoutSubtitle) === left))) return 0.94;
  if (Math.min(left.length, right.length) < 7 || Math.max(left.length, right.length) > 256) return 0;
  const edit = 1 - levenshteinDistance(left, right) / Math.max(left.length, right.length);
  return 0.8 * edit + 0.2 * Math.max(edit, computeTextSimilarity(left, right));
}

export function rankRecordingReleases<T extends RecordingCandidate>(identity: Identity, candidates: T[]) {
  const ranked = candidates.flatMap((candidate) => {
    const actual = artworkSearchIdentity(candidate.title, candidate.artist, candidate.album, candidate.durationMs);
    const artist = artistEvidence(identity, actual);
    if (!artist || identity.versions.join("|") !== actual.versions.join("|")) return [];
    let album = recordingAlbumEvidence(identity.album, actual.album);
    if (!album && identity.album && actual.album && identity.versions.length) {
      const release = artworkSearchIdentity(actual.album, "");
      if (release.versions.length && release.versions.every((version) => identity.versions.includes(version))) {
        album = recordingAlbumEvidence(identity.album, release.title) ? 1 : 0;
      }
    }
    const duration = identity.durationMs && actual.durationMs
      ? Math.abs(identity.durationMs - actual.durationMs) / 1000 : undefined;
    const speed = identity.versions.some((value) => /slowed|sped up/.test(value));
    const tolerance = speed ? Math.max(15, (identity.durationMs ?? 0) / 5000) : 15;
    if (duration !== undefined && duration > tolerance) return [];
    const title = titleEvidence(identity, actual, album > 0 || (duration !== undefined && duration <= 3));
    if (title < 0.86 || (title < 0.94 && !album && (duration === undefined || duration > 3))) return [];
    const recordingScore = title * 60 + artist * 30 +
      (duration === undefined ? 6 : Math.max(4, 10 - duration / tolerance * 6));
    return [{ candidate, album, recordingScore }];
  }).sort((a, b) => b.album - a.album || b.recordingScore - a.recordingScore);

  const best = ranked.find((row) => row.album > 0 || !row.candidate.compilation) ?? ranked[0];
  if (!best) return null;
  const sameTier = ranked.filter((row) => row.album === best.album &&
    (best.album > 0 || !row.candidate.compilation) && best.recordingScore - row.recordingScore < 10);
  const releaseIds = new Set(sameTier.map(({ candidate }) => candidate.releaseId));
  const recordingIds = new Set(sameTier.flatMap(({ candidate }) => candidate.recordingId ? [candidate.recordingId] : []));
  const ambiguousRelease = releaseIds.size > 1 || recordingIds.size > 1;
  return {
    best: best.candidate,
    score: best.recordingScore,
    releases: ranked.map(({ candidate }) => candidate),
    ambiguousRelease: ambiguousRelease && (best.album > 0 || !identity.album),
    matchesSavedRelease: !ambiguousRelease && releaseIds.size === 1 &&
      (best.album > 0 || (!identity.album && !best.candidate.compilation)),
  };
}
