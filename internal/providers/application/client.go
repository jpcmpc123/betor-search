package application

import (
	"context"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	searchApplication "betor-search/internal/search/application"
	torrentindexerApplication "betor-search/internal/torrentindexer/application"
)

const (
	DefaultNyaaURL    = "https://nyaa.si"
	DefaultEZTVURL    = "https://eztvx.to"
	DefaultYTSURL     = "https://yts.pw"
	DefaultAPIBayURL  = "https://apibay.org"
	defaultTimeout    = 8 * time.Second
	defaultCacheTTL   = 5 * time.Minute
	defaultFailWindow = 2 * time.Minute
)

var defaultPublicTrackers = []string{
	"udp://tracker.opentrackr.org:1337/announce",
	"udp://open.stealth.si:80/announce",
	"udp://tracker.torrent.eu.org:451/announce",
	"udp://exodus.desync.com:6969/announce",
	"udp://tracker.bittor.pw:1337/announce",
}

type ProviderStatus struct {
	Nyaa      bool   `json:"nyaa"`
	EZTV      bool   `json:"eztv"`
	YTS       bool   `json:"yts"`
	APIBay    bool   `json:"apibay"`
	DFIndexer bool   `json:"dfindexer"`
	DFURL     string `json:"dfindexer_url,omitempty"`
}

type Options struct {
	Enabled                  *bool
	NyaaEnabled              *bool
	EZTVEnabled              *bool
	YTSEnabled               *bool
	APIBayEnabled            *bool
	NyaaBaseURL              string
	EZTVBaseURL              string
	YTSBaseURL               string
	APIBayBaseURL            string
	DFIndexerURL             string
	DFIndexerScrapers        []string
	DFIndexerUseFlareSolverr bool
	Timeout                  time.Duration
	CacheTTL                 time.Duration
	HTTPClient               *http.Client
}

type cacheEntry struct {
	items     []searchApplication.Item
	expiresAt time.Time
}

type Client struct {
	enabled        bool
	nyaaEnabled    bool
	eztvEnabled    bool
	ytsEnabled     bool
	apibayEnabled  bool
	nyaaBaseURL    string
	eztvBaseURL    string
	ytsBaseURL     string
	apibayBaseURL  string
	dfURL          string
	dfScrapers     []string
	dfFlareSolverr bool
	httpClient     *http.Client
	cacheTTL       time.Duration

	mu        sync.Mutex
	cache     map[string]cacheEntry
	failUntil map[string]time.Time
}

func envBool(key string, fallback bool) bool {
	raw, ok := os.LookupEnv(key)
	if !ok {
		return fallback
	}
	v := strings.ToLower(strings.TrimSpace(raw))
	if v == "" {
		return fallback
	}
	return v != "false" && v != "0" && v != "no" && v != "off"
}

func NewClientFromEnv() *Client {
	scrapersRaw := strings.TrimSpace(os.Getenv("DFINDEXER_SCRAPERS"))
	var scrapers []string
	if scrapersRaw != "" {
		for _, part := range strings.Split(scrapersRaw, ",") {
			if s := strings.TrimSpace(part); s != "" {
				scrapers = append(scrapers, s)
			}
		}
	}
	timeout := defaultTimeout
	if msRaw := strings.TrimSpace(os.Getenv("EXTRA_PROVIDERS_TIMEOUT_MS")); msRaw != "" {
		if ms, err := strconv.Atoi(msRaw); err == nil && ms > 0 {
			timeout = time.Duration(ms) * time.Millisecond
		}
	}
	master := envBool("EXTRA_PROVIDERS_ENABLED", true)
	nyaa := envBool("NYAA_ENABLED", true)
	eztv := envBool("EZTV_ENABLED", true)
	yts := envBool("YTS_ENABLED", true)
	apibay := envBool("APIBAY_ENABLED", true)

	return NewClient(Options{
		Enabled:                  &master,
		NyaaEnabled:              &nyaa,
		EZTVEnabled:              &eztv,
		YTSEnabled:               &yts,
		APIBayEnabled:            &apibay,
		NyaaBaseURL:              os.Getenv("NYAA_URL"),
		EZTVBaseURL:              os.Getenv("EZTV_URL"),
		YTSBaseURL:               os.Getenv("YTS_URL"),
		APIBayBaseURL:            os.Getenv("APIBAY_URL"),
		DFIndexerURL:             os.Getenv("DFINDEXER_URL"),
		DFIndexerScrapers:        scrapers,
		DFIndexerUseFlareSolverr: envBool("DFINDEXER_USE_FLARESOLVERR", false),
		Timeout:                  timeout,
	})
}

