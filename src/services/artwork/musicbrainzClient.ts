import { workerConfigured, workerUrl } from "../cloud/cloudAuthService";
import {
  cleanNoiseFromText,
  extractPrimaryArtist,
  isYearOnly,
  normalizeForMatching,
  normalizeTrackMetadata,
} from "../metadata/normalization";
import { normalizeForSearch } from "../../utils/misc";
import {
  isAbortError,
  waitForProviderDelay,
  type CandidateScoreDiagnostic,
  type ProviderStageClassification,
} from "./artworkDiagnostics";

/**
 * MusicBrainz Web Service (WS/2) discovery and intelligent release-group / release matcher.
 *
 * Official endpoint: https://musicbrainz.org/ws/2/
 * When the optional Cloudflare Worker proxy is configured (`VITE_WORKER_URL` or
 * `VITE_METADATA_PROXY_URL`), requests route through `/api/musicbrainz/*` so the
 * Worker attaches the required identifiable User-Agent and edge caching.
 * When the Worker is unavailable or unconfigured, falls back cleanly without breaking.
 */

export const MUSICBRAINZ_WS_BASE = "https://musicbrainz.org/ws/2";
export const GMUSIC_USER_AGENT = "Gmusic/1.1.0 ( https://github.com/SYTE001/Gmusic )";
const MUSICBRAINZ_FETCH_TIMEOUT_MS = 12_500;

const MBID_UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ConfidenceThresholds {
  /** Minimum score (0..100) to automatically accept a candidate. Default: 80. */
  high: number;
  /** Minimum score (0..100) to treat as a medium-confidence candidate. Default: 62. */
  medium: number;
}

export const DEFAULT_CONFIDENCE_THRESHOLDS: ConfidenceThresholds = {
  high: 80,
  medium: 62,
};

const DEFAULT_RATE_LIMIT_MS = import.meta.env.MODE === "test" ? 0 : 1000;
let activeThresholds: ConfidenceThresholds = { ...DEFAULT_CONFIDENCE_THRESHOLDS };
let minRequestIntervalMs = DEFAULT_RATE_LIMIT_MS;
let nextAllowedAtMs = 0;

export function getConfidenceThresholds(): ConfidenceThresholds {
  return { ...activeThresholds };
}

export function setConfidenceThresholds(thresholds: Partial<ConfidenceThresholds>): void {
  activeThresholds = {
    high: thresholds.high ?? activeThresholds.high,
    medium: thresholds.medium ?? activeThresholds.medium,
  };
}

/** Test hook to configure rate limit interval and thresholds in unit tests. */
export function __configureMusicBrainzForTests(options?: {
  rateLimitMs?: number;
  thresholds?: Partial<ConfidenceThresholds>;
}): void {
  minRequestIntervalMs = options?.rateLimitMs ?? DEFAULT_RATE_LIMIT_MS;
  nextAllowedAtMs = 0;
  activeThresholds = {
    high: options?.thresholds?.high ?? DEFAULT_CONFIDENCE_THRESHOLDS.high,
    medium: options?.thresholds?.medium ?? DEFAULT_CONFIDENCE_THRESHOLDS.medium,
  };
}

export function isValidMbid(value: string | null | undefined): value is string {
  if (typeof value !== "string") return false;
  return MBID_UUID_REGEX.test(value.trim());
}

export interface MusicBrainzAlias {
  name?: string;
  "sort-name"?: string;
}

export interface MusicBrainzArtist {
  id?: string;
  name?: string;
  "sort-name"?: string;
  aliases?: MusicBrainzAlias[];
}

export interface MusicBrainzArtistCreditEntry {
  name?: string;
  joinphrase?: string;
  artist?: MusicBrainzArtist;
}

export interface MusicBrainzReleaseSummary {
  id: string;
  title?: string;
  status?: string;
  date?: string;
  country?: string;
  disambiguation?: string;
  "track-count"?: number;
  "artist-credit"?: MusicBrainzArtistCreditEntry[];
  "release-group"?: {
    id?: string;
    title?: string;
    "primary-type"?: string;
    "secondary-types"?: string[];
  };
  media?: Array<{
    format?: string;
    "track-count"?: number;
    tracks?: Array<{
      id?: string;
      title?: string;
      length?: number;
    }>;
  }>;
}

export interface MusicBrainzReleaseGroup {
  id: string;
  title: string;
  score?: number | string;
  "primary-type"?: string;
  "secondary-types"?: string[];
  "first-release-date"?: string;
  disambiguation?: string;
  "artist-credit"?: MusicBrainzArtistCreditEntry[];
  releases?: MusicBrainzReleaseSummary[];
}

export type ConfidenceTier = "high" | "medium" | "low";

export interface ScoredReleaseGroupCandidate {
  releaseGroup: MusicBrainzReleaseGroup;
  mbid: string;
  confidence: number;
  tier: ConfidenceTier;
  artistScore: number;
  titleScore: number;
  releaseMbids: string[];
}

export interface ScoredReleaseCandidate {
  release: MusicBrainzReleaseSummary;
  mbid: string;
  releaseGroupMbid: string | null;
  confidence: number;
  tier: ConfidenceTier;
}

export interface MusicBrainzTrackQuery {
  artist: string;
  album?: string;
  title?: string;
  durationMs?: number | null;
}

export type MusicBrainzFetchStatus = "ok" | "not-found" | "transient-error" | "skipped";

export interface MusicBrainzStageTelemetry {
  httpStatus: number | null;
  classification: ProviderStageClassification;
  rawCount: number;
  acceptedCount: number;
  rejectedCount: number;
  candidateScores: CandidateScoreDiagnostic[];
  failedRequests: number;
}

export interface MusicBrainzDiscoveryOptions {
  maxRetries?: number;
  retryDelayMs?: number;
  includeDiagnostics?: boolean;
  verifyTracksIfAlbumMissing?: boolean;
}

export interface MusicBrainzDiscoveryResult {
  status: MusicBrainzFetchStatus;
  candidates: ScoredReleaseGroupCandidate[];
  bestCandidate: ScoredReleaseGroupCandidate | null;
  secondaryCandidates: ScoredReleaseGroupCandidate[];
  diagnostic?: MusicBrainzStageTelemetry;
}

