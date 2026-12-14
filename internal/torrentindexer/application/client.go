package application

import (
	"context"
	"crypto/sha1"
	"encoding/base32"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	searchApplication "betor-search/internal/search/application"
)

const (
	DefaultBaseURL         = "https://torrent-indexer.darklyn.org"
	defaultTimeout         = 7 * time.Second
	searchCacheTTL         = 10 * time.Minute
	rateLimitCooldown      = 30 * time.Second
	maxCacheEntries        = 300
	defaultDetailSearchCap = 60
)

type rawFile struct {
	Path string `json:"path"`
	Size string `json:"size"`
}

type rawIndexedTorrent struct {
	Title         string    `json:"title"`
	OriginalTitle string    `json:"original_title"`
	Details       string    `json:"details"`
	Year          string    `json:"year"`
	IMDB          string    `json:"imdb"`
	Audio         []string  `json:"audio"`
	MagnetLink    string    `json:"magnet_link"`
	Date          string    `json:"date"`
	InfoHash      string    `json:"info_hash"`
	Trackers      []string  `json:"trackers"`
	Size          string    `json:"size"`
	Files         []rawFile `json:"files"`
	LeechCount    int       `json:"leech_count"`
	SeedCount     int       `json:"seed_count"`
}

type rawSearchResponse struct {
	Count   int                 `json:"count"`
	Results []rawIndexedTorrent `json:"results"`
}

type parsedCandidate struct {
	item          searchApplication.Item
	originalTitle string
	year          string
	infoHash      string
}

type searchCacheEntry struct {
	items     []parsedCandidate
	expiresAt time.Time
}

type Client struct {
	baseURL    string
	enabled    bool
	httpClient *http.Client
	now        func() time.Time

	mu               sync.RWMutex
	cache            map[string]searchCacheEntry
	rateLimitedUntil time.Time
}

func NewClientFromEnv() *Client {
	baseURL := strings.TrimSpace(os.Getenv("TORRENT_INDEXER_URL"))
	if baseURL == "" {
		baseURL = DefaultBaseURL
	}

	enabled := true
	rawEnabled := strings.TrimSpace(strings.ToLower(os.Getenv("TORRENT_INDEXER_ENABLED")))
	if rawEnabled == "false" || rawEnabled == "0" || rawEnabled == "off" {
		enabled = false
	}

	timeout := defaultTimeout
	if rawTimeout := strings.TrimSpace(os.Getenv("TORRENT_INDEXER_TIMEOUT_MS")); rawTimeout != "" {
		if ms, err := strconv.Atoi(rawTimeout); err == nil && ms > 0 {
			timeout = time.Duration(ms) * time.Millisecond
		}
	}

	return NewClientWithEnabled(baseURL, enabled, timeout)
}

func NewClient(baseURL string, timeout time.Duration) *Client {
	trimmed := strings.TrimSpace(baseURL)
	return NewClientWithEnabled(trimmed, trimmed != "", timeout)
}

func NewClientWithEnabled(baseURL string, enabled bool, timeout time.Duration) *Client {
	trimmed := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if timeout <= 0 {
		timeout = defaultTimeout
	}
	return &Client{
		baseURL: trimmed,
		enabled: enabled && trimmed != "",
		httpClient: &http.Client{
			Timeout: timeout,
		},
		now:   time.Now,
		cache: make(map[string]searchCacheEntry),
	}
}

func (c *Client) Enabled() bool {
	return c != nil && c.enabled && c.baseURL != ""
}

func (c *Client) BaseURL() string {
	if c == nil {
		return ""
	}
	return c.baseURL
}

func (c *Client) Search(ctx context.Context, query string, limit int) ([]searchApplication.Item, error) {
	candidates, err := c.searchCandidates(ctx, query, limit)
	if err != nil || len(candidates) == 0 {
		return nil, err
	}
	items := make([]searchApplication.Item, 0, len(candidates))
	for _, cand := range candidates {
		items = append(items, cand.item)
	}
	return items, nil
}

