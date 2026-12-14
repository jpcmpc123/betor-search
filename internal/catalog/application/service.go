package application

import (
	"context"
	"errors"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	providersApplication "betor-search/internal/providers/application"
	searchApplication "betor-search/internal/search/application"
	tmdbApplication "betor-search/internal/tmdb/application"
	torrentindexerApplication "betor-search/internal/torrentindexer/application"
)

var (
	ErrNotFound = errors.New("catalog title not found")
	ErrInvalid  = errors.New("invalid catalog request")
)

type CatalogSource interface {
	Items() []searchApplication.Item
	Status() string
	CatalogMetadata() searchApplication.CatalogMetadata
}

type TMDBClient interface {
	Enabled() bool
	GetDetails(ctx context.Context, mediaType, tmdbID string) (tmdbApplication.MediaSummary, error)
	GetBatchDetails(ctx context.Context, refs []tmdbApplication.MediaRef) map[string]tmdbApplication.MediaSummary
	SearchMulti(ctx context.Context, query, itemType string) ([]tmdbApplication.SearchHit, error)
}

type TorrentIndexerClient interface {
	Enabled() bool
	Search(ctx context.Context, query string, limit int) ([]searchApplication.Item, error)
	SearchForTitle(ctx context.Context, mediaType, imdbID, title, originalTitle, year string, limit int) ([]searchApplication.Item, error)
}

type ExtraProvidersClient interface {
	Enabled() bool
	Status() providersApplication.ProviderStatus
	Search(ctx context.Context, query, mediaType string, limit int) ([]searchApplication.Item, error)
	SearchForTitle(ctx context.Context, mediaType, imdbID, title, originalTitle, year string, limit int) ([]searchApplication.Item, error)
}

type ProviderStat struct {
	Slug  string `json:"slug"`
	Label string `json:"label"`
	Count int    `json:"count"`
}

type CatalogStats struct {
	TotalTorrents         int                                  `json:"total_torrents"`
	TotalMovies           int                                  `json:"total_movies"`
	TotalSeries           int                                  `json:"total_series"`
	UniqueTitles          int                                  `json:"unique_titles"`
	TMDBEnabled           bool                                 `json:"tmdb_enabled"`
	TorrentIndexerEnabled bool                                 `json:"torrent_indexer_enabled,omitempty"`
	ExtraProviders        *providersApplication.ProviderStatus `json:"extra_providers,omitempty"`
	CatalogGeneratedAt    time.Time                            `json:"catalog_generated_at"`
	CatalogStatus         string                               `json:"catalog_status"`
}

type CatalogTitle struct {
	TMDBID            string    `json:"tmdb_id"`
	IMDBID            string    `json:"imdb_id,omitempty"`
	ItemType          string    `json:"item_type"`
	Title             string    `json:"title"`
	OriginalTitle     string    `json:"original_title,omitempty"`
	Overview          string    `json:"overview,omitempty"`
	PosterURL         string    `json:"poster_url,omitempty"`
	BackdropURL       string    `json:"backdrop_url,omitempty"`
	ReleaseDate       string    `json:"release_date,omitempty"`
	Year              string    `json:"year,omitempty"`
	VoteAverage       float64   `json:"vote_average,omitempty"`
	Genres            []string  `json:"genres,omitempty"`
	Runtime           int       `json:"runtime,omitempty"`
	Tagline           string    `json:"tagline,omitempty"`
	NumberOfSeasons   int       `json:"number_of_seasons,omitempty"`
	NumberOfEpisodes  int       `json:"number_of_episodes,omitempty"`
	TorrentCount      int       `json:"torrent_count"`
	LatestInsertedAt  time.Time `json:"latest_inserted_at"`
	LatestReleaseName string    `json:"latest_release_name,omitempty"`
	Providers         []string  `json:"providers,omitempty"`
	Languages         []string  `json:"languages,omitempty"`
	Seasons           []int     `json:"seasons,omitempty"`
}

type EnrichedTorrent struct {
	ID              string                      `json:"id"`
	ItemType        string                      `json:"item_type"`
	TMDBID          string                      `json:"tmdb_id,omitempty"`
	IMDBID          string                      `json:"imdb_id,omitempty"`
	Title           string                      `json:"title"`
	PosterURL       string                      `json:"poster_url,omitempty"`
	Year            string                      `json:"year,omitempty"`
	ReleaseName     string                      `json:"release_name"`
	NormalizedTitle string                      `json:"normalized_title,omitempty"`
	ProviderSlug    string                      `json:"provider_slug"`
	ProviderLabel   string                      `json:"provider_label"`
	ProviderURL     string                      `json:"provider_url,omitempty"`
	MagnetURI       string                      `json:"magnet_uri"`
	MagnetXT        string                      `json:"magnet_xt,omitempty"`
	Languages       []string                    `json:"languages,omitempty"`
	Seasons         []int                       `json:"seasons,omitempty"`
	Episodes        []searchApplication.Episode `json:"episodes,omitempty"`
	SizeBytes       int64                       `json:"size_bytes,omitempty"`
	QualityTags     []string                    `json:"quality_tags,omitempty"`
	NumSeeds        int                         `json:"num_seeds,omitempty"`
	NumPeers        int                         `json:"num_peers,omitempty"`
	Source          string                      `json:"source,omitempty"`
	InsertedAt      time.Time                   `json:"inserted_at"`
	UpdatedAt       time.Time                   `json:"updated_at,omitempty"`
}

type HomeResponse struct {
	Featured      *CatalogTitle     `json:"featured,omitempty"`
	RecentMovies  []CatalogTitle    `json:"recent_movies"`
	RecentSeries  []CatalogTitle    `json:"recent_series"`
	RecentTorrent []EnrichedTorrent `json:"recent_torrents"`
	Providers     []ProviderStat    `json:"providers"`
	Stats         CatalogStats      `json:"stats"`
}

type TitleListResponse struct {
	Items []CatalogTitle `json:"items"`
	Total int            `json:"total"`
	Page  int            `json:"page"`
	Size  int            `json:"size"`
}

type TorrentBrowseFilter struct {
	Q        string
	ItemType string
	Provider string
	Language string
	Season   int
	TMDBID   string
	IMDBID   string
	Page     int
	Size     int
}

type TorrentListResponse struct {
	Items []EnrichedTorrent `json:"items"`
	Total int               `json:"total"`
	Page  int               `json:"page"`
	Size  int               `json:"size"`
}

type UnifiedSearchResponse struct {
	Query         string                      `json:"query"`
	Titles        []CatalogTitle              `json:"titles"`
	Torrents      []EnrichedTorrent           `json:"torrents"`
	TotalTitles   int                         `json:"total_titles"`
	TotalTorrents int                         `json:"total_torrents"`
	Page          int                         `json:"page"`
	Size          int                         `json:"size"`
	TMDBOnly      []tmdbApplication.SearchHit `json:"tmdb_only"`
	TMDBEnabled   bool                        `json:"tmdb_enabled"`
}

type TitleDetailResponse struct {
	Title              CatalogTitle      `json:"title"`
	AvailableSeasons   []int             `json:"available_seasons"`
	AvailableLanguages []string          `json:"available_languages"`
	AvailableProviders []string          `json:"available_providers"`
	Torrents           []EnrichedTorrent `json:"torrents"`
	TMDBEnabled        bool              `json:"tmdb_enabled"`
}

type indexedItem struct {
	item             searchApplication.Item
	mediaType        string
	tmdbID           string
	tmdbKey          string
	displayName      string
	fallbackTitle    string
	normalizedSearch string
	providerLabel    string
	infoHash         string
	source           string
	sizeBytes        int64
	qualityTags      []string
	seasons          []int
	insertedAt       time.Time
}

