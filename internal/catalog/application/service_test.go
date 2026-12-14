package application

import (
	"context"
	"errors"
	"testing"
	"time"

	providersApplication "betor-search/internal/providers/application"
	searchApplication "betor-search/internal/search/application"
	tmdbApplication "betor-search/internal/tmdb/application"
)

type stubCatalogSource struct {
	items  []searchApplication.Item
	status string
	meta   searchApplication.CatalogMetadata
}

func (s *stubCatalogSource) Items() []searchApplication.Item {
	return s.items
}

func (s *stubCatalogSource) Status() string {
	return s.status
}

func (s *stubCatalogSource) CatalogMetadata() searchApplication.CatalogMetadata {
	return s.meta
}

type stubTMDBClient struct {
	enabled    bool
	details    map[string]tmdbApplication.MediaSummary
	searchHits []tmdbApplication.SearchHit
	batchCalls int
}

func (c *stubTMDBClient) Enabled() bool {
	return c.enabled
}

func (c *stubTMDBClient) GetDetails(_ context.Context, mediaType, tmdbID string) (tmdbApplication.MediaSummary, error) {
	key := mediaType + ":" + tmdbID
	if item, ok := c.details[key]; ok {
		return item, nil
	}
	return tmdbApplication.MediaSummary{}, tmdbApplication.ErrNotFound
}

func (c *stubTMDBClient) GetBatchDetails(_ context.Context, refs []tmdbApplication.MediaRef) map[string]tmdbApplication.MediaSummary {
	c.batchCalls++
	out := make(map[string]tmdbApplication.MediaSummary)
	for _, ref := range refs {
		key := ref.MediaType + ":" + ref.TMDBID
		if item, ok := c.details[key]; ok {
			out[key] = item
		}
	}
	return out
}

func (c *stubTMDBClient) SearchMulti(_ context.Context, _ string, _ string) ([]tmdbApplication.SearchHit, error) {
	return c.searchHits, nil
}

func TestService_HomeGroupsByTMDBAndEnriches(t *testing.T) {
	now := time.Date(2026, 12, 14, 1, 0, 0, 0, time.UTC)
	src := &stubCatalogSource{
		status: "UP",
		meta:   searchApplication.CatalogMetadata{ItemsTotal: 4, GeneratedAt: now},
		items: []searchApplication.Item{
			{
				ID:           "1",
				ItemType:     "movie",
				TMDBID:       "100",
				IMDBID:       "tt0100",
				ProviderSlug: "comando-torrents",
				MagnetURI:    "magnet:?xt=urn:btih:1&xl=2147483648",
				MagnetDN:     "Filme.Um.2026.1080p.WEB-DL.DUAL.5.1",
				Languages:    []string{"pt", "en"},
				InsertedAt:   now.Add(-1 * time.Hour),
			},
			{
				ID:           "2",
				ItemType:     "movie",
				TMDBID:       "100",
				IMDBID:       "tt0100",
				ProviderSlug: "rede-torrent",
				MagnetURI:    "magnet:?xt=urn:btih:2",
				MagnetDN:     "Filme.Um.2026.720p.Dublado",
				Languages:    []string{"pt-BR"},
				InsertedAt:   now.Add(-2 * time.Hour),
			},
			{
				ID:           "3",
				ItemType:     "tv",
				TMDBID:       "253372",
				IMDBID:       "tt999",
				ProviderSlug: "hdrtorrents",
				MagnetURI:    "magnet:?xt=urn:btih:3",
				MagnetDN:     "BAIXARAPIDO.COM-.WEB-DL.1080P.MKV.-DUBLADO-.The.Institute.S02E06.1080p.WEB-DL.DUAL.5.1",
				Seasons:      []int{2},
				Languages:    []string{"pt-BR", "en"},
				InsertedAt:   now,
			},
		},
	}

	tmdb := &stubTMDBClient{
		enabled: true,
		details: map[string]tmdbApplication.MediaSummary{
			"movie:100": {
				TMDBID:      "100",
				MediaType:   "movie",
				Title:       "Filme Um",
				PosterURL:   "https://image.tmdb.org/t/p/w500/m100.jpg",
				BackdropURL: "https://image.tmdb.org/t/p/w1280/b100.jpg",
				Year:        "2026",
				VoteAverage: 8.4,
			},
			"tv:253372": {
				TMDBID:      "253372",
				MediaType:   "tv",
				Title:       "O Instituto",
				PosterURL:   "https://image.tmdb.org/t/p/w500/tv253372.jpg",
				BackdropURL: "https://image.tmdb.org/t/p/w1280/btv253372.jpg",
				Year:        "2025",
				VoteAverage: 7.6,
			},
		},
	}

	svc := NewService(src, tmdb)
	home := svc.Home(context.Background())

	if len(home.RecentMovies) != 1 {
		t.Fatalf("len(RecentMovies) = %d, want 1 deduplicated title", len(home.RecentMovies))
	}
	if home.RecentMovies[0].TorrentCount != 2 {
		t.Fatalf("TorrentCount = %d, want 2", home.RecentMovies[0].TorrentCount)
	}
	if len(home.RecentSeries) != 1 || home.RecentSeries[0].Title != "O Instituto" {
		t.Fatalf("RecentSeries = %+v", home.RecentSeries)
	}
	if home.Featured == nil || home.Featured.BackdropURL == "" {
		t.Fatalf("expected Featured item with BackdropURL, got %+v", home.Featured)
	}
	if len(home.RecentTorrent) != 3 {
		t.Fatalf("len(RecentTorrent) = %d, want 3", len(home.RecentTorrent))
	}
	if home.RecentTorrent[0].Title != "O Instituto" {
		t.Fatalf("first recent torrent should be newest (O Instituto), got %q", home.RecentTorrent[0].Title)
	}
	if home.RecentTorrent[1].SizeBytes != 2147483648 {
		t.Fatalf("SizeBytes = %d, want 2147483648", home.RecentTorrent[1].SizeBytes)
	}
	if len(home.RecentTorrent[1].QualityTags) == 0 {
		t.Fatal("expected quality tags to be extracted")
	}
}

