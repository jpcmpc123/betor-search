package application

import (
	"regexp"
	"strconv"
	"strings"
	"unicode"
)

var (
	arrAudioStopStrip  = regexp.MustCompile(`(?i)\s*\((?:brazilian|eng|spa|fra|deu|ita|jpn|kor|chi|rus|por)(?:\s*,\s*(?:brazilian|eng|spa|fra|deu|ita|jpn|kor|chi|rus|por))*\)\s*$`)
	arrSERangePattern  = regexp.MustCompile(`(?i)\bS(\d{1,2})\s*E(\d{1,3})(?:\s*[-–]\s*E?(\d{1,3}))*\b`)
	arrXPattern        = regexp.MustCompile(`(?i)\b(\d{1,2})x(\d{1,3})\b`)
	arrSeasonOnlyPat   = regexp.MustCompile(`(?i)\bS(\d{1,2})\b`)
	arrPtSeasonPat     = regexp.MustCompile(`(?i)(?:\b(\d{1,2})[ªºa]?\s*Temporada\b|\bTemporada\s*(\d{1,2})\b)`)
	arrEpOnlyPat       = regexp.MustCompile(`(?i)\b(?:Epis[oó]dio|Ep\.?)\s*(\d{1,3})\b`)
	arrYearPat         = regexp.MustCompile(`\b(19\d{2}|20\d{2})\b`)
	arrCleanTrailingEp = regexp.MustCompile(`\s*-\s*\d{1,3}$`)
	arrDigitsPat       = regexp.MustCompile(`\d+`)
	arrFileExtStrip    = regexp.MustCompile(`(?i)\.(?:mkv|mp4|avi)$`)
	arrDomainLead      = regexp.MustCompile(`(?i)^(?:\[[^\]]*(?:acesse|www\.|\.(?:com|net|org|xyz|top|cc|tv|me|site|info))[^\]]*\][\s._-]*)+|^(?:(?:www\.)?[a-z0-9-]+\.(?:com|net|org|xyz|top|cc|tv|me|site|info)[\s._-]+)+`)
	arrTagLead         = regexp.MustCompile(`(?i)^(?:(?:WEB-DL|WEBRip|BluRay|CAMRip|1080P|2160P|720P|4K|MKV|MP4|5\.1|2\.0|DUAL|DUBLADO(?:-NAO-OFICIAL)?|DUAL-AUDIO|LEGENDADO|NACIONAL|EPISODIO-\d+)[\s._-]+)+`)
	arrTrailingCut     = regexp.MustCompile(`(?i)(?:\bS\d{1,2}(?:E\d{1,3}(?:-\d{1,3})?)?\b|\b(?:19|20)\d{2}\b|\b(?:2160p|1080p|720p|480p|4K|WEB-DL|WEBRip|BluRay|CAMRip|DUAL|DUBLADO|LEGENDADO|NACIONAL|x264|x265|HEVC|H264)\b)`)
)