type titleGroup struct {
	tmdbKey           string
	tmdbID            string
	imdbID            string
	itemType          string
	fallbackTitle     string
	torrentIndices    []int
	latestInsertedAt  time.Time
	latestReleaseName string
	providers         []string
	providerSlugs     map[string]struct{}
	languages         []string
	langSet           map[string]struct{}
	seasons           []int
	seasonSet         map[int]struct{}
}

type catalogIndex struct {
	itemsTotal   int
	generatedAt  time.Time
	sortedItems  []indexedItem
	byTMDBKey    map[string][]int
	byIMDB       map[string][]int
	groupByKey   map[string]titleGroup
	uniqueMovies []titleGroup
	uniqueSeries []titleGroup
	uniqueAll    []titleGroup
	providers    []ProviderStat
	totalMovies  int
	totalSeries  int
}

type Service struct {
	source         CatalogSource
	tmdb           TMDBClient
	indexer        TorrentIndexerClient
	extraProviders ExtraProvidersClient

	mu    sync.RWMutex
	index *catalogIndex
}

func NewService(source CatalogSource, tmdb TMDBClient) *Service {
	return &Service{
		source: source,
		tmdb:   tmdb,
	}
}

func (s *Service) SetTorrentIndexer(indexer TorrentIndexerClient) {
	s.indexer = indexer
}

func (s *Service) SetExtraProviders(client ExtraProvidersClient) {
	s.extraProviders = client
}

func (s *Service) tmdbEnabled() bool {
	return s.tmdb != nil && s.tmdb.Enabled()
}

func (s *Service) torrentIndexerEnabled() bool {
	return s.indexer != nil && s.indexer.Enabled()
}

func (s *Service) extraProvidersEnabled() bool {
	return s.extraProviders != nil && s.extraProviders.Enabled()
}

func (s *Service) getIndex() *catalogIndex {
	if s.source == nil {
		return &catalogIndex{
			byTMDBKey:  make(map[string][]int),
			byIMDB:     make(map[string][]int),
			groupByKey: make(map[string]titleGroup),
		}
	}
	meta := s.source.CatalogMetadata()

	s.mu.RLock()
	current := s.index
	if current != nil && current.itemsTotal == meta.ItemsTotal && (meta.ItemsTotal == 0 || current.generatedAt.Equal(meta.GeneratedAt)) {
		s.mu.RUnlock()
		return current
	}
	s.mu.RUnlock()

	s.mu.Lock()
	defer s.mu.Unlock()
	if s.index != nil && s.index.itemsTotal == meta.ItemsTotal && (meta.ItemsTotal == 0 || s.index.generatedAt.Equal(meta.GeneratedAt)) {
		return s.index
	}

	rawItems := s.source.Items()
	rebuilt := buildCatalogIndex(rawItems, meta)
	s.index = rebuilt
	return rebuilt
}

func buildIndexedItem(item searchApplication.Item) indexedItem {
	mediaType, ok := tmdbApplication.NormalizeMediaType(item.ItemType)
	if !ok {
		mediaType = strings.ToLower(strings.TrimSpace(item.ItemType))
	}

	displayName := strings.TrimSpace(item.TorrentName)
	if displayName == "" {
		displayName = strings.TrimSpace(item.MagnetDN)
	}
	if displayName == "" {
		displayName = extractDNFromMagnet(item.MagnetURI)
	}

	providerSlug := strings.TrimSpace(item.ProviderSlug)
	providerLabel := humanizeProvider(providerSlug)
	fallbackTitle := cleanFallbackTitle(displayName)
	if fallbackTitle == "" {
		fallbackTitle = displayName
	}

	tmdbID := strings.TrimSpace(item.TMDBID)
	tmdbKey := ""
	if tmdbID != "" && (mediaType == "movie" || mediaType == "tv") {
		tmdbKey = mediaType + ":" + tmdbID
	}

	seasons := collectItemSeasons(item, mediaType, displayName)
	ts := item.InsertedAt
	if ts.IsZero() {
		ts = item.UpdatedAt
	}

	urlPathHint := ""
	if strings.HasPrefix(item.ID, "ti:") && item.ProviderURL != "" {
		if parsed, err := url.Parse(item.ProviderURL); err == nil {
			urlPathHint = parsed.Path
		}
	}

	searchSource := strings.Join([]string{
		displayName,
		fallbackTitle,
		urlPathHint,
		providerSlug,
		providerLabel,
		strings.TrimSpace(item.IMDBID),
		tmdbID,
	}, " ")

	source := "betor"
	switch {
	case strings.HasPrefix(item.ID, "ti:"):
		source = "torrent-indexer"
	case strings.HasPrefix(item.ID, "nyaa:"):
		source = "nyaa"
	case strings.HasPrefix(item.ID, "eztv:"):
		source = "eztv"
	case strings.HasPrefix(item.ID, "yts:"):
		source = "yts"
	case strings.HasPrefix(item.ID, "apibay:"):
		source = "apibay"
	case strings.HasPrefix(item.ID, "df:"):
		source = "dfindexer"
	}

	return indexedItem{
		item:             item,
		mediaType:        mediaType,
		tmdbID:           tmdbID,
		tmdbKey:          tmdbKey,
		displayName:      displayName,
		fallbackTitle:    fallbackTitle,
		normalizedSearch: normalizeSearchText(searchSource),
		providerLabel:    providerLabel,
		infoHash:         torrentindexerApplication.ExtractInfoHash(item.MagnetURI, item.MagnetXT),
		source:           source,
		sizeBytes:        resolveSizeBytes(item),
		qualityTags:      extractQualityTags(displayName),
		seasons:          seasons,
		insertedAt:       ts,
	}
}