const PLACEHOLDER_VALUES = new Set([
  "",
  "unknown",
  "unknown artist",
  "unknown album",
  "various",
  "various artists",
  "untitled",
  "none",
  "n a",
  "na",
  "null",
  "undefined",
  "audio",
  "track",
  "single",
  "singles",
  "ep",
  "album",
  "music",
  "downloads",
  "youtube",
  "official audio",
  "lyrics",
]);

function isPlaceholderMetadata(value: string | undefined | null): boolean {
  if (!value) return true;
  if (isYearOnly(value)) return true;
  const cleaned = normalizeForSearch(cleanNoiseFromText(value).cleaned);
  if (!cleaned || PLACEHOLDER_VALUES.has(cleaned)) return true;
  if (/^track\s*\d+$/i.test(cleaned) || /^audio\s*track\s*\d*$/i.test(cleaned)) return true;
  if (isYearOnly(cleaned)) return true;
  return false;
}

/**
 * Avoid unnecessary MusicBrainz queries when existing metadata is incomplete.
 * Requires a meaningful artist AND at least one of album or track title.
 */
export function hasSufficientMetadataForMusicBrainz(query: MusicBrainzTrackQuery): boolean {
  if (isPlaceholderMetadata(query.artist)) return false;
  if (isPlaceholderMetadata(query.album) && isPlaceholderMetadata(query.title)) return false;
  return true;
}

interface EditionFlags {
  deluxe: boolean;
  live: boolean;
  remix: boolean;
  compilation: boolean;
  soundtrack: boolean;
  ep: boolean;
  single: boolean;
  remaster: boolean;
}

export function extractEditionFlags(text: string | undefined | null): EditionFlags {
  const lower = (text ?? "").toLowerCase();
  return {
    deluxe: /\b(deluxe|expanded|special\s+edition|collector'?s?\s+edition|anniversary\s+edition|super\s+deluxe|bonus\s+track)\b/i.test(lower),
    live: /\b(live|unplugged|in\s+concert|mtv\s+unplugged)\b/i.test(lower),
    remix: /\b(remix|remixes|reworked|dub\s+mix|club\s+mix|vip\s+mix)\b/i.test(lower),
    compilation: /\b(greatest\s+hits|best\s+of|anthology|the\s+essentials|complete\s+collection|singles\s+collection|compilation)\b/i.test(lower),
    soundtrack: /\b(soundtrack|o\.?s\.?t\.?|original\s+motion\s+picture|original\s+score)\b/i.test(lower),
    ep: /\b(e\.?p\.?)\b/i.test(lower),
    single: /\b(single)\b/i.test(lower),
    remaster: /\b(remaster|remastered)\b/i.test(lower),
  };
}

/**
 * Strips parenthetical/bracketed edition qualifiers and trailing dash suffixes
 * so core album titles can be compared cleanly while edition flags are scored separately.
 */
export function normalizeCoreTitle(raw: string | undefined | null): string {
  if (!raw) return "";
  let text = cleanNoiseFromText(raw).cleaned;
  // Strip parenthetical/bracketed qualifiers that describe editions, remasters, features, or years
  text = text.replace(
    /\s*[([][^)\]]*\b(deluxe|expanded|special|collector|anniversary|remaster|remastered|bonus|edition|version|live|remix|remixes|explicit|clean|disc\s*\d+|cd\s*\d+|vol\.?\s*\d+|ep|single|soundtrack|ost|feat\.?|ft\.?|featuring|with)\b[^)\]]*[)\]]/gi,
    "",
  );
  // Strip pure bracketed release years like "(2020)" or "[1999]"
  text = text.replace(/\s*[([](?:18|19|20)\d{2}[)\]]/g, "");
  // Strip trailing "- Deluxe Edition", "- Remastered 2020", or unbracketed "feat. Artist"
  text = text.replace(
    /\s+[-–—:]\s*([0-9]{4}\s+)?(deluxe|expanded|special|anniversary|remaster|remastered|edition|version|bonus\s+track|live|ep|single)\b.*$/i,
    "",
  );
  text = text.replace(/\s+(?:feat|ft|featuring)\.?\s+.+$/i, "");
  return normalizeForSearch(text);
}

/**
 * Splits an artist string into normalized primary & featured artist tokens.
 */
export function extractArtistVariants(rawArtist: string): string[] {
  const cleaned = cleanNoiseFromText(rawArtist).cleaned;
  const primary = extractPrimaryArtist(cleaned);
  const parts = cleaned
    .split(/(?:\s+(?:feat\.?|ft\.?|featuring|with|vs\.?|x)\s+|\s*[,;&/]\s*)/i)
    .map((part: string) => normalizeForMatching(part))
    .filter(Boolean);

  const set = new Set<string>();
  const fullNorm = normalizeForMatching(cleaned);
  const primaryNorm = normalizeForMatching(primary);
  if (fullNorm) set.add(fullNorm);
  if (primaryNorm) set.add(primaryNorm);
  for (const part of parts) set.add(part);
  return Array.from(set);
}

function collectCandidateArtistNames(credits: MusicBrainzArtistCreditEntry[] | undefined): string[] {
  if (!Array.isArray(credits)) return [];
  const names = new Set<string>();
  const joinedParts: string[] = [];

  for (const entry of credits) {
    if (entry.name) {
      const norm = normalizeForMatching(entry.name);
      if (norm) names.add(norm);
      joinedParts.push(entry.name + (entry.joinphrase ?? " "));
    }
    if (entry.artist?.name) {
      const norm = normalizeForMatching(entry.artist.name);
      if (norm) names.add(norm);
    }
    if (entry.artist?.["sort-name"]) {
      const norm = normalizeForMatching(entry.artist["sort-name"]);
      if (norm) names.add(norm);
      // Also reverse "Last, First" sort-name to "First Last"
      if (entry.artist["sort-name"].includes(",")) {
        const reversed = entry.artist["sort-name"]
          .split(",")
          .map((s) => s.trim())
          .reverse()
          .join(" ");
        const revNorm = normalizeForMatching(reversed);
        if (revNorm) names.add(revNorm);
      }
    }
    if (Array.isArray(entry.artist?.aliases)) {
      for (const alias of entry.artist.aliases) {
        if (alias.name) {
          const norm = normalizeForMatching(alias.name);
          if (norm) names.add(norm);
        }
      }
    }
  }

  if (joinedParts.length > 0) {
    const fullJoined = normalizeForMatching(joinedParts.join(""));
    if (fullJoined) names.add(fullJoined);
  }

  return Array.from(names);
}

