import { deriveTitleFromFileName, normalizeForSearch } from "../../utils/misc";
import { cleanNoiseFromText, extractPrimaryArtist, extractVersionQualifiers, isPlaceholderArtist } from "./normalization";
import { isCorruptedOrSuspiciousMetadata, type ParsedTags } from "./types";

export function inferFilenameMetadata(
  fileName: string,
  tags: Pick<ParsedTags, "title" | "artist">,
  knownArtists?: ReadonlySet<string>,
): { title: string; artist: string; trackNumber: number | null } {
  const { title, trackNumber } = deriveTitleFromFileName(fileName);
  const fallback = { title, artist: "", trackNumber };
  if (tags.title && tags.artist) return fallback;

  const matches: Array<typeof fallback> = [];
  const versioned: Array<typeof fallback> = [];
  const taggedTitle = normalizeForSearch(tags.title ?? "");
  const taggedArtist = normalizeForSearch(tags.artist ?? "");

  const separators = [...title.matchAll(/\s+[-–—]\s+/gu)];
  const allowVersionHint = !taggedTitle && !taggedArtist && separators.length === 1;

  for (const separator of separators) {
    const left = title.slice(0, separator.index).trim();
    const right = title.slice(separator.index + separator[0].length).trim();
    for (const [rawTitle, artist] of [[left, right], [right, left]]) {
      const { cleaned, removedNoise } = cleanNoiseFromText(rawTitle);
      const title = removedNoise.length && cleaned ? cleaned : rawTitle;
      if (!title || isPlaceholderArtist(artist) || isCorruptedOrSuspiciousMetadata(title) || isCorruptedOrSuspiciousMetadata(artist)) continue;
      const titleKey = normalizeForSearch(title);
      const artistKey = normalizeForSearch(artist);
      if (titleKey === artistKey) continue;
      const primaryArtistKey = normalizeForSearch(extractPrimaryArtist(artist));
      const supported = taggedTitle
        ? taggedTitle === titleKey || taggedTitle === normalizeForSearch(rawTitle)
        : taggedArtist
          ? taggedArtist === artistKey || taggedArtist === primaryArtistKey
          : knownArtists?.has(artistKey) || knownArtists?.has(primaryArtistKey);
      const candidate = { title, artist, trackNumber };
      if (supported) matches.push(candidate);

      if (allowVersionHint) {
        const suffix = rawTitle.match(/\s+\(([^()]+)\)$|\s+\[([^\]]+)\]$/u);
        if (suffix && extractVersionQualifiers(suffix[1] ?? suffix[2]).size > 0) versioned.push(candidate);
      }
    }
  }

  if (matches.length === 1) return matches[0];
  return matches.length === 0 && versioned.length === 1 ? versioned[0] : fallback;
}