func buildCatalogIndex(rawItems []searchApplication.Item, meta searchApplication.CatalogMetadata) *catalogIndex {
	indexed := make([]indexedItem, 0, len(rawItems))
	totalMovies := 0
	totalSeries := 0
	providerCounts := make(map[string]int)

	for _, item := range rawItems {
		entry := buildIndexedItem(item)
		if entry.mediaType == "movie" {
			totalMovies++
		} else if entry.mediaType == "tv" {
			totalSeries++
		}
		if slug := strings.TrimSpace(item.ProviderSlug); slug != "" {
			providerCounts[slug]++
		}
		indexed = append(indexed, entry)
	}

	sort.Slice(indexed, func(i, j int) bool {
		left := indexed[i].insertedAt
		right := indexed[j].insertedAt
		if left.Equal(right) {
			if indexed[i].item.ID == indexed[j].item.ID {
				return indexed[i].displayName > indexed[j].displayName
			}
			return indexed[i].item.ID > indexed[j].item.ID
		}
		return left.After(right)
	})

	byTMDBKey := make(map[string][]int)
	byIMDB := make(map[string][]int)
	groupMap := make(map[string]*titleGroup)
	groupOrder := make([]string, 0)

	for idx, entry := range indexed {
		if imdb := strings.ToLower(strings.TrimSpace(entry.item.IMDBID)); imdb != "" {
			byIMDB[imdb] = append(byIMDB[imdb], idx)
		}
		if entry.tmdbKey == "" {
			continue
		}
		byTMDBKey[entry.tmdbKey] = append(byTMDBKey[entry.tmdbKey], idx)

		grp, exists := groupMap[entry.tmdbKey]
		if !exists {
			grp = &titleGroup{
				tmdbKey:           entry.tmdbKey,
				tmdbID:            entry.tmdbID,
				imdbID:            strings.TrimSpace(entry.item.IMDBID),
				itemType:          entry.mediaType,
				fallbackTitle:     entry.fallbackTitle,
				latestInsertedAt:  entry.insertedAt,
				latestReleaseName: entry.displayName,
				providerSlugs:     make(map[string]struct{}),
				langSet:           make(map[string]struct{}),
				seasonSet:         make(map[int]struct{}),
			}
			groupMap[entry.tmdbKey] = grp
			groupOrder = append(groupOrder, entry.tmdbKey)
		}
		grp.torrentIndices = append(grp.torrentIndices, idx)
		if grp.imdbID == "" && strings.TrimSpace(entry.item.IMDBID) != "" {
			grp.imdbID = strings.TrimSpace(entry.item.IMDBID)
		}
		if entry.providerLabel != "" {
			if _, ok := grp.providerSlugs[entry.item.ProviderSlug]; !ok {
				grp.providerSlugs[entry.item.ProviderSlug] = struct{}{}
				grp.providers = append(grp.providers, entry.item.ProviderSlug)
			}
		}
		for _, lang := range entry.item.Languages {
			cleanLang := strings.TrimSpace(lang)
			if cleanLang == "" {
				continue
			}
			if _, ok := grp.langSet[cleanLang]; !ok {
				grp.langSet[cleanLang] = struct{}{}
				grp.languages = append(grp.languages, cleanLang)
			}
		}
		for _, season := range entry.seasons {
			if _, ok := grp.seasonSet[season]; !ok {
				grp.seasonSet[season] = struct{}{}
				grp.seasons = append(grp.seasons, season)
			}
		}
	}

	uniqueAll := make([]titleGroup, 0, len(groupOrder))
	uniqueMovies := make([]titleGroup, 0, len(groupOrder)/2)
	uniqueSeries := make([]titleGroup, 0, len(groupOrder)/2)
	finalGroups := make(map[string]titleGroup, len(groupOrder))

	for _, key := range groupOrder {
		grp := groupMap[key]
		sort.Ints(grp.seasons)
		sort.Strings(grp.languages)
		finalGroups[key] = *grp
		uniqueAll = append(uniqueAll, *grp)
		if grp.itemType == "movie" {
			uniqueMovies = append(uniqueMovies, *grp)
		} else if grp.itemType == "tv" {
			uniqueSeries = append(uniqueSeries, *grp)
		}
	}

	providers := make([]ProviderStat, 0, len(providerCounts))
	for slug, count := range providerCounts {
		providers = append(providers, ProviderStat{
			Slug:  slug,
			Label: humanizeProvider(slug),
			Count: count,
		})
	}
	sort.Slice(providers, func(i, j int) bool {
		if providers[i].Count == providers[j].Count {
			return providers[i].Label < providers[j].Label
		}
		return providers[i].Count > providers[j].Count
	})

	return &catalogIndex{
		itemsTotal:   meta.ItemsTotal,
		generatedAt:  meta.GeneratedAt,
		sortedItems:  indexed,
		byTMDBKey:    byTMDBKey,
		byIMDB:       byIMDB,
		groupByKey:   finalGroups,
		uniqueMovies: uniqueMovies,
		uniqueSeries: uniqueSeries,
		uniqueAll:    uniqueAll,
		providers:    providers,
		totalMovies:  totalMovies,
		totalSeries:  totalSeries,
	}
}

func mergeLiveEntries(base []indexedItem, liveItems []searchApplication.Item, filter func(indexedItem) bool, idx *catalogIndex) []indexedItem {
	if len(liveItems) == 0 {
		return base
	}

	merged := make([]indexedItem, len(base))
	copy(merged, base)

	keyToIdx := make(map[string]int, len(merged))
	for i, entry := range merged {
		key := ""
		if entry.infoHash != "" {
			key = "btih:" + entry.infoHash
		} else if entry.item.MagnetURI != "" {
			key = "magnet:" + entry.item.MagnetURI
		}
		if key != "" {
			if _, exists := keyToIdx[key]; !exists {
				keyToIdx[key] = i
			}
		}
	}

	extra := make([]indexedItem, 0, len(liveItems))
	for _, raw := range liveItems {
		if raw.TMDBID == "" && idx != nil && len(idx.byIMDB) > 0 {
			if imdb := strings.ToLower(strings.TrimSpace(raw.IMDBID)); imdb != "" {
				if hits := idx.byIMDB[imdb]; len(hits) > 0 {
					linked := idx.sortedItems[hits[0]]
					if linked.tmdbID != "" {
						raw.TMDBID = linked.tmdbID
						if linked.mediaType != "" {
							raw.ItemType = linked.mediaType
						}
					}
				}
			}
		}

		entry := buildIndexedItem(raw)
		if entry.source == "betor" {
			entry.source = "torrent-indexer"
		}

		key := ""
		if entry.infoHash != "" {
			key = "btih:" + entry.infoHash
		} else if entry.item.MagnetURI != "" {
			key = "magnet:" + entry.item.MagnetURI
		}

		if key != "" {
			if existingIdx, exists := keyToIdx[key]; exists {
				existing := &merged[existingIdx]
				if existing.sizeBytes <= 0 && entry.sizeBytes > 0 {
					existing.sizeBytes = entry.sizeBytes
				}
				if existing.item.TorrentNumSeeds <= 0 && entry.item.TorrentNumSeeds > 0 {
					existing.item.TorrentNumSeeds = entry.item.TorrentNumSeeds
				}
				if existing.item.TorrentNumPeers <= 0 && entry.item.TorrentNumPeers > 0 {
					existing.item.TorrentNumPeers = entry.item.TorrentNumPeers
				}
				if existing.item.IMDBID == "" && entry.item.IMDBID != "" {
					existing.item.IMDBID = entry.item.IMDBID
				}
				continue
			}
		}

		if filter != nil && !filter(entry) {
			continue
		}

		if key != "" {
			keyToIdx[key] = len(merged) + len(extra)
		}
		extra = append(extra, entry)
	}

	if len(extra) == 0 {
		return merged
	}

	combined := make([]indexedItem, 0, len(merged)+len(extra))
	combined = append(combined, merged...)
	combined = append(combined, extra...)

	sort.SliceStable(combined, func(i, j int) bool {
		left := combined[i].insertedAt
		right := combined[j].insertedAt
		if !left.Equal(right) {
			return left.After(right)
		}
		if combined[i].item.TorrentNumSeeds != combined[j].item.TorrentNumSeeds {
			return combined[i].item.TorrentNumSeeds > combined[j].item.TorrentNumSeeds
		}
		return combined[i].item.ID > combined[j].item.ID
	})

	return combined
}

