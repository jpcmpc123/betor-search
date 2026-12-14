package application

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

type Episode struct {
	Season  int `json:"season,omitempty"`
	Episode int `json:"episode,omitempty"`
}

func (e *Episode) UnmarshalJSON(data []byte) error {
	type episodeAlias struct {
		Season  int `json:"season"`
		Episode int `json:"episode"`
	}

	var aux episodeAlias
	if err := json.Unmarshal(data, &aux); err != nil {
		return err
	}

	e.Season = aux.Season
	e.Episode = aux.Episode
	return nil
}

type Item struct {
	ID              string    `json:"id"`
	ProviderSlug    string    `json:"provider_slug"`
	ProviderURL     string    `json:"provider_url"`
	IMDBID          string    `json:"imdb_id,omitempty"`
	TMDBID          string    `json:"tmdb_id,omitempty"`
	ItemType        string    `json:"item_type"`
	MagnetURI       string    `json:"magnet_uri"`
	MagnetXT        string    `json:"magnet_xt"`
	MagnetDN        string    `json:"magnet_dn,omitempty"`
	TorrentName     string    `json:"torrent_name,omitempty"`
	NormalizedTitle string    `json:"normalized_title,omitempty"`
	TorrentNumPeers int       `json:"torrent_num_peers,omitempty"`
	TorrentNumSeeds int       `json:"torrent_num_seeds,omitempty"`
	TorrentFiles    []string  `json:"torrent_files,omitempty"`
	TorrentSize     int       `json:"torrent_size,omitempty"`
	Languages       []string  `json:"languages,omitempty"`
	Episodes        []Episode `json:"episodes,omitempty"`
	Seasons         []int     `json:"seasons,omitempty"`
	InsertedAt      time.Time `json:"inserted_at"`
	UpdatedAt       time.Time `json:"updated_at,omitempty"`
	DownloadURL     string    `json:"download_url,omitempty"`
}

func (i *Item) UnmarshalJSON(data []byte) error {
	type itemAlias struct {
		ID              string          `json:"id"`
		ProviderSlug    string          `json:"provider_slug"`
		ProviderURL     string          `json:"provider_url"`
		IMDBID          string          `json:"imdb_id"`
		TMDBID          string          `json:"tmdb_id"`
		ItemType        string          `json:"item_type"`
		MagnetURI       string          `json:"magnet_uri"`
		MagnetXT        string          `json:"magnet_xt"`
		MagnetDN        string          `json:"magnet_dn"`
		TorrentName     string          `json:"torrent_name"`
		NormalizedTitle string          `json:"normalized_title"`
		TorrentNumPeers int             `json:"torrent_num_peers"`
		TorrentNumSeeds int             `json:"torrent_num_seeds"`
		TorrentFiles    []string        `json:"torrent_files"`
		TorrentSize     int             `json:"torrent_size"`
		Languages       []string        `json:"languages"`
		Episodes        []Episode       `json:"episodes"`
		Seasons         []int           `json:"seasons"`
		InsertedAt      json.RawMessage `json:"inserted_at"`
		UpdatedAt       json.RawMessage `json:"updated_at"`
		DownloadURL     string          `json:"download_url"`
	}

	var aux itemAlias
	if err := json.Unmarshal(data, &aux); err != nil {
		return err
	}

	i.ID = aux.ID
	i.ProviderSlug = aux.ProviderSlug
	i.ProviderURL = aux.ProviderURL
	i.IMDBID = aux.IMDBID
	i.TMDBID = aux.TMDBID
	i.ItemType = aux.ItemType
	i.MagnetURI = aux.MagnetURI
	i.MagnetXT = aux.MagnetXT
	i.MagnetDN = aux.MagnetDN
	i.TorrentName = aux.TorrentName
	i.NormalizedTitle = aux.NormalizedTitle
	i.TorrentNumPeers = aux.TorrentNumPeers
	i.TorrentNumSeeds = aux.TorrentNumSeeds
	i.TorrentFiles = aux.TorrentFiles
	i.TorrentSize = aux.TorrentSize
	i.Languages = aux.Languages
	i.Episodes = aux.Episodes
	i.Seasons = aux.Seasons
	i.DownloadURL = aux.DownloadURL

	if len(aux.InsertedAt) > 0 && string(aux.InsertedAt) != "null" {
		parsed, err := parseFlexibleTimeString(strings.Trim(string(aux.InsertedAt), "\""))
		if err != nil {
			return err
		}
		i.InsertedAt = parsed
	}
	if len(aux.UpdatedAt) > 0 && string(aux.UpdatedAt) != "null" {
		parsed, err := parseFlexibleTimeString(strings.Trim(string(aux.UpdatedAt), "\""))
		if err != nil {
			return err
		}
		i.UpdatedAt = parsed
	}
	return nil
}