func NewClient(opts Options) *Client {
	enabled := true
	if opts.Enabled != nil {
		enabled = *opts.Enabled
	}
	nyaaEnabled := true
	if opts.NyaaEnabled != nil {
		nyaaEnabled = *opts.NyaaEnabled
	}
	eztvEnabled := true
	if opts.EZTVEnabled != nil {
		eztvEnabled = *opts.EZTVEnabled
	}
	ytsEnabled := true
	if opts.YTSEnabled != nil {
		ytsEnabled = *opts.YTSEnabled
	}
	apibayEnabled := true
	if opts.APIBayEnabled != nil {
		apibayEnabled = *opts.APIBayEnabled
	}

	nyaaURL := cleanBaseURL(opts.NyaaBaseURL, DefaultNyaaURL)
	eztvURL := cleanBaseURL(opts.EZTVBaseURL, DefaultEZTVURL)
	ytsURL := cleanBaseURL(opts.YTSBaseURL, DefaultYTSURL)
	apibayURL := cleanBaseURL(opts.APIBayBaseURL, DefaultAPIBayURL)
	dfURL := strings.TrimRight(strings.TrimSpace(opts.DFIndexerURL), "/")

	scrapers := opts.DFIndexerScrapers
	if len(scrapers) == 0 && dfURL != "" {
		scrapers = []string{"torrentclaw", "starck", "rede", "comando"}
	}

	timeout := opts.Timeout
	if timeout <= 0 {
		timeout = defaultTimeout
	}
	cacheTTL := opts.CacheTTL
	if cacheTTL <= 0 {
		cacheTTL = defaultCacheTTL
	}
	httpClient := opts.HTTPClient
	if httpClient == nil {
		httpClient = &http.Client{Timeout: timeout}
	}

	return &Client{
		enabled:        enabled,
		nyaaEnabled:    enabled && nyaaEnabled,
		eztvEnabled:    enabled && eztvEnabled,
		ytsEnabled:     enabled && ytsEnabled,
		apibayEnabled:  enabled && apibayEnabled,
		nyaaBaseURL:    nyaaURL,
		eztvBaseURL:    eztvURL,
		ytsBaseURL:     ytsURL,
		apibayBaseURL:  apibayURL,
		dfURL:          dfURL,
		dfScrapers:     scrapers,
		dfFlareSolverr: opts.DFIndexerUseFlareSolverr,
		httpClient:     httpClient,
		cacheTTL:       cacheTTL,
		cache:          make(map[string]cacheEntry),
		failUntil:      make(map[string]time.Time),
	}
}

func cleanBaseURL(raw, fallback string) string {
	trimmed := strings.TrimRight(strings.TrimSpace(raw), "/")
	if trimmed == "" {
		return fallback
	}
	return trimmed
}

func (c *Client) Enabled() bool {
	if c == nil || !c.enabled {
		return false
	}
	return c.nyaaEnabled || c.eztvEnabled || c.ytsEnabled || c.apibayEnabled || c.dfURL != ""
}

func (c *Client) Status() ProviderStatus {
	if c == nil || !c.enabled {
		return ProviderStatus{}
	}
	return ProviderStatus{
		Nyaa:      c.nyaaEnabled,
		EZTV:      c.eztvEnabled,
		YTS:       c.ytsEnabled,
		APIBay:    c.apibayEnabled,
		DFIndexer: c.dfURL != "",
		DFURL:     c.dfURL,
	}
}

func (c *Client) isCoolingDown(provider string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	until, ok := c.failUntil[provider]
	return ok && time.Now().Before(until)
}

func (c *Client) markFailed(provider string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.failUntil[provider] = time.Now().Add(defaultFailWindow)
}

func (c *Client) clearFailure(provider string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	delete(c.failUntil, provider)
}

func (c *Client) getCached(key string) ([]searchApplication.Item, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	entry, ok := c.cache[key]
	if !ok || time.Now().After(entry.expiresAt) {
		return nil, false
	}
	out := make([]searchApplication.Item, len(entry.items))
	copy(out, entry.items)
	return out, true
}

func (c *Client) setCached(key string, items []searchApplication.Item) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.cache) > 400 {
		for k, v := range c.cache {
			if time.Now().After(v.expiresAt) {
				delete(c.cache, k)
			}
		}
	}
	copied := make([]searchApplication.Item, len(items))
	copy(copied, items)
	c.cache[key] = cacheEntry{
		items:     copied,
		expiresAt: time.Now().Add(c.cacheTTL),
	}
}