func (s *Service) Home(ctx context.Context) HomeResponse {
	idx := s.getIndex()
	meta := s.sourceMeta()

	movieGroups := sliceGroups(idx.uniqueMovies, 12)
	seriesGroups := sliceGroups(idx.uniqueSeries, 12)
	recentItems := sliceIndexed(idx.sortedItems, 20)

	refs := make([]tmdbApplication.MediaRef, 0, len(movieGroups)+len(seriesGroups)+len(recentItems))
	for _, grp := range movieGroups {
		refs = append(refs, tmdbApplication.MediaRef{MediaType: grp.itemType, TMDBID: grp.tmdbID})
	}
	for _, grp := range seriesGroups {
		refs = append(refs, tmdbApplication.MediaRef{MediaType: grp.itemType, TMDBID: grp.tmdbID})
	}
	for _, entry := range recentItems {
		if entry.tmdbKey != "" {
			refs = append(refs, tmdbApplication.MediaRef{MediaType: entry.mediaType, TMDBID: entry.tmdbID})
		}
	}

	tmdbMap := s.batchDetails(ctx, refs)

	movies := make([]CatalogTitle, 0, len(movieGroups))
	for _, grp := range movieGroups {
		movies = append(movies, buildCatalogTitle(grp, tmdbMap))
	}
	series := make([]CatalogTitle, 0, len(seriesGroups))
	for _, grp := range seriesGroups {
		series = append(series, buildCatalogTitle(grp, tmdbMap))
	}
	torrents := make([]EnrichedTorrent, 0, len(recentItems))
	for _, entry := range recentItems {
		torrents = append(torrents, buildEnrichedTorrent(entry, tmdbMap))
	}

	var featured *CatalogTitle
	candidates := make([]CatalogTitle, 0, len(movies)+len(series))
	candidates = append(candidates, movies...)
	candidates = append(candidates, series...)
	for i := range candidates {
		if candidates[i].BackdropURL != "" && candidates[i].PosterURL != "" {
			c := candidates[i]
			featured = &c
			break
		}
	}
	if featured == nil && len(candidates) > 0 {
		c := candidates[0]
		featured = &c
	}

	status := "DOWN"
	if s.source != nil {
		status = s.source.Status()
	}

	providers := make([]ProviderStat, len(idx.providers))
	copy(providers, idx.providers)

	var extraProvStatus *providersApplication.ProviderStatus
	if s.extraProviders != nil {
		st := s.extraProviders.Status()
		extraProvStatus = &st
	}

	return HomeResponse{
		Featured:      featured,
		RecentMovies:  movies,
		RecentSeries:  series,
		RecentTorrent: torrents,
		Providers:     providers,
		Stats: CatalogStats{
			TotalTorrents:         len(idx.sortedItems),
			TotalMovies:           idx.totalMovies,
			TotalSeries:           idx.totalSeries,
			UniqueTitles:          len(idx.uniqueAll),
			TMDBEnabled:           s.tmdbEnabled(),
			TorrentIndexerEnabled: s.torrentIndexerEnabled(),
			ExtraProviders:        extraProvStatus,
			CatalogGeneratedAt:    meta.GeneratedAt,
			CatalogStatus:         status,
		},
	}
}

func (s *Service) BrowseTitles(ctx context.Context, itemType, provider, language string, page, size int) TitleListResponse {
	idx := s.getIndex()
	if page <= 0 {
		page = 1
	}
	if size <= 0 || size > 48 {
		size = 24
	}

	normType, hasType := tmdbApplication.NormalizeMediaType(itemType)
	source := idx.uniqueAll
	if hasType {
		if normType == "movie" {
			source = idx.uniqueMovies
		} else {
			source = idx.uniqueSeries
		}
	}

	cleanProvider := strings.ToLower(strings.TrimSpace(provider))
	cleanLang := strings.ToLower(strings.TrimSpace(language))

	filtered := make([]titleGroup, 0)
	for _, grp := range source {
		if cleanProvider != "" {
			if _, ok := grp.providerSlugs[cleanProvider]; !ok {
				continue
			}
		}
		if cleanLang != "" && !matchesLanguageList(grp.languages, cleanLang) {
			continue
		}
		filtered = append(filtered, grp)
	}

	total := len(filtered)
	start := (page - 1) * size
	if start >= total {
		return TitleListResponse{
			Items: []CatalogTitle{},
			Total: total,
			Page:  page,
			Size:  size,
		}
	}
	end := start + size
	if end > total {
		end = total
	}
	pageGroups := filtered[start:end]

	refs := make([]tmdbApplication.MediaRef, 0, len(pageGroups))
	for _, grp := range pageGroups {
		refs = append(refs, tmdbApplication.MediaRef{MediaType: grp.itemType, TMDBID: grp.tmdbID})
	}
	tmdbMap := s.batchDetails(ctx, refs)

	out := make([]CatalogTitle, 0, len(pageGroups))
	for _, grp := range pageGroups {
		out = append(out, buildCatalogTitle(grp, tmdbMap))
	}

	return TitleListResponse{
		Items: out,
		Total: total,
		Page:  page,
		Size:  size,
	}
}

func (s *Service) BrowseTorrents(ctx context.Context, filter TorrentBrowseFilter) TorrentListResponse {
	idx := s.getIndex()
	page := filter.Page
	if page <= 0 {
		page = 1
	}
	size := filter.Size
	if size <= 0 || size > 50 {
		size = 24
	}

	normType, hasType := tmdbApplication.NormalizeMediaType(filter.ItemType)
	cleanProvider := strings.ToLower(strings.TrimSpace(filter.Provider))
	cleanLang := strings.ToLower(strings.TrimSpace(filter.Language))
	cleanTMDB := strings.TrimSpace(filter.TMDBID)
	cleanIMDB := strings.TrimSpace(filter.IMDBID)
	trimmedQ := strings.TrimSpace(filter.Q)
	tokens := tokenizeSearchQuery(trimmedQ)
	exactID := classifyQueryIdentifier(trimmedQ)

	var (
		liveWG     sync.WaitGroup
		tiItems    []searchApplication.Item
		extraItems []searchApplication.Item
	)
	if len([]rune(trimmedQ)) >= 2 || cleanIMDB != "" {
		liveQuery := cleanIMDB
		if liveQuery == "" {
			liveQuery = trimmedQ
		}
		if s.torrentIndexerEnabled() {
			liveWG.Add(1)
			go func() {
				defer liveWG.Done()
				if res, err := s.indexer.Search(ctx, liveQuery, 100); err == nil {
					tiItems = res
				}
			}()
		}
		if s.extraProvidersEnabled() {
			liveWG.Add(1)
			go func() {
				defer liveWG.Done()
				if res, err := s.extraProviders.Search(ctx, liveQuery, normType, 80); err == nil {
					extraItems = res
				}
			}()
		}
		liveWG.Wait()
	}
	liveItems := make([]searchApplication.Item, 0, len(tiItems)+len(extraItems))
	liveItems = append(liveItems, tiItems...)
	liveItems = append(liveItems, extraItems...)

	matchEntry := func(entry indexedItem) bool {
		if hasType && entry.mediaType != normType {
			return false
		}
		if cleanProvider != "" && strings.ToLower(strings.TrimSpace(entry.item.ProviderSlug)) != cleanProvider {
			return false
		}
		if cleanLang != "" && !matchesLanguageList(entry.item.Languages, cleanLang) {
			return false
		}
		if filter.Season > 0 && !containsInt(entry.seasons, filter.Season) {
			return false
		}
		if cleanTMDB != "" && entry.tmdbID != cleanTMDB {
			return false
		}
		if cleanIMDB != "" && !strings.EqualFold(strings.TrimSpace(entry.item.IMDBID), cleanIMDB) {
			return false
		}
		if len(tokens) > 0 && !entryMatchesQuery(entry, tokens, exactID) {
			return false
		}
		return true
	}

	baseMatched := make([]indexedItem, 0)
	for _, entry := range idx.sortedItems {
		if !matchEntry(entry) {
			continue
		}
		baseMatched = append(baseMatched, entry)
	}

	matched := mergeLiveEntries(baseMatched, liveItems, matchEntry, idx)

	total := len(matched)
	start := (page - 1) * size
	if start >= total {
		return TorrentListResponse{
			Items: []EnrichedTorrent{},
			Total: total,
			Page:  page,
			Size:  size,
		}
	}
	end := start + size
	if end > total {
		end = total
	}
	pageItems := matched[start:end]

	refs := make([]tmdbApplication.MediaRef, 0, len(pageItems))
	for _, entry := range pageItems {
		if entry.tmdbKey != "" {
			refs = append(refs, tmdbApplication.MediaRef{MediaType: entry.mediaType, TMDBID: entry.tmdbID})
		}
	}
	tmdbMap := s.batchDetails(ctx, refs)

	out := make([]EnrichedTorrent, 0, len(pageItems))
	for _, entry := range pageItems {
		out = append(out, buildEnrichedTorrent(entry, tmdbMap))
	}

	return TorrentListResponse{
		Items: out,
		Total: total,
		Page:  page,
		Size:  size,
	}
}