func parseFlexibleTimeString(value string) (time.Time, error) {
	layouts := []string{
		time.RFC3339Nano,
		time.RFC3339,
		"2006-01-02 15:04:05.999999",
		"2006-01-02 15:04:05",
		"2006-01-02T15:04:05.999999",
		"2006-01-02T15:04:05",
	}
	for _, layout := range layouts {
		if parsed, err := time.Parse(layout, value); err == nil {
			return parsed, nil
		}
	}
	return time.Time{}, fmt.Errorf("unsupported datetime format: %q", value)
}

type SearchFilter struct {
	Q        string
	IMDBID   string
	TMDBID   string
	ItemType string
	Season   []int
	Episode  []int
	Page     int
	Size     int
	Format   string
}

type CatalogMetadata struct {
	ItemsTotal  int       `json:"items_total"`
	GeneratedAt time.Time `json:"generated_at"`
}

type SearchResult struct {
	Items   []Item          `json:"items"`
	Total   int             `json:"total"`
	Page    int             `json:"page"`
	Size    int             `json:"size"`
	Catalog CatalogMetadata `json:"_catalog"`
}

type Service struct {
	mu                 sync.RWMutex
	items              []Item
	catalogItemsTotal  int
	catalogGeneratedAt time.Time
	status             string
	lastExecution      time.Time
	lastSuccess        *time.Time
	lastError          string
	downloadURL        string
	updateInterval     time.Duration
	startedAt          time.Time
}

func ParseUpdateIntervalFromEnv() time.Duration {
	value := strings.TrimSpace(os.Getenv("BETOR_SEARCH_UPDATE_INTERVAL_MINUTES"))
	if value == "" {
		return 30 * time.Minute
	}
	if parsed, err := time.ParseDuration(value + "m"); err == nil {
		return parsed
	}
	if minutes, err := strconv.Atoi(value); err == nil && minutes > 0 {
		return time.Duration(minutes) * time.Minute
	}
	return 30 * time.Minute
}

func NewService(downloadURL string, interval time.Duration) Service {
	if interval <= 0 {
		interval = ParseUpdateIntervalFromEnv()
	}
	if downloadURL == "" {
		downloadURL = resolveDownloadItemsURLFromEnv()
	}
	return Service{
		status:         "DOWN",
		downloadURL:    strings.TrimSpace(downloadURL),
		updateInterval: interval,
		startedAt:      time.Now().UTC(),
	}
}

func resolveDownloadItemsURLFromEnv() string {
	if override := strings.TrimSpace(os.Getenv("BETOR_SEARCH_DOWNLOAD_ITEMS_URL")); override != "" {
		return strings.TrimSpace(override)
	}
	return "https://v1.betor.top/download-items/"
}

func NewServiceWithItems(items []Item, downloadURL string, interval time.Duration) Service {
	service := NewService(downloadURL, interval)
	service.items = append([]Item(nil), items...)
	service.catalogItemsTotal = len(items)
	if len(items) > 0 {
		service.status = "UP"
		now := time.Now().UTC()
		service.catalogGeneratedAt = now
		service.lastSuccess = &now
		service.lastExecution = now
	}
	return service
}

