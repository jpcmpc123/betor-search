package transport

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"betor-search/internal/catalog/application"
)

type Handler struct {
	service *application.Service
}

func NewHandler(service *application.Service) Handler {
	return Handler{service: service}
}

func (h Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", http.MethodGet)
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	if h.service == nil {
		writeJSONError(w, http.StatusServiceUnavailable, "catalog service unavailable")
		return
	}

	path := strings.TrimPrefix(r.URL.Path, "/v1/catalog")
	trimmed := strings.Trim(path, "/")

	switch {
	case trimmed == "home":
		writeJSON(w, http.StatusOK, h.service.Home(r.Context()))
		return

	case trimmed == "titles":
		q := r.URL.Query()
		resp := h.service.BrowseTitles(
			r.Context(),
			q.Get("item_type"),
			q.Get("provider"),
			q.Get("language"),
			parsePositiveInt(q.Get("page"), 1),
			parsePositiveInt(q.Get("size"), 24),
		)
		writeJSON(w, http.StatusOK, resp)
		return

	case trimmed == "torrents":
		q := r.URL.Query()
		resp := h.service.BrowseTorrents(r.Context(), application.TorrentBrowseFilter{
			Q:        q.Get("q"),
			ItemType: q.Get("item_type"),
			Provider: q.Get("provider"),
			Language: q.Get("language"),
			Season:   parsePositiveInt(q.Get("season"), 0),
			TMDBID:   q.Get("tmdb_id"),
			IMDBID:   q.Get("imdb_id"),
			Page:     parsePositiveInt(q.Get("page"), 1),
			Size:     parsePositiveInt(q.Get("size"), 24),
		})
		writeJSON(w, http.StatusOK, resp)
		return

	case trimmed == "search":
		q := r.URL.Query()
		resp := h.service.Search(
			r.Context(),
			q.Get("q"),
			q.Get("item_type"),
			q.Get("language"),
			q.Get("provider"),
			parsePositiveInt(q.Get("page"), 1),
			parsePositiveInt(q.Get("size"), 24),
		)
		writeJSON(w, http.StatusOK, resp)
		return

	case trimmed == "providers":
		writeJSON(w, http.StatusOK, map[string]any{
			"items": h.service.Providers(),
		})
		return

	case strings.HasPrefix(trimmed, "title/"):
		rest := strings.TrimPrefix(trimmed, "title/")
		parts := strings.Split(rest, "/")
		if len(parts) != 2 || strings.TrimSpace(parts[0]) == "" || strings.TrimSpace(parts[1]) == "" {
			writeJSONError(w, http.StatusBadRequest, "invalid title path; expected /v1/catalog/title/{type}/{tmdbID}")
			return
		}
		detail, err := h.service.TitleDetail(r.Context(), parts[0], parts[1])
		if err != nil {
			switch {
			case errors.Is(err, application.ErrInvalid):
				writeJSONError(w, http.StatusBadRequest, err.Error())
			case errors.Is(err, application.ErrNotFound):
				writeJSONError(w, http.StatusNotFound, err.Error())
			default:
				writeJSONError(w, http.StatusInternalServerError, err.Error())
			}
			return
		}
		writeJSON(w, http.StatusOK, detail)
		return

	case trimmed == "title":
		writeJSONError(w, http.StatusBadRequest, "invalid title path; expected /v1/catalog/title/{type}/{tmdbID}")
		return

	default:
		writeJSONError(w, http.StatusNotFound, "catalog route not found")
		return
	}
}

func parsePositiveInt(raw string, fallback int) int {
	val, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil || val <= 0 {
		return fallback
	}
	return val
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeJSONError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}