func TestService_HybridSearchMatchesPortugueseViaTMDBAndAccentInsensitive(t *testing.T) {
	now := time.Date(2026, 12, 14, 1, 0, 0, 0, time.UTC)
	src := &stubCatalogSource{
		status: "UP",
		meta:   searchApplication.CatalogMetadata{ItemsTotal: 2, GeneratedAt: now},
		items: []searchApplication.Item{
			{
				ID:           "tv1",
				ItemType:     "tv",
				TMDBID:       "253372",
				ProviderSlug: "comando-torrents",
				MagnetURI:    "magnet:?xt=urn:btih:tv1",
				MagnetDN:     "The.Institute.S02E06.1080p.WEB-DL.DUAL.5.1",
				Seasons:      []int{2},
				InsertedAt:   now,
			},
			{
				ID:           "mv1",
				ItemType:     "movie",
				TMDBID:       "618353",
				ProviderSlug: "rede-torrent",
				MagnetURI:    "magnet:?xt=urn:btih:mv1",
				MagnetDN:     "Batman - Morte em Família 2020 WEB-DL 1080p DUAL 5.1",
				InsertedAt:   now.Add(-time.Hour),
			},
		},
	}
	tmdb := &stubTMDBClient{
		enabled: true,
		details: map[string]tmdbApplication.MediaSummary{
			"tv:253372": {
				TMDBID:    "253372",
				MediaType: "tv",
				Title:     "O Instituto",
				PosterURL: "https://image.tmdb.org/t/p/w500/inst.jpg",
			},
		},
		searchHits: []tmdbApplication.SearchHit{
			{TMDBID: "253372", MediaType: "tv", Title: "O Instituto"},
			{TMDBID: "999999", MediaType: "movie", Title: "Outro Instituto"},
		},
	}

	svc := NewService(src, tmdb)

	// Search Portuguese title that only exists in English in magnet_dn
	res := svc.Search(context.Background(), "O Instituto", "", "", "", 1, 20)
	if res.TotalTorrents != 1 || res.Torrents[0].ID != "tv1" {
		t.Fatalf("expected TMDB-bridged search to match tv1, got %+v", res)
	}
	if len(res.Titles) != 1 || res.Titles[0].Title != "O Instituto" {
		t.Fatalf("expected Titles to contain O Instituto, got %+v", res.Titles)
	}
	if len(res.TMDBOnly) != 1 || res.TMDBOnly[0].TMDBID != "999999" {
		t.Fatalf("expected TMDBOnly to hold unmatched TMDB hit, got %+v", res.TMDBOnly)
	}

	// Accent-insensitive direct search ("familia" matches "Família")
	tmdb.searchHits = nil
	accRes := svc.Search(context.Background(), "morte familia", "movie", "", "", 1, 20)
	if accRes.TotalTorrents != 1 || accRes.Torrents[0].ID != "mv1" {
		t.Fatalf("accent-insensitive search failed: %+v", accRes)
	}
}