func (s Service) Search(query string, filter SearchFilter) (SearchResult, error) {
	if filter.Page <= 0 {
		filter.Page = 1
	}
	if filter.Size <= 0 || filter.Size > 100 {
		filter.Size = 50
	}

	matches := make([]Item, 0)
	for _, item := range s.items {
		if !matchQuery(item, query, filter) {
			continue
		}
		matches = append(matches, item)
	}

	sort.Slice(matches, func(i, j int) bool {
		leftTimestamp := matches[i].InsertedAt
		rightTimestamp := matches[j].InsertedAt
		if leftTimestamp.IsZero() {
			leftTimestamp = matches[i].UpdatedAt
		}
		if rightTimestamp.IsZero() {
			rightTimestamp = matches[j].UpdatedAt
		}
		if leftTimestamp.Equal(rightTimestamp) {
			if matches[i].ID == matches[j].ID {
				return matches[i].TorrentName > matches[j].TorrentName
			}
			return matches[i].ID > matches[j].ID
		}
		return leftTimestamp.After(rightTimestamp)
	})

	start := (filter.Page - 1) * filter.Size
	if start >= len(matches) {
		result := SearchResult{Items: []Item{}, Total: len(matches), Page: filter.Page, Size: filter.Size, Catalog: s.CatalogMetadata()}
		debugLogf("search result page=%d size=%d total=%d catalog_items_total=%d catalog_generated_at=%s", filter.Page, filter.Size, len(matches), result.Catalog.ItemsTotal, result.Catalog.GeneratedAt.Format(time.RFC3339Nano))
		return result, nil
	}

	end := start + filter.Size
	if end > len(matches) {
		end = len(matches)
	}

	outItems := make([]Item, 0, end-start)
	for _, item := range matches[start:end] {
		rawName := strings.TrimSpace(item.TorrentName)
		if rawName == "" {
			rawName = strings.TrimSpace(item.MagnetDN)
		}
		if item.NormalizedTitle == "" && rawName != "" {
			item.NormalizedTitle = NormalizeReleaseTitle(rawName, item.ItemType, item.Languages, item.Seasons, item.Episodes)
		}
		if strings.EqualFold(strings.TrimSpace(filter.Format), "arr") && item.NormalizedTitle != "" {
			item.TorrentName = item.NormalizedTitle
		}
		outItems = append(outItems, item)
	}

	result := SearchResult{Items: outItems, Total: len(matches), Page: filter.Page, Size: filter.Size, Catalog: s.CatalogMetadata()}
	debugLogf("search result page=%d size=%d total=%d catalog_items_total=%d catalog_generated_at=%s", filter.Page, filter.Size, len(matches), result.Catalog.ItemsTotal, result.Catalog.GeneratedAt.Format(time.RFC3339Nano))
	return result, nil
}