func BuildMagnetURI(infoHash, name string, extraTrackers ...string) string {
	cleanHash := strings.ToLower(strings.TrimSpace(infoHash))
	if cleanHash == "" {
		return ""
	}
	var b strings.Builder
	b.WriteString("magnet:?xt=urn:btih:")
	b.WriteString(cleanHash)
	if cleanName := strings.TrimSpace(name); cleanName != "" {
		b.WriteString("&dn=")
		b.WriteString(url.QueryEscape(cleanName))
	}
	seen := make(map[string]struct{})
	addTr := func(tr string) {
		t := strings.TrimSpace(tr)
		if t == "" {
			return
		}
		if _, ok := seen[t]; ok {
			return
		}
		seen[t] = struct{}{}
		b.WriteString("&tr=")
		b.WriteString(url.QueryEscape(t))
	}
	for _, tr := range extraTrackers {
		addTr(tr)
	}
	for _, tr := range defaultPublicTrackers {
		addTr(tr)
	}
	return b.String()
}

func (c *Client) fetchBytes(ctx context.Context, providerKey, targetURL string) ([]byte, int, error) {
	if c.isCoolingDown(providerKey) {
		return nil, 0, fmt.Errorf("%s in cooldown", providerKey)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("Accept", "application/json, application/xml, text/xml, */*")
	req.Header.Set("User-Agent", "betor-search/1.0")

	resp, err := c.httpClient.Do(req)
	if err != nil {
		c.markFailed(providerKey)
		return nil, 0, err
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		c.markFailed(providerKey)
		return nil, resp.StatusCode, err
	}
	if resp.StatusCode >= 500 || resp.StatusCode == http.StatusTooManyRequests {
		c.markFailed(providerKey)
		return body, resp.StatusCode, fmt.Errorf("%s returned HTTP %d", providerKey, resp.StatusCode)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return body, resp.StatusCode, fmt.Errorf("%s returned HTTP %d", providerKey, resp.StatusCode)
	}
	c.clearFailure(providerKey)
	return body, resp.StatusCode, nil
}

// --- Nyaa RSS ---

type nyaaRSS struct {
	Channel struct {
		Items []nyaaRSSItem `xml:"item"`
	} `xml:"channel"`
}

type nyaaRSSItem struct {
	Title      string `xml:"title"`
	Link       string `xml:"link"`
	GUID       string `xml:"guid"`
	PubDate    string `xml:"pubDate"`
	Seeders    int    `xml:"seeders"`
	Leechers   int    `xml:"leechers"`
	InfoHash   string `xml:"infoHash"`
	Size       string `xml:"size"`
	CategoryID string `xml:"categoryId"`
}

func ParseNyaaRSS(xmlBytes []byte, limit int) ([]searchApplication.Item, error) {
	var feed nyaaRSS
	if err := xml.Unmarshal(xmlBytes, &feed); err != nil {
		return nil, err
	}
	out := make([]searchApplication.Item, 0, len(feed.Channel.Items))
	for _, entry := range feed.Channel.Items {
		title := strings.TrimSpace(entry.Title)
		if title == "" {
			continue
		}
		magnet := ""
		if strings.HasPrefix(strings.ToLower(strings.TrimSpace(entry.Link)), "magnet:") {
			magnet = strings.TrimSpace(entry.Link)
		}
		hash := torrentindexerApplication.ExtractInfoHash(magnet, entry.InfoHash)
		if hash == "" && magnet == "" {
			continue
		}
		if magnet == "" {
			magnet = BuildMagnetURI(hash, title)
		}
		providerURL := strings.TrimSpace(entry.GUID)
		if providerURL == "" && !strings.HasPrefix(strings.ToLower(entry.Link), "magnet:") {
			providerURL = strings.TrimSpace(entry.Link)
		}
		sizeBytes := torrentindexerApplication.ParseHumanSize(entry.Size)
		ts := parseFlexibleTime(entry.PubDate)
		langs := inferAudioLanguages(title)

		id := "nyaa:" + hash
		if hash == "" {
			id = "nyaa:" + strconv.Itoa(len(out)+1)
		}

		out = append(out, searchApplication.Item{
			ID:              id,
			ItemType:        "tv",
			ProviderSlug:    "nyaa",
			ProviderURL:     providerURL,
			TorrentName:     title,
			MagnetURI:       magnet,
			MagnetDN:        title,
			MagnetXT:        hash,
			Languages:       langs,
			TorrentSize:     int(sizeBytes),
			TorrentNumSeeds: entry.Seeders,
			TorrentNumPeers: entry.Leechers,
			InsertedAt:      ts,
			UpdatedAt:       ts,
		})
		if limit > 0 && len(out) >= limit {
			break
		}
	}
	return out, nil
}

func (c *Client) searchNyaa(ctx context.Context, query string, limit int) []searchApplication.Item {
	if !c.nyaaEnabled {
		return nil
	}
	cleanQ := strings.TrimSpace(query)
	if cleanQ == "" {
		return nil
	}
	cacheKey := fmt.Sprintf("nyaa:%s:%d", strings.ToLower(cleanQ), limit)
	if cached, ok := c.getCached(cacheKey); ok {
		return cached
	}
	u := fmt.Sprintf("%s/?page=rss&c=1_0&q=%s", c.nyaaBaseURL, url.QueryEscape(cleanQ))
	body, _, err := c.fetchBytes(ctx, "nyaa", u)
	if err != nil {
		return nil
	}
	items, err := ParseNyaaRSS(body, limit)
	if err != nil {
		return nil
	}
	c.setCached(cacheKey, items)
	return items
}

// --- EZTV (TV by IMDb) ---

type eztvResponse struct {
	Torrents []eztvTorrent `json:"torrents"`
}

type eztvTorrent struct {
	ID         json.RawMessage `json:"id"`
	Hash       string          `json:"hash"`
	IMDBID     string          `json:"imdb_id"`
	Title      string          `json:"title"`
	Filename   string          `json:"filename"`
	TorrentURL string          `json:"torrent_url"`
	MagnetURL  string          `json:"magnet_url"`
	Season     string          `json:"season"`
	Episode    string          `json:"episode"`
	Seeds      int             `json:"seeds"`
	Peers      int             `json:"peers"`
	SizeBytes  json.RawMessage `json:"size_bytes"`
	DateUnix   int64           `json:"date_released_unix"`
}

func (c *Client) searchEZTVByIMDB(ctx context.Context, imdbID string, limit int) []searchApplication.Item {
	if !c.eztvEnabled {
		return nil
	}
	digits := strings.TrimPrefix(strings.ToLower(strings.TrimSpace(imdbID)), "tt")
	digits = strings.TrimFunc(digits, func(r rune) bool { return r < '0' || r > '9' })
	if digits == "" {
		return nil
	}
	if limit <= 0 || limit > 100 {
		limit = 50
	}
	cacheKey := fmt.Sprintf("eztv:%s:%d", digits, limit)
	if cached, ok := c.getCached(cacheKey); ok {
		return cached
	}
	u := fmt.Sprintf("%s/api/get-torrents?imdb_id=%s&limit=%d", c.eztvBaseURL, url.QueryEscape(digits), limit)
	body, _, err := c.fetchBytes(ctx, "eztv", u)
	if err != nil {
		return nil
	}
	var payload eztvResponse
	if err := json.Unmarshal(body, &payload); err != nil {
		return nil
	}
	normIMDB := "tt" + digits
	out := make([]searchApplication.Item, 0, len(payload.Torrents))
	for _, t := range payload.Torrents {
		title := strings.TrimSpace(t.Title)
		if title == "" {
			title = strings.TrimSpace(t.Filename)
		}
		hash := torrentindexerApplication.ExtractInfoHash(t.MagnetURL, t.Hash)
		magnet := strings.TrimSpace(t.MagnetURL)
		if magnet == "" && hash != "" {
			magnet = BuildMagnetURI(hash, title)
		}
		if title == "" || magnet == "" {
			continue
		}
		sizeBytes := parseJSONInt64(t.SizeBytes)
		ts := time.Now().UTC()
		if t.DateUnix > 0 {
			ts = time.Unix(t.DateUnix, 0).UTC()
		}
		var seasons []int
		if sNum, err := strconv.Atoi(strings.TrimSpace(t.Season)); err == nil && sNum > 0 {
			seasons = []int{sNum}
		}
		var episodes []searchApplication.Episode
		if eNum, err := strconv.Atoi(strings.TrimSpace(t.Episode)); err == nil && eNum > 0 {
			sNum := 1
			if len(seasons) > 0 {
				sNum = seasons[0]
			}
			episodes = []searchApplication.Episode{{Season: sNum, Episode: eNum}}
		}
		out = append(out, searchApplication.Item{
			ID:              "eztv:" + firstNonEmpty(hash, cleanRawString(t.ID)),
			ItemType:        "tv",
			IMDBID:          normIMDB,
			ProviderSlug:    "eztv",
			ProviderURL:     strings.TrimSpace(t.TorrentURL),
			TorrentName:     title,
			MagnetURI:       magnet,
			MagnetDN:        title,
			MagnetXT:        hash,
			Languages:       inferEnglishFallback(title),
			Seasons:         seasons,
			Episodes:        episodes,
			TorrentSize:     int(sizeBytes),
			TorrentNumSeeds: t.Seeds,
			TorrentNumPeers: t.Peers,
			InsertedAt:      ts,
			UpdatedAt:       ts,
		})
	}
	c.setCached(cacheKey, out)
	return out
}

// --- YTS (Movies) ---

type ytsResponse struct {
	Data struct {
		Movies []ytsMovie `json:"movies"`
	} `json:"data"`
}

type ytsMovie struct {
	Title    string       `json:"title"`
	Year     int          `json:"year"`
	IMDBCode string       `json:"imdb_code"`
	URL      string       `json:"url"`
	Torrents []ytsTorrent `json:"torrents"`
}

type ytsTorrent struct {
	Hash         string `json:"hash"`
	URL          string `json:"url"`
	Quality      string `json:"quality"`
	Type         string `json:"type"`
	Seeds        int    `json:"seeds"`
	Peers        int    `json:"peers"`
	SizeBytes    int64  `json:"size_bytes"`
	DateUploaded string `json:"date_uploaded"`
}

func (c *Client) searchYTS(ctx context.Context, query string, limit int) []searchApplication.Item {
	if !c.ytsEnabled {
		return nil
	}
	cleanQ := strings.TrimSpace(query)
	if cleanQ == "" {
		return nil
	}
	cacheKey := fmt.Sprintf("yts:%s:%d", strings.ToLower(cleanQ), limit)
	if cached, ok := c.getCached(cacheKey); ok {
		return cached
	}
	u := fmt.Sprintf("%s/api/v2/list_movies.json?query_term=%s&limit=20", c.ytsBaseURL, url.QueryEscape(cleanQ))
	body, _, err := c.fetchBytes(ctx, "yts", u)
	if err != nil {
		return nil
	}
	var payload ytsResponse
	if err := json.Unmarshal(body, &payload); err != nil {
		return nil
	}
	var out []searchApplication.Item
	for _, m := range payload.Data.Movies {
		for _, t := range m.Torrents {
			hash := torrentindexerApplication.ExtractInfoHash("", t.Hash)
			if hash == "" {
				continue
			}
			yearPart := ""
			if m.Year > 0 {
				yearPart = " " + strconv.Itoa(m.Year)
			}
			relName := strings.TrimSpace(fmt.Sprintf("%s%s %s %s YTS", m.Title, yearPart, t.Quality, t.Type))
			magnet := BuildMagnetURI(hash, relName)
			ts := parseFlexibleTime(t.DateUploaded)
			out = append(out, searchApplication.Item{
				ID:              "yts:" + hash,
				ItemType:        "movie",
				IMDBID:          torrentindexerApplication.ExtractIMDBID(m.IMDBCode),
				ProviderSlug:    "yts",
				ProviderURL:     firstNonEmpty(t.URL, m.URL),
				TorrentName:     relName,
				MagnetURI:       magnet,
				MagnetDN:        relName,
				MagnetXT:        hash,
				Languages:       []string{"en"},
				TorrentSize:     int(t.SizeBytes),
				TorrentNumSeeds: t.Seeds,
				TorrentNumPeers: t.Peers,
				InsertedAt:      ts,
				UpdatedAt:       ts,
			})
			if limit > 0 && len(out) >= limit {
				c.setCached(cacheKey, out)
				return out
			}
		}
	}
	c.setCached(cacheKey, out)
	return out
}

// --- APIBay ---

type apibayItem struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	InfoHash string `json:"info_hash"`
	Leechers string `json:"leechers"`
	Seeders  string `json:"seeders"`
	Size     string `json:"size"`
	Added    string `json:"added"`
	IMDB     string `json:"imdb"`
	Category string `json:"category"`
}

