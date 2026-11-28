import { deriveTitleFromFileName, normalizeForSearch } from "../../utils/misc";
import { cleanNoiseFromText } from "./normalization";
import { isCorruptedOrSuspiciousMetadata, type ParsedTags } from "./types";

export function inferFilenameMetadata(
  fileName: string,
  tags: Pick<ParsedTags, "title" | "artist">,
  knownArtists?: ReadonlySet<string>,
): { title: string; artist: string; trackNumber: number | null } {
  const { title, trackNumber } = deriveTitleFromFileName(fileName);
  const fallback = { title, artist: "", trackNumber };
  if (tags.title && tags.artist) return fallback;

  const matches: Array<{ title: string; artist: string; trackNumber: number | null }> = [];
  const taggedTitle = normalizeForSearch(tags.title ?? "");
  const taggedArtist = normalizeForSearch(tags.artist ?? "");

  for (const separator of title.matchAll(/\s+[-–—]\s+/gu)) {
    const left = title.slice(0, separator.index).trim();
    const right = title.slice(separator.index + separator[0].length).trim();
    for (const [rawTitle, artist] of [[left, right], [right, left]]) {
      const { cleaned, removedNoise } = cleanNoiseFromText(rawTitle);
      const title = removedNoise.length && cleaned ? cleaned : rawTitle;
      if (!title || !artist || isCorruptedOrSuspiciousMetadata(title) || isCorruptedOrSuspiciousMetadata(artist)) continue;
      const titleKey = normalizeForSearch(title);
      const artistKey = normalizeForSearch(artist);
      if (titleKey === artistKey) continue;
      const supported = taggedTitle
        ? taggedTitle === titleKey || taggedTitle === normalizeForSearch(rawTitle)
        : taggedArtist ? taggedArtist === artistKey : knownArtists?.has(artistKey);
      if (supported) {
        matches.push({ title, artist, trackNumber });
      }
    }
  }

  return matches.length === 1 ? matches[0] : fallback;
}