func (s *Service) Sync() error {
	url := s.downloadURL
	if !strings.HasPrefix(url, "http://") && !strings.HasPrefix(url, "https://") {
		url = "http://localhost:8080" + url
	}

	now := time.Now().UTC()
	log.Printf("catalog sync start: url=%s started_at=%s", url, now.Format(time.RFC3339Nano))
	debugLogf("catalog sync begin: url=%s current_items=%d current_generated_at=%s", url, len(s.items), s.catalogGeneratedAt.UTC().Format(time.RFC3339Nano))
	s.mu.Lock()
	s.lastExecution = now
	s.status = "DEGRADED"
	s.lastError = ""
	if len(s.items) == 0 {
		s.status = "DOWN"
	}
	s.mu.Unlock()

	items, snapshot, err := s.fetchItemsFromURL(url)
	if err != nil {
		s.mu.Lock()
		if len(s.items) > 0 {
			s.status = "DEGRADED"
		} else {
			s.status = "DOWN"
		}
		s.lastError = err.Error()
		s.mu.Unlock()
		debugLogf("catalog sync failed: url=%s reason=%v current_snapshot_items_total=%d current_snapshot_generated_at=%s", url, err, s.catalogItemsTotal, s.catalogGeneratedAt.UTC().Format(time.RFC3339Nano))
		log.Printf("catalog sync failed: url=%s err=%v", url, err)
		return err
	}

	if len(items) == 0 {
		err := errors.New("empty catalog returned by BeTor")
		s.mu.Lock()
		if len(s.items) > 0 {
			s.status = "DEGRADED"
		} else {
			s.status = "DOWN"
		}
		s.lastError = err.Error()
		s.mu.Unlock()
		debugLogf("catalog sync rejected empty payload: url=%s current_snapshot_items_total=%d current_snapshot_generated_at=%s", url, s.catalogItemsTotal, s.catalogGeneratedAt.UTC().Format(time.RFC3339Nano))
		log.Printf("catalog sync failed: url=%s reason=%s", url, err.Error())
		return err
	}

	if !isCatalogPayloadFreshEnough(items, s.items) {
		err := errors.New("catalog payload is stale or older than current in-memory snapshot")
		s.mu.Lock()
		if len(s.items) > 0 {
			s.status = "DEGRADED"
		} else {
			s.status = "DOWN"
		}
		s.lastError = err.Error()
		s.mu.Unlock()
		debugLogf("catalog sync rejected stale payload: url=%s incoming_items=%d incoming_latest=%s current_items=%d current_latest=%s reason=%s", url, len(items), latestItemTimestamp(items).UTC().Format(time.RFC3339Nano), len(s.items), latestItemTimestamp(s.items).UTC().Format(time.RFC3339Nano), err.Error())
		log.Printf("catalog sync rejected stale payload: url=%s items=%d current_items=%d reason=%s", url, len(items), len(s.items), err.Error())
		return err
	}

	s.mu.Lock()
	s.items = items
	s.catalogItemsTotal = snapshot.ItemsTotal
	if !snapshot.GeneratedAt.IsZero() {
		s.catalogGeneratedAt = snapshot.GeneratedAt
	} else {
		s.catalogGeneratedAt = now
	}
	s.status = "UP"
	s.lastError = ""
	nowSuccess := time.Now().UTC()
	s.lastSuccess = &nowSuccess
	s.mu.Unlock()
	debugLogf("catalog sync accepted: url=%s items=%d items_total=%d generated_at=%s", url, len(items), s.catalogItemsTotal, s.catalogGeneratedAt.UTC().Format(time.RFC3339Nano))
	log.Printf("catalog sync successful: url=%s items=%d updated_at=%s", url, len(items), nowSuccess.Format(time.RFC3339Nano))
	return nil
}

func isCatalogPayloadFreshEnough(newItems []Item, currentItems []Item) bool {
	if len(currentItems) == 0 {
		return true
	}
	if len(newItems) == 0 {
		return false
	}

	latestCurrent := latestItemTimestamp(currentItems)
	latestIncoming := latestItemTimestamp(newItems)
	if latestIncoming.IsZero() {
		return true
	}
	if latestCurrent.IsZero() {
		return true
	}
	return !latestIncoming.Before(latestCurrent)
}

func latestItemTimestamp(items []Item) time.Time {
	var latest time.Time
	for _, item := range items {
		timestamp := item.UpdatedAt
		if timestamp.IsZero() {
			timestamp = item.InsertedAt
		}
		if timestamp.After(latest) {
			latest = timestamp
		}
	}
	return latest
}

func (s Service) Status() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if s.status == "" {
		return "DOWN"
	}
	return s.status
}

func (s Service) LastExecution() time.Time {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.lastExecution
}

func (s Service) LastSuccess() *time.Time {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if s.lastSuccess == nil {
		return nil
	}
	v := *s.lastSuccess
	return &v
}

func (s Service) LastError() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.lastError
}

func (s Service) StartedAt() time.Time {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.startedAt
}

func (s Service) Items() []Item {
	s.mu.RLock()
	defer s.mu.RUnlock()
	items := make([]Item, len(s.items))
	copy(items, s.items)
	return items
}