/**
 * Computes string similarity in [0..1] combining exact match, core equality,
 * and token Jaccard / containment with unified matching normalization.
 */
export function computeTextSimilarity(targetRaw: string, candidateRaw: string): number {
  const targetFull = normalizeForMatching(targetRaw);
  const candidateFull = normalizeForMatching(candidateRaw);
  if (!targetFull || !candidateFull) return 0;
  if (targetFull === candidateFull) return 1.0;

  const targetCore = normalizeForMatching(normalizeCoreTitle(targetRaw));
  const candidateCore = normalizeForMatching(normalizeCoreTitle(candidateRaw));
  if (targetCore && candidateCore && targetCore === candidateCore) {
    return 0.96;
  }

  const a = targetCore || targetFull;
  const b = candidateCore || candidateFull;

  const tokensA = a.split(" ").filter(Boolean);
  const tokensB = b.split(" ").filter(Boolean);
  if (tokensA.length === 0 || tokensB.length === 0) return 0;

  const setA = new Set(tokensA);
  const setB = new Set(tokensB);
  let intersection = 0;
  for (const t of setA) {
    if (setB.has(t)) intersection += 1;
  }

  if (intersection === 0) return 0;

  const union = new Set([...setA, ...setB]).size;
  const jaccard = intersection / union;
  const containment = intersection / Math.min(setA.size, setB.size);

  // Substring containment when one is a prefix/phrase of the other
  if (a.includes(b) || b.includes(a)) {
    return Math.max(0.78, jaccard * 0.6 + containment * 0.4);
  }

  return jaccard * 0.65 + containment * 0.35;
}

export function computeArtistSimilarity(
  queryArtist: string,
  candidateCredits: MusicBrainzArtistCreditEntry[] | undefined,
): number {
  const queryVariants = extractArtistVariants(queryArtist);
  const candidateNames = collectCandidateArtistNames(candidateCredits);
  if (queryVariants.length === 0 || candidateNames.length === 0) return 0;

  let best = 0;
  for (const q of queryVariants) {
    for (const c of candidateNames) {
      if (q === c) return 1.0;
      // Handle "The Beatles" vs "Beatles"
      const qNoThe = q.replace(/^the\s+/, "");
      const cNoThe = c.replace(/^the\s+/, "");
      if (qNoThe && qNoThe === cNoThe) {
        best = Math.max(best, 0.98);
        continue;
      }
      const sim = computeTextSimilarity(q, c);
      if (sim > best) best = sim;
    }
  }
  return best;
}

function classifyTier(confidence: number, thresholds: ConfidenceThresholds = activeThresholds): ConfidenceTier {
  if (confidence >= thresholds.high) return "high";
  if (confidence >= thresholds.medium) return "medium";
  return "low";
}

/**
 * Scores a MusicBrainz Release Group candidate against normalized query metadata.
 * Returns a confidence score in [0..100] and a tier ("high" | "medium" | "low").
 */
export function scoreReleaseGroupCandidate(
  candidate: MusicBrainzReleaseGroup,
  query: MusicBrainzTrackQuery,
  thresholds: ConfidenceThresholds = activeThresholds,
): ScoredReleaseGroupCandidate {
  const targetTitle = !isPlaceholderMetadata(query.album) ? query.album! : (query.title ?? "");
  const artistSim = computeArtistSimilarity(query.artist, candidate["artist-credit"]);
  const titleSim = computeTextSimilarity(targetTitle, candidate.title ?? "");

  // Hard guard: never accept a clearly unrelated artist or title
  if (artistSim < 0.45 || titleSim < 0.5) {
    const lowScore = Math.min(35, Math.round((artistSim * 40 + titleSim * 40) * 0.5));
    return {
      releaseGroup: candidate,
      mbid: candidate.id,
      confidence: lowScore,
      tier: "low",
      artistScore: artistSim,
      titleScore: titleSim,
      releaseMbids: extractReleaseMbids(candidate.releases),
    };
  }

  // Base weighted score: Artist (45 pts) + Album/Title (45 pts) + Official/Type (10 pts)
  let score = artistSim * 45 + titleSim * 45;

  const primaryType = (candidate["primary-type"] ?? "").toLowerCase();
  const secondaryTypes = (candidate["secondary-types"] ?? []).map((t) => t.toLowerCase());
  const candidateMetaText = `${candidate.title ?? ""} ${candidate.disambiguation ?? ""}`;

  const queryFlags = extractEditionFlags(`${query.album ?? ""} ${query.title ?? ""}`);
  const candidateFlags = extractEditionFlags(candidateMetaText);

  const hasAlbumMetadata = !isPlaceholderMetadata(query.album);

  // Primary type alignment
  if (hasAlbumMetadata) {
    if (queryFlags.ep && primaryType === "ep") {
      score += 8;
    } else if (queryFlags.single && primaryType === "single") {
      score += 8;
    } else if (primaryType === "album") {
      score += 10;
    } else if (primaryType === "ep") {
      score += 5;
    } else if (primaryType === "single") {
      score += 3;
    }
  } else {
    // Track-based fallback when album is missing: Singles and Albums are both good
    if (primaryType === "album" || primaryType === "single" || primaryType === "ep") {
      score += 8;
    }
  }

  // Secondary type & edition penalties/bonuses
  const isCandidateLive = secondaryTypes.includes("live") || candidateFlags.live;
  const isCandidateRemix =
    secondaryTypes.includes("remix") || secondaryTypes.includes("dj-mix") || candidateFlags.remix;
  const isCandidateCompilation = secondaryTypes.includes("compilation") || candidateFlags.compilation;
  const isCandidateSoundtrack = secondaryTypes.includes("soundtrack") || candidateFlags.soundtrack;

  if (isCandidateLive && !queryFlags.live) {
    score -= 28;
  } else if (isCandidateLive && queryFlags.live) {
    score += 6;
  }

  if (isCandidateRemix && !queryFlags.remix) {
    score -= 28;
  } else if (isCandidateRemix && queryFlags.remix) {
    score += 6;
  }

  if (isCandidateCompilation && !queryFlags.compilation) {
    score -= 22;
  } else if (isCandidateCompilation && queryFlags.compilation) {
    score += 6;
  }

  if (isCandidateSoundtrack && !queryFlags.soundtrack) {
    score -= 16;
  } else if (isCandidateSoundtrack && queryFlags.soundtrack) {
    score += 6;
  }

  // Deluxe vs Standard edition distinction
  if (queryFlags.deluxe) {
    if (candidateFlags.deluxe) {
      score += 5;
    } else {
      score -= 3;
    }
  } else if (candidateFlags.deluxe) {
    // Standard query vs Deluxe candidate: small penalty so standard edition wins when both exist,
    // while still allowing Deluxe if it's a strong match.
    score -= 4;
  }

  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  return {
    releaseGroup: candidate,
    mbid: candidate.id,
    confidence: clamped,
    tier: classifyTier(clamped, thresholds),
    artistScore: artistSim,
    titleScore: titleSim,
    releaseMbids: extractReleaseMbids(candidate.releases),
  };
}