func TestService_TitleDetailAndIndexInvalidation(t *testing.T) {
	t0 := time.Date(2026, 12, 14, 1, 0, 0, 0, time.UTC)
	src := &stubCatalogSource{
		status: "UP",
		meta:   searchApplication.CatalogMetadata{ItemsTotal: 1, GeneratedAt: t0},
		items: []searchApplication.Item{
			{
				ID:           "s1",
				ItemType:     "tv",
				TMDBID:       "312359",
				ProviderSlug: "torrent-dos-filmes",
				MagnetURI:    "magnet:?xt=urn:btih:s1",
				MagnetDN:     "Dragon.Ball.Super.Beerus.S01E10.1080p",
				Seasons:      []int{1},
				Languages:    []string{"pt-BR"},
				InsertedAt:   t0,
			},
		},
	}

	svc := NewService(src, &stubTMDBClient{enabled: false})
	detail, err := svc.TitleDetail(context.Background(), "tv", "312359")
	if err != nil {
		t.Fatalf("TitleDetail err = %v", err)
	}
	if detail.Title.Title != "Dragon Ball Super Beerus" {
		t.Fatalf("fallback Title = %q, want Dragon Ball Super Beerus", detail.Title.Title)
	}
	if len(detail.AvailableSeasons) != 1 || detail.AvailableSeasons[0] != 1 {
		t.Fatalf("AvailableSeasons = %v", detail.AvailableSeasons)
	}

	if _, err := svc.TitleDetail(context.Background(), "movie", "nonexistent"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound, got %v", err)
	}

	// Simulate catalog refresh updating metadata
	t1 := t0.Add(30 * time.Minute)
	src.meta = searchApplication.CatalogMetadata{ItemsTotal: 2, GeneratedAt: t1}
	src.items = append(src.items, searchApplication.Item{
		ID:           "s2",
		ItemType:     "tv",
		TMDBID:       "312359",
		ProviderSlug: "comando-torrents",
		MagnetURI:    "magnet:?xt=urn:btih:s2",
		MagnetDN:     "Dragon.Ball.Super.Beerus.S02E01.1080p",
		Seasons:      []int{2},
		InsertedAt:   t1,
	})

	updated, err := svc.TitleDetail(context.Background(), "tv", "312359")
	if err != nil {
		t.Fatalf("updated TitleDetail err = %v", err)
	}
	if len(updated.Torrents) != 2 || len(updated.AvailableSeasons) != 2 {
		t.Fatalf("expected index invalidation to pick up 2 torrents and 2 seasons, got torrents=%d seasons=%v", len(updated.Torrents), updated.AvailableSeasons)
	}
}

type stubTorrentIndexerClient struct {
	enabled    bool
	searchRes  []searchApplication.Item
	titleRes   []searchApplication.Item
	lastSearch string
}

func (c *stubTorrentIndexerClient) Enabled() bool {
	return c.enabled
}

func (c *stubTorrentIndexerClient) Search(_ context.Context, query string, _ int) ([]searchApplication.Item, error) {
	c.lastSearch = query
	return append([]searchApplication.Item(nil), c.searchRes...), nil
}

func (c *stubTorrentIndexerClient) SearchForTitle(_ context.Context, _, _, _, _, _ string, _ int) ([]searchApplication.Item, error) {
	return append([]searchApplication.Item(nil), c.titleRes...), nil
}

