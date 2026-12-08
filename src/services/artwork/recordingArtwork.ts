import { artworkSearchIdentity } from "../metadata/normalization";
import { fetchReleaseCoverArt, type CoverArtResolution } from "./coverArtClient";
import {
  searchItunesArtworkDetails,
  type ItunesArtworkDetails,
  type ItunesSearchOutcomeDiagnostic,
} from "./itunesClient";
import { isValidMbid, searchMusicBrainzRecordings, type MusicBrainzRecording } from "./musicbrainzClient";
import { rankRecordingReleases, recordingArtistCredits } from "./recordingMatching";
import type { ProviderStageClassification } from "./artworkDiagnostics";

type RecordingInput = { title: string; artist: string; album?: string; durationMs?: number | null };
type VerifiedArtwork = ItunesArtworkDetails & {
  source: "itunes" | "musicbrainz-caa";
  releaseMbid?: string;
  recordingMbid?: string;
};
type ProviderStage = { classification: ProviderStageClassification; httpStatus: number | null; failedRequests: number };
type SearchOptions = {
  signal?: AbortSignal;
  excludeUrl?: (url: string) => boolean;
  skipItunes?: boolean;
  onItunesOutcome?: (outcome: ItunesSearchOutcomeDiagnostic) => void;
  onRecordingOutcome?: (outcome: ProviderStage) => void;
  onCaaOutcome?: (outcome: CoverArtResolution) => void;
};

function recordingReleases(recordings: MusicBrainzRecording[]) {
  return recordings.flatMap((recording) => {
    if (!isValidMbid(recording?.id) || typeof recording.title !== "string" ||
        !Array.isArray(recording["artist-credit"]) || !Array.isArray(recording.releases)) return [];
    const credits = recording["artist-credit"].map((credit) => credit?.name ?? credit?.artist?.name);
    if (!credits.length || credits.some((credit) => typeof credit !== "string" || !credit.trim())) return [];
    const artist = credits.join(", ");
    const { title, length, id: recordingId } = recording;
    return recording.releases.slice(0, 12).flatMap((release) => {
      if (!isValidMbid(release?.id) || typeof release.title !== "string" ||
          (release.status && release.status !== "Official")) return [];
      return [{
        title, artist, album: release.title, recordingId,
        durationMs: typeof length === "number" && length > 0 ? length : undefined,
        releaseId: release.id,
        compilation: release["release-group"]?.["secondary-types"]?.includes("Compilation") ?? false,
      }];
    });
  });
}

export async function discoverRecordingArtwork(
  track: RecordingInput, options: SearchOptions = {},
): Promise<VerifiedArtwork | null> {
  const { signal, excludeUrl } = options;
  const identity = artworkSearchIdentity(track.title, track.artist, track.album, track.durationMs);
  if (!identity.searchTitle || !identity.primaryArtist) return null;
  let partial: VerifiedArtwork | null = null;
  if (!options.skipItunes) {
    const queries = [
      { title: identity.originalTitle, artist: identity.originalArtist },
      { title: identity.searchTitle, artist: recordingArtistCredits(identity).join(" ") },
      { title: identity.searchTitle, artist: identity.primaryArtist },
    ];
    const searched = new Set<string>();
    for (const recordingQuery of queries) {
      signal?.throwIfAborted();
      const key = `${recordingQuery.artist} ${recordingQuery.title}`.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
      if (searched.has(key)) continue;
      searched.add(key);
      let unavailable = false;
      const match = await searchItunesArtworkDetails(track, {
        strictRecording: true, recordingQuery, signal, excludeUrl, maxRetries: 1,
        onTransientError: () => { unavailable = true; },
        onSearchOutcome: (outcome) => {
          unavailable ||= outcome.failedRequests > 0 && outcome.classification !== "ok";
          options.onItunesOutcome?.(outcome);
        },
      });
      signal?.throwIfAborted();
      if (match?.matchesSavedRelease || match?.ambiguousRelease) return { ...match, source: "itunes" };
      if (match && !partial) partial = { ...match, source: "itunes" };
      if (unavailable) break;
    }
  }

  const recordings = await searchMusicBrainzRecordings(identity.searchTitle, identity.primaryArtist, signal);
  const ranked = rankRecordingReleases(identity, recordingReleases(recordings.recordings));
  options.onRecordingOutcome?.({
    ...recordings,
    classification: ranked && !ranked.matchesSavedRelease ? "candidates-rejected" : recordings.classification,
  });
  if (!ranked?.matchesSavedRelease) return partial;

  const { best, score } = ranked;
  const art = await fetchReleaseCoverArt(best.releaseId, {
    signal, excludeUrl, maxRetries: 1, includeDiagnostics: true,
  });
  options.onCaaOutcome?.(art);
  if (!art.url) return partial;
  const alternateUrls = partial ? [partial.artworkUrl, ...(partial.alternateUrls ?? [])] : [];
  return {
    artworkUrl: art.url, source: "musicbrainz-caa",
    collectionName: best.album, artistName: best.artist, score,
    matchesSavedRelease: true, alternateUrls,
    releaseMbid: best.releaseId, recordingMbid: best.recordingId,
  };
}
