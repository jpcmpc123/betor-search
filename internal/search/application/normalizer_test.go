package application

import (
	"strings"
	"testing"
)

func TestNormalizeReleaseTitle(t *testing.T) {
	ep := NormalizeReleaseTitle(
		"comandotorrents.to - Severance.2ª.Temporada.Episodio.03.WEB-DL.1080p.DUAL",
		"tv",
		[]string{"pt-BR", "en"},
		[]int{2},
		[]Episode{{Season: 2, Episode: 3}},
	)
	if !strings.Contains(ep, "S02E03") {
		t.Fatalf("expected S02E03 in %q", ep)
	}
	if !strings.Contains(ep, "[Brazilian]") || !strings.Contains(ep, "[Eng]") {
		t.Fatalf("expected [Brazilian] and [Eng] tags in %q", ep)
	}

	rng := NormalizeReleaseTitle("The.Rehearsal.S01E01-06.WEB-DL.1080p", "tv", []string{"en"}, []int{1}, nil)
	if !strings.Contains(rng, "S01E01-E06") {
		t.Fatalf("expected S01E01-E06 in %q", rng)
	}

	pack := NormalizeReleaseTitle("Frieren Temporada 1 Completa Dual Audio", "tv", []string{"pt-BR", "ja"}, []int{1}, nil)
	if !strings.Contains(pack, "S01") || !strings.Contains(pack, "[Brazilian]") || !strings.Contains(pack, "[Jap]") {
		t.Fatalf("unexpected season pack normalization: %q", pack)
	}

	movie := NormalizeReleaseTitle("bludv.xyz - Duna.Parte.2.2024.2160p.4K.WEB-DL.Dublado", "movie", []string{"pt-BR"}, nil, nil)
	if strings.HasPrefix(strings.ToLower(movie), "bludv") || !strings.HasSuffix(movie, "[Brazilian]") {
		t.Fatalf("unexpected movie normalization: %q", movie)
	}
}