func (s Service) ItemsTotal() int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if s.catalogItemsTotal > 0 {
		return s.catalogItemsTotal
	}
	return len(s.items)
}

func (s Service) GeneratedAt() time.Time {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.catalogGeneratedAt.UTC()
}

func (s Service) CatalogMetadata() CatalogMetadata {
	s.mu.RLock()
	defer s.mu.RUnlock()
	itemsTotal := s.catalogItemsTotal
	if itemsTotal == 0 {
		itemsTotal = len(s.items)
	}
	generatedAt := s.catalogGeneratedAt
	if generatedAt.IsZero() {
		generatedAt = time.Now().UTC()
	}
	return CatalogMetadata{
		ItemsTotal:  itemsTotal,
		GeneratedAt: generatedAt,
	}
}

func (s Service) HasHealthyData() bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return len(s.items) > 0
}

func (s *Service) StartBackgroundSync(ctx context.Context) {
	if ctx == nil {
		ctx = context.Background()
	}
	log.Printf("background sync loop started: interval=%s", s.updateInterval)

	ticker := time.NewTicker(s.updateInterval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			log.Printf("background sync loop stopped: reason=%v", ctx.Err())
			return
		case <-ticker.C:
			log.Printf("scheduled sync tick: at=%s interval=%s", time.Now().UTC().Format(time.RFC3339Nano), s.updateInterval)
			if err := s.Sync(); err != nil {
				log.Printf("scheduled catalog sync failed: %v", err)
			}
		}
	}
}

func matchQuery(item Item, query string, filter SearchFilter) bool {
	query = strings.TrimSpace(strings.ToLower(query))
	if query != "" {
		searchText := strings.ToLower(item.TorrentName + " " + item.MagnetDN + " " + item.ProviderSlug)
		if !strings.Contains(searchText, query) {
			return false
		}
	}
	if filter.IMDBID != "" && strings.TrimSpace(item.IMDBID) != strings.TrimSpace(filter.IMDBID) {
		return false
	}
	if filter.TMDBID != "" && strings.TrimSpace(item.TMDBID) != strings.TrimSpace(filter.TMDBID) {
		return false
	}
	if filter.ItemType != "" && !strings.EqualFold(item.ItemType, filter.ItemType) {
		return false
	}
	if len(filter.Season) > 0 && !containsInt(item.Seasons, filter.Season) {
		return false
	}
	if len(filter.Episode) > 0 {
		matched := false
		for _, episode := range item.Episodes {
			for _, target := range filter.Episode {
				if episode.Episode == target {
					matched = true
					break
				}
			}
			if matched {
				break
			}
		}
		if !matched {
			return false
		}
	}
	return true
}

func parseIntList(values string) []int {
	if strings.TrimSpace(values) == "" {
		return nil
	}
	parsed := make([]int, 0, 4)
	for _, part := range strings.Split(values, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		value, err := strconv.Atoi(part)
		if err != nil {
			continue
		}
		parsed = append(parsed, value)
	}
	return parsed
}

func containsInt(values []int, targets []int) bool {
	for _, target := range targets {
		for _, value := range values {
			if value == target {
				return true
			}
		}
	}
	return false
}

func decodeItems(body []byte) ([]Item, error) {
	trimmed := strings.TrimSpace(string(body))
	if trimmed == "" {
		return nil, errors.New("empty payload")
	}

	if strings.HasPrefix(trimmed, "[") {
		items, err := normalizeItems(json.RawMessage(body))
		if err == nil && len(items) > 0 {
			return items, nil
		}
	}

	var payload map[string]any
	if err := json.Unmarshal(body, &payload); err != nil {
		return nil, err
	}

	for _, key := range []string{"items", "data", "results", "records"} {
		if raw, ok := payload[key]; ok {
			items, err := normalizeItems(raw)
			if err == nil && len(items) > 0 {
				return items, nil
			}
		}
	}

	if raw, ok := payload["item"]; ok {
		items, err := normalizeItems(raw)
		if err == nil && len(items) > 0 {
			return items, nil
		}
	}

	if looksLikeSingleItem(payload) {
		items, err := normalizeItems(payload)
		if err == nil && len(items) > 0 {
			return items, nil
		}
	}

	if len(payload) == 0 {
		return nil, errors.New("empty payload")
	}

	return nil, errors.New("no item list found in response")
}