func (c *Client) searchAPIBay(ctx context.Context, query string, limit int) []searchApplication.Item {
	if !c.apibayEnabled {
		return nil
	}
	cleanQ := strings.TrimSpace(query)
	if cleanQ == "" {
		return nil
	}
	cacheKey := fmt.Sprintf("apibay:%s:%d", strings.ToLower(cleanQ), limit)
	if cached, ok := c.getCached(cacheKey); ok {
		return cached
	}
	u := fmt.Sprintf("%s/q.php?q=%s&cat=200", c.apibayBaseURL, url.QueryEscape(cleanQ))
	body, _, err := c.fetchBytes(ctx, "apibay", u)
	if err != nil {
		return nil
	}
	var rows []apibayItem
	if err := json.Unmarshal(body, &rows); err != nil {
		return nil
	}
	out := make([]searchApplication.Item, 0, len(rows))
	for _, r := range rows {
		if r.ID == "0" || strings.EqualFold(strings.TrimSpace(r.Name), "No results returned") {
			continue
		}
		cat := strings.TrimSpace(r.Category)
		if cat != "" && !strings.HasPrefix(cat, "2") {
			continue
		}
		hash := torrentindexerApplication.ExtractInfoHash("", r.InfoHash)
		name := strings.TrimSpace(r.Name)
		if hash == "" || name == "" {
			continue
		}
		seeds, _ := strconv.Atoi(strings.TrimSpace(r.Seeders))
		peers, _ := strconv.Atoi(strings.TrimSpace(r.Leechers))
		sizeBytes, _ := strconv.ParseInt(strings.TrimSpace(r.Size), 10, 64)
		addedSec, _ := strconv.ParseInt(strings.TrimSpace(r.Added), 10, 64)
		ts := time.Now().UTC()
		if addedSec > 0 {
			ts = time.Unix(addedSec, 0).UTC()
		}
		itemType := "movie"
		if strings.HasPrefix(strings.TrimSpace(r.Category), "205") ||
			strings.HasPrefix(strings.TrimSpace(r.Category), "208") ||
			hasEpisodeToken(name) {
			itemType = "tv"
		}
		out = append(out, searchApplication.Item{
			ID:              "apibay:" + hash,
			ItemType:        itemType,
			IMDBID:          torrentindexerApplication.ExtractIMDBID(r.IMDB),
			ProviderSlug:    "apibay",
			ProviderURL:     "https://thepiratebay.org/description.php?id=" + url.QueryEscape(r.ID),
			TorrentName:     name,
			MagnetURI:       BuildMagnetURI(hash, name),
			MagnetDN:        name,
			MagnetXT:        hash,
			Languages:       inferEnglishFallback(name),
			TorrentSize:     int(sizeBytes),
			TorrentNumSeeds: seeds,
			TorrentNumPeers: peers,
			InsertedAt:      ts,
			UpdatedAt:       ts,
		})
		if limit > 0 && len(out) >= limit {
			break
		}
	}
	c.setCached(cacheKey, out)
	return out
}