function extractReleaseMbids(releases: MusicBrainzReleaseSummary[] | undefined): string[] {
  if (!Array.isArray(releases)) return [];
  // Prefer "Official" status releases first
  const sorted = [...releases].sort((a, b) => {
    const aOfficial = (a.status ?? "").toLowerCase() === "official" ? 0 : 1;
    const bOfficial = (b.status ?? "").toLowerCase() === "official" ? 0 : 1;
    return aOfficial - bOfficial;
  });
  return sorted.map((r) => r.id).filter((id) => isValidMbid(id));
}

/**
 * Produces a concise human-readable rejection reason for candidate diagnostics.
 */
function explainCandidateRejection(params: {
  artistSim: number;
  titleSim: number;
  confidence: number;
  mediumThreshold: number;
  liveMismatch?: boolean;
  remixMismatch?: boolean;
  compilationMismatch?: boolean;
}): string {
  if (params.artistSim < 0.45) {
    return `Artist similarity too low (${Math.round(params.artistSim * 100)}%)`;
  }
  if (params.titleSim < 0.5) {
    return `Title/album similarity too low (${Math.round(params.titleSim * 100)}%)`;
  }
  if (params.liveMismatch) {
    return "Live edition penalty lowered confidence";
  }
  if (params.remixMismatch) {
    return "Remix edition penalty lowered confidence";
  }
  if (params.compilationMismatch) {
    return "Compilation penalty lowered confidence";
  }
  return `Confidence ${params.confidence} below minimum threshold ${params.mediumThreshold}`;
}

/**
 * Scores an individual MusicBrainz Release candidate, incorporating duration and track evidence
 * when available.
 */
export function scoreReleaseCandidate(
  release: MusicBrainzReleaseSummary,
  query: MusicBrainzTrackQuery,
  thresholds: ConfidenceThresholds = activeThresholds,
): ScoredReleaseCandidate {
  const hasAlbumMetadata = !isPlaceholderMetadata(query.album);
  const targetTitle = hasAlbumMetadata ? query.album! : (query.title ?? "");
  const artistSim =
    release["artist-credit"] && release["artist-credit"].length > 0
      ? computeArtistSimilarity(query.artist, release["artist-credit"])
      : 0.85; // When fetched via release-group={MBID}, artist is already validated
  const releaseTitleSim = computeTextSimilarity(targetTitle, release.title ?? targetTitle);

  // Check embedded tracklist evidence when available (essential for album-less tracks matched by recording).
  const allTracks = Array.isArray(release.media)
    ? release.media.flatMap((m) => m.tracks ?? [])
    : [];
  let matchedTrack: { title?: string; length?: number } | undefined;
  let matchedTrackSim = 0;
  if (allTracks.length > 0 && query.title && !isPlaceholderMetadata(query.title)) {
    for (const track of allTracks) {
      const sim = computeTextSimilarity(query.title, track.title ?? "");
      if (sim > matchedTrackSim) {
        matchedTrackSim = sim;
        matchedTrack = track;
      }
    }
  }

  const effectiveTitleSim =
    !hasAlbumMetadata && matchedTrackSim >= 0.78
      ? Math.max(releaseTitleSim, matchedTrackSim)
      : releaseTitleSim;

  if (artistSim < 0.45 || effectiveTitleSim < 0.5) {
    return {
      release,
      mbid: release.id,
      releaseGroupMbid: isValidMbid(release["release-group"]?.id) ? release["release-group"]!.id! : null,
      confidence: 25,
      tier: "low",
    };
  }

  let score = artistSim * 45 + effectiveTitleSim * 42;

  if ((release.status ?? "").toLowerCase() === "official") {
    score += 8;
  }

  const queryFlags = extractEditionFlags(`${query.album ?? ""} ${query.title ?? ""}`);
  const releaseFlags = extractEditionFlags(`${release.title ?? ""} ${release.disambiguation ?? ""}`);

  const secTypes = (release["release-group"]?.["secondary-types"] ?? []).map((t) => t.toLowerCase());
  if ((secTypes.includes("live") || releaseFlags.live) && !queryFlags.live) score -= 25;
  if ((secTypes.includes("remix") || releaseFlags.remix) && !queryFlags.remix) score -= 25;
  if ((secTypes.includes("compilation") || releaseFlags.compilation) && !queryFlags.compilation) score -= 20;

  if (queryFlags.deluxe && releaseFlags.deluxe) score += 5;
  else if (!queryFlags.deluxe && releaseFlags.deluxe) score -= 4;

  // Duration and track title validation evidence when media tracks are present
  if (matchedTrack && matchedTrackSim >= 0.8) {
    score += 5;
    if (query.durationMs && query.durationMs > 0 && matchedTrack.length && matchedTrack.length > 0) {
      const diffMs = Math.abs(query.durationMs - matchedTrack.length);
      if (diffMs <= 5000) score += 6;
      else if (diffMs <= 15000) score += 3;
      else if (diffMs > 45000) score -= 12;
    }
  }

  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  return {
    release,
    mbid: release.id,
    releaseGroupMbid: isValidMbid(release["release-group"]?.id) ? release["release-group"]!.id! : null,
    confidence: clamped,
    tier: classifyTier(clamped, thresholds),
  };
}

function escapeLucenePhrase(input: string): string {
  return input
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .trim();
}