func looksLikeSingleItem(payload map[string]any) bool {
	for _, key := range []string{"id", "provider_slug", "provider_url", "item_type", "magnet_uri", "torrent_name"} {
		if _, ok := payload[key]; ok {
			return true
		}
	}
	return false
}

func normalizeItems(raw any) ([]Item, error) {
	bytesValue, err := json.Marshal(raw)
	if err != nil {
		return nil, err
	}

	var item Item
	if err := json.Unmarshal(bytesValue, &item); err == nil && item.ProviderSlug != "" {
		return []Item{item}, nil
	}

	var list []Item
	if err := json.Unmarshal(bytesValue, &list); err == nil {
		return list, nil
	}

	var mapped []map[string]any
	if err := json.Unmarshal(bytesValue, &mapped); err == nil {
		items := make([]Item, 0, len(mapped))
		for _, entry := range mapped {
			itemBytes, err := json.Marshal(entry)
			if err != nil {
				return nil, err
			}
			var decoded Item
			if err := json.Unmarshal(itemBytes, &decoded); err != nil {
				return nil, err
			}
			if decoded.ProviderSlug != "" || decoded.TorrentName != "" || decoded.MagnetURI != "" {
				items = append(items, decoded)
			}
		}
		return items, nil
	}

	return nil, errors.New("cannot decode payload into item list")
}

func (s *Service) fetchItemsFromURL(requestURL string) ([]Item, CatalogMetadata, error) {
	client := &http.Client{Timeout: 30 * time.Second}
	req, err := http.NewRequest(http.MethodGet, requestURL, nil)
	if err != nil {
		return nil, CatalogMetadata{}, err
	}

	resp, err := client.Do(req)
	if err != nil {
		return nil, CatalogMetadata{}, err
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, CatalogMetadata{}, err
	}

	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		return nil, CatalogMetadata{}, fmt.Errorf("metadata request to %s failed with status %d: %s", requestURL, resp.StatusCode, summarizeResponseBody(body))
	}

	metadata, err := decodeCatalogMetadata(body)
	if err != nil {
		metadata = CatalogMetadata{}
	}

	items, err := decodeItems(body)
	if err == nil && len(items) > 0 {
		if metadata.ItemsTotal == 0 {
			metadata.ItemsTotal = len(items)
		}
		if metadata.GeneratedAt.IsZero() {
			metadata.GeneratedAt = time.Now().UTC()
		}
		return items, metadata, nil
	}

	var metadataEnvelope struct {
		DownloadURL string `json:"download_url"`
	}
	if err := json.Unmarshal(body, &metadataEnvelope); err == nil && metadataEnvelope.DownloadURL != "" {
		downloadReq, buildErr := http.NewRequest(http.MethodGet, metadataEnvelope.DownloadURL, nil)
		if buildErr != nil {
			return nil, CatalogMetadata{}, buildErr
		}
		downloadResp, downloadErr := client.Do(downloadReq)
		if downloadErr != nil {
			return nil, CatalogMetadata{}, downloadErr
		}
		defer downloadResp.Body.Close()
		downloadBody, readErr := io.ReadAll(downloadResp.Body)
		if readErr != nil {
			return nil, CatalogMetadata{}, readErr
		}
		if downloadResp.StatusCode < http.StatusOK || downloadResp.StatusCode >= http.StatusMultipleChoices {
			return nil, CatalogMetadata{}, fmt.Errorf("download_url %s failed with status %d: %s", metadataEnvelope.DownloadURL, downloadResp.StatusCode, summarizeResponseBody(downloadBody))
		}
		items, err = decodeItems(downloadBody)
		if err == nil && len(items) > 0 {
			if metadata.ItemsTotal == 0 {
				metadata.ItemsTotal = len(items)
			}
			if metadata.GeneratedAt.IsZero() {
				metadata.GeneratedAt = time.Now().UTC()
			}
			return items, metadata, nil
		}
		return nil, CatalogMetadata{}, fmt.Errorf("download_url %s responded with status %d but no usable item list was found: %s", metadataEnvelope.DownloadURL, downloadResp.StatusCode, summarizeResponseBody(downloadBody))
	}

	return nil, CatalogMetadata{}, fmt.Errorf("metadata request to %s succeeded but did not contain an item list or download_url: %s", requestURL, summarizeResponseBody(body))
}