// --- Optional DFlexy/dfindexer ---

type dfIndexerResponse struct {
	Results []dfIndexerItem `json:"results"`
}

type dfIndexerItem struct {
	Title         string          `json:"title"`
	OriginalTitle string          `json:"original_title"`
	Details       string          `json:"details"`
	MagnetLink    string          `json:"magnet_link"`
	InfoHash      string          `json:"info_hash"`
	Size          string          `json:"size"`
	SeedCount     int             `json:"seed_count"`
	LeechCount    int             `json:"leech_count"`
	Date          string          `json:"date"`
	IMDB          string          `json:"imdb"`
	Audio         json.RawMessage `json:"audio"`
}

func (c *Client) searchDFIndexer(ctx context.Context, query string, limit int) []searchApplication.Item {
	if c.dfURL == "" {
		return nil
	}
	cleanQ := strings.TrimSpace(query)
	if cleanQ == "" {
		return nil
	}
	cacheKey := fmt.Sprintf("dfindexer:%s:%d", strings.ToLower(cleanQ), limit)
	if cached, ok := c.getCached(cacheKey); ok {
		return cached
	}

	endpoints := []string{fmt.Sprintf("%s/indexer?q=%s", c.dfURL, url.QueryEscape(cleanQ))}
	if c.dfFlareSolverr {
		endpoints[0] += "&use_flaresolverr=true"
	}

	var out []searchApplication.Item
	for _, ep := range endpoints {
		body, _, err := c.fetchBytes(ctx, "dfindexer", ep)
		if err != nil {
			continue
		}
		var payload dfIndexerResponse
		if err := json.Unmarshal(body, &payload); err != nil {
			continue
		}
		for _, raw := range payload.Results {
			title := firstNonEmpty(raw.Title, raw.OriginalTitle)
			magnet := strings.TrimSpace(raw.MagnetLink)
			hash := torrentindexerApplication.ExtractInfoHash(magnet, raw.InfoHash)
			if title == "" || (magnet == "" && hash == "") {
				continue
			}
			if magnet == "" {
				magnet = BuildMagnetURI(hash, title)
			}
			provSlug := torrentindexerApplication.ExtractProviderSlugFromURL(raw.Details)
			if provSlug == "" {
				provSlug = "dfindexer"
			}
			itemType := "movie"
			if hasEpisodeToken(title) {
				itemType = "tv"
			}
			out = append(out, searchApplication.Item{
				ID:              "df:" + firstNonEmpty(hash, strconv.Itoa(len(out)+1)),
				ItemType:        itemType,
				IMDBID:          torrentindexerApplication.ExtractIMDBID(raw.IMDB),
				ProviderSlug:    provSlug,
				ProviderURL:     strings.TrimSpace(raw.Details),
				TorrentName:     title,
				MagnetURI:       magnet,
				MagnetDN:        title,
				MagnetXT:        hash,
				Languages:       inferAudioLanguages(title + " " + string(raw.Audio)),
				TorrentSize:     int(torrentindexerApplication.ParseHumanSize(raw.Size)),
				TorrentNumSeeds: raw.SeedCount,
				TorrentNumPeers: raw.LeechCount,
				InsertedAt:      parseFlexibleTime(raw.Date),
				UpdatedAt:       parseFlexibleTime(raw.Date),
			})
			if limit > 0 && len(out) >= limit {
				break
			}
		}
		if len(out) > 0 {
			break
		}
	}
	c.setCached(cacheKey, out)
	return out
}

