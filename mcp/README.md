# Secretária do Flow — servidor MCP

Ferramentas MCP que expõem a agenda do Flow para o Claude. **Só leitura**: nenhuma
ferramenta cria, altera ou apaga evento.

O MCP não fala com o Google Calendar. Ele lê a agenda por um **backend**, que
depende de onde o servidor roda:

| Backend | Onde | Por quê |
|---|---|---|
| **HTTP** (padrão) | `mcp/server.ts` (stdio) | O servidor roda fora do app — ele só conhece a API REST (`/api/secretaria/*`), e o token do Google nunca sai do servidor. |
| **Direto** | `/mcp` (HTTP, no app) | As ferramentas consultam a agenda **dentro do processo do app**, sem passar por rede. Dentro do container, `localhost:3000` nem sempre é alcançável (IPv6, porta trocada pelo proxy) — e o token do Google já está ali, então o hop interno só trazia risco. |

Em ambos os caminhos a lógica é a mesma (`src/lib/secretaria-service.ts`), então
a resposta não muda.

## Onde roda

| Onde | Transporte | Pra quê |
|---|---|---|
| `https://flow.sitecnologia.tec.br/mcp` | Streamable HTTP | **Claude no celular** (e desktop) via conector do claude.ai |
| `mcp/server.ts` | stdio | Claude Code e Claude Desktop (registro local) |

As ferramentas são as mesmas nos dois casos — o módulo compartilhado é
`src/lib/secretaria-mcp.ts`.

## Ferramentas

| Ferramenta | Pra quê |
|---|---|
| `listar_eventos` | Eventos por período, agenda e status — *"o que tenho hoje"*, *"o que tem na agenda DevPoint essa semana"* |
| `eventos_proximos` | O que começa na próxima janela — *"qual é a minha próxima reunião"* |
| `eventos_em_aberto` | Pendências (vencidas ou paradas há X dias) — *"o que está atrasado"* |
| `eventos_por_responsavel` | Eventos delegados a uma pessoa — *"o que está com o André"* |
| `listar_agendas` | Nome e id de cada agenda |
| `detalhe_evento` | Um evento pelo id, com descrição e convidados |
| `criar_evento` | Cria um evento *(escrita)* |
| `atualizar_evento` | Altera um evento ou marca como concluído *(escrita)* |

## Escrita (token separado)

As ferramentas de escrita só ficam ativas quando o cliente apresenta o
**token de escrita** (`FLOW_API_WRITE_TOKEN`). Com o token de leitura, elas
respondem que o conector não tem permissão de escrita — a leitura continua
funcionando normalmente.

Toda ferramenta de escrita exige `confirmar: true`. Sem esse campo, ela
devolve **só a prévia** do que vai acontecer (sem gravar nada). A descrição
da ferramenta pede ao Claude para mostrar a prévia primeiro e só repetir a
chamada com `confirmar: true` depois que o usuário autorizar — é o que segura
a escrita no celular, onde o conector roda em modo "sempre permitir".

### Marcações

As ferramentas de escrita aceitam as mesmas marcações que a interface do Flow:

| Campo | O que é |
|---|---|
| `responsavel` | Quem fica com a **entrega** deste evento (vira o 👤 no card e entra na cobrança) |
| `delegavel` | Tag **D**: tarefa que pode virar delegação permanente — aparece na aba "Tarefas para delegar" da Revisão Semanal |
| `importante` | Destaque com **estrela** (independe das tags) |
| `categoria` | **O** (operacional) ou **E** (estratégico) |

`responsavel` e `delegavel` não são a mesma coisa: o primeiro é quem entrega,
o segundo é a marcação de "isso pode ser delegado".

`categoria` e `delegavel` são **mutuamente exclusivos**, como no controle
segmentado da interface — pedir os dois na mesma chamada devolve erro 400
explicando que é para escolher uma das duas tags.

### Converter entre dia inteiro e horário fixo

Um evento no Google Calendar é de **dia inteiro** (só a data, sem hora) ou
**horário fixo**. O `atualizar_evento` converte os dois com `dia_inteiro`:

```jsonc
// dia inteiro -> horário fixo às 09:00
{ "id": "...", "hora_inicio": "09:00" }

// horário fixo -> dia inteiro
{ "id": "...", "dia_inteiro": true }
```

- `hora_inicio` numa chamada já converte pra horário fixo (o fim fica 1 hora
  depois, ou no `hora_fim` informado).
- `dia_inteiro: true` vira dia inteiro — a data vem do `data` informado, ou
  do dia em que o evento já está. O fim é **exclusivo** (dia seguinte), como
  o Google espera.
- `dia_inteiro: false` exige `hora_inicio`: num evento de dia inteiro não há
  hora a preservar, então a chamada devolve 400 explicando isso.
- `dia_inteiro: true` é **mutuamente exclusivo** com `hora_inicio`/`hora_fim` —
  dia inteiro não tem hora.

O `escopo` vale como nos demais edits: `"esta"` (padrão) mexe só naquela
ocorrência da série, `"todas"` mexe na série inteira.

```bash
export FLOW_API_URL="https://flow.sitecnologia.tec.br"
export FLOW_API_TOKEN="<token de leitura>"
export FLOW_API_WRITE_TOKEN="<token de escrita>"
```

## Requisitos

- **Node 22.18+** (o servidor stdio roda TypeScript direto, sem build — o Node faz o strip dos tipos)
- Dependências instaladas **na raiz do repo**: `npm install` (SDK oficial do MCP + zod)

## Configuração

```bash
export FLOW_API_URL="https://flow.sitecnologia.tec.br"
export FLOW_API_TOKEN="<token de leitura>"
```

## Claude Code e Claude Desktop (stdio)

```bash
claude mcp add flow-secretaria --scope user \
  -e FLOW_API_URL=https://flow.sitecnologia.tec.br \
  -e FLOW_API_TOKEN=<token> \
  -- node --experimental-strip-types /caminho/absoluto/para/flow/mcp/server.ts
```

Para o Claude Desktop, no `~/Library/Application Support/Claude/claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "flow-secretaria": {
      "command": "node",
      "args": ["--experimental-strip-types", "/caminho/absoluto/para/flow/mcp/server.ts"],
      "env": {
        "FLOW_API_URL": "https://flow.sitecnologia.tec.br",
        "FLOW_API_TOKEN": "<token>"
      }
    }
  }
}
```

## Claude no celular (HTTP)

1. **No app do Flow** (EasyPanel): o `FLOW_API_TOKEN` já é env var do serviço.
2. **Em claude.ai** (desktop ou navegador, na mesma conta): *Settings → Connectors →
   Add custom connector*
   - **URL**: `https://flow.sitecnologia.tec.br/mcp`
   - **Header**: `Authorization: Bearer <FLOW_API_TOKEN>`
3. **No celular**: o app do Claude (iOS/Android) usa os mesmos conectores da conta —
   abra e pergunte *"o que tenho hoje na agenda?"*

> Conector customizado exige **plano pago** do Claude (Pro ou Max).

## Teste rápido

```bash
# stdio
FLOW_API_URL=... FLOW_API_TOKEN=... node mcp/smoke-test.mjs

# http
curl -s -X POST https://flow.sitecnologia.tec.br/mcp \
  -H "Authorization: Bearer $FLOW_API_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

## Regras

- **Janela máxima de 366 dias** por consulta e **500 itens** por página.
- **Feriados e datas comemorativas ficam de fora** por padrão
  (`?incluir_feriados=true` traz de volta).
- O token do Google **nunca** chega no MCP — só o token de leitura da API.
- **Logs**: toda requisição em `/mcp` gera uma linha `[MCP]` no log do serviço
  (method, status, duração, `accept`, versão do protocolo, sessão, IP, UA).
  É a primeira coisa a olhar quando o conector do claude.ai falha.
- O `Accept` do cliente é normalizado antes de chegar no SDK — o transporte
  oficial exige `application/json` **e** `text/event-stream` no POST, e
  responde 406 se faltar um dos dois (o cliente do claude.ai reporta isso
  como "fetch failed").