func NormalizeReleaseTitle(rawName, itemType string, languages []string, seasons []int, episodes []Episode) string {
	input := strings.TrimSpace(arrAudioStopStrip.ReplaceAllString(rawName, ""))
	if input == "" {
		return ""
	}

	seToken := extractARRSeasonEpisodeToken(input, seasons, episodes)
	isTV := strings.EqualFold(strings.TrimSpace(itemType), "tv") || seToken != ""

	baseTitle := cleanBaseTitleForARR(input)
	baseTitle = strings.TrimSpace(arrCleanTrailingEp.ReplaceAllString(baseTitle, ""))
	titleDots := toDotSeparatedTokens(baseTitle)
	if titleDots == "" {
		titleDots = toDotSeparatedTokens(input)
	}

	yearToken := arrYearPat.FindString(input)
	upper := strings.ToUpper(input)

	sourceToken := ""
	switch {
	case strings.Contains(upper, "WEB-DL") || strings.Contains(upper, "WEBDL"):
		sourceToken = "WEB-DL"
	case strings.Contains(upper, "WEBRIP"):
		sourceToken = "WEBRip"
	case strings.Contains(upper, "BLURAY") || strings.Contains(upper, "BLU-RAY"):
		sourceToken = "BluRay"
	case strings.Contains(upper, "CAMRIP") || strings.Contains(upper, "HDCAM"):
		sourceToken = "CAMRip"
	case strings.Contains(upper, "HDTV"):
		sourceToken = "HDTV"
	}

	resToken := ""
	switch {
	case strings.Contains(upper, "2160P") || strings.Contains(upper, " 4K ") || strings.Contains(upper, ".4K."):
		resToken = "2160p"
	case strings.Contains(upper, "1080P"):
		resToken = "1080p"
	case strings.Contains(upper, "720P"):
		resToken = "720p"
	case strings.Contains(upper, "480P"):
		resToken = "480p"
	}

	codecToken := ""
	switch {
	case strings.Contains(upper, "X265") || strings.Contains(upper, "H265") || strings.Contains(upper, "HEVC"):
		codecToken = "x265"
	case strings.Contains(upper, "X264") || strings.Contains(upper, "H264") || strings.Contains(upper, "H.264"):
		codecToken = "x264"
	}

	chanToken := ""
	switch {
	case strings.Contains(upper, "7.1"):
		chanToken = "7.1"
	case strings.Contains(upper, "5.1"):
		chanToken = "5.1"
	case strings.Contains(upper, "2.0"):
		chanToken = "2.0"
	}

	parts := make([]string, 0, 7)
	if titleDots != "" {
		parts = append(parts, titleDots)
	}
	if isTV && seToken != "" {
		parts = append(parts, seToken)
	}
	if yearToken != "" && !strings.Contains(titleDots, yearToken) {
		parts = append(parts, yearToken)
	}
	if sourceToken != "" {
		parts = append(parts, sourceToken)
	}
	if resToken != "" {
		parts = append(parts, resToken)
	}
	if codecToken != "" {
		parts = append(parts, codecToken)
	}
	if chanToken != "" {
		parts = append(parts, chanToken)
	}

	stem := strings.Join(parts, ".")
	if stem == "" {
		return strings.TrimSpace(rawName)
	}

	langTags := FormatLanguageTags(languages, rawName)
	if len(langTags) == 0 {
		return stem
	}
	return stem + " " + strings.Join(langTags, " ")
}

func FormatLanguageTags(languages []string, releaseName string) []string {
	var tags []string
	add := func(tag string) {
		for _, existing := range tags {
			if existing == tag {
				return
			}
		}
		tags = append(tags, tag)
	}

	foldedName := foldARRText(releaseName)
	words := make(map[string]struct{})
	for _, w := range strings.Fields(foldedName) {
		words[w] = struct{}{}
	}
	hasWord := func(candidates ...string) bool {
		for _, c := range candidates {
			if _, ok := words[c]; ok {
				return true
			}
		}
		return false
	}

	var hasPT, hasEN, hasJA, hasES bool
	for _, rawLang := range languages {
		l := strings.ToLower(strings.TrimSpace(rawLang))
		switch {
		case l == "pt" || l == "pt-br" || strings.HasPrefix(l, "pt") || strings.Contains(l, "portugues") || strings.Contains(l, "brazilian"):
			hasPT = true
		case l == "en" || l == "eng" || strings.Contains(l, "english") || strings.Contains(l, "ingles"):
			hasEN = true
		case l == "ja" || l == "jpn" || strings.Contains(l, "japon") || strings.Contains(l, "japanese"):
			hasJA = true
		case l == "es" || l == "spa" || strings.Contains(l, "espanhol") || strings.Contains(l, "spanish"):
			hasES = true
		}
	}

	if hasWord("dual", "dublado", "nacional", "brazilian", "ptbr") || strings.Contains(foldedName, "pt-br") {
		hasPT = true
	}
	if hasWord("dual", "eng", "english") {
		hasEN = true
	}
	if hasWord("jap", "jpn", "japanese", "japones") {
		hasJA = true
	}

	if hasPT {
		add("[Brazilian]")
	}
	if hasEN {
		add("[Eng]")
	}
	if hasJA {
		add("[Jap]")
	}
	if hasES {
		add("[Esp]")
	}
	return tags
}