// --- Unified Search & Title Detail Lookups ---

func (c *Client) Search(ctx context.Context, query, mediaType string, limit int) ([]searchApplication.Item, error) {
	if !c.Enabled() {
		return nil, nil
	}
	cleanQ := strings.TrimSpace(query)
	if cleanQ == "" {
		return nil, nil
	}
	if limit <= 0 {
		limit = 60
	}

	var (
		wg  sync.WaitGroup
		mu  sync.Mutex
		all []searchApplication.Item
	)
	collect := func(items []searchApplication.Item) {
		if len(items) == 0 {
			return
		}
		mu.Lock()
		all = append(all, items...)
		mu.Unlock()
	}

	imdb := torrentindexerApplication.ExtractIMDBID(cleanQ)
	if imdb != "" {
		if mediaType != "movie" {
			wg.Add(1)
			go func() {
				defer wg.Done()
				collect(c.searchEZTVByIMDB(ctx, imdb, limit))
			}()
		}
		if mediaType != "tv" {
			wg.Add(1)
			go func() {
				defer wg.Done()
				collect(c.searchYTS(ctx, imdb, limit))
			}()
		}
	} else {
		wg.Add(1)
		go func() {
			defer wg.Done()
			collect(c.searchNyaa(ctx, cleanQ, 35))
		}()
		if mediaType != "tv" {
			wg.Add(1)
			go func() {
				defer wg.Done()
				collect(c.searchYTS(ctx, cleanQ, 25))
			}()
		}
	}

	wg.Add(1)
	go func() {
		defer wg.Done()
		collect(c.searchAPIBay(ctx, cleanQ, 35))
	}()

	if c.dfURL != "" {
		wg.Add(1)
		go func() {
			defer wg.Done()
			collect(c.searchDFIndexer(ctx, cleanQ, 40))
		}()
	}

	wg.Wait()
	if len(all) > limit {
		all = all[:limit]
	}
	return all, nil
}

