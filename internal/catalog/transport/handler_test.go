package transport

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"betor-search/internal/catalog/application"
	searchApplication "betor-search/internal/search/application"
	tmdbApplication "betor-search/internal/tmdb/application"
)

type stubTMDB struct {
	details map[string]tmdbApplication.MediaSummary
	hits    []tmdbApplication.SearchHit
}

func (s *stubTMDB) Enabled() bool { return true }

func (s *stubTMDB) GetDetails(_ context.Context, mediaType, tmdbID string) (tmdbApplication.MediaSummary, error) {
	if item, ok := s.details[mediaType+":"+tmdbID]; ok {
		return item, nil
	}
	return tmdbApplication.MediaSummary{}, tmdbApplication.ErrNotFound
}

func (s *stubTMDB) GetBatchDetails(_ context.Context, refs []tmdbApplication.MediaRef) map[string]tmdbApplication.MediaSummary {
	out := make(map[string]tmdbApplication.MediaSummary)
	for _, ref := range refs {
		key := ref.MediaType + ":" + ref.TMDBID
		if item, ok := s.details[key]; ok {
			out[key] = item
		}
	}
	return out
}

func (s *stubTMDB) SearchMulti(_ context.Context, _ string, _ string) ([]tmdbApplication.SearchHit, error) {
	return s.hits, nil
}

func newTestHandler() Handler {
	now := time.Date(2026, 12, 14, 1, 0, 0, 0, time.UTC)
	searchSvc := searchApplication.NewServiceWithItems([]searchApplication.Item{
		{
			ID:           "1",
			ItemType:     "movie",
			TMDBID:       "693134",
			IMDBID:       "tt15239678",
			ProviderSlug: "comando-torrents",
			MagnetURI:    "magnet:?xt=urn:btih:1",
			MagnetDN:     "Duna.Parte.Dois.2024.1080p.WEB-DL.DUAL.5.1",
			Languages:    []string{"pt", "en"},
			InsertedAt:   now,
		},
		{
			ID:           "2",
			ItemType:     "tv",
			TMDBID:       "253372",
			IMDBID:       "tt999",
			ProviderSlug: "hdrtorrents",
			MagnetURI:    "magnet:?xt=urn:btih:2",
			MagnetDN:     "The.Institute.S02E06.1080p.WEB-DL.DUAL.5.1",
			Seasons:      []int{2},
			Languages:    []string{"pt-BR"},
			InsertedAt:   now.Add(-time.Minute),
		},
	}, "", 30*time.Minute)

	tmdb := &stubTMDB{
		details: map[string]tmdbApplication.MediaSummary{
			"movie:693134": {
				TMDBID:      "693134",
				MediaType:   "movie",
				Title:       "Duna: Parte Dois",
				PosterURL:   "https://image.tmdb.org/t/p/w500/dune.jpg",
				BackdropURL: "https://image.tmdb.org/t/p/w1280/dune-bg.jpg",
				Year:        "2024",
			},
			"tv:253372": {
				TMDBID:    "253372",
				MediaType: "tv",
				Title:     "O Instituto",
				PosterURL: "https://image.tmdb.org/t/p/w500/inst.jpg",
			},
		},
		hits: []tmdbApplication.SearchHit{
			{TMDBID: "253372", MediaType: "tv", Title: "O Instituto"},
		},
	}

	catalogSvc := application.NewService(&searchSvc, tmdb)
	return NewHandler(catalogSvc)
}