export function buildReleaseGroupSearchQuery(query: MusicBrainzTrackQuery): string {
  const norm = normalizeTrackMetadata({
    title: query.title ?? "",
    artist: query.artist,
    album: query.album ?? "",
    durationMs: query.durationMs ?? null,
    fileName: "",
  });

  const primaryArtist = extractPrimaryArtist(norm.artist || query.artist);
  const targetTitle = !isPlaceholderMetadata(norm.album)
    ? norm.album!
    : !isPlaceholderMetadata(query.album)
      ? cleanNoiseFromText(query.album!).cleaned
      : cleanNoiseFromText(norm.title || query.title || "").cleaned;

  // Use core album title without "(Deluxe Edition)" noise for broader recall,
  // then rank editions with scoreReleaseGroupCandidate.
  const coreAlbum = normalizeCoreTitle(targetTitle) || targetTitle;
  const escapedArtist = escapeLucenePhrase(primaryArtist);
  const escapedAlbum = escapeLucenePhrase(coreAlbum);

  return `artist:"${escapedArtist}" AND releasegroup:"${escapedAlbum}"`;
}

export function buildReleaseSearchQuery(query: MusicBrainzTrackQuery): string {
  const norm = normalizeTrackMetadata({
    title: query.title ?? "",
    artist: query.artist,
    album: query.album ?? "",
    durationMs: query.durationMs ?? null,
    fileName: "",
  });
  const primaryArtist = extractPrimaryArtist(norm.artist || query.artist);
  const hasAlbum = !isPlaceholderMetadata(norm.album) || !isPlaceholderMetadata(query.album);
  const albumOrTrack = hasAlbum
    ? normalizeCoreTitle(norm.album || query.album) || norm.album || query.album || ""
    : normalizeCoreTitle(norm.title || query.title) || norm.title || query.title || "";

  const escapedArtist = escapeLucenePhrase(primaryArtist);
  const escapedTarget = escapeLucenePhrase(albumOrTrack);

  if (hasAlbum) {
    return `artist:"${escapedArtist}" AND release:"${escapedTarget}"`;
  }
  return `artist:"${escapedArtist}" AND (release:"${escapedTarget}" OR recording:"${escapedTarget}")`;
}

function getMetadataProxyBaseUrl(): string | null {
  const customProxy = (import.meta.env.VITE_METADATA_PROXY_URL ?? "").trim().replace(/\/+$/, "");
  if (customProxy) return customProxy;
  if (workerConfigured()) return workerUrl();
  return null;
}

async function waitForRateLimitSlot(signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (minRequestIntervalMs <= 0) return;
  const now = Date.now();
  const scheduled = Math.max(now, nextAllowedAtMs);
  const waitMs = scheduled - now;
  nextAllowedAtMs = scheduled + minRequestIntervalMs;
  if (waitMs > 0) {
    await waitForProviderDelay(waitMs, signal);
  }
}

interface RawMusicBrainzResponse<T> {
  status: MusicBrainzFetchStatus;
  data: T | null;
  httpStatus: number | null;
  classification: ProviderStageClassification;
  failedRequests: number;
}

async function fetchWithTimeout<T>(url: string, init: RequestInit): Promise<{ response: Response; json: T | null }> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), MUSICBRAINZ_FETCH_TIMEOUT_MS);
  const abort = () => controller.abort();
  init.signal?.addEventListener("abort", abort, { once: true });
  try {
    init.signal?.throwIfAborted();
    const response = await fetch(url, { ...init, signal: controller.signal });
    const json = response.ok ? await response.json() as T : null;
    init.signal?.throwIfAborted();
    return { response, json };
  } catch (err) {
    const isTimeout =
      controller.signal.aborted || isAbortError(err);
    throw Object.assign(err instanceof Error ? err : new Error("Network failure"), { isTimeout });
  } finally {
    clearTimeout(timeoutId);
    init.signal?.removeEventListener("abort", abort);
  }
}

