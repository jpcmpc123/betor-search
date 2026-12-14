package application

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	defaultTMDBBaseURL  = "https://api.themoviedb.org/3"
	defaultTMDBLanguage = "pt-BR"
	posterBaseURL       = "https://image.tmdb.org/t/p/w500"
	backdropBaseURL     = "https://image.tmdb.org/t/p/w1280"

	detailsCacheTTL     = 6 * time.Hour
	negativeCacheTTL    = 15 * time.Minute
	searchCacheTTL      = 10 * time.Minute
	maxBatchWorkers     = 6
	maxSearchHitResults = 15
)

var (
	ErrDisabled = errors.New("tmdb integration disabled")
	ErrNotFound = errors.New("tmdb resource not found")
	ErrInvalid  = errors.New("invalid tmdb media type or id")
)

type MediaRef struct {
	MediaType string `json:"media_type"`
	TMDBID    string `json:"tmdb_id"`
}

type MediaSummary struct {
	TMDBID           string   `json:"tmdb_id"`
	MediaType        string   `json:"media_type"`
	Title            string   `json:"title"`
	OriginalTitle    string   `json:"original_title,omitempty"`
	Overview         string   `json:"overview,omitempty"`
	PosterURL        string   `json:"poster_url,omitempty"`
	BackdropURL      string   `json:"backdrop_url,omitempty"`
	ReleaseDate      string   `json:"release_date,omitempty"`
	Year             string   `json:"year,omitempty"`
	VoteAverage      float64  `json:"vote_average,omitempty"`
	Genres           []string `json:"genres,omitempty"`
	Runtime          int      `json:"runtime,omitempty"`
	Tagline          string   `json:"tagline,omitempty"`
	IMDBID           string   `json:"imdb_id,omitempty"`
	NumberOfSeasons  int      `json:"number_of_seasons,omitempty"`
	NumberOfEpisodes int      `json:"number_of_episodes,omitempty"`
}

type SearchHit struct {
	TMDBID        string  `json:"tmdb_id"`
	MediaType     string  `json:"media_type"`
	Title         string  `json:"title"`
	OriginalTitle string  `json:"original_title,omitempty"`
	Overview      string  `json:"overview,omitempty"`
	PosterURL     string  `json:"poster_url,omitempty"`
	BackdropURL   string  `json:"backdrop_url,omitempty"`
	Year          string  `json:"year,omitempty"`
	VoteAverage   float64 `json:"vote_average,omitempty"`
}

type detailsCacheEntry struct {
	summary   MediaSummary
	err       error
	expiresAt time.Time
}

type searchCacheEntry struct {
	hits      []SearchHit
	expiresAt time.Time
}

type inflightDetails struct {
	done    chan struct{}
	summary MediaSummary
	err     error
}

type inflightSearch struct {
	done chan struct{}
	hits []SearchHit
	err  error
}

type Service struct {
	baseURL   string
	readToken string
	apiKey    string
	language  string
	client    *http.Client
	now       func() time.Time

	mu              sync.Mutex
	detailsCache    map[string]detailsCacheEntry
	searchCache     map[string]searchCacheEntry
	detailsInflight map[string]*inflightDetails
	searchInflight  map[string]*inflightSearch
}

func NewServiceFromEnv() *Service {
	baseURL := strings.TrimSpace(os.Getenv("TMDB_BASE_URL"))
	if baseURL == "" {
		baseURL = defaultTMDBBaseURL
	}
	readToken := strings.TrimSpace(os.Getenv("TMDB_READ_ACCESS_TOKEN"))
	apiKey := strings.TrimSpace(os.Getenv("TMDB_API_KEY"))
	language := strings.TrimSpace(os.Getenv("TMDB_LANGUAGE"))
	if language == "" {
		language = defaultTMDBLanguage
	}
	return NewService(baseURL, readToken, apiKey, language, nil)
}

func NewService(baseURL, readToken, apiKey, language string, client *http.Client) *Service {
	baseURL = strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if baseURL == "" {
		baseURL = defaultTMDBBaseURL
	}
	language = strings.TrimSpace(language)
	if language == "" {
		language = defaultTMDBLanguage
	}
	if client == nil {
		client = &http.Client{Timeout: 8 * time.Second}
	}
	return &Service{
		baseURL:         baseURL,
		readToken:       strings.TrimSpace(readToken),
		apiKey:          strings.TrimSpace(apiKey),
		language:        language,
		client:          client,
		now:             time.Now,
		detailsCache:    make(map[string]detailsCacheEntry),
		searchCache:     make(map[string]searchCacheEntry),
		detailsInflight: make(map[string]*inflightDetails),
		searchInflight:  make(map[string]*inflightSearch),
	}
}

