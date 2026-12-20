# BeTor Search

O BeTor Search e uma camada de borda do ecossistema BeTor.
O objetivo principal e integrar os dados de torrents (filmes e series) com metadados externos, expondo uma API versionada para consumo por ferramentas como Prowlarr e automacoes de busca focadas no publico brasileiro.

## Indexer Cardigann

Arquivo da definicao Cardigann atual:

- [betor-search.yml](betor-search.yml)

Esse arquivo pode ser usado como base para o indexer customizado no Prowlarr.

## Executar o serviço

### Binário

```bash
wget -qO betor-search https://github.com/betorbr/betor-search/releases/latest/download/betor-search-linux-amd64
chmod +x betor-search
PORT=8080 ./betor-search
```

Com porta customizada:

```bash
PORT=9090 ./betor-search
```

### Docker

```bash
docker run --rm -p 8080:8080 ghcr.io/betorbr/betor-search:latest
```

Com porta customizada:

```bash
docker run --rm -p 9090:9090 -e PORT=9090 ghcr.io/betorbr/betor-search:latest
```

## Variáveis de ambiente

A aplicação lê as seguintes variáveis em tempo de inicialização:

| Variável | Descrição | Valor padrão / comportamento |
| --- | --- | --- |
| `PORT` | Porta HTTP em que o serviço irá escutar. | `8080` |
| `BETOR_SEARCH_DOWNLOAD_ITEMS_URL` | URL completa do dump público de itens do BeTor. Esse é o único valor de base necessário para sincronizar o catálogo. | `https://v1.betor.top/download-items/` |
| `BETOR_SEARCH_UPDATE_INTERVAL_MINUTES` | Intervalo, em minutos, entre cada sincronização do catálogo em memória. | `30` |
| `TMDB_READ_ACCESS_TOKEN` | Token Bearer (Read Access Token) opcional da API v3 do TMDB para enriquecer títulos, pôsteres e sinopses. | vazio (desabilitado) |
| `TMDB_API_KEY` | Chave alternativa da API v3 do TMDB (usada caso `TMDB_READ_ACCESS_TOKEN` não esteja definido). | vazio |
| `TMDB_LANGUAGE` | Idioma utilizado nas consultas ao TMDB. | `pt-BR` |
| `BETOR_API_URL` | URL base da API Go consumida pelo frontend Node.js em `web/`. | `http://localhost:8080` |

A sincronização do catálogo agora usa o endpoint público do BeTor.

## Estrutura do Repositório

```text
├── cmd/server/            # Entrypoint HTTP da API Go
├── internal/
│   ├── catalog/           # Agregação de títulos e busca híbrida (/v1/catalog/)
│   ├── health/            # Health check (/health)
│   ├── search/            # Sincronização em memória e API Prowlarr (/v1/search/)
│   └── tmdb/              # Cliente TMDB v3 com cache
├── web/                   # Frontend MyWorldCinema (React 19 + TS + Vite 8 + Tailwind 4)
│   ├── public/            # Assets estáticos (data/*.json gerado no deploy do Pages)
│   ├── scripts/           # build-torrents-data.mjs (gera chunks BeTor para o Pages)
│   ├── src/               # Páginas, componentes, services/torrents.ts, i18n, IA
│   ├── tmdb_recommender/  # Pesos do recomendador local (Cine IA)
│   └── tests/             # Testes automatizados (node --test tests/*.test.mjs)
├── docs/                  # OpenAPI, amostras JSON (betor/samples/) e guias Prowlarr
├── betor-search.yml       # Definição Cardigann/Prowlarr
└── .github/workflows/     # CI (Go + Web), CD (binário/Docker) e Deploy GitHub Pages
```

## Interface Web (MyWorldCinema + Torrents BeTor)

O diretório `web/` usa React 19, TypeScript, Vite 8 e Tailwind CSS 4 (com Bun), unindo o visual e as funções do MyWorldCinema (catálogo TMDB, diário, listas, watchlist, avaliações, Cine IA) com torrents BeTor embutidos diretamente em cada filme/série (`FilmPage`), badges nos pôsteres (`PosterCard`), filtro "Só com torrents" e feed global em `/torrents`, além de fallbacks ao vivo (EZTV, YTS e stats de seeds).

### Rodar localmente

```bash
cd web
bun install
cp ../.env.example .env.local   # preencha VITE_TMDB_ACCESS_TOKEN ou VITE_TMDB_API_KEY
node scripts/build-torrents-data.mjs --out public/data
bun run dev
```

### Build e testes

```bash
cd web
node --test tests/*.test.mjs
bun run build
```

Para GitHub Pages, o workflow `.github/workflows/pages.yml` roda a cada 30 minutos (e em push para `main`/`master`), gera `public/data/*.json` a partir de `https://v1.betor.top/download-items/`, compila com `VITE_BASE_PATH` automático e usa os secrets `VITE_TMDB_ACCESS_TOKEN` (com fallback para `TMDB_READ_ACCESS_TOKEN`) e opcionalmente `VITE_TMDB_API_KEY`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_MDBLIST_API_KEY` e `VITE_OMDB_API_KEY`.

```bash
TMDB_READ_ACCESS_TOKEN="<seu_token_tmdb>" go run ./cmd/server
```

2. Em outro terminal, inicie o servidor HTML em Node.js (`:3000`):

```bash
cd web
PORT=3000 BETOR_API_URL=http://localhost:8080 TMDB_READ_ACCESS_TOKEN="<seu_token_tmdb>" npm start
```

Acesse `http://localhost:3000` no navegador. Para rodar os testes do frontend Node.js:

```bash
cd web && npm test
```

### Deploy no GitHub Pages

O workflow `.github/workflows/pages.yml` gera uma versão estática do catálogo a cada 30 minutos (e a cada push na branch `main`) executando `node web/src/build-pages.mjs`, enriquecendo os títulos com o TMDB e publicando em GitHub Pages:

1. No repositório do GitHub, abra **Settings → Pages** e em **Source** selecione **GitHub Actions**.
2. Em **Settings → Secrets and variables → Actions**, adicione `TMDB_READ_ACCESS_TOKEN` (ou `TMDB_API_KEY`) para habilitar pôsteres, sinopses e títulos em português.

Para gerar o site estático localmente:

```bash
cd web
TMDB_READ_ACCESS_TOKEN="<seu_token_tmdb>" node src/build-pages.mjs --out dist-pages --cache .cache/tmdb-cache.json
```

## Endpoints HTTP

### Health

- `GET /health`
- `HEAD /health`

Resposta esperada para `GET` (status `200`):

```json
{
  "status": "UP",
  "components": [
    {
      "name": "betor-search-catalog",
      "status": "UP",
      "updated_at": "2026-09-19T12:00:00Z",
      "last_run_at": "2026-09-19T12:00:00Z",
      "message": "catalog sync successful"
    }
  ],
  "started_at": "2026-09-19T11:59:00Z",
  "timestamp": "2026-09-19T12:00:00Z"
}
```

Exemplos:

```bash
curl -i http://localhost:8080/health
curl -I http://localhost:8080/health
```

### Busca

- `GET /v1/search/`

A busca usa filtro por query string. Por padrão, os resultados são ordenados por `inserted_at` em ordem decrescente, exibindo os itens mais recentes primeiro. Os parâmetros atualmente aceitos pelo handler HTTP são:

| Parâmetro | Tipo | Descrição | Valor padrão |
| --- | --- | --- | --- |
| `q` | string | Texto livre buscado no `torrent_name`, `magnet_dn` e `provider_slug`. | vazio |
| `item_type` | string | Filtra por tipo do item: `movie` ou `tv`. | vazio |
| `imdb_id` | string | Filtro exato por IMDb ID. | vazio |
| `tmdb_id` | string | Filtro exato por TMDb ID. | vazio |
| `season` | integer/lista | Filtra por temporada (aceita lista separada por vírgulas). | vazio |
| `episode` | integer/lista | Filtra por episódio (aceita lista separada por vírgulas). | vazio |
| `page` | integer | Página de resultados. Deve ser maior que zero. | `1` |
| `size` | integer | Quantidade de itens por página. Aceita até `100`. | `50` |

Exemplos:

```bash
curl "http://localhost:8080/v1/search/?q=Dune&page=1&size=10"
curl "http://localhost:8080/v1/search/?item_type=movie&imdb_id=tt0000001&page=1&size=20"
curl "http://localhost:8080/v1/search/?q=the+office&item_type=tv&tmdb_id=123&season=2&episode=10&page=1&size=10"
```

Resposta esperada:

```json
{
  "items": [
    {
      "id": "...",
      "item_type": "movie",
      "torrent_name": "Dune Part Two",
      "provider_slug": "...",
      "provider_url": "https://...",
      "magnet_uri": "magnet:?xt=urn:btih:...",
      "magnet_dn": "...",
      "magnet_xt": "urn:btih:...",
      "languages": ["pt-BR"],
      "imdb_id": "tt...",
      "tmdb_id": "...",
      "inserted_at": "2026-09-19T00:00:00Z"
    }
  ],
  "total": 1,
  "page": 1,
  "size": 10
}
```

### Catálogo Enriquecido (`/v1/catalog/`)

- `GET /v1/catalog/home` — Destaques, filmes e séries recentes agrupados por TMDb ID e torrents recentes.
- `GET /v1/catalog/titles` — Listagem paginada por `item_type`, `provider`, `language`, `page`, `size`.
- `GET /v1/catalog/torrents` — Listagem paginada de torrents com filtros (`q`, `item_type`, `provider`, `language`, `season`, `tmdb_id`, `imdb_id`).
- `GET /v1/catalog/search` — Busca híbrida (texto + títulos em português via TMDB).
- `GET /v1/catalog/title/{type}/{tmdbID}` — Detalhes completos do título + todos os torrents disponíveis.
- `GET /v1/catalog/providers` — Lista de provedores e totais indexados.

## Desenvolvimento

### Pre-requisitos

- Go 1.26+
- Node.js 22+ (opcional, para executar a interface web em `web/`)

### Compilar

Compilar binário local do serviço:

```bash
go build -o bin/server ./cmd/server
```

Executar binário compilado do serviço:

```bash
./bin/server
```


### Rodar testes

Executa todos os testes do projeto:

```bash
go test ./...
```

### Executando com Docker

Construa a imagem localmente e rode o container:

```bash
docker build -t betor-search .
docker run --rm -p 8080:8080 betor-search
```

Com porta customizada:

```bash
docker run --rm -p 9090:9090 -e PORT=9090 betor-search
```

### Executando com binário

Compilar o binário localmente:

```bash
go build -trimpath -ldflags "-s -w" -o ./bin/betor-search ./cmd/server
```

Executar o binário:

```bash
PORT=8080 ./bin/betor-search
```

ou:

```bash
PORT=9090 ./bin/betor-search
```

### Executando com `go run`

```bash
go run ./cmd/server
```

Com porta customizada:

```bash
PORT=9090 go run ./cmd/server
```