func decodeCatalogMetadata(body []byte) (CatalogMetadata, error) {
	trimmed := strings.TrimSpace(string(body))
	if trimmed == "" {
		return CatalogMetadata{}, errors.New("empty payload")
	}

	var metadata struct {
		ItemsTotal  int             `json:"items_total"`
		GeneratedAt json.RawMessage `json:"generated_at"`
	}
	if err := json.Unmarshal(body, &metadata); err != nil {
		return CatalogMetadata{}, err
	}

	result := CatalogMetadata{ItemsTotal: metadata.ItemsTotal}
	if len(metadata.GeneratedAt) > 0 && string(metadata.GeneratedAt) != "null" {
		parsed, err := parseFlexibleTimeString(strings.Trim(string(metadata.GeneratedAt), "\""))
		if err != nil {
			return CatalogMetadata{}, err
		}
		result.GeneratedAt = parsed
	}
	if result.ItemsTotal == 0 && result.GeneratedAt.IsZero() {
		return CatalogMetadata{}, errors.New("no catalog metadata found")
	}
	return result, nil
}

func summarizeResponseBody(body []byte) string {
	trimmed := strings.TrimSpace(string(body))
	if trimmed == "" {
		return "empty body"
	}
	if len(trimmed) > 220 {
		trimmed = trimmed[:220] + "..."
	}
	return trimmed
}

func debugLogf(format string, args ...any) {
	if !strings.EqualFold(strings.TrimSpace(os.Getenv("BETOR_SEARCH_DEBUG")), "true") &&
		!strings.EqualFold(strings.TrimSpace(os.Getenv("BETOR_SEARCH_DEBUG")), "1") &&
		!strings.EqualFold(strings.TrimSpace(os.Getenv("BETOR_SEARCH_DEBUG")), "debug") {
		return
	}
	log.Printf("[DEBUG] "+format, args...)
}

func (s Service) ParseHTTPQuery(query string) SearchFilter {
	values := map[string]string{}
	for _, part := range strings.Split(query, "&") {
		if part == "" {
			continue
		}
		kv := strings.SplitN(part, "=", 2)
		if len(kv) != 2 {
			continue
		}
		values[kv[0]] = kv[1]
	}
	filter := SearchFilter{Page: 1, Size: 50}
	if values["page"] != "" {
		if parsed, err := strconv.Atoi(values["page"]); err == nil && parsed > 0 {
			filter.Page = parsed
		}
	}
	if values["size"] != "" {
		if parsed, err := strconv.Atoi(values["size"]); err == nil && parsed > 0 {
			filter.Size = parsed
		}
	}
	if values["item_type"] != "" {
		filter.ItemType = values["item_type"]
	}
	if values["imdb_id"] != "" {
		filter.IMDBID = values["imdb_id"]
	}
	if values["tmdb_id"] != "" {
		filter.TMDBID = values["tmdb_id"]
	}
	if values["season"] != "" {
		filter.Season = parseIntList(values["season"])
	}
	if values["episode"] != "" {
		filter.Episode = parseIntList(values["episode"])
	}
	if values["q"] != "" {
		filter.Q = values["q"]
	}
	if values["format"] != "" {
		filter.Format = values["format"]
	}
	return filter
}