func (c *Client) SearchForTitle(ctx context.Context, mediaType, imdbID, title, originalTitle, year string, limit int) ([]searchApplication.Item, error) {
	if !c.Enabled() {
		return nil, nil
	}
	if limit <= 0 || limit > 100 {
		limit = defaultDetailSearchCap
	}

	cleanIMDB := ExtractIMDBID(imdbID)
	seen := make(map[string]struct{})
	matched := make([]searchApplication.Item, 0)

	appendMatches := func(candidates []parsedCandidate) {
		for _, cand := range candidates {
			if !matchesTitleDetail(cand, mediaType, cleanIMDB, title, originalTitle, year) {
				continue
			}
			key := cand.infoHash
			if key == "" {
				key = cand.item.MagnetURI
			}
			if key == "" {
				continue
			}
			if _, ok := seen[key]; ok {
				continue
			}
			seen[key] = struct{}{}
			matched = append(matched, cand.item)
		}
	}

	if cleanIMDB != "" {
		if cands, err := c.searchCandidates(ctx, cleanIMDB, limit); err == nil {
			appendMatches(cands)
		}
	}

	if len(matched) < 3 {
		queryTitle := strings.TrimSpace(title)
		if queryTitle == "" {
			queryTitle = strings.TrimSpace(originalTitle)
		}
		if len([]rune(queryTitle)) >= 2 {
			if cands, err := c.searchCandidates(ctx, queryTitle, limit); err == nil {
				appendMatches(cands)
			}
		}
	}

	return matched, nil
}

func (c *Client) searchCandidates(ctx context.Context, query string, limit int) ([]parsedCandidate, error) {
	if !c.Enabled() {
		return nil, nil
	}
	if limit <= 0 {
		limit = 50
	}
	if limit > 100 {
		limit = 100
	}
	trimmedQuery := strings.TrimSpace(query)
	cacheKey := strings.ToLower(trimmedQuery) + "::" + strconv.Itoa(limit)

	now := c.now()
	c.mu.RLock()
	if entry, ok := c.cache[cacheKey]; ok && entry.expiresAt.After(now) {
		out := append([]parsedCandidate(nil), entry.items...)
		c.mu.RUnlock()
		return out, nil
	}
	rateLimited := now.Before(c.rateLimitedUntil)
	c.mu.RUnlock()

	if rateLimited {
		return nil, nil
	}

	reqURL, err := url.Parse(c.baseURL + "/search")
	if err != nil {
		return nil, err
	}
	params := reqURL.Query()
	if trimmedQuery != "" {
		params.Set("q", trimmedQuery)
	}
	params.Set("limit", strconv.Itoa(limit))
	reqURL.RawQuery = params.Encode()

	if ctx == nil {
		ctx = context.Background()
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, reqURL.String(), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusTooManyRequests {
		c.mu.Lock()
		c.rateLimitedUntil = c.now().Add(rateLimitCooldown)
		c.mu.Unlock()
		return nil, nil
	}
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		return nil, fmt.Errorf("torrent-indexer status %d", resp.StatusCode)
	}

	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, err
	}

	var decoded rawSearchResponse
	if err := json.Unmarshal(body, &decoded); err != nil {
		return nil, err
	}

	candidates := make([]parsedCandidate, 0, len(decoded.Results))
	for _, raw := range decoded.Results {
		if cand, ok := normalizeRawItem(raw); ok {
			candidates = append(candidates, cand)
		}
	}

	c.mu.Lock()
	if len(c.cache) >= maxCacheEntries {
		for k := range c.cache {
			delete(c.cache, k)
			if len(c.cache) < maxCacheEntries {
				break
			}
		}
	}
	c.cache[cacheKey] = searchCacheEntry{
		items:     append([]parsedCandidate(nil), candidates...),
		expiresAt: c.now().Add(searchCacheTTL),
	}
	c.mu.Unlock()

	return candidates, nil
}