func (s *Service) Enabled() bool {
	if s == nil {
		return false
	}
	return s.readToken != "" || s.apiKey != ""
}

func NormalizeMediaType(mediaType string) (string, bool) {
	switch strings.ToLower(strings.TrimSpace(mediaType)) {
	case "movie", "movies", "filme", "filmes":
		return "movie", true
	case "tv", "series", "serie", "séries", "série":
		return "tv", true
	default:
		return "", false
	}
}

func isValidNumericID(id string) bool {
	if id == "" {
		return false
	}
	for i := 0; i < len(id); i++ {
		if id[i] < '0' || id[i] > '9' {
			return false
		}
	}
	return true
}

func CacheKey(mediaType, tmdbID string) string {
	norm, ok := NormalizeMediaType(mediaType)
	if !ok {
		norm = strings.ToLower(strings.TrimSpace(mediaType))
	}
	return norm + ":" + strings.TrimSpace(tmdbID)
}

func (s *Service) GetDetails(ctx context.Context, mediaType, tmdbID string) (MediaSummary, error) {
	if !s.Enabled() {
		return MediaSummary{}, ErrDisabled
	}

	normType, ok := NormalizeMediaType(mediaType)
	cleanID := strings.TrimSpace(tmdbID)
	if !ok || !isValidNumericID(cleanID) {
		return MediaSummary{}, ErrInvalid
	}

	key := normType + ":" + cleanID
	now := s.now()

	s.mu.Lock()
	if entry, found := s.detailsCache[key]; found && now.Before(entry.expiresAt) {
		s.mu.Unlock()
		return cloneMediaSummary(entry.summary), entry.err
	}
	if flight, inProgress := s.detailsInflight[key]; inProgress {
		s.mu.Unlock()
		select {
		case <-flight.done:
			return cloneMediaSummary(flight.summary), flight.err
		case <-ctx.Done():
			return MediaSummary{}, ctx.Err()
		}
	}
	flight := &inflightDetails{done: make(chan struct{})}
	s.detailsInflight[key] = flight
	s.mu.Unlock()

	summary, err := s.fetchDetails(ctx, normType, cleanID)

	s.mu.Lock()
	delete(s.detailsInflight, key)
	if err == nil {
		s.detailsCache[key] = detailsCacheEntry{
			summary:   cloneMediaSummary(summary),
			expiresAt: s.now().Add(detailsCacheTTL),
		}
	} else if errors.Is(err, ErrNotFound) {
		s.detailsCache[key] = detailsCacheEntry{
			err:       ErrNotFound,
			expiresAt: s.now().Add(negativeCacheTTL),
		}
	}
	flight.summary = cloneMediaSummary(summary)
	flight.err = err
	close(flight.done)
	s.mu.Unlock()

	return summary, err
}

func (s *Service) GetBatchDetails(ctx context.Context, refs []MediaRef) map[string]MediaSummary {
	results := make(map[string]MediaSummary)
	if !s.Enabled() || len(refs) == 0 {
		return results
	}

	seen := make(map[string]struct{}, len(refs))
	unique := make([]MediaRef, 0, len(refs))
	for _, ref := range refs {
		normType, ok := NormalizeMediaType(ref.MediaType)
		cleanID := strings.TrimSpace(ref.TMDBID)
		if !ok || !isValidNumericID(cleanID) {
			continue
		}
		key := normType + ":" + cleanID
		if _, exists := seen[key]; exists {
			continue
		}
		seen[key] = struct{}{}
		unique = append(unique, MediaRef{MediaType: normType, TMDBID: cleanID})
	}
	if len(unique) == 0 {
		return results
	}

	workers := maxBatchWorkers
	if len(unique) < workers {
		workers = len(unique)
	}

	jobs := make(chan MediaRef, len(unique))
	for _, ref := range unique {
		jobs <- ref
	}
	close(jobs)

	var outMu sync.Mutex
	var wg sync.WaitGroup
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for ref := range jobs {
				if ctx.Err() != nil {
					return
				}
				summary, err := s.GetDetails(ctx, ref.MediaType, ref.TMDBID)
				if err != nil {
					continue
				}
				key := ref.MediaType + ":" + ref.TMDBID
				outMu.Lock()
				results[key] = summary
				outMu.Unlock()
			}
		}()
	}
	wg.Wait()
	return results
}