func (c *Client) SearchForTitle(ctx context.Context, mediaType, imdbID, title, originalTitle, year string, limit int) ([]searchApplication.Item, error) {
	if !c.Enabled() {
		return nil, nil
	}
	if limit <= 0 {
		limit = 60
	}
	normIMDB := strings.ToLower(torrentindexerApplication.ExtractIMDBID(imdbID))
	cleanTitle := strings.TrimSpace(title)
	cleanOrig := strings.TrimSpace(originalTitle)
	titleQuery := cleanOrig
	if titleQuery == "" {
		titleQuery = cleanTitle
	}
	searchTextQuery := firstNonEmpty(normIMDB, titleQuery)

	var (
		wg      sync.WaitGroup
		mu      sync.Mutex
		batches [][]searchApplication.Item
	)
	push := func(items []searchApplication.Item) {
		if len(items) == 0 {
			return
		}
		mu.Lock()
		batches = append(batches, items)
		mu.Unlock()
	}

	if normIMDB != "" {
		if mediaType != "movie" {
			wg.Add(1)
			go func() {
				defer wg.Done()
				push(c.searchEZTVByIMDB(ctx, normIMDB, 50))
			}()
		}
		if mediaType != "tv" {
			wg.Add(1)
			go func() {
				defer wg.Done()
				push(c.searchYTS(ctx, normIMDB, 25))
			}()
		}
	}

	if searchTextQuery != "" {
		wg.Add(1)
		go func() {
			defer wg.Done()
			push(c.searchAPIBay(ctx, searchTextQuery, 35))
		}()
	}
	if titleQuery != "" {
		wg.Add(1)
		go func() {
			defer wg.Done()
			push(c.searchNyaa(ctx, titleQuery, 30))
		}()
	}
	if c.dfURL != "" && titleQuery != "" {
		wg.Add(1)
		go func() {
			defer wg.Done()
			push(c.searchDFIndexer(ctx, titleQuery, 30))
		}()
	}

	wg.Wait()

	var matched []searchApplication.Item
	seenHash := make(map[string]struct{})
	for _, batch := range batches {
		for _, item := range batch {
			itemIMDB := strings.ToLower(torrentindexerApplication.ExtractIMDBID(item.IMDBID))
			ok := false
			if normIMDB != "" && itemIMDB != "" {
				ok = itemIMDB == normIMDB
			} else if item.ProviderSlug == "eztv" && normIMDB != "" {
				ok = true
			} else {
				ok = matchesTitleCandidate(item.TorrentName, cleanTitle, cleanOrig, year)
			}
			if !ok {
				continue
			}
			hash := torrentindexerApplication.ExtractInfoHash(item.MagnetURI, item.MagnetXT)
			if hash != "" {
				if _, dup := seenHash[hash]; dup {
					continue
				}
				seenHash[hash] = struct{}{}
			}
			matched = append(matched, item)
			if len(matched) >= limit {
				return matched, nil
			}
		}
	}
	return matched, nil
}