func normalizeRawItem(raw rawIndexedTorrent) (parsedCandidate, bool) {
	magnetURI := strings.TrimSpace(raw.MagnetLink)
	if !strings.HasPrefix(strings.ToLower(magnetURI), "magnet:") {
		return parsedCandidate{}, false
	}

	infoHash := ExtractInfoHash(magnetURI, raw.InfoHash)
	magnetDN := extractDNFromMagnet(magnetURI)
	displayName := strings.TrimSpace(raw.Title)
	if displayName == "" {
		displayName = strings.TrimSpace(raw.OriginalTitle)
	}
	if displayName == "" {
		displayName = magnetDN
	}
	if displayName == "" {
		return parsedCandidate{}, false
	}

	detailsURL := strings.TrimSpace(raw.Details)
	providerSlug := ExtractProviderSlugFromURL(detailsURL)
	imdbID := ExtractIMDBID(raw.IMDB)
	sizeBytes := ParseHumanSize(raw.Size)
	if sizeBytes == 0 {
		sizeBytes = resolveMagnetXL(magnetURI)
	}

	seasons, episodes := extractSeasonsAndEpisodes(displayName, raw.OriginalTitle, detailsURL)
	itemType := inferMediaType(displayName, raw.OriginalTitle, detailsURL, seasons, episodes)
	languages := mapAudioLabelsToLanguages(raw.Audio, displayName+" "+raw.OriginalTitle)

	var insertedAt time.Time
	if rawDate := strings.TrimSpace(raw.Date); rawDate != "" {
		if parsed, err := parseFlexibleTime(rawDate); err == nil {
			insertedAt = parsed.UTC()
		}
	}

	files := make([]string, 0, len(raw.Files))
	for _, f := range raw.Files {
		if p := strings.TrimSpace(f.Path); p != "" {
			files = append(files, p)
		}
	}

	seeds := raw.SeedCount
	if seeds < 0 {
		seeds = 0
	}
	peers := raw.LeechCount
	if peers < 0 {
		peers = 0
	}

	id := ""
	magnetXT := ""
	if infoHash != "" {
		id = "ti:" + infoHash
		magnetXT = "urn:btih:" + infoHash
	} else {
		sum := sha1.Sum([]byte(magnetURI))
		id = "ti:" + hex.EncodeToString(sum[:8])
	}

	item := searchApplication.Item{
		ID:              id,
		ProviderSlug:    providerSlug,
		ProviderURL:     detailsURL,
		IMDBID:          imdbID,
		ItemType:        itemType,
		MagnetURI:       magnetURI,
		MagnetXT:        magnetXT,
		MagnetDN:        magnetDN,
		TorrentName:     displayName,
		TorrentNumPeers: peers,
		TorrentNumSeeds: seeds,
		TorrentFiles:    files,
		TorrentSize:     int(sizeBytes),
		Languages:       languages,
		Episodes:        episodes,
		Seasons:         seasons,
		InsertedAt:      insertedAt,
	}

	year := ""
	if m := yearPattern.FindString(strings.TrimSpace(raw.Year)); m != "" {
		year = m
	}

	return parsedCandidate{
		item:          item,
		originalTitle: strings.TrimSpace(raw.OriginalTitle),
		year:          year,
		infoHash:      infoHash,
	}, true
}

