package application

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestExtractHelpersAndNormalization(t *testing.T) {
	if got := ExtractIMDBID("https://www.imdb.com/pt/title/tt35974872/"); got != "tt35974872" {
		t.Fatalf("ExtractIMDBID = %q, want tt35974872", got)
	}
	if got := ExtractIMDBID(""); got != "" {
		t.Fatalf("ExtractIMDBID empty = %q, want empty", got)
	}

	if got := ParseHumanSize("2.5 GB"); got != 2684354560 {
		t.Fatalf("ParseHumanSize(2.5 GB) = %d", got)
	}
	if got := ParseHumanSize("946,18 MB"); got != 992141640 {
		t.Fatalf("ParseHumanSize(946,18 MB) = %d", got)
	}

	// Verify Base32 BTIH conversion matches lowercase hex hash (Rfc4648)
	base32Magnet := "magnet:?xt=urn:btih:E5YP4JYIIVTUSZXBQS7GB3I34D7ESTZ2&dn=Dune.Part.Two"
	if got := ExtractInfoHash(base32Magnet, ""); got != "2770fe270845674966e184be60ed1be0fe494f3a" {
		t.Fatalf("ExtractInfoHash Base32 = %q, want 2770fe270845674966e184be60ed1be0fe494f3a", got)
	}

	if got := ExtractProviderSlugFromURL("https://vacatorrentmov.com/pt/tv-shows/devil-may-cry/"); got != "vaca-torrent" {
		t.Fatalf("ExtractProviderSlugFromURL vaca = %q", got)
	}
	if got := ExtractProviderSlugFromURL("https://bludvfilmes1.xyz/abc/"); got != "bludv" {
		t.Fatalf("ExtractProviderSlugFromURL bludv = %q", got)
	}
	if got := ExtractProviderSlugFromURL("https://comando1.com/xyz/"); got != "comando-torrents" {
		t.Fatalf("ExtractProviderSlugFromURL comando = %q", got)
	}

	langs := mapAudioLabelsToLanguages([]string{"Português", "Inglês"}, "Duna DUAL")
	if len(langs) != 2 || langs[0] != "pt-BR" || langs[1] != "en" {
		t.Fatalf("mapAudioLabelsToLanguages = %v", langs)
	}
}

func TestClientSearchCachingRateLimitAndTitleMatch(t *testing.T) {
	var hits atomic.Int32
	var force429 atomic.Bool

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		if force429.Load() {
			w.WriteHeader(http.StatusTooManyRequests)
			return
		}
		q := r.URL.Query().Get("q")
		w.Header().Set("Content-Type", "application/json")
		if q == "tt15239678" || q == "Duna: Parte Dois" {
			_, _ = w.Write([]byte(`{
				"count": 3,
				"results": [
					{
						"title": "Dune Part Two (2024) [1080p] [WEBRip] (eng)",
						"original_title": "Duna: Parte 2 (2024) Dual Audio",
						"details": "https://vacatorrentmov.com/duna-parte-2/",
						"year": "2024",
						"imdb": "https://www.imdb.com/title/tt15239678/",
						"audio": ["Inglês"],
						"magnet_link": "magnet:?xt=urn:btih:E5YP4JYIIVTUSZXBQS7GB3I34D7ESTZ2&dn=Dune.Part.Two.2024.1080p",
						"date": "2024-04-15T13:00:56Z",
						"info_hash": "2770fe270845674966e184be60ed1be0fe494f3a",
						"size": "2.76 GB",
						"files": [{"path": "Dune.Part.Two.2024.mp4", "size": "2.76 GB"}],
						"seed_count": 131,
						"leech_count": 38
					},
					{
						"title": "Duna - Parte Dois (2001) [720p] Remaster",
						"details": "https://redetorrent.com/duna-2001/",
						"year": "2001",
						"imdb": "",
						"audio": ["Português"],
						"magnet_link": "magnet:?xt=urn:btih:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
						"date": "2020-01-01T00:00:00Z",
						"info_hash": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
						"size": "1.20 GB",
						"seed_count": 5,
						"leech_count": 1
					},
					{
						"title": "Outro Filme Qualquer (2024)",
						"details": "https://bludv.xyz/outro/",
						"year": "2024",
						"imdb": "https://www.imdb.com/title/tt0000001/",
						"magnet_link": "magnet:?xt=urn:btih:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
						"info_hash": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
						"size": "900 MB",
						"seed_count": 2
					}
				]
			}`))
			return
		}
		_, _ = w.Write([]byte(`{"count": 0, "results": []}`))
	}))
	defer srv.Close()

	now := time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)
	client := NewClient(srv.URL, 3*time.Second)
	client.now = func() time.Time { return now }

	// First search hits server
	items, err := client.Search(context.Background(), "tt15239678", 50)
	if err != nil {
		t.Fatalf("Search err = %v", err)
	}
	if len(items) != 3 {
		t.Fatalf("len(items) = %d, want 3", len(items))
	}
	if items[0].ProviderSlug != "vaca-torrent" || items[0].IMDBID != "tt15239678" || items[0].TorrentNumSeeds != 131 {
		t.Fatalf("unexpected normalized item[0]: %+v", items[0])
	}

	// Second identical search hits cache
	if _, err := client.Search(context.Background(), "tt15239678", 50); err != nil {
		t.Fatalf("cached Search err = %v", err)
	}
	if hits.Load() != 1 {
		t.Fatalf("server hits = %d, want 1 (cached)", hits.Load())
	}

	// SearchForTitle filters out wrong IMDB and wrong year (2001 vs 2024)
	matched, err := client.SearchForTitle(context.Background(), "movie", "tt15239678", "Duna: Parte Dois", "Dune: Part Two", "2024", 50)
	if err != nil {
		t.Fatalf("SearchForTitle err = %v", err)
	}
	if len(matched) != 1 || matched[0].TorrentNumSeeds != 131 {
		t.Fatalf("SearchForTitle matched = %+v, want only tt15239678 2024 item", matched)
	}

	// 429 triggers cooldown and gracefully returns nil error + empty items
	force429.Store(true)
	res429, err := client.Search(context.Background(), "batman", 10)
	if err != nil || len(res429) != 0 {
		t.Fatalf("expected empty non-error on 429, got len=%d err=%v", len(res429), err)
	}
	// Cooldown prevents extra HTTP hit within 30s
	now = now.Add(5 * time.Second)
	_, _ = client.Search(context.Background(), "superman", 10)
	if hits.Load() != 3 { // 1 cached tt15239678 + 1 "Duna: Parte Dois" fallback + 1 batman 429
		t.Fatalf("expected cooldown to skip superman call, hits = %d", hits.Load())
	}
}