func (s *Service) Search(ctx context.Context, query, itemType, language, provider string, page, size int) UnifiedSearchResponse {
	idx := s.getIndex()
	trimmedQuery := strings.TrimSpace(query)
	if page <= 0 {
		page = 1
	}
	if size <= 0 || size > 50 {
		size = 24
	}

	normType, hasType := tmdbApplication.NormalizeMediaType(itemType)
	cleanProvider := strings.ToLower(strings.TrimSpace(provider))
	cleanLang := strings.ToLower(strings.TrimSpace(language))
	tokens := tokenizeSearchQuery(trimmedQuery)
	exactID := classifyQueryIdentifier(trimmedQuery)

	var (
		wg             sync.WaitGroup
		tmdbHits       []tmdbApplication.SearchHit
		liveItems      []searchApplication.Item
		liveExtraItems []searchApplication.Item
	)
	tmdbRank := make(map[string]int)

	if trimmedQuery != "" && s.tmdbEnabled() {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if hits, err := s.tmdb.SearchMulti(ctx, trimmedQuery, normType); err == nil {
				tmdbHits = hits
			}
		}()
	}

	if len([]rune(trimmedQuery)) >= 2 && size > 6 && s.torrentIndexerEnabled() {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if items, err := s.indexer.Search(ctx, trimmedQuery, 60); err == nil {
				liveItems = items
			}
		}()
	}

	if len([]rune(trimmedQuery)) >= 2 && size > 6 && s.extraProvidersEnabled() {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if items, err := s.extraProviders.Search(ctx, trimmedQuery, normType, 60); err == nil {
				liveExtraItems = items
			}
		}()
	}

	wg.Wait()
	if len(liveExtraItems) > 0 {
		liveItems = append(liveItems, liveExtraItems...)
	}

	for rank, hit := range tmdbHits {
		key := hit.MediaType + ":" + hit.TMDBID
		if _, exists := tmdbRank[key]; !exists {
			tmdbRank[key] = rank
		}
	}

	baseMatchedItems := make([]indexedItem, 0)
	matchedGroupKeys := make(map[string]struct{})

	for _, entry := range idx.sortedItems {
		if hasType && entry.mediaType != normType {
			continue
		}
		if cleanProvider != "" && strings.ToLower(strings.TrimSpace(entry.item.ProviderSlug)) != cleanProvider {
			continue
		}
		if cleanLang != "" && !matchesLanguageList(entry.item.Languages, cleanLang) {
			continue
		}

		isMatch := len(tokens) == 0
		if !isMatch {
			if _, viaTMDB := tmdbRank[entry.tmdbKey]; viaTMDB && entry.tmdbKey != "" {
				isMatch = true
			} else if entryMatchesQuery(entry, tokens, exactID) {
				isMatch = true
			}
		}
		if !isMatch {
			continue
		}

		baseMatchedItems = append(baseMatchedItems, entry)
		if entry.tmdbKey != "" {
			matchedGroupKeys[entry.tmdbKey] = struct{}{}
		}
	}

	matchedItems := mergeLiveEntries(baseMatchedItems, liveItems, func(entry indexedItem) bool {
		if hasType && entry.mediaType != normType {
			return false
		}
		if cleanProvider != "" && strings.ToLower(strings.TrimSpace(entry.item.ProviderSlug)) != cleanProvider {
			return false
		}
		if cleanLang != "" && !matchesLanguageList(entry.item.Languages, cleanLang) {
			return false
		}
		if len(tokens) == 0 {
			return true
		}
		if _, viaTMDB := tmdbRank[entry.tmdbKey]; viaTMDB && entry.tmdbKey != "" {
			return true
		}
		return entryMatchesQuery(entry, tokens, exactID)
	}, idx)

	extraByTmdbKey := make(map[string]int)
	extraByIMDB := make(map[string]int)
	for _, entry := range matchedItems {
		if entry.source != "" && entry.source != "betor" {
			if entry.tmdbKey != "" {
				matchedGroupKeys[entry.tmdbKey] = struct{}{}
				extraByTmdbKey[entry.tmdbKey]++
			}
			if imdb := strings.ToLower(strings.TrimSpace(entry.item.IMDBID)); imdb != "" {
				extraByIMDB[imdb]++
			}
		}
	}

	type rankedGroup struct {
		group titleGroup
		rank  int
	}
	rankedGroups := make([]rankedGroup, 0, len(matchedGroupKeys))
	for key := range matchedGroupKeys {
		grp, ok := idx.groupByKey[key]
		if !ok {
			continue
		}
		rank := 100000
		if r, viaTMDB := tmdbRank[key]; viaTMDB {
			rank = r
		}
		rankedGroups = append(rankedGroups, rankedGroup{group: grp, rank: rank})
	}
	sort.Slice(rankedGroups, func(i, j int) bool {
		if rankedGroups[i].rank != rankedGroups[j].rank {
			return rankedGroups[i].rank < rankedGroups[j].rank
		}
		if rankedGroups[i].group.latestInsertedAt.Equal(rankedGroups[j].group.latestInsertedAt) {
			return rankedGroups[i].group.tmdbKey > rankedGroups[j].group.tmdbKey
		}
		return rankedGroups[i].group.latestInsertedAt.After(rankedGroups[j].group.latestInsertedAt)
	})

	totalTitles := len(rankedGroups)
	maxTitles := 24
	if len(rankedGroups) > maxTitles {
		rankedGroups = rankedGroups[:maxTitles]
	}

	totalTorrents := len(matchedItems)
	start := (page - 1) * size
	var pageItems []indexedItem
	if start < totalTorrents {
		end := start + size
		if end > totalTorrents {
			end = totalTorrents
		}
		pageItems = matchedItems[start:end]
	}

	refs := make([]tmdbApplication.MediaRef, 0, len(rankedGroups)+len(pageItems))
	for _, rg := range rankedGroups {
		refs = append(refs, tmdbApplication.MediaRef{MediaType: rg.group.itemType, TMDBID: rg.group.tmdbID})
	}
	for _, entry := range pageItems {
		if entry.tmdbKey != "" {
			refs = append(refs, tmdbApplication.MediaRef{MediaType: entry.mediaType, TMDBID: entry.tmdbID})
		}
	}
	tmdbMap := s.batchDetails(ctx, refs)

	titles := make([]CatalogTitle, 0, len(rankedGroups))
	for _, rg := range rankedGroups {
		ct := buildCatalogTitle(rg.group, tmdbMap)
		key := ct.ItemType + ":" + ct.TMDBID
		boost := extraByTmdbKey[key]
		if ct.IMDBID != "" {
			if imBoost := extraByIMDB[strings.ToLower(ct.IMDBID)]; imBoost > boost {
				boost = imBoost
			}
		}
		ct.TorrentCount += boost
		titles = append(titles, ct)
	}

	torrents := make([]EnrichedTorrent, 0, len(pageItems))
	for _, entry := range pageItems {
		torrents = append(torrents, buildEnrichedTorrent(entry, tmdbMap))
	}

	tmdbOnly := make([]tmdbApplication.SearchHit, 0)
	if page == 1 && len(tmdbHits) > 0 {
		for _, hit := range tmdbHits {
			key := hit.MediaType + ":" + hit.TMDBID
			if _, existsInCatalog := idx.groupByKey[key]; existsInCatalog {
				continue
			}
			tmdbOnly = append(tmdbOnly, hit)
			if len(tmdbOnly) >= 6 {
				break
			}
		}
	}

	return UnifiedSearchResponse{
		Query:         trimmedQuery,
		Titles:        titles,
		Torrents:      torrents,
		TotalTitles:   totalTitles,
		TotalTorrents: totalTorrents,
		Page:          page,
		Size:          size,
		TMDBOnly:      tmdbOnly,
		TMDBEnabled:   s.tmdbEnabled(),
	}
}