var (
	imdbPattern       = regexp.MustCompile(`(?i)tt\d{4,10}`)
	humanSizePattern  = regexp.MustCompile(`(?i)^\s*(\d+(?:[.,]\d+)?)\s*(b|bytes?|kb|kib|mb|mib|gb|gib|tb|tib)\s*$`)
	btihQueryPattern  = regexp.MustCompile(`(?i)xt=urn:btih:([^&\s]+)`)
	hexHashPattern    = regexp.MustCompile(`^[0-9a-fA-F]{40}$`)
	b32HashPattern    = regexp.MustCompile(`^[A-Za-z2-7]{32}$`)
	sePattern         = regexp.MustCompile(`(?i)\bS(\d{1,2})E(\d{1,3})(?:-(\d{1,3}))?\b`)
	seasonOnlyPattern = regexp.MustCompile(`(?i)\bS(\d{1,2})\b`)
	ptSeasonPattern   = regexp.MustCompile(`(?i)(?:\b(\d{1,2})[ªºa]?\s*Temporada\b|\bTemporada\s*(\d{1,2})\b)`)
	urlSeasonPattern  = regexp.MustCompile(`(?i)(?:^|[-_/])(\d{1,2})a?-temporada(?:[-_/]|$)|temporada-(\d{1,2})(?:[-_/]|$)`)
	yearPattern       = regexp.MustCompile(`\b(?:19\d{2}|20\d{2})\b`)
	langParenSuffix   = regexp.MustCompile(`(?i)\s*\((?:brazilian|eng|spa|fra|deu|ita|jpn|kor|chi|rus|por)(?:\s*,\s*(?:brazilian|eng|spa|fra|deu|ita|jpn|kor|chi|rus|por))*\)\s*$`)
	tvHintPattern     = regexp.MustCompile(`(?i)(?:/tv-shows/|-temporada\b|\btemporada\b|\bEpis[oó]dio\b|\bS\d{1,2}\b)`)
)

func ExtractIMDBID(raw string) string {
	m := imdbPattern.FindString(raw)
	return strings.ToLower(m)
}

func ParseHumanSize(raw string) int64 {
	matches := humanSizePattern.FindStringSubmatch(raw)
	if len(matches) != 3 {
		return 0
	}
	numStr := strings.ReplaceAll(matches[1], ",", ".")
	val, err := strconv.ParseFloat(numStr, 64)
	if err != nil || val <= 0 {
		return 0
	}
	unit := strings.ToLower(matches[2])
	var mult float64 = 1
	switch {
	case strings.HasPrefix(unit, "k"):
		mult = 1024
	case strings.HasPrefix(unit, "m"):
		mult = 1024 * 1024
	case strings.HasPrefix(unit, "g"):
		mult = 1024 * 1024 * 1024
	case strings.HasPrefix(unit, "t"):
		mult = 1024 * 1024 * 1024 * 1024
	}
	return int64(val*mult + 0.5)
}

func normalizeHashCandidate(candidate string) string {
	clean := strings.TrimSpace(candidate)
	if clean == "" {
		return ""
	}
	lower := strings.ToLower(clean)
	if idx := strings.LastIndex(lower, "urn:btih:"); idx != -1 {
		clean = clean[idx+len("urn:btih:"):]
	}
	if ampIdx := strings.IndexByte(clean, '&'); ampIdx != -1 {
		clean = clean[:ampIdx]
	}
	clean = strings.TrimSpace(clean)
	if hexHashPattern.MatchString(clean) {
		return strings.ToLower(clean)
	}
	upper := strings.ToUpper(strings.TrimRight(clean, "="))
	if b32HashPattern.MatchString(upper) {
		if decoded, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(upper); err == nil && len(decoded) == 20 {
			return hex.EncodeToString(decoded)
		}
	}
	return ""
}

func ExtractInfoHash(magnetURI string, fallbackHash string) string {
	if h := normalizeHashCandidate(fallbackHash); h != "" {
		return h
	}
	if h := normalizeHashCandidate(magnetURI); h != "" {
		return h
	}
	if matches := btihQueryPattern.FindStringSubmatch(magnetURI); len(matches) == 2 {
		unescaped, err := url.QueryUnescape(matches[1])
		if err != nil {
			unescaped = matches[1]
		}
		if h := normalizeHashCandidate(unescaped); h != "" {
			return h
		}
	}
	return ""
}