async function fetchMusicBrainzJson<T>(
  path: string,
  params: Record<string, string>,
  options?: { maxRetries?: number; retryDelayMs?: number; skipProxy?: boolean; signal?: AbortSignal },
): Promise<RawMusicBrainzResponse<T>> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return {
      status: "transient-error",
      data: null,
      httpStatus: null,
      classification: "network-error",
      failedRequests: 0,
    };
  }
  // Never make real external network calls in unit tests when fetch is not mocked
  if (import.meta.env.MODE === "test" && typeof fetch === "function" && !("mock" in fetch)) {
    return {
      status: "transient-error",
      data: null,
      httpStatus: null,
      classification: "network-error",
      failedRequests: 0,
    };
  }

  const maxRetries = Math.max(0, options?.maxRetries ?? 0);
  const retryBaseMs =
    options?.retryDelayMs ?? (import.meta.env.MODE === "test" ? 0 : 1200);
  const searchParams = new URLSearchParams({ ...params, fmt: "json" });
  const proxyBase = options?.skipProxy ? null : getMetadataProxyBaseUrl();

  let failedRequests = 0;
  let lastHttpStatus: number | null = null;
  let lastClassification: ProviderStageClassification = "not-queried";

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0 && retryBaseMs > 0) {
      await waitForProviderDelay(retryBaseMs * attempt, options?.signal);
    }

    await waitForRateLimitSlot(options?.signal);

    // 1. Try optional Cloudflare Worker proxy first when configured
    let fallThroughToDirect = !proxyBase;
    if (proxyBase) {
      const proxyUrl = `${proxyBase}/api/musicbrainz/${path}?${searchParams.toString()}`;
      try {
        const { response, json } = await fetchWithTimeout<T>(proxyUrl, {
          method: "GET",
          signal: options?.signal,
          headers: { Accept: "application/json" },
        });
        lastHttpStatus = response.status;
        if (response.ok) {
          return {
            status: "ok",
            data: json,
            httpStatus: response.status,
            classification: "ok",
            failedRequests,
          };
        }
        if (response.status === 429) {
          failedRequests += 1;
          lastClassification = "rate-limited";
          if (attempt < maxRetries) continue;
          return {
            status: "transient-error",
            data: null,
            httpStatus: 429,
            classification: "rate-limited",
            failedRequests,
          };
        }
        if (response.status === 503 || response.status >= 500) {
          failedRequests += 1;
          lastClassification = "http-error";
          if (attempt < maxRetries) continue;
          return {
            status: "transient-error",
            data: null,
            httpStatus: response.status,
            classification: "http-error",
            failedRequests,
          };
        }
        // Undeployed Worker routes return 404/405/501 and unsupported Worker params return 400;
        // fall through to direct MusicBrainz WS/2 instead of falsely declaring no match.
        fallThroughToDirect = true;
      } catch {
        options?.signal?.throwIfAborted();
        // Worker unreachable -> fall through to direct MusicBrainz WS/2 after slot spacing
        fallThroughToDirect = true;
      }
    }

    if (fallThroughToDirect) {
      if (proxyBase) {
        await waitForRateLimitSlot(options?.signal);
      }
      const directUrl = `${MUSICBRAINZ_WS_BASE}/${path}?${searchParams.toString()}`;
      try {
        const { response, json } = await fetchWithTimeout<T>(directUrl, {
          method: "GET",
          signal: options?.signal,
          headers: {
            Accept: "application/json",
            "User-Agent": GMUSIC_USER_AGENT,
          },
        });
        lastHttpStatus = response.status;
        if (response.status === 404) {
          return {
            status: "not-found",
            data: null,
            httpStatus: 404,
            classification: "not-found",
            failedRequests,
          };
        }
        if (response.status === 429) {
          failedRequests += 1;
          lastClassification = "rate-limited";
          if (attempt < maxRetries) continue;
          return {
            status: "transient-error",
            data: null,
            httpStatus: 429,
            classification: "rate-limited",
            failedRequests,
          };
        }
        if (response.status === 503 || response.status >= 500) {
          failedRequests += 1;
          lastClassification = "http-error";
          if (attempt < maxRetries) continue;
          return {
            status: "transient-error",
            data: null,
            httpStatus: response.status,
            classification: "http-error",
            failedRequests,
          };
        }
        if (!response.ok) {
          failedRequests += 1;
          return {
            status: "not-found",
            data: null,
            httpStatus: response.status,
            classification: "http-error",
            failedRequests,
          };
        }
        return {
          status: "ok",
          data: json,
          httpStatus: response.status,
          classification: "ok",
          failedRequests,
        };
      } catch (err) {
        options?.signal?.throwIfAborted();
        failedRequests += 1;
        lastHttpStatus = null;
        lastClassification =
          err && typeof err === "object" && "isTimeout" in err && (err as { isTimeout?: boolean }).isTimeout
            ? "timeout"
            : "network-error";
        if (attempt < maxRetries) continue;
        return {
          status: "transient-error",
          data: null,
          httpStatus: null,
          classification: lastClassification,
          failedRequests,
        };
      }
    }
  }

  return {
    status: "transient-error",
    data: null,
    httpStatus: lastHttpStatus,
    classification: lastClassification,
    failedRequests,
  };
}

export type MusicBrainzRecording = {
  id?: string;
  title?: string;
  length?: number;
  "artist-credit"?: MusicBrainzArtistCreditEntry[];
  releases?: MusicBrainzReleaseSummary[];
};

export async function searchMusicBrainzRecordings(
  title: string, artist: string, signal?: AbortSignal,
) {
  const query = `recording:"${escapeLucenePhrase(title)}" AND artist:"${escapeLucenePhrase(artist)}"`;
  const result = await fetchMusicBrainzJson<{ recordings?: MusicBrainzRecording[] }>(
    "recording", { query, limit: "10" }, { maxRetries: 1, signal, skipProxy: true },
  );
  signal?.throwIfAborted();
  return { ...result, recordings: Array.isArray(result.data?.recordings) ? result.data.recordings.slice(0, 10) : [] };
}

/**
 * Searches MusicBrainz Release Groups and ranks candidates by confidence score.
 */
export async function searchMusicBrainzReleaseGroups(
  query: MusicBrainzTrackQuery,
  thresholds: ConfidenceThresholds = activeThresholds,
  options?: MusicBrainzDiscoveryOptions,
): Promise<MusicBrainzDiscoveryResult> {
  const withDiag = (
    base: MusicBrainzDiscoveryResult,
    diagnostic: MusicBrainzStageTelemetry,
  ): MusicBrainzDiscoveryResult => {
    if (!options?.includeDiagnostics) return base;
    return { ...base, diagnostic };
  };

  if (!hasSufficientMetadataForMusicBrainz(query)) {
    return withDiag(
      {
        status: "skipped",
        candidates: [],
        bestCandidate: null,
        secondaryCandidates: [],
      },
      {
        httpStatus: null,
        classification: "skipped",
        rawCount: 0,
        acceptedCount: 0,
        rejectedCount: 0,
        candidateScores: [],
        failedRequests: 0,
      },
    );
  }

  const luceneQuery = buildReleaseGroupSearchQuery(query);
  const response = await fetchMusicBrainzJson<{ "release-groups"?: MusicBrainzReleaseGroup[] }>(
    "release-group",
    {
      query: luceneQuery,
      limit: "10",
    },
    options,
  );

  if (response.status !== "ok" || !response.data) {
    return withDiag(
      {
        status: response.status,
        candidates: [],
        bestCandidate: null,
        secondaryCandidates: [],
      },
      {
        httpStatus: response.httpStatus,
        classification: response.classification,
        rawCount: 0,
        acceptedCount: 0,
        rejectedCount: 0,
        candidateScores: [],
        failedRequests: response.failedRequests,
      },
    );
  }

  const rawGroups = Array.isArray(response.data["release-groups"])
    ? response.data["release-groups"].filter((g) => g && isValidMbid(g.id))
    : [];

  if (rawGroups.length === 0) {
    return withDiag(
      {
        status: "not-found",
        candidates: [],
        bestCandidate: null,
        secondaryCandidates: [],
      },
      {
        httpStatus: response.httpStatus,
        classification: "not-found",
        rawCount: 0,
        acceptedCount: 0,
        rejectedCount: 0,
        candidateScores: [],
        failedRequests: response.failedRequests,
      },
    );
  }

  const allScored = rawGroups.map((group) => scoreReleaseGroupCandidate(group, query, thresholds));
  const scored = allScored
    .filter((candidate) => candidate.tier !== "low")
    .sort((a, b) => b.confidence - a.confidence);

  const queryFlags = extractEditionFlags(`${query.album ?? ""} ${query.title ?? ""}`);
  const candidateScores: CandidateScoreDiagnostic[] = allScored
    .slice(0, 6)
    .map((candidate) => {
      const secTypes = (candidate.releaseGroup["secondary-types"] ?? []).map((t) => t.toLowerCase());
      const cFlags = extractEditionFlags(
        `${candidate.releaseGroup.title ?? ""} ${candidate.releaseGroup.disambiguation ?? ""}`,
      );
      const accepted = candidate.tier !== "low";
      return {
        title: candidate.releaseGroup.title,
        artist: candidate.releaseGroup["artist-credit"]?.map((c) => c.name ?? c.artist?.name ?? "").filter(Boolean).join(", "),
        confidence: candidate.confidence,
        accepted,
        ...(accepted
          ? {}
          : {
              rejectionReason: explainCandidateRejection({
                artistSim: candidate.artistScore,
                titleSim: candidate.titleScore,
                confidence: candidate.confidence,
                mediumThreshold: thresholds.medium,
                liveMismatch: (secTypes.includes("live") || cFlags.live) && !queryFlags.live,
                remixMismatch: (secTypes.includes("remix") || cFlags.remix) && !queryFlags.remix,
                compilationMismatch: (secTypes.includes("compilation") || cFlags.compilation) && !queryFlags.compilation,
              }),
            }),
      };
    });

  const rejectedCount = allScored.length - scored.length;

  if (scored.length === 0) {
    return withDiag(
      {
        status: "not-found",
        candidates: [],
        bestCandidate: null,
        secondaryCandidates: [],
      },
      {
        httpStatus: response.httpStatus,
        classification: "candidates-rejected",
        rawCount: rawGroups.length,
        acceptedCount: 0,
        rejectedCount,
        candidateScores,
        failedRequests: response.failedRequests,
      },
    );
  }

  return withDiag(
    {
      status: "ok",
      candidates: scored,
      bestCandidate: scored[0],
      secondaryCandidates: scored.slice(1),
    },
    {
      httpStatus: response.httpStatus,
      classification: "ok",
      rawCount: rawGroups.length,
      acceptedCount: scored.length,
      rejectedCount,
      candidateScores,
      failedRequests: response.failedRequests,
    },
  );
}