// --- Helpers ---

var (
	episodeTokenRe = regexp.MustCompile(`(?i)\bS\d{1,2}(?:E\d{1,3})?\b`)
	yearTokenRe    = regexp.MustCompile(`\b(19\d{2}|20\d{2})\b`)
)

func hasEpisodeToken(s string) bool {
	return episodeTokenRe.MatchString(s)
}

func inferAudioLanguages(text string) []string {
	lower := strings.ToLower(text)
	hasPT := strings.Contains(lower, "pt-br") || strings.Contains(lower, "ptbr") || strings.Contains(lower, "portugu") || strings.Contains(lower, "dublado") || strings.Contains(lower, "nacional")
	hasDual := strings.Contains(lower, "dual")
	hasEN := strings.Contains(lower, "eng") || strings.Contains(lower, "english")
	hasJP := strings.Contains(lower, "jap") || strings.Contains(lower, "jpn")
	var out []string
	if hasPT || hasDual {
		out = append(out, "pt-BR")
	}
	if hasDual || hasEN {
		out = append(out, "en")
	}
	if hasJP {
		out = append(out, "ja")
	}
	if len(out) == 0 {
		out = append(out, "en")
	}
	return out
}

func inferEnglishFallback(name string) []string {
	lower := strings.ToLower(name)
	if strings.Contains(lower, "pt-br") || strings.Contains(lower, "dublado") || strings.Contains(lower, "dual") {
		return inferAudioLanguages(name)
	}
	return []string{"en"}
}

func normalizeWords(s string) []string {
	var b strings.Builder
	lastSpace := true
	for _, r := range strings.ToLower(s) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(r)
			lastSpace = false
		} else if !lastSpace {
			b.WriteByte(' ')
			lastSpace = true
		}
	}
	return strings.Fields(b.String())
}

func matchesTitleCandidate(releaseName, title, originalTitle, year string) bool {
	relWords := normalizeWords(releaseName)
	if len(relWords) == 0 {
		return false
	}
	wordSet := make(map[string]struct{}, len(relWords))
	for _, w := range relWords {
		wordSet[w] = struct{}{}
	}
	if year != "" {
		if m := yearTokenRe.FindStringSubmatch(releaseName); len(m) > 1 && m[1] != year {
			return false
		}
	}
	for _, candidate := range []string{title, originalTitle} {
		tokens := normalizeWords(candidate)
		if len(tokens) == 0 {
			continue
		}
		matched := 0
		for _, tok := range tokens {
			if _, ok := wordSet[tok]; ok {
				matched++
			}
		}
		if matched == len(tokens) {
			return true
		}
	}
	return false
}

func parseFlexibleTime(raw string) time.Time {
	s := strings.TrimSpace(raw)
	if s == "" {
		return time.Now().UTC()
	}
	layouts := []string{
		time.RFC3339,
		time.RFC1123Z,
		time.RFC1123,
		"2006-01-02 15:04:05",
		"2006-01-02T15:04:05",
		"2006-01-02",
	}
	for _, layout := range layouts {
		if t, err := time.Parse(layout, s); err == nil {
			return t.UTC()
		}
	}
	return time.Now().UTC()
}

func parseJSONInt64(raw json.RawMessage) int64 {
	s := strings.Trim(strings.TrimSpace(string(raw)), "\"")
	if s == "" || s == "null" {
		return 0
	}
	v, _ := strconv.ParseInt(s, 10, 64)
	return v
}

func cleanRawString(raw json.RawMessage) string {
	return strings.Trim(strings.TrimSpace(string(raw)), "\"")
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if s := strings.TrimSpace(v); s != "" {
			return s
		}
	}
	return ""
}
