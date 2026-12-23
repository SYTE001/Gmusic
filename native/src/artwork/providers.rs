// Extend the shared transport inside its module so Native can inspect all
// candidates before selecting a recording. Keep v1's ranking/API unchanged.
include!("../../../src-tauri/src/artwork/providers.rs");

impl NativeArtworkProviders {
    pub(super) async fn recordings(&self, term: &str) -> Result<Vec<Value>, String> {
        let mut url =
            Url::parse(&format!("{}/search", self.itunes_base)).map_err(|e| e.to_string())?;
        url.query_pairs_mut()
            .append_pair("term", term)
            .append_pair("media", "music")
            .append_pair("entity", "song")
            .append_pair("limit", "10");
        // Leave headroom below the Search API's 20 requests per minute.
        let gap = if self.itunes_gap.is_zero() {
            Duration::ZERO
        } else {
            Duration::from_millis(3100)
        };
        match self.fetch_json("itunes", gap, url).await {
            FetchJsonOutcome::Ok(mut v) => serde_json::from_value(v["results"].take())
                .map_err(|_| "Invalid artwork search response.".into()),
            FetchJsonOutcome::NotFound => Ok(Vec::new()),
            FetchJsonOutcome::TransientError(_) => {
                Err("Artwork search temporarily unavailable.".into())
            }
        }
    }

    // A release is evidence for an album, not for a title-only recording.
    pub(super) async fn album_cover(&self, q: &ArtworkQuery) -> Result<Option<String>, String> {
        if !has_meaningful_album(&q.album) {
            return Ok(None);
        }
        let (groups, failed, _) = self.search_mb_release_groups(q).await;
        if failed {
            return Err("MusicBrainz temporarily unavailable.".into());
        }
        let exact = |c: &ScoredMbCandidate| {
            c.accepted
                && is_valid_mbid(&c.mbid)
                && normalize_for_matching(&c.artist) == normalize_for_matching(&q.artist)
                && normalize_for_matching(&c.title) == normalize_for_matching(&q.album)
        };
        let mut matches = groups.iter().filter(|c| exact(c));
        let Some(group) = matches.next() else {
            return Ok(None);
        };
        if matches.next().is_some() {
            return Ok(None);
        }
        let (url, _, failed, _) = self
            .fetch_caa("release-group", &group.mbid, "500", &|_| false)
            .await;
        if failed {
            return Err("Cover Art Archive temporarily unavailable.".into());
        }
        Ok(url)
    }
}
