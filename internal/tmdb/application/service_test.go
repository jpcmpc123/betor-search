package application

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

func TestService_DisabledNoOp(t *testing.T) {
	svc := NewService("http://127.0.0.1:0", "", "", "pt-BR", nil)
	if svc.Enabled() {
		t.Fatal("expected Enabled() = false")
	}

	if _, err := svc.GetDetails(context.Background(), "movie", "123"); !errors.Is(err, ErrDisabled) {
		t.Fatalf("err = %v, want ErrDisabled", err)
	}
	batch := svc.GetBatchDetails(context.Background(), []MediaRef{{MediaType: "movie", TMDBID: "123"}})
	if len(batch) != 0 {
		t.Fatalf("len(batch) = %d, want 0", len(batch))
	}
	hits, err := svc.SearchMulti(context.Background(), "batman", "")
	if err != nil || len(hits) != 0 {
		t.Fatalf("hits = %v, err = %v, want empty nil", hits, err)
	}
}

func TestService_GetDetailsMovieAndTVWithCaching(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if got := r.Header.Get("Authorization"); got != "Bearer test-bearer-token" {
			t.Errorf("Authorization = %q, want Bearer test-bearer-token", got)
		}
		if got := r.URL.Query().Get("language"); got != "pt-BR" {
			t.Errorf("language = %q, want pt-BR", got)
		}

		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/movie/693134":
			_, _ = w.Write([]byte(`{
				"id": 693134,
				"title": "Duna: Parte Dois",
				"original_title": "Dune: Part Two",
				"overview": "Paul Atreides se une aos Fremen.",
				"poster_path": "/poster.jpg",
				"backdrop_path": "/backdrop.jpg",
				"release_date": "2024-02-27",
				"vote_average": 8.15,
				"runtime": 166,
				"tagline": "Vida longa aos guerreiros.",
				"imdb_id": "tt15239678",
				"genres": [{"id": 878, "name": "Ficção científica"}, {"id": 12, "name": "Aventura"}]
			}`))
		case "/tv/253372":
			_, _ = w.Write([]byte(`{
				"id": 253372,
				"name": "O Instituto",
				"original_name": "The Institute",
				"overview": "Crianças com poderes especiais.",
				"poster_path": "/tv_poster.jpg",
				"backdrop_path": "/tv_backdrop.jpg",
				"first_air_date": "2025-07-13",
				"vote_average": 7.6,
				"episode_run_time": [52],
				"number_of_seasons": 2,
				"number_of_episodes": 16,
				"genres": [{"id": 9648, "name": "Mistério"}]
			}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()

	svc := NewService(server.URL, "test-bearer-token", "", "pt-BR", server.Client())
	if !svc.Enabled() {
		t.Fatal("expected Enabled() = true")
	}

	movie, err := svc.GetDetails(context.Background(), "movie", "693134")
	if err != nil {
		t.Fatalf("GetDetails(movie) err = %v", err)
	}
	if movie.Title != "Duna: Parte Dois" || movie.Year != "2024" || movie.Runtime != 166 || len(movie.Genres) != 2 {
		t.Fatalf("unexpected movie summary: %+v", movie)
	}
	if movie.PosterURL != "https://image.tmdb.org/t/p/w500/poster.jpg" {
		t.Fatalf("PosterURL = %q", movie.PosterURL)
	}
	if movie.BackdropURL != "https://image.tmdb.org/t/p/w1280/backdrop.jpg" {
		t.Fatalf("BackdropURL = %q", movie.BackdropURL)
	}

	// Second call must hit cache without calling upstream again.
	movieCached, err := svc.GetDetails(context.Background(), "movie", "693134")
	if err != nil || movieCached.Title != movie.Title {
		t.Fatalf("cached lookup failed: %+v, err=%v", movieCached, err)
	}
	if calls.Load() != 1 {
		t.Fatalf("upstream calls = %d, want 1", calls.Load())
	}

	tv, err := svc.GetDetails(context.Background(), "tv", "253372")
	if err != nil {
		t.Fatalf("GetDetails(tv) err = %v", err)
	}
	if tv.Title != "O Instituto" || tv.OriginalTitle != "The Institute" || tv.NumberOfSeasons != 2 || tv.Runtime != 52 {
		t.Fatalf("unexpected tv summary: %+v", tv)
	}
}

func TestService_APIKeyFallbackAndBatchDetails(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if got := r.Header.Get("Authorization"); got != "" {
			t.Errorf("unexpected Authorization header: %q", got)
		}
		if got := r.URL.Query().Get("api_key"); got != "test-api-key" {
			t.Errorf("api_key = %q, want test-api-key", got)
		}

		switch r.URL.Path {
		case "/movie/10":
			_, _ = w.Write([]byte(`{"id": 10, "title": "Filme Dez", "release_date": "2025-01-01"}`))
		case "/movie/404":
			w.WriteHeader(http.StatusNotFound)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()

	svc := NewService(server.URL, "", "test-api-key", "pt-BR", server.Client())
	results := svc.GetBatchDetails(context.Background(), []MediaRef{
		{MediaType: "movie", TMDBID: "10"},
		{MediaType: "movie", TMDBID: "10"},
		{MediaType: "movie", TMDBID: "404"},
		{MediaType: "invalid", TMDBID: "abc"},
	})

	if len(results) != 1 {
		t.Fatalf("len(results) = %d, want 1", len(results))
	}
	if results["movie:10"].Title != "Filme Dez" {
		t.Fatalf("results[movie:10] = %+v", results["movie:10"])
	}
	if calls.Load() != 2 {
		t.Fatalf("calls = %d, want 2 (deduplicated)", calls.Load())
	}
}

func TestService_SearchMultiFiltersPersonsAndScopedTypes(t *testing.T) {
	var paths []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		paths = append(paths, r.URL.Path)
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/search/multi":
			_, _ = w.Write([]byte(`{
				"results": [
					{"id": 999, "media_type": "person", "name": "Ator Famoso"},
					{"id": 253372, "media_type": "tv", "name": "O Instituto", "original_name": "The Institute", "first_air_date": "2025-07-13", "poster_path": "/p.jpg", "vote_average": 7.6},
					{"id": 693134, "media_type": "movie", "title": "Duna: Parte Dois", "original_title": "Dune: Part Two", "release_date": "2024-02-27"}
				]
			}`))
		case "/search/tv":
			_, _ = w.Write([]byte(`{
				"results": [
					{"id": 253372, "name": "O Instituto", "original_name": "The Institute", "first_air_date": "2025-07-13"}
				]
			}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()

	svc := NewService(server.URL, "token", "", "pt-BR", server.Client())

	hits, err := svc.SearchMulti(context.Background(), "O Instituto", "")
	if err != nil {
		t.Fatalf("SearchMulti err = %v", err)
	}
	if len(hits) != 2 {
		t.Fatalf("len(hits) = %d, want 2 (person excluded)", len(hits))
	}
	if hits[0].MediaType != "tv" || hits[0].TMDBID != "253372" || hits[0].Title != "O Instituto" {
		t.Fatalf("unexpected hit[0]: %+v", hits[0])
	}

	tvHits, err := svc.SearchMulti(context.Background(), "O Instituto", "tv")
	if err != nil {
		t.Fatalf("SearchMulti(tv) err = %v", err)
	}
	if len(tvHits) != 1 || tvHits[0].MediaType != "tv" {
		t.Fatalf("unexpected tvHits: %+v", tvHits)
	}
	if len(paths) != 2 || paths[0] != "/search/multi" || paths[1] != "/search/tv" {
		t.Fatalf("paths = %v", paths)
	}
}