func ExtractProviderSlugFromURL(detailsURL string) string {
	raw := strings.TrimSpace(detailsURL)
	if raw == "" {
		return "torrent-indexer"
	}
	host := strings.ToLower(raw)
	if parsed, err := url.Parse(raw); err == nil && parsed.Hostname() != "" {
		host = strings.ToLower(parsed.Hostname())
	}
	host = strings.TrimPrefix(host, "www.")
	switch {
	case host == "":
		return "torrent-indexer"
	case strings.Contains(host, "comando"):
		return "comando-torrents"
	case strings.Contains(host, "bludv"):
		return "bludv"
	case strings.Contains(host, "torrentdosfilmes") || strings.Contains(host, "torrent-dos-filmes"):
		return "torrent-dos-filmes"
	case strings.Contains(host, "redetorrent") || strings.Contains(host, "rede-torrent"):
		return "rede-torrent"
	case strings.Contains(host, "vacatorrent"):
		return "vaca-torrent"
	case strings.Contains(host, "starckfilmes") || strings.Contains(host, "starck-filmes"):
		return "starck-filmes"
	case strings.Contains(host, "filmetorrent") || strings.Contains(host, "filmestorrent") || strings.Contains(host, "filme-torrent"):
		return "filme-torrent"
	case strings.Contains(host, "lapumia"):
		return "lapumia"
	case strings.Contains(host, "ondebaixa"):
		return "onde-baixa"
	case strings.Contains(host, "hdrtorrent"):
		return "hdrtorrents"
	case strings.Contains(host, "semtorrent"):
		return "sem-torrent"
	default:
		return "torrent-indexer"
	}
}

func mapAudioLabelsToLanguages(audio []string, releaseText string) []string {
	seen := make(map[string]struct{})
	out := make([]string, 0, len(audio)+2)
	add := func(code string) {
		if code == "" {
			return
		}
		if _, ok := seen[code]; !ok {
			seen[code] = struct{}{}
			out = append(out, code)
		}
	}

	mappings := []struct {
		needle string
		code   string
	}{
		{"portugues", "pt-BR"},
		{"brazilian", "pt-BR"},
		{"pt br", "pt-BR"},
		{"dublado", "pt-BR"},
		{"nacional", "pt-BR"},
		{"ingles", "en"},
		{"english", "en"},
		{"eng", "en"},
		{"espanhol", "es"},
		{"spanish", "es"},
		{"spa", "es"},
		{"frances", "fr"},
		{"french", "fr"},
		{"fra", "fr"},
		{"alemao", "de"},
		{"german", "de"},
		{"deu", "de"},
		{"italiano", "it"},
		{"italian", "it"},
		{"ita", "it"},
		{"japones", "ja"},
		{"japanese", "ja"},
		{"jpn", "ja"},
		{"coreano", "ko"},
		{"korean", "ko"},
		{"kor", "ko"},
		{"mandarim", "zh"},
		{"chines", "zh"},
		{"chi", "zh"},
		{"russo", "ru"},
		{"russian", "ru"},
		{"rus", "ru"},
	}

	for _, raw := range audio {
		norm := foldAndClean(raw)
		if norm == "" {
			continue
		}
		for _, m := range mappings {
			if norm == m.needle || strings.Contains(norm, m.needle) {
				add(m.code)
				break
			}
		}
	}

	foldedRelease := foldAndClean(releaseText)
	if foldedRelease != "" {
		words := make(map[string]struct{})
		for _, w := range strings.Fields(foldedRelease) {
			words[w] = struct{}{}
		}
		for _, tag := range []string{"dual", "dublado", "nacional", "brazilian", "pt"} {
			if _, ok := words[tag]; ok {
				add("pt-BR")
				break
			}
		}
		for _, tag := range []string{"dual", "eng", "english"} {
			if _, ok := words[tag]; ok {
				add("en")
				break
			}
		}
	}

	return out
}