func (s *Service) TitleDetail(ctx context.Context, itemType, tmdbID string) (TitleDetailResponse, error) {
	normType, ok := tmdbApplication.NormalizeMediaType(itemType)
	cleanID := strings.TrimSpace(tmdbID)
	if !ok || cleanID == "" {
		return TitleDetailResponse{}, ErrInvalid
	}

	idx := s.getIndex()
	key := normType + ":" + cleanID
	indices := idx.byTMDBKey[key]

	var tmdbSummary tmdbApplication.MediaSummary
	var tmdbErr error
	if s.tmdbEnabled() {
		tmdbSummary, tmdbErr = s.tmdb.GetDetails(ctx, normType, cleanID)
	} else {
		tmdbErr = tmdbApplication.ErrDisabled
	}

	// Optional fallback scan if no torrents matched under requested type and TMDB did not confirm this type.
	if len(indices) == 0 && tmdbErr != nil {
		otherType := "tv"
		if normType == "tv" {
			otherType = "movie"
		}
		if otherIndices := idx.byTMDBKey[otherType+":"+cleanID]; len(otherIndices) > 0 {
			normType = otherType
			key = otherType + ":" + cleanID
			indices = otherIndices
			if s.tmdbEnabled() {
				tmdbSummary, tmdbErr = s.tmdb.GetDetails(ctx, normType, cleanID)
			}
		}
	}

	if len(indices) == 0 && tmdbErr != nil {
		return TitleDetailResponse{}, ErrNotFound
	}

	tmdbMap := make(map[string]tmdbApplication.MediaSummary)
	if tmdbErr == nil {
		tmdbMap[key] = tmdbSummary
	}

	var catalogTitle CatalogTitle
	grp, exists := idx.groupByKey[key]
	if exists {
		catalogTitle = buildCatalogTitle(grp, tmdbMap)
	} else {
		catalogTitle = CatalogTitle{
			TMDBID:           cleanID,
			IMDBID:           tmdbSummary.IMDBID,
			ItemType:         normType,
			Title:            tmdbSummary.Title,
			OriginalTitle:    tmdbSummary.OriginalTitle,
			Overview:         tmdbSummary.Overview,
			PosterURL:        tmdbSummary.PosterURL,
			BackdropURL:      tmdbSummary.BackdropURL,
			ReleaseDate:      tmdbSummary.ReleaseDate,
			Year:             tmdbSummary.Year,
			VoteAverage:      tmdbSummary.VoteAverage,
			Genres:           tmdbSummary.Genres,
			Runtime:          tmdbSummary.Runtime,
			Tagline:          tmdbSummary.Tagline,
			NumberOfSeasons:  tmdbSummary.NumberOfSeasons,
			NumberOfEpisodes: tmdbSummary.NumberOfEpisodes,
			TorrentCount:     0,
		}
	}

	baseEntries := make([]indexedItem, 0, len(indices))
	for _, i := range indices {
		baseEntries = append(baseEntries, idx.sortedItems[i])
	}

	var (
		titleWG       sync.WaitGroup
		tiTitleItems  []searchApplication.Item
		extTitleItems []searchApplication.Item
	)
	if catalogTitle.IMDBID != "" || catalogTitle.Title != "" {
		if s.torrentIndexerEnabled() {
			titleWG.Add(1)
			go func() {
				defer titleWG.Done()
				if items, err := s.indexer.SearchForTitle(
					ctx,
					normType,
					catalogTitle.IMDBID,
					catalogTitle.Title,
					catalogTitle.OriginalTitle,
					catalogTitle.Year,
					60,
				); err == nil && len(items) > 0 {
					for i := range items {
						items[i].TMDBID = cleanID
						items[i].ItemType = normType
					}
					tiTitleItems = items
				}
			}()
		}
		if s.extraProvidersEnabled() {
			titleWG.Add(1)
			go func() {
				defer titleWG.Done()
				if items, err := s.extraProviders.SearchForTitle(
					ctx,
					normType,
					catalogTitle.IMDBID,
					catalogTitle.Title,
					catalogTitle.OriginalTitle,
					catalogTitle.Year,
					60,
				); err == nil && len(items) > 0 {
					for i := range items {
						items[i].TMDBID = cleanID
						items[i].ItemType = normType
					}
					extTitleItems = items
				}
			}()
		}
		titleWG.Wait()
	}

	liveTitleItems := make([]searchApplication.Item, 0, len(tiTitleItems)+len(extTitleItems))
	liveTitleItems = append(liveTitleItems, tiTitleItems...)
	liveTitleItems = append(liveTitleItems, extTitleItems...)

	mergedEntries := mergeLiveEntries(baseEntries, liveTitleItems, nil, idx)
	sortTitleEntries(mergedEntries)
	catalogTitle.TorrentCount = len(mergedEntries)

	torrents := make([]EnrichedTorrent, 0, len(mergedEntries))
	seasonSet := make(map[int]struct{})
	langSet := make(map[string]struct{})
	providerSet := make(map[string]struct{})

	for _, entry := range mergedEntries {
		torrents = append(torrents, buildEnrichedTorrent(entry, tmdbMap))
		for _, season := range entry.seasons {
			seasonSet[season] = struct{}{}
		}
		for _, lang := range entry.item.Languages {
			cleanLang := strings.TrimSpace(lang)
			if cleanLang != "" {
				langSet[cleanLang] = struct{}{}
			}
		}
		if slug := strings.TrimSpace(entry.item.ProviderSlug); slug != "" {
			providerSet[slug] = struct{}{}
		}
	}

	availableSeasons := make([]int, 0, len(seasonSet))
	for season := range seasonSet {
		availableSeasons = append(availableSeasons, season)
	}
	sort.Ints(availableSeasons)

	availableLanguages := make([]string, 0, len(langSet))
	for lang := range langSet {
		availableLanguages = append(availableLanguages, lang)
	}
	sort.Strings(availableLanguages)

	availableProviders := make([]string, 0, len(providerSet))
	for slug := range providerSet {
		availableProviders = append(availableProviders, slug)
	}
	sort.Strings(availableProviders)

	return TitleDetailResponse{
		Title:              catalogTitle,
		AvailableSeasons:   availableSeasons,
		AvailableLanguages: availableLanguages,
		AvailableProviders: availableProviders,
		Torrents:           torrents,
		TMDBEnabled:        s.tmdbEnabled(),
	}, nil
}

func (s *Service) Providers() []ProviderStat {
	idx := s.getIndex()
	providers := make([]ProviderStat, len(idx.providers))
	copy(providers, idx.providers)
	return providers
}

func (s *Service) sourceMeta() searchApplication.CatalogMetadata {
	if s.source == nil {
		return searchApplication.CatalogMetadata{}
	}
	return s.source.CatalogMetadata()
}

func (s *Service) batchDetails(ctx context.Context, refs []tmdbApplication.MediaRef) map[string]tmdbApplication.MediaSummary {
	if !s.tmdbEnabled() || len(refs) == 0 {
		return map[string]tmdbApplication.MediaSummary{}
	}
	return s.tmdb.GetBatchDetails(ctx, refs)
}