func TestHandler_RoutesAndMethodConstraints(t *testing.T) {
	handler := newTestHandler()

	// 405 on POST
	postReq := httptest.NewRequest(http.MethodPost, "/v1/catalog/home", nil)
	postRec := httptest.NewRecorder()
	handler.ServeHTTP(postRec, postReq)
	if postRec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST status = %d, want 405", postRec.Code)
	}
	if got := postRec.Header().Get("Allow"); got != http.MethodGet {
		t.Fatalf("Allow = %q, want GET", got)
	}

	// GET /v1/catalog/home
	homeReq := httptest.NewRequest(http.MethodGet, "/v1/catalog/home", nil)
	homeRec := httptest.NewRecorder()
	handler.ServeHTTP(homeRec, homeReq)
	if homeRec.Code != http.StatusOK {
		t.Fatalf("home status = %d, want 200", homeRec.Code)
	}
	var homeResp application.HomeResponse
	if err := json.Unmarshal(homeRec.Body.Bytes(), &homeResp); err != nil {
		t.Fatalf("decode home: %v", err)
	}
	if len(homeResp.RecentMovies) != 1 || len(homeResp.RecentSeries) != 1 {
		t.Fatalf("unexpected home response: %+v", homeResp)
	}

	// GET /v1/catalog/titles
	titlesReq := httptest.NewRequest(http.MethodGet, "/v1/catalog/titles?item_type=movie&provider=comando-torrents&language=pt&page=1&size=12", nil)
	titlesRec := httptest.NewRecorder()
	handler.ServeHTTP(titlesRec, titlesReq)
	if titlesRec.Code != http.StatusOK {
		t.Fatalf("titles status = %d, want 200", titlesRec.Code)
	}
	var titlesResp application.TitleListResponse
	if err := json.Unmarshal(titlesRec.Body.Bytes(), &titlesResp); err != nil {
		t.Fatalf("decode titles: %v", err)
	}
	if titlesResp.Total != 1 || titlesResp.Items[0].TMDBID != "693134" {
		t.Fatalf("unexpected titlesResp: %+v", titlesResp)
	}

	// GET /v1/catalog/torrents
	torrentsReq := httptest.NewRequest(http.MethodGet, "/v1/catalog/torrents?item_type=tv&season=2", nil)
	torrentsRec := httptest.NewRecorder()
	handler.ServeHTTP(torrentsRec, torrentsReq)
	if torrentsRec.Code != http.StatusOK {
		t.Fatalf("torrents status = %d, want 200", torrentsRec.Code)
	}
	var torrentsResp application.TorrentListResponse
	if err := json.Unmarshal(torrentsRec.Body.Bytes(), &torrentsResp); err != nil {
		t.Fatalf("decode torrents: %v", err)
	}
	if torrentsResp.Total != 1 || torrentsResp.Items[0].ID != "2" {
		t.Fatalf("unexpected torrentsResp: %+v", torrentsResp)
	}

	// GET /v1/catalog/search
	searchReq := httptest.NewRequest(http.MethodGet, "/v1/catalog/search?q=O+Instituto", nil)
	searchRec := httptest.NewRecorder()
	handler.ServeHTTP(searchRec, searchReq)
	if searchRec.Code != http.StatusOK {
		t.Fatalf("search status = %d, want 200", searchRec.Code)
	}
	var searchResp application.UnifiedSearchResponse
	if err := json.Unmarshal(searchRec.Body.Bytes(), &searchResp); err != nil {
		t.Fatalf("decode search: %v", err)
	}
	if searchResp.TotalTorrents != 1 || searchResp.Titles[0].Title != "O Instituto" {
		t.Fatalf("unexpected searchResp: %+v", searchResp)
	}

	// GET /v1/catalog/providers
	provReq := httptest.NewRequest(http.MethodGet, "/v1/catalog/providers", nil)
	provRec := httptest.NewRecorder()
	handler.ServeHTTP(provRec, provReq)
	if provRec.Code != http.StatusOK {
		t.Fatalf("providers status = %d, want 200", provRec.Code)
	}
	var provResp struct {
		Items []application.ProviderStat `json:"items"`
	}
	if err := json.Unmarshal(provRec.Body.Bytes(), &provResp); err != nil {
		t.Fatalf("decode providers: %v", err)
	}
	if len(provResp.Items) != 2 {
		t.Fatalf("len(providers) = %d, want 2", len(provResp.Items))
	}

	// GET /v1/catalog/title/movie/693134
	detailReq := httptest.NewRequest(http.MethodGet, "/v1/catalog/title/movie/693134", nil)
	detailRec := httptest.NewRecorder()
	handler.ServeHTTP(detailRec, detailReq)
	if detailRec.Code != http.StatusOK {
		t.Fatalf("detail status = %d, want 200", detailRec.Code)
	}

	// 400 on invalid type
	badDetailReq := httptest.NewRequest(http.MethodGet, "/v1/catalog/title/invalid/693134", nil)
	badDetailRec := httptest.NewRecorder()
	handler.ServeHTTP(badDetailRec, badDetailReq)
	if badDetailRec.Code != http.StatusBadRequest {
		t.Fatalf("invalid type status = %d, want 400", badDetailRec.Code)
	}

	// 404 on not found title
	missingDetailReq := httptest.NewRequest(http.MethodGet, "/v1/catalog/title/movie/9999999", nil)
	missingDetailRec := httptest.NewRecorder()
	handler.ServeHTTP(missingDetailRec, missingDetailReq)
	if missingDetailRec.Code != http.StatusNotFound {
		t.Fatalf("missing title status = %d, want 404", missingDetailRec.Code)
	}

	// 404 on unknown subpath
	unknownReq := httptest.NewRequest(http.MethodGet, "/v1/catalog/unknown", nil)
	unknownRec := httptest.NewRecorder()
	handler.ServeHTTP(unknownRec, unknownReq)
	if unknownRec.Code != http.StatusNotFound {
		t.Fatalf("unknown path status = %d, want 404", unknownRec.Code)
	}
}