/**
 * Fetches full details (recordings + media tracklists + artist credits + release-groups)
 * for an individual Release MBID.
 */
export async function fetchReleaseDetailsByMbid(
  releaseMbid: string,
  options?: { maxRetries?: number; retryDelayMs?: number },
): Promise<{
  status: MusicBrainzFetchStatus;
  release: MusicBrainzReleaseSummary | null;
  httpStatus: number | null;
  classification: ProviderStageClassification;
  failedRequests: number;
}> {
  if (!isValidMbid(releaseMbid)) {
    return {
      status: "not-found",
      release: null,
      httpStatus: null,
      classification: "skipped",
      failedRequests: 0,
    };
  }
  const cleanMbid = releaseMbid.trim().toLowerCase();
  const response = await fetchMusicBrainzJson<MusicBrainzReleaseSummary>(
    `release/${cleanMbid}`,
    { inc: "recordings+media+artist-credits+release-groups" },
    { ...options, skipProxy: true },
  );
  if (response.status !== "ok" || !response.data || !isValidMbid(response.data.id)) {
    return {
      status: response.status,
      release: null,
      httpStatus: response.httpStatus,
      classification: response.classification,
      failedRequests: response.failedRequests,
    };
  }
  return {
    status: "ok",
    release: response.data,
    httpStatus: response.httpStatus,
    classification: "ok",
    failedRequests: response.failedRequests,
  };
}

export interface MusicBrainzReleaseSearchResult {
  status: MusicBrainzFetchStatus;
  releases: ScoredReleaseCandidate[];
  diagnostic?: MusicBrainzStageTelemetry;
}

/**
 * Fetches releases belonging to a known Release Group MBID so release-level CAA artwork
 * can be inspected when release-group artwork is missing.
 */
export async function fetchReleasesForReleaseGroup(
  releaseGroupMbid: string,
  query: MusicBrainzTrackQuery,
  thresholds: ConfidenceThresholds = activeThresholds,
  options?: MusicBrainzDiscoveryOptions,
): Promise<MusicBrainzReleaseSearchResult> {
  const withDiag = (
    base: MusicBrainzReleaseSearchResult,
    diagnostic: MusicBrainzStageTelemetry,
  ): MusicBrainzReleaseSearchResult => {
    if (!options?.includeDiagnostics) return base;
    return { ...base, diagnostic };
  };

  if (!isValidMbid(releaseGroupMbid)) {
    return withDiag(
      { status: "not-found", releases: [] },
      {
        httpStatus: null,
        classification: "skipped",
        rawCount: 0,
        acceptedCount: 0,
        rejectedCount: 0,
        candidateScores: [],
        failedRequests: 0,
      },
    );
  }

  const response = await fetchMusicBrainzJson<{ releases?: MusicBrainzReleaseSummary[] }>(
    "release",
    {
      "release-group": releaseGroupMbid.toLowerCase(),
      inc: "recordings+media+artist-credits",
      limit: "10",
    },
    options,
  );

  if (response.status !== "ok" || !response.data) {
    return withDiag(
      { status: response.status, releases: [] },
      {
        httpStatus: response.httpStatus,
        classification: response.classification,
        rawCount: 0,
        acceptedCount: 0,
        rejectedCount: 0,
        candidateScores: [],
        failedRequests: response.failedRequests,
      },
    );
  }

  const rawReleases = Array.isArray(response.data.releases)
    ? response.data.releases.filter((r) => r && isValidMbid(r.id))
    : [];

  if (rawReleases.length === 0) {
    return withDiag(
      { status: "not-found", releases: [] },
      {
        httpStatus: response.httpStatus,
        classification: "not-found",
        rawCount: 0,
        acceptedCount: 0,
        rejectedCount: 0,
        candidateScores: [],
        failedRequests: response.failedRequests,
      },
    );
  }

  const allScored = rawReleases.map((rel) => scoreReleaseCandidate(rel, query, thresholds));
  const scored = allScored
    .filter((rel) => rel.tier !== "low")
    .sort((a, b) => b.confidence - a.confidence);

  const rejectedCount = allScored.length - scored.length;
  return withDiag(
    {
      status: scored.length > 0 ? "ok" : "not-found",
      releases: scored,
    },
    {
      httpStatus: response.httpStatus,
      classification: scored.length > 0 ? "ok" : "candidates-rejected",
      rawCount: rawReleases.length,
      acceptedCount: scored.length,
      rejectedCount,
      candidateScores: allScored.slice(0, 6).map((r) => ({
        title: r.release.title ?? "",
        confidence: r.confidence,
        accepted: r.tier !== "low",
      })),
      failedRequests: response.failedRequests,
    },
  );
}