func buildCatalogTitle(grp titleGroup, tmdbMap map[string]tmdbApplication.MediaSummary) CatalogTitle {
	summary, hasTMDB := tmdbMap[grp.tmdbKey]
	title := grp.fallbackTitle
	if hasTMDB && strings.TrimSpace(summary.Title) != "" {
		title = summary.Title
	}
	imdbID := grp.imdbID
	if imdbID == "" && hasTMDB {
		imdbID = summary.IMDBID
	}

	providers := append([]string(nil), grp.providers...)
	languages := append([]string(nil), grp.languages...)
	seasons := append([]int(nil), grp.seasons...)

	return CatalogTitle{
		TMDBID:            grp.tmdbID,
		IMDBID:            imdbID,
		ItemType:          grp.itemType,
		Title:             title,
		OriginalTitle:     summary.OriginalTitle,
		Overview:          summary.Overview,
		PosterURL:         summary.PosterURL,
		BackdropURL:       summary.BackdropURL,
		ReleaseDate:       summary.ReleaseDate,
		Year:              summary.Year,
		VoteAverage:       summary.VoteAverage,
		Genres:            append([]string(nil), summary.Genres...),
		Runtime:           summary.Runtime,
		Tagline:           summary.Tagline,
		NumberOfSeasons:   summary.NumberOfSeasons,
		NumberOfEpisodes:  summary.NumberOfEpisodes,
		TorrentCount:      len(grp.torrentIndices),
		LatestInsertedAt:  grp.latestInsertedAt,
		LatestReleaseName: grp.latestReleaseName,
		Providers:         providers,
		Languages:         languages,
		Seasons:           seasons,
	}
}

func hasBrazilianLanguage(entry indexedItem) bool {
	for _, lang := range entry.item.Languages {
		lower := strings.ToLower(strings.TrimSpace(lang))
		if strings.Contains(lower, "pt-br") || lower == "pt" || strings.Contains(lower, "portug") || strings.Contains(lower, "dual") {
			return true
		}
	}
	lowerName := strings.ToLower(entry.displayName)
	return strings.Contains(lowerName, "dual") ||
		strings.Contains(lowerName, "dublado") ||
		strings.Contains(lowerName, "pt-br") ||
		strings.Contains(lowerName, "ptbr") ||
		strings.Contains(lowerName, "legendado")
}

func sortTitleEntries(entries []indexedItem) {
	sort.SliceStable(entries, func(i, j int) bool {
		aBr := hasBrazilianLanguage(entries[i])
		bBr := hasBrazilianLanguage(entries[j])
		if aBr != bBr {
			return aBr
		}
		if entries[i].item.TorrentNumSeeds != entries[j].item.TorrentNumSeeds {
			return entries[i].item.TorrentNumSeeds > entries[j].item.TorrentNumSeeds
		}
		return entries[i].insertedAt.After(entries[j].insertedAt)
	})
}

func buildEnrichedTorrent(entry indexedItem, tmdbMap map[string]tmdbApplication.MediaSummary) EnrichedTorrent {
	summary, hasTMDB := tmdbMap[entry.tmdbKey]
	title := entry.fallbackTitle
	if hasTMDB && strings.TrimSpace(summary.Title) != "" {
		title = summary.Title
	}
	return EnrichedTorrent{
		ID:              entry.item.ID,
		ItemType:        entry.mediaType,
		TMDBID:          entry.tmdbID,
		IMDBID:          strings.TrimSpace(entry.item.IMDBID),
		Title:           title,
		PosterURL:       summary.PosterURL,
		Year:            summary.Year,
		ReleaseName:     entry.displayName,
		NormalizedTitle: searchApplication.NormalizeReleaseTitle(entry.displayName, entry.mediaType, entry.item.Languages, entry.seasons, entry.item.Episodes),
		ProviderSlug:    entry.item.ProviderSlug,
		ProviderLabel:   entry.providerLabel,
		ProviderURL:     entry.item.ProviderURL,
		MagnetURI:       entry.item.MagnetURI,
		MagnetXT:        entry.item.MagnetXT,
		Languages:       append([]string(nil), entry.item.Languages...),
		Seasons:         append([]int(nil), entry.seasons...),
		Episodes:        append([]searchApplication.Episode(nil), entry.item.Episodes...),
		SizeBytes:       entry.sizeBytes,
		QualityTags:     append([]string(nil), entry.qualityTags...),
		NumSeeds:        entry.item.TorrentNumSeeds,
		NumPeers:        entry.item.TorrentNumPeers,
		Source:          entry.source,
		InsertedAt:      entry.insertedAt,
		UpdatedAt:       entry.item.UpdatedAt,
	}
}

func sliceGroups(groups []titleGroup, limit int) []titleGroup {
	if len(groups) <= limit {
		return groups
	}
	return groups[:limit]
}

func sliceIndexed(items []indexedItem, limit int) []indexedItem {
	if len(items) <= limit {
		return items
	}
	return items[:limit]
}

type queryID struct {
	imdbID string
	tmdbID string
}

func classifyQueryIdentifier(raw string) queryID {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return queryID{}
	}
	lower := strings.ToLower(trimmed)
	if strings.HasPrefix(lower, "tt") && len(lower) > 2 && isDigits(lower[2:]) {
		return queryID{imdbID: lower}
	}
	if isDigits(trimmed) {
		return queryID{tmdbID: trimmed}
	}
	return queryID{}
}