func TestService_TorrentIndexerMergeAndDeduplication(t *testing.T) {
	now := time.Date(2026, 12, 14, 1, 0, 0, 0, time.UTC)
	sharedHex := "2770fe270845674966e184be60ed1be0fe494f3a"
	sharedBase32Magnet := "magnet:?xt=urn:btih:E5YP4JYIIVTUSZXBQS7GB3I34D7ESTZ2&dn=Dune.Part.Two"

	src := &stubCatalogSource{
		status: "UP",
		meta:   searchApplication.CatalogMetadata{ItemsTotal: 1, GeneratedAt: now},
		items: []searchApplication.Item{
			{
				ID:           "betor-1",
				ItemType:     "movie",
				TMDBID:       "693134",
				IMDBID:       "tt15239678",
				ProviderSlug: "rede-torrent",
				MagnetURI:    "magnet:?xt=urn:btih:" + sharedHex,
				MagnetXT:     "urn:btih:" + sharedHex,
				MagnetDN:     "Dune.Part.Two.2024.1080p.WEB-DL.DUAL",
				Languages:    []string{"pt-BR", "en"},
				InsertedAt:   now,
			},
		},
	}

	tmdb := &stubTMDBClient{
		enabled: true,
		details: map[string]tmdbApplication.MediaSummary{
			"movie:693134": {
				TMDBID:    "693134",
				MediaType: "movie",
				IMDBID:    "tt15239678",
				Title:     "Duna: Parte Dois",
				Year:      "2024",
			},
		},
		searchHits: []tmdbApplication.SearchHit{
			{TMDBID: "693134", MediaType: "movie", Title: "Duna: Parte Dois", Year: "2024"},
		},
	}

	indexer := &stubTorrentIndexerClient{
		enabled: true,
		searchRes: []searchApplication.Item{
			{
				ID:              "ti:" + sharedHex,
				ItemType:        "movie",
				IMDBID:          "tt15239678",
				ProviderSlug:    "torrent-dos-filmes",
				MagnetURI:       sharedBase32Magnet,
				MagnetXT:        "urn:btih:" + sharedHex,
				TorrentName:     "Dune Part Two (2024) 1080p",
				TorrentSize:     2963527434,
				TorrentNumSeeds: 131,
				TorrentNumPeers: 38,
				Languages:       []string{"en"},
				InsertedAt:      now.Add(-time.Hour),
			},
			{
				ID:              "ti:cccccccccc111111111122222222223333333333",
				ItemType:        "movie",
				IMDBID:          "tt15239678",
				ProviderSlug:    "vaca-torrent",
				MagnetURI:       "magnet:?xt=urn:btih:cccccccccc111111111122222222223333333333",
				MagnetXT:        "urn:btih:cccccccccc111111111122222222223333333333",
				TorrentName:     "Dune.Part.Two.2024.2160p.DUAL",
				TorrentSize:     6442450944,
				TorrentNumSeeds: 44,
				Languages:       []string{"pt-BR", "en"},
				InsertedAt:      now.Add(10 * time.Minute),
			},
		},
	}
	indexer.titleRes = indexer.searchRes

	svc := NewService(src, tmdb)
	svc.SetTorrentIndexer(indexer)

	home := svc.Home(context.Background())
	if !home.Stats.TorrentIndexerEnabled {
		t.Fatal("expected Home Stats.TorrentIndexerEnabled = true")
	}

	searchRes := svc.Search(context.Background(), "dune", "", "", "", 1, 24)
	if searchRes.TotalTorrents != 2 {
		t.Fatalf("expected 2 deduplicated torrents (1 enriched + 1 new), got %d", searchRes.TotalTorrents)
	}
	if len(searchRes.Titles) != 1 || searchRes.Titles[0].TorrentCount != 2 {
		t.Fatalf("expected title TorrentCount boosted to 2, got %+v", searchRes.Titles)
	}

	detail, err := svc.TitleDetail(context.Background(), "movie", "693134")
	if err != nil {
		t.Fatalf("TitleDetail err = %v", err)
	}
	if detail.Title.TorrentCount != 2 || len(detail.Torrents) != 2 {
		t.Fatalf("expected 2 merged torrents on detail, got %d", len(detail.Torrents))
	}

	var foundEnrichedBetor, foundVaca bool
	for _, tr := range detail.Torrents {
		if tr.ID == "betor-1" {
			foundEnrichedBetor = true
			if tr.NumSeeds != 131 || tr.SizeBytes != 2963527434 {
				t.Fatalf("expected BeTor item to be enriched with size/seeds, got %+v", tr)
			}
		}
		if tr.ProviderSlug == "vaca-torrent" && tr.Source == "torrent-indexer" {
			foundVaca = true
		}
	}
	if !foundEnrichedBetor || !foundVaca {
		t.Fatalf("missing expected merged entries: betor=%v vaca=%v", foundEnrichedBetor, foundVaca)
	}
}

