package application

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

func TestParseNyaaRSSAndProvidersSearchForTitle(t *testing.T) {
	var dfHits int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/nyaa/":
			w.Header().Set("Content-Type", "application/xml")
			_, _ = w.Write([]byte(`<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:nyaa="https://nyaa.si/xmlns/nyaa">
  <channel>
    <item>
      <title>[Anime] Frieren S01E01 PT-BR Dual 1080p</title>
      <guid>https://nyaa.si/view/18001</guid>
      <nyaa:seeders>35</nyaa:seeders>
      <nyaa:leechers>4</nyaa:leechers>
      <nyaa:infoHash>aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa</nyaa:infoHash>
      <nyaa:size>1.5 GiB</nyaa:size>
    </item>
  </channel>
</rss>`))
		case r.URL.Path == "/eztv/api/get-torrents":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"torrents":[{"id":1,"hash":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","imdb_id":"10802170","title":"The Rehearsal S01E01 1080p","magnet_url":"magnet:?xt=urn:btih:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb&dn=The+Rehearsal","season":"1","episode":"1","seeds":140,"peers":20,"size_bytes":"1500000000","date_released_unix":1700000000}]}`))
		case r.URL.Path == "/yts/api/v2/list_movies.json":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"data":{"movies":[{"title":"Dune Part Two","year":2024,"imdb_code":"tt15239678","torrents":[{"hash":"cccccccccccccccccccccccccccccccccccccccc","quality":"1080p","type":"web","seeds":300,"peers":25,"size_bytes":2000000000,"date_uploaded":"2024-05-01 10:00:00"}]}]}}`))
		case r.URL.Path == "/apibay/q.php":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`[{"id":"55","name":"The.Rehearsal.S01E02.1080p","info_hash":"dddddddddddddddddddddddddddddddddddddddd","seeders":"44","leechers":"3","size":"900000000","added":"1700000100","imdb":"tt10802170","category":"205"}]`))
		case r.URL.Path == "/df/indexer":
			atomic.AddInt32(&dfHits, 1)
			w.WriteHeader(http.StatusServiceUnavailable)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	enabled := true
	client := NewClient(Options{
		Enabled:       &enabled,
		NyaaEnabled:   &enabled,
		EZTVEnabled:   &enabled,
		YTSEnabled:    &enabled,
		APIBayEnabled: &enabled,
		NyaaBaseURL:   srv.URL + "/nyaa",
		EZTVBaseURL:   srv.URL + "/eztv",
		YTSBaseURL:    srv.URL + "/yts",
		APIBayBaseURL: srv.URL + "/apibay",
		DFIndexerURL:  srv.URL + "/df",
	})

	if !client.Enabled() {
		t.Fatal("expected client to be enabled")
	}

	tvItems, err := client.SearchForTitle(context.Background(), "tv", "tt10802170", "O Ensaio", "The Rehearsal", "2022", 20)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(tvItems) < 2 {
		t.Fatalf("expected EZTV + APIBay results, got %d", len(tvItems))
	}

	movieItems, err := client.SearchForTitle(context.Background(), "movie", "tt15239678", "Duna: Parte 2", "Dune: Part Two", "2024", 20)
	if err != nil {
		t.Fatalf("unexpected movie error: %v", err)
	}
	if len(movieItems) == 0 || movieItems[0].ProviderSlug != "yts" {
		t.Fatalf("expected YTS result for Dune Part Two, got %+v", movieItems)
	}

	nyaaItems, err := client.Search(context.Background(), "Frieren", "tv", 20)
	if err != nil {
		t.Fatalf("unexpected search error: %v", err)
	}
	foundNyaa := false
	for _, it := range nyaaItems {
		if it.ProviderSlug == "nyaa" {
			foundNyaa = true
		}
	}
	if !foundNyaa {
		t.Fatalf("expected Nyaa result in search")
	}

	// DFIndexer returned 503 once; second lookup should stay in cooldown.
	_, _ = client.Search(context.Background(), "second query", "tv", 10)
	if atomic.LoadInt32(&dfHits) > 1 {
		t.Fatalf("expected DFIndexer circuit breaker to avoid extra hit, hits=%d", dfHits)
	}
}