func isDigits(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

func entryMatchesQuery(entry indexedItem, tokens []string, exactID queryID) bool {
	if exactID.imdbID != "" && strings.EqualFold(strings.TrimSpace(entry.item.IMDBID), exactID.imdbID) {
		return true
	}
	if exactID.tmdbID != "" && entry.tmdbID == exactID.tmdbID {
		return true
	}
	for _, token := range tokens {
		if !strings.Contains(entry.normalizedSearch, token) {
			return false
		}
	}
	return true
}

func tokenizeSearchQuery(query string) []string {
	norm := normalizeSearchText(query)
	if norm == "" {
		return nil
	}
	return strings.Fields(norm)
}

func normalizeSearchText(input string) string {
	var b strings.Builder
	b.Grow(len(input))
	lastSpace := true
	for _, r := range strings.ToLower(input) {
		mapped := foldLatinRune(r)
		if unicode.IsLetter(mapped) || unicode.IsDigit(mapped) {
			b.WriteRune(mapped)
			lastSpace = false
		} else if !lastSpace {
			b.WriteByte(' ')
			lastSpace = true
		}
	}
	return strings.TrimSpace(b.String())
}

func foldLatinRune(r rune) rune {
	switch r {
	case 'á', 'à', 'â', 'ã', 'ä', 'å':
		return 'a'
	case 'é', 'è', 'ê', 'ë':
		return 'e'
	case 'í', 'ì', 'î', 'ï':
		return 'i'
	case 'ó', 'ò', 'ô', 'õ', 'ö', 'ø':
		return 'o'
	case 'ú', 'ù', 'û', 'ü':
		return 'u'
	case 'ç':
		return 'c'
	case 'ñ':
		return 'n'
	case 'ý', 'ÿ':
		return 'y'
	default:
		return r
	}
}

func matchesLanguageList(langs []string, target string) bool {
	target = strings.ToLower(strings.TrimSpace(target))
	if target == "" {
		return true
	}
	for _, lang := range langs {
		lower := strings.ToLower(strings.TrimSpace(lang))
		if lower == target {
			return true
		}
		if target == "pt" && (lower == "pt-br" || strings.HasPrefix(lower, "pt")) {
			return true
		}
		if target == "pt-br" && lower == "pt-br" {
			return true
		}
	}
	return false
}

func containsInt(values []int, target int) bool {
	for _, v := range values {
		if v == target {
			return true
		}
	}
	return false
}

func humanizeProvider(slug string) string {
	clean := strings.ToLower(strings.TrimSpace(slug))
	switch clean {
	case "":
		return "BeTor"
	case "comando-torrents":
		return "Comando Torrents"
	case "hdrtorrents":
		return "HDR Torrents"
	case "rede-torrent":
		return "Rede Torrent"
	case "torrent-dos-filmes":
		return "Torrent Dos Filmes"
	case "sem-torrent":
		return "Sem Torrent"
	case "bludv":
		return "BluDV"
	case "onde-baixa":
		return "Onde Baixa"
	case "starck-filmes":
		return "Starck Filmes"
	case "lapumia":
		return "Lapumia"
	case "vaca-torrent":
		return "Vaca Torrent"
	case "filme-torrent":
		return "Filme Torrent"
	case "torrent-indexer":
		return "Torrent Indexer"
	case "nyaa":
		return "Nyaa (Animes)"
	case "eztv":
		return "EZTV"
	case "yts":
		return "YTS"
	case "apibay":
		return "APIBay"
	case "dfindexer":
		return "DFIndexer"
	case "torrentclaw":
		return "TorrentClaw"
	}
	parts := strings.FieldsFunc(clean, func(r rune) bool {
		return r == '-' || r == '_'
	})
	for i, p := range parts {
		if len(p) > 0 {
			parts[i] = strings.ToUpper(p[:1]) + p[1:]
		}
	}
	if len(parts) == 0 {
		return slug
	}
	return strings.Join(parts, " ")
}

func resolveSizeBytes(item searchApplication.Item) int64 {
	if item.TorrentSize > 0 {
		return int64(item.TorrentSize)
	}
	if item.MagnetURI == "" {
		return 0
	}
	parsed, err := url.Parse(item.MagnetURI)
	if err != nil {
		return 0
	}
	xl := strings.TrimSpace(parsed.Query().Get("xl"))
	if xl == "" {
		return 0
	}
	val, err := strconv.ParseInt(xl, 10, 64)
	if err != nil || val <= 0 {
		return 0
	}
	return val
}

func extractDNFromMagnet(magnetURI string) string {
	if magnetURI == "" {
		return ""
	}
	parsed, err := url.Parse(magnetURI)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(parsed.Query().Get("dn"))
}

var seasonPattern = regexp.MustCompile(`(?i)\bS(\d{1,2})(?:E\d{1,3}|\b)`)

func collectItemSeasons(item searchApplication.Item, mediaType, displayName string) []int {
	seen := make(map[int]struct{})
	seasons := make([]int, 0, len(item.Seasons))
	for _, s := range item.Seasons {
		if s > 0 {
			if _, ok := seen[s]; !ok {
				seen[s] = struct{}{}
				seasons = append(seasons, s)
			}
		}
	}
	for _, ep := range item.Episodes {
		if ep.Season > 0 {
			if _, ok := seen[ep.Season]; !ok {
				seen[ep.Season] = struct{}{}
				seasons = append(seasons, ep.Season)
			}
		}
	}
	if len(seasons) == 0 && mediaType == "tv" && displayName != "" {
		matches := seasonPattern.FindAllStringSubmatch(displayName, -1)
		for _, m := range matches {
			if len(m) == 2 {
				if parsed, err := strconv.Atoi(m[1]); err == nil && parsed > 0 {
					if _, ok := seen[parsed]; !ok {
						seen[parsed] = struct{}{}
						seasons = append(seasons, parsed)
					}
				}
			}
		}
	}
	sort.Ints(seasons)
	return seasons
}

func extractQualityTags(name string) []string {
	upper := strings.ToUpper(name)
	tokens := strings.FieldsFunc(upper, func(r rune) bool {
		return !(r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '-' || r == '.')
	})
	joined := " " + strings.Join(tokens, " ") + " "

	var tags []string
	addTag := func(tag string) {
		for _, existing := range tags {
			if existing == tag {
				return
			}
		}
		tags = append(tags, tag)
	}

	if strings.Contains(upper, "2160P") || strings.Contains(joined, " 4K ") || strings.Contains(joined, ".4K.") {
		addTag("4K")
	} else if strings.Contains(upper, "1080P") {
		addTag("1080p")
	} else if strings.Contains(upper, "720P") {
		addTag("720p")
	}

	if strings.Contains(upper, "WEB-DL") || strings.Contains(upper, "WEBDL") {
		addTag("WEB-DL")
	} else if strings.Contains(upper, "WEBRIP") {
		addTag("WEBRip")
	} else if strings.Contains(upper, "BLURAY") || strings.Contains(upper, "BLU-RAY") {
		addTag("BluRay")
	} else if strings.Contains(upper, "CAMRIP") || strings.Contains(upper, "HDCAM") {
		addTag("CAM")
	}

	if strings.Contains(joined, " HDR ") || strings.Contains(upper, ".HDR.") || strings.Contains(upper, "HDR10") {
		addTag("HDR")
	}
	if strings.Contains(upper, "DUAL") {
		addTag("DUAL")
	}
	if strings.Contains(upper, "NACIONAL") {
		addTag("NACIONAL")
	}
	if strings.Contains(upper, "DUBLADO") {
		addTag("DUBLADO")
	}
	if strings.Contains(upper, "LEGENDADO") {
		addTag("LEGENDADO")
	}
	if strings.Contains(upper, "5.1") {
		addTag("5.1")
	}
	if strings.Contains(upper, "X265") || strings.Contains(upper, "H265") || strings.Contains(upper, "HEVC") {
		addTag("x265")
	}

	return tags
}

var (
	domainPrefixPattern = regexp.MustCompile(`(?i)^(?:[a-z0-9-]+\.(?:com|net|org|xyz|top|cc|tv|me|site|info)[\s._-]*)+`)
	leadingTagPattern   = regexp.MustCompile(`(?i)^(?:(?:WEB-DL|WEBRip|BluRay|CAMRip|1080P|2160P|720P|4K|MKV|MP4|5\.1|2\.0|DUAL|DUBLADO(?:-NAO-OFICIAL)?|DUAL-AUDIO|LEGENDADO|NACIONAL|EPISODIO-\d+)[\s._-]+)+`)
	trailingCutPattern  = regexp.MustCompile(`(?i)(?:\bS\d{1,2}(?:E\d{1,3}(?:-\d{1,3})?)?\b|\b(?:19|20)\d{2}\b|\b(?:2160p|1080p|720p|480p|4K|WEB-DL|WEBRip|BluRay|CAMRip|DUAL|DUBLADO|LEGENDADO|NACIONAL|x264|x265|HEVC|H264)\b)`)
)

func cleanFallbackTitle(name string) string {
	s := strings.TrimSpace(name)
	if s == "" {
		return ""
	}
	s = strings.TrimSuffix(s, ".mkv")
	s = strings.TrimSuffix(s, ".mp4")
	s = strings.TrimSuffix(s, ".avi")

	s = domainPrefixPattern.ReplaceAllString(s, "")
	s = strings.TrimLeft(s, " .-_")
	s = leadingTagPattern.ReplaceAllString(s, "")
	s = strings.TrimLeft(s, " .-_")

	if loc := trailingCutPattern.FindStringIndex(s); loc != nil && loc[0] > 2 {
		s = s[:loc[0]]
	}

	s = strings.NewReplacer(".", " ", "_", " ").Replace(s)
	s = strings.Trim(s, " -–—")
	fields := strings.Fields(s)
	if len(fields) == 0 {
		return strings.TrimSpace(name)
	}
	return strings.Join(fields, " ")
}
