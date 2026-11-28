import { deriveTitleFromFileName, normalizeForSearch } from "../../utils/misc";
import { extractPrimaryArtist, extractVersionQualifiers, isPlaceholderArtist } from "./normalization";
import { isCorruptedOrSuspiciousMetadata, type ParsedTags } from "./types";

export function deriveDesktopFilenameMetadata(
  fileName: string,
  tags: Pick<ParsedTags, "title" | "artist">,
  knownArtists?: ReadonlySet<string>,
): { title: string; artist: string; trackNumber: number | null } {
  const { title, trackNumber } = deriveTitleFromFileName(fileName);
  const fallback = { title, artist: "", trackNumber };
  if (tags.title && tags.artist) return fallback;

  const splits = Array.from(title.matchAll(/\s+[-–—]\s+/g), ({ index, 0: separator }) => [
    title.slice(0, index).trim(),
    title.slice(index + separator.length).trim(),
  ]);
  const candidates = splits.flatMap(([left, right]) => [
    { title: left, artist: right, trackNumber },
    { title: right, artist: left, trackNumber },
  ]).filter((pair) =>
    pair.title && !isCorruptedOrSuspiciousMetadata(pair.title) &&
    !isPlaceholderArtist(pair.artist) && !isCorruptedOrSuspiciousMetadata(pair.artist) &&
    normalizeForSearch(pair.title) !== normalizeForSearch(pair.artist),
  );

  const matches = candidates.filter((pair) => {
    if (tags.title) return normalizeForSearch(pair.title) === normalizeForSearch(tags.title);
    const artist = normalizeForSearch(pair.artist);
    const primary = normalizeForSearch(extractPrimaryArtist(pair.artist));
    if (tags.artist) {
      const embedded = normalizeForSearch(tags.artist);
      return artist === embedded || primary === embedded;
    }
    return knownArtists?.has(artist) || knownArtists?.has(primary);
  });
  if (matches.length === 1) return matches[0];
  if (matches.length || tags.title || tags.artist || splits.length !== 1) return fallback;

  const versioned = candidates.filter((pair) => {
    const suffix = pair.title.match(/\s+\(([^()]+)\)$|\s+\[([^\]]+)\]$/u);
    return suffix && extractVersionQualifiers(suffix[1] ?? suffix[2]).size > 0;
  });
  return versioned.length === 1 ? versioned[0] : fallback;
}