type stubExtraProviders struct {
	searchRes []searchApplication.Item
	titleRes  []searchApplication.Item
}

func (s *stubExtraProviders) Enabled() bool { return true }
func (s *stubExtraProviders) Status() providersApplication.ProviderStatus {
	return providersApplication.ProviderStatus{Nyaa: true, EZTV: true, YTS: true, APIBay: true}
}
func (s *stubExtraProviders) Search(_ context.Context, _, _ string, _ int) ([]searchApplication.Item, error) {
	return s.searchRes, nil
}
func (s *stubExtraProviders) SearchForTitle(_ context.Context, _, _, _, _, _ string, _ int) ([]searchApplication.Item, error) {
	return s.titleRes, nil
}

func TestExtraProvidersIntegrationAndPTBRPriority(t *testing.T) {
	now := time.Now().UTC()
	src := &stubCatalogSource{
		status: "UP",
		meta:   searchApplication.CatalogMetadata{ItemsTotal: 1, GeneratedAt: now},
		items: []searchApplication.Item{
			{
				ID:              "betor-rehearsal",
				ItemType:        "tv",
				TMDBID:          "204284",
				IMDBID:          "tt10802170",
				ProviderSlug:    "comando-torrents",
				MagnetURI:       "magnet:?xt=urn:btih:5555555555555555555555555555555555555555",
				TorrentName:     "O.Ensaio.S01E01.WEB-DL.1080p.DUAL.PT-BR",
				Languages:       []string{"pt-BR", "en"},
				Seasons:         []int{1},
				TorrentNumSeeds: 5,
				InsertedAt:      now,
			},
		},
	}
	tmdb := &stubTMDBClient{
		enabled: true,
		details: map[string]tmdbApplication.MediaSummary{
			"tv:204284": {
				TMDBID:        "204284",
				IMDBID:        "tt10802170",
				MediaType:     "tv",
				Title:         "O Ensaio",
				OriginalTitle: "The Rehearsal",
				Year:          "2022",
			},
		},
	}
	extra := &stubExtraProviders{
		titleRes: []searchApplication.Item{
			{
				ID:              "eztv:1111111111111111111111111111111111111111",
				ItemType:        "tv",
				IMDBID:          "tt10802170",
				ProviderSlug:    "eztv",
				MagnetURI:       "magnet:?xt=urn:btih:1111111111111111111111111111111111111111",
				TorrentName:     "The.Rehearsal.S01E01.1080p.WEB.h264",
				Languages:       []string{"en"},
				Seasons:         []int{1},
				TorrentNumSeeds: 250,
				InsertedAt:      now.Add(time.Hour),
			},
		},
	}

	svc := NewService(src, tmdb)
	svc.SetExtraProviders(extra)

	detail, err := svc.TitleDetail(context.Background(), "tv", "204284")
	if err != nil {
		t.Fatalf("TitleDetail error: %v", err)
	}
	if len(detail.Torrents) != 2 {
		t.Fatalf("expected 2 merged torrents, got %d", len(detail.Torrents))
	}
	if detail.Torrents[0].Source != "betor" {
		t.Fatalf("expected PT-BR release sorted first even with fewer seeds, got source=%s", detail.Torrents[0].Source)
	}
	if detail.Torrents[0].NormalizedTitle == "" {
		t.Fatal("expected normalized_title populated on EnrichedTorrent")
	}
}