func (s *Service) SearchMulti(ctx context.Context, query, itemType string) ([]SearchHit, error) {
	if !s.Enabled() {
		return nil, nil
	}
	trimmed := strings.TrimSpace(query)
	if trimmed == "" {
		return nil, nil
	}

	normType, hasType := NormalizeMediaType(itemType)
	scope := "multi"
	if hasType {
		scope = normType
	}
	cacheKey := scope + ":" + strings.ToLower(trimmed)
	now := s.now()

	s.mu.Lock()
	if entry, found := s.searchCache[cacheKey]; found && now.Before(entry.expiresAt) {
		s.mu.Unlock()
		return append([]SearchHit(nil), entry.hits...), nil
	}
	if flight, inProgress := s.searchInflight[cacheKey]; inProgress {
		s.mu.Unlock()
		select {
		case <-flight.done:
			return append([]SearchHit(nil), flight.hits...), flight.err
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	flight := &inflightSearch{done: make(chan struct{})}
	s.searchInflight[cacheKey] = flight
	s.mu.Unlock()

	hits, err := s.fetchSearch(ctx, trimmed, scope)

	s.mu.Lock()
	delete(s.searchInflight, cacheKey)
	if err == nil {
		s.searchCache[cacheKey] = searchCacheEntry{
			hits:      append([]SearchHit(nil), hits...),
			expiresAt: s.now().Add(searchCacheTTL),
		}
	}
	flight.hits = append([]SearchHit(nil), hits...)
	flight.err = err
	close(flight.done)
	s.mu.Unlock()

	return hits, err
}

func (s *Service) fetchDetails(ctx context.Context, mediaType, tmdbID string) (MediaSummary, error) {
	endpoint := fmt.Sprintf("%s/%s/%s", s.baseURL, mediaType, tmdbID)
	params := url.Values{}
	params.Set("language", s.language)

	body, statusCode, err := s.doRequest(ctx, endpoint, params)
	if err != nil {
		return MediaSummary{}, err
	}
	if statusCode == http.StatusNotFound {
		return MediaSummary{}, ErrNotFound
	}
	if statusCode < http.StatusOK || statusCode >= http.StatusMultipleChoices {
		return MediaSummary{}, fmt.Errorf("tmdb details status %d", statusCode)
	}

	var payload struct {
		ID               int     `json:"id"`
		Title            string  `json:"title"`
		OriginalTitle    string  `json:"original_title"`
		Name             string  `json:"name"`
		OriginalName     string  `json:"original_name"`
		Overview         string  `json:"overview"`
		PosterPath       string  `json:"poster_path"`
		BackdropPath     string  `json:"backdrop_path"`
		ReleaseDate      string  `json:"release_date"`
		FirstAirDate     string  `json:"first_air_date"`
		VoteAverage      float64 `json:"vote_average"`
		Runtime          int     `json:"runtime"`
		EpisodeRunTime   []int   `json:"episode_run_time"`
		Tagline          string  `json:"tagline"`
		IMDBID           string  `json:"imdb_id"`
		NumberOfSeasons  int     `json:"number_of_seasons"`
		NumberOfEpisodes int     `json:"number_of_episodes"`
		Genres           []struct {
			Name string `json:"name"`
		} `json:"genres"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return MediaSummary{}, err
	}

	title := strings.TrimSpace(payload.Title)
	originalTitle := strings.TrimSpace(payload.OriginalTitle)
	releaseDate := strings.TrimSpace(payload.ReleaseDate)
	runtime := payload.Runtime

	if mediaType == "tv" {
		if title == "" {
			title = strings.TrimSpace(payload.Name)
		}
		if originalTitle == "" {
			originalTitle = strings.TrimSpace(payload.OriginalName)
		}
		if releaseDate == "" {
			releaseDate = strings.TrimSpace(payload.FirstAirDate)
		}
		if runtime == 0 && len(payload.EpisodeRunTime) > 0 {
			runtime = payload.EpisodeRunTime[0]
		}
	}

	genres := make([]string, 0, len(payload.Genres))
	for _, g := range payload.Genres {
		if name := strings.TrimSpace(g.Name); name != "" {
			genres = append(genres, name)
		}
	}

	idStr := tmdbID
	if payload.ID > 0 {
		idStr = strconv.Itoa(payload.ID)
	}

	return MediaSummary{
		TMDBID:           idStr,
		MediaType:        mediaType,
		Title:            title,
		OriginalTitle:    originalTitle,
		Overview:         strings.TrimSpace(payload.Overview),
		PosterURL:        buildImageURL(posterBaseURL, payload.PosterPath),
		BackdropURL:      buildImageURL(backdropBaseURL, payload.BackdropPath),
		ReleaseDate:      releaseDate,
		Year:             extractYear(releaseDate),
		VoteAverage:      payload.VoteAverage,
		Genres:           genres,
		Runtime:          runtime,
		Tagline:          strings.TrimSpace(payload.Tagline),
		IMDBID:           strings.TrimSpace(payload.IMDBID),
		NumberOfSeasons:  payload.NumberOfSeasons,
		NumberOfEpisodes: payload.NumberOfEpisodes,
	}, nil
}

func (s *Service) fetchSearch(ctx context.Context, query, scope string) ([]SearchHit, error) {
	endpoint := fmt.Sprintf("%s/search/%s", s.baseURL, scope)
	params := url.Values{}
	params.Set("query", query)
	params.Set("language", s.language)
	params.Set("include_adult", "false")
	params.Set("page", "1")

	body, statusCode, err := s.doRequest(ctx, endpoint, params)
	if err != nil {
		return nil, err
	}
	if statusCode < http.StatusOK || statusCode >= http.StatusMultipleChoices {
		return nil, fmt.Errorf("tmdb search status %d", statusCode)
	}

	var payload struct {
		Results []struct {
			ID            int     `json:"id"`
			MediaType     string  `json:"media_type"`
			Title         string  `json:"title"`
			OriginalTitle string  `json:"original_title"`
			Name          string  `json:"name"`
			OriginalName  string  `json:"original_name"`
			Overview      string  `json:"overview"`
			PosterPath    string  `json:"poster_path"`
			BackdropPath  string  `json:"backdrop_path"`
			ReleaseDate   string  `json:"release_date"`
			FirstAirDate  string  `json:"first_air_date"`
			VoteAverage   float64 `json:"vote_average"`
		} `json:"results"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return nil, err
	}

	hits := make([]SearchHit, 0, maxSearchHitResults)
	for _, entry := range payload.Results {
		mediaType := entry.MediaType
		if scope == "movie" || scope == "tv" {
			mediaType = scope
		}
		if mediaType != "movie" && mediaType != "tv" {
			continue
		}
		if entry.ID <= 0 {
			continue
		}

		title := strings.TrimSpace(entry.Title)
		originalTitle := strings.TrimSpace(entry.OriginalTitle)
		releaseDate := strings.TrimSpace(entry.ReleaseDate)
		if mediaType == "tv" {
			if title == "" {
				title = strings.TrimSpace(entry.Name)
			}
			if originalTitle == "" {
				originalTitle = strings.TrimSpace(entry.OriginalName)
			}
			if releaseDate == "" {
				releaseDate = strings.TrimSpace(entry.FirstAirDate)
			}
		}
		if title == "" {
			title = originalTitle
		}

		hits = append(hits, SearchHit{
			TMDBID:        strconv.Itoa(entry.ID),
			MediaType:     mediaType,
			Title:         title,
			OriginalTitle: originalTitle,
			Overview:      strings.TrimSpace(entry.Overview),
			PosterURL:     buildImageURL(posterBaseURL, entry.PosterPath),
			BackdropURL:   buildImageURL(backdropBaseURL, entry.BackdropPath),
			Year:          extractYear(releaseDate),
			VoteAverage:   entry.VoteAverage,
		})
		if len(hits) >= maxSearchHitResults {
			break
		}
	}

	return hits, nil
}

func (s *Service) doRequest(ctx context.Context, endpoint string, params url.Values) ([]byte, int, error) {
	if s.readToken == "" && s.apiKey != "" {
		params.Set("api_key", s.apiKey)
	}
	fullURL := endpoint
	if encoded := params.Encode(); encoded != "" {
		fullURL += "?" + encoded
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, fullURL, nil)
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("Accept", "application/json")
	if s.readToken != "" {
		req.Header.Set("Authorization", "Bearer "+s.readToken)
	}

	resp, err := s.client.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return nil, resp.StatusCode, err
	}
	return body, resp.StatusCode, nil
}

func buildImageURL(prefix, path string) string {
	trimmed := strings.TrimSpace(path)
	if trimmed == "" {
		return ""
	}
	if strings.HasPrefix(trimmed, "http://") || strings.HasPrefix(trimmed, "https://") {
		return trimmed
	}
	if !strings.HasPrefix(trimmed, "/") {
		trimmed = "/" + trimmed
	}
	return prefix + trimmed
}

func extractYear(date string) string {
	if len(date) >= 4 {
		return date[:4]
	}
	return ""
}

func cloneMediaSummary(summary MediaSummary) MediaSummary {
	if len(summary.Genres) > 0 {
		genresCopy := make([]string, len(summary.Genres))
		copy(genresCopy, summary.Genres)
		summary.Genres = genresCopy
	}
	return summary
}