func extractARRSeasonEpisodeToken(name string, seasons []int, episodes []Episode) string {
	if match := arrSERangePattern.FindString(name); match != "" {
		nums := arrDigitsPat.FindAllString(match, -1)
		if len(nums) >= 2 {
			season, _ := strconv.Atoi(nums[0])
			startEp, _ := strconv.Atoi(nums[1])
			if season > 0 && startEp > 0 {
				if len(nums) > 2 {
					endEp, _ := strconv.Atoi(nums[len(nums)-1])
					if endEp > startEp {
						return pad2(season, startEp) + "-E" + padSingle2(endEp)
					}
				}
				return pad2(season, startEp)
			}
		}
	}

	if m := arrXPattern.FindStringSubmatch(name); len(m) == 3 {
		s, _ := strconv.Atoi(m[1])
		e, _ := strconv.Atoi(m[2])
		if s > 0 && e > 0 {
			return pad2(s, e)
		}
	}

	if m := arrSeasonOnlyPat.FindStringSubmatch(name); len(m) == 2 {
		if s, err := strconv.Atoi(m[1]); err == nil && s > 0 && s < 60 {
			return "S" + padSingle2(s)
		}
	}
	if m := arrPtSeasonPat.FindStringSubmatch(name); len(m) == 3 {
		raw := m[1]
		if raw == "" {
			raw = m[2]
		}
		if s, err := strconv.Atoi(raw); err == nil && s > 0 && s < 60 {
			return "S" + padSingle2(s)
		}
	}

	if m := arrEpOnlyPat.FindStringSubmatch(name); len(m) == 2 {
		season := 1
		if len(seasons) > 0 && seasons[0] > 0 {
			season = seasons[0]
		}
		if ep, err := strconv.Atoi(m[1]); err == nil && ep > 0 {
			return pad2(season, ep)
		}
	}

	if len(episodes) > 0 && episodes[0].Season > 0 && episodes[0].Episode > 0 {
		first := episodes[0]
		last := episodes[len(episodes)-1]
		if len(episodes) > 1 && last.Season == first.Season && last.Episode > first.Episode {
			return pad2(first.Season, first.Episode) + "-E" + padSingle2(last.Episode)
		}
		return pad2(first.Season, first.Episode)
	}

	if len(seasons) > 0 && seasons[0] > 0 {
		return "S" + padSingle2(seasons[0])
	}
	return ""
}

func padSingle2(n int) string {
	if n < 10 {
		return "0" + strconv.Itoa(n)
	}
	return strconv.Itoa(n)
}

func pad2(season, ep int) string {
	return "S" + padSingle2(season) + "E" + padSingle2(ep)
}

func cleanBaseTitleForARR(name string) string {
	s := strings.TrimSpace(arrFileExtStrip.ReplaceAllString(name, ""))
	s = arrDomainLead.ReplaceAllString(s, "")
	s = strings.TrimLeft(s, " .-_")
	s = arrTagLead.ReplaceAllString(s, "")
	s = strings.TrimLeft(s, " .-_")
	if loc := arrTrailingCut.FindStringIndex(s); loc != nil && loc[0] > 2 {
		s = s[:loc[0]]
	}
	s = strings.NewReplacer(".", " ", "_", " ").Replace(s)
	s = strings.Trim(s, " -–—([")
	fields := strings.Fields(s)
	if len(fields) == 0 {
		return strings.TrimSpace(name)
	}
	return strings.Join(fields, " ")
}

func toDotSeparatedTokens(text string) string {
	cleaned := strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			return r
		}
		return ' '
	}, text)
	fields := strings.Fields(cleaned)
	return strings.Join(fields, ".")
}

func foldARRText(input string) string {
	var b strings.Builder
	b.Grow(len(input))
	lastSpace := true
	for _, r := range strings.ToLower(input) {
		switch r {
		case 'á', 'à', 'â', 'ã', 'ä':
			r = 'a'
		case 'é', 'è', 'ê', 'ë':
			r = 'e'
		case 'í', 'ì', 'î', 'ï':
			r = 'i'
		case 'ó', 'ò', 'ô', 'õ', 'ö':
			r = 'o'
		case 'ú', 'ù', 'û', 'ü':
			r = 'u'
		case 'ç':
			r = 'c'
		}
		if unicode.IsLetter(r) || unicode.IsDigit(r) || r == '-' {
			b.WriteRune(r)
			lastSpace = false
		} else if !lastSpace {
			b.WriteByte(' ')
			lastSpace = true
		}
	}
	return strings.TrimSpace(b.String())
}