func extractSeasonsAndEpisodes(title, originalTitle, detailsURL string) ([]int, []searchApplication.Episode) {
	seasonSet := make(map[int]struct{})
	episodeSeen := make(map[string]struct{})
	var episodes []searchApplication.Episode

	for _, text := range []string{title, originalTitle} {
		if text == "" {
			continue
		}
		for _, m := range sePattern.FindAllStringSubmatch(text, -1) {
			s, err1 := strconv.Atoi(m[1])
			eStart, err2 := strconv.Atoi(m[2])
			eEnd := eStart
			if m[3] != "" {
				if parsedEnd, err3 := strconv.Atoi(m[3]); err3 == nil {
					eEnd = parsedEnd
				}
			}
			if err1 == nil && s > 0 {
				seasonSet[s] = struct{}{}
			}
			if err1 == nil && err2 == nil && s > 0 && eStart > 0 {
				if eEnd > eStart+30 {
					eEnd = eStart + 30
				}
				for ep := eStart; ep <= eEnd; ep++ {
					key := strconv.Itoa(s) + ":" + strconv.Itoa(ep)
					if _, ok := episodeSeen[key]; !ok {
						episodeSeen[key] = struct{}{}
						episodes = append(episodes, searchApplication.Episode{Season: s, Episode: ep})
					}
				}
			}
		}
		for _, m := range seasonOnlyPattern.FindAllStringSubmatch(text, -1) {
			if s, err := strconv.Atoi(m[1]); err == nil && s > 0 && s < 60 {
				seasonSet[s] = struct{}{}
			}
		}
		for _, m := range ptSeasonPattern.FindAllStringSubmatch(text, -1) {
			raw := m[1]
			if raw == "" {
				raw = m[2]
			}
			if s, err := strconv.Atoi(raw); err == nil && s > 0 && s < 60 {
				seasonSet[s] = struct{}{}
			}
		}
	}

	if detailsURL != "" {
		for _, m := range urlSeasonPattern.FindAllStringSubmatch(detailsURL, -1) {
			raw := m[1]
			if raw == "" {
				raw = m[2]
			}
			if s, err := strconv.Atoi(raw); err == nil && s > 0 && s < 60 {
				seasonSet[s] = struct{}{}
			}
		}
	}

	seasons := make([]int, 0, len(seasonSet))
	for s := range seasonSet {
		seasons = append(seasons, s)
	}
	sort.Ints(seasons)
	return seasons, episodes
}

func inferMediaType(title, originalTitle, detailsURL string, seasons []int, episodes []searchApplication.Episode) string {
	if len(seasons) > 0 || len(episodes) > 0 {
		return "tv"
	}
	if tvHintPattern.MatchString(title + " " + originalTitle + " " + detailsURL) {
		return "tv"
	}
	return "movie"
}

func extractDNFromMagnet(magnetURI string) string {
	parsed, err := url.Parse(magnetURI)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(parsed.Query().Get("dn"))
}

func resolveMagnetXL(magnetURI string) int64 {
	parsed, err := url.Parse(magnetURI)
	if err != nil {
		return 0
	}
	val, err := strconv.ParseInt(strings.TrimSpace(parsed.Query().Get("xl")), 10, 64)
	if err != nil || val <= 0 {
		return 0
	}
	return val
}

func parseFlexibleTime(value string) (time.Time, error) {
	layouts := []string{
		time.RFC3339Nano,
		time.RFC3339,
		"2006-01-02 15:04:05.999999",
		"2006-01-02 15:04:05",
		"2006-01-02T15:04:05",
	}
	for _, layout := range layouts {
		if parsed, err := time.Parse(layout, value); err == nil {
			return parsed, nil
		}
	}
	return time.Time{}, fmt.Errorf("unsupported timestamp %q", value)
}

var stopwords = map[string]struct{}{
	"o": {}, "a": {}, "os": {}, "as": {}, "um": {}, "uma": {},
	"de": {}, "da": {}, "do": {}, "dos": {}, "das": {},
	"the": {}, "of": {}, "and": {}, "in": {}, "to": {},
}

