# Documentação — BeTor Search

Índice da documentação técnica, especificações e arquivos de referência do repositório.

## API e Dados do BeTor (`docs/betor/`)

- [openapi.json](betor/openapi.json) — Especificação OpenAPI da API BeTor.
- [samples/](betor/samples/) — Exemplos de payloads JSON retornados pelo dump público do BeTor (usados em investigações e testes).

## Integração Prowlarr / Cardigann (`docs/prowlarr/`)

- [Definição Cardigann do projeto](../betor-search.yml) — Indexer customizado pronto para importação no Prowlarr (mantido na raiz por compatibilidade com links diretos).
- [cardigann-yml-definition.md](prowlarr/cardigann-yml-definition.md) — Referência do formato Cardigann YAML.
- [indexers-examples/](prowlarr/indexers-examples/) — Exemplos de indexers de referência.

## Planejamento e Contexto

- [README.md](../README.md) — Guia de execução (Go, Docker, Node.js e GitHub Pages) e endpoints HTTP.
- [AGENTS.md](../AGENTS.md) — Convenções do repositório e arquitetura do serviço Go.
- [`_bmad-output/`](../_bmad-output/) — Histórico de PRDs, arquitetura e investigações técnicas.