/**
 * Additional fallback: searches MusicBrainz Releases directly when Release Group search
 * had no match or only medium confidence without release-group artwork.
 */
export async function searchMusicBrainzReleases(
  query: MusicBrainzTrackQuery,
  thresholds: ConfidenceThresholds = activeThresholds,
  options?: MusicBrainzDiscoveryOptions,
): Promise<MusicBrainzReleaseSearchResult> {
  const withDiag = (
    base: MusicBrainzReleaseSearchResult,
    diagnostic: MusicBrainzStageTelemetry,
  ): MusicBrainzReleaseSearchResult => {
    if (!options?.includeDiagnostics) return base;
    return { ...base, diagnostic };
  };

  if (!hasSufficientMetadataForMusicBrainz(query)) {
    return withDiag(
      { status: "skipped", releases: [] },
      {
        httpStatus: null,
        classification: "skipped",
        rawCount: 0,
        acceptedCount: 0,
        rejectedCount: 0,
        candidateScores: [],
        failedRequests: 0,
      },
    );
  }

  const luceneQuery = buildReleaseSearchQuery(query);
  const response = await fetchMusicBrainzJson<{ releases?: MusicBrainzReleaseSummary[] }>(
    "release",
    {
      query: luceneQuery,
      limit: "10",
    },
    options,
  );

  if (response.status !== "ok" || !response.data) {
    return withDiag(
      { status: response.status, releases: [] },
      {
        httpStatus: response.httpStatus,
        classification: response.classification,
        rawCount: 0,
        acceptedCount: 0,
        rejectedCount: 0,
        candidateScores: [],
        failedRequests: response.failedRequests,
      },
    );
  }

  const rawReleases = Array.isArray(response.data.releases)
    ? response.data.releases.filter((r) => r && isValidMbid(r.id))
    : [];

  if (rawReleases.length === 0) {
    return withDiag(
      { status: "not-found", releases: [] },
      {
        httpStatus: response.httpStatus,
        classification: "not-found",
        rawCount: 0,
        acceptedCount: 0,
        rejectedCount: 0,
        candidateScores: [],
        failedRequests: response.failedRequests,
      },
    );
  }

  let extraFailedRequests = 0;
  let allScored = rawReleases.map((rel) => scoreReleaseCandidate(rel, query, thresholds));
  let scored = allScored
    .filter((rel) => rel.tier !== "low")
    .sort((a, b) => b.confidence - a.confidence);

  // When album metadata is absent and release-level search returned artist-matching albums
  // without embedded tracklists, verify up to top 2 official releases for matching track evidence.
  const hasAlbumMetadata = !isPlaceholderMetadata(query.album);
  if (
    scored.length === 0 &&
    !hasAlbumMetadata &&
    options?.verifyTracksIfAlbumMissing &&
    query.title &&
    !isPlaceholderMetadata(query.title)
  ) {
    const candidatesToVerify = rawReleases
      .filter((rel) => {
        const hasTracks = Array.isArray(rel.media) && rel.media.some((m) => Array.isArray(m.tracks) && m.tracks.length > 0);
        if (hasTracks) return false;
        const artistSim =
          rel["artist-credit"] && rel["artist-credit"].length > 0
            ? computeArtistSimilarity(query.artist, rel["artist-credit"])
            : 0;
        return artistSim >= 0.65;
      })
      .sort((a, b) => {
        const aOff = (a.status ?? "").toLowerCase() === "official" ? 0 : 1;
        const bOff = (b.status ?? "").toLowerCase() === "official" ? 0 : 1;
        return aOff - bOff;
      })
      .slice(0, 2);

    const verifiedReleases: MusicBrainzReleaseSummary[] = [];
    for (const candidateRel of candidatesToVerify) {
      const details = await fetchReleaseDetailsByMbid(candidateRel.id, options);
      extraFailedRequests += details.failedRequests;
      if (details.status === "ok" && details.release) {
        verifiedReleases.push(details.release);
      }
    }

    if (verifiedReleases.length > 0) {
      allScored = verifiedReleases.map((rel) => scoreReleaseCandidate(rel, query, thresholds));
      scored = allScored
        .filter((rel) => rel.tier !== "low")
        .sort((a, b) => b.confidence - a.confidence);
    }
  }

  const candidateScores: CandidateScoreDiagnostic[] = allScored.slice(0, 6).map((rel) => {
    const artistSim =
      rel.release["artist-credit"] && rel.release["artist-credit"].length > 0
        ? computeArtistSimilarity(query.artist, rel.release["artist-credit"])
        : 0.85;
    const titleTarget = !isPlaceholderMetadata(query.album) ? query.album! : (query.title ?? "");
    const titleSim = computeTextSimilarity(titleTarget, rel.release.title ?? "");
    const accepted = rel.tier !== "low";
    return {
      title: rel.release.title ?? "",
      confidence: rel.confidence,
      accepted,
      ...(accepted
        ? {}
        : {
            rejectionReason: explainCandidateRejection({
              artistSim,
              titleSim,
              confidence: rel.confidence,
              mediumThreshold: thresholds.medium,
            }),
          }),
    };
  });

  const rejectedCount = allScored.length - scored.length;
  return withDiag(
    {
      status: scored.length > 0 ? "ok" : "not-found",
      releases: scored,
    },
    {
      httpStatus: response.httpStatus,
      classification: scored.length > 0 ? "ok" : "candidates-rejected",
      rawCount: rawReleases.length,
      acceptedCount: scored.length,
      rejectedCount,
      candidateScores,
      failedRequests: response.failedRequests + extraFailedRequests,
    },
  );
}