func matchesTitleDetail(cand parsedCandidate, mediaType, cleanIMDB, title, originalTitle, year string) bool {
	if cleanIMDB != "" && cand.item.IMDBID != "" {
		return strings.EqualFold(cleanIMDB, cand.item.IMDBID)
	}

	normType := normalizeType(mediaType)
	if normType != "" && cand.item.ItemType != "" && normType != cand.item.ItemType {
		return false
	}

	cleanCandTitle := foldAndClean(langParenSuffix.ReplaceAllString(cand.item.TorrentName, ""))
	cleanCandOrig := foldAndClean(langParenSuffix.ReplaceAllString(cand.originalTitle, ""))
	releaseHay := foldAndClean(cand.item.TorrentName + " " + cand.originalTitle + " " + cand.item.MagnetDN)
	hayWords := make(map[string]struct{})
	for _, w := range strings.Fields(releaseHay) {
		hayWords[w] = struct{}{}
	}

	var targetTitles []string
	for _, t := range []string{title, originalTitle} {
		norm := foldAndClean(t)
		if len([]rune(norm)) >= 3 {
			targetTitles = append(targetTitles, norm)
		}
	}

	if len(targetTitles) == 0 {
		return cleanIMDB != "" && strings.EqualFold(cleanIMDB, cand.item.IMDBID)
	}

	titleMatched := false
	for _, target := range targetTitles {
		if cleanCandTitle == target || cleanCandOrig == target {
			titleMatched = true
			break
		}
		tokens := significantTokens(target)
		if len(tokens) == 0 {
			continue
		}
		allFound := true
		for _, tok := range tokens {
			if _, ok := hayWords[tok]; !ok {
				allFound = false
				break
			}
		}
		if allFound {
			titleMatched = true
			break
		}
	}
	if !titleMatched {
		return false
	}

	if normType == "movie" && len(year) == 4 {
		if targetYear, err := strconv.Atoi(year); err == nil {
			if yStr := yearPattern.FindString(cand.item.TorrentName + " " + cand.year); yStr != "" {
				if releaseYear, err := strconv.Atoi(yStr); err == nil {
					diff := releaseYear - targetYear
					if diff < -1 || diff > 1 {
						return false
					}
				}
			}
		}
	}

	return true
}

func significantTokens(norm string) []string {
	fields := strings.Fields(norm)
	out := make([]string, 0, len(fields))
	for _, f := range fields {
		if _, isStop := stopwords[f]; isStop {
			continue
		}
		if len([]rune(f)) >= 2 || isAllDigits(f) {
			out = append(out, f)
		}
	}
	if len(out) == 0 {
		return fields
	}
	return out
}

func isAllDigits(s string) bool {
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

func normalizeType(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "movie", "movies", "filme", "filmes":
		return "movie"
	case "tv", "series", "serie", "séries", "série", "anime", "show":
		return "tv"
	default:
		return ""
	}
}

func foldAndClean(input string) string {
	var b strings.Builder
	b.Grow(len(input))
	lastSpace := true
	for _, r := range strings.ToLower(input) {
		switch r {
		case 'á', 'à', 'â', 'ã', 'ä', 'å':
			r = 'a'
		case 'é', 'è', 'ê', 'ë':
			r = 'e'
		case 'í', 'ì', 'î', 'ï':
			r = 'i'
		case 'ó', 'ò', 'ô', 'õ', 'ö', 'ø':
			r = 'o'
		case 'ú', 'ù', 'û', 'ü':
			r = 'u'
		case 'ç':
			r = 'c'
		case 'ñ':
			r = 'n'
		case 'ý', 'ÿ':
			r = 'y'
		}
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(r)
			lastSpace = false
		} else if !lastSpace {
			b.WriteByte(' ')
			lastSpace = true
		}
	}
	return strings.TrimSpace(b.String())
}
